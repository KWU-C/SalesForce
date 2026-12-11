import {
  ACCOUNTING_BASE_URL,
  FreeeReadError,
  freeeRead,
  HR_BASE_URL,
  PAGE_LIMIT,
  readAllPages,
  type ForecastClientDeps,
} from "./freeeForecastClient";

/**
 * 資金・損益の参考予測(DEVの再計算、2026-11-18)のためのfreee読み取り。すべてGETのみ。
 * scripts/reference-forecast(Python、手動計算)が読んでいたものと同じ範囲を読む。
 * 取引先名は入金照合(Salesforceとの突き合わせ)の計算にだけ使い、記録には残さない。
 */

export interface RfAccountItem {
  id: number;
  name: string;
  category: string;
  walletableId: number | null;
}

export async function listRfAccountItems(companyId: number, deps: ForecastClientDeps = {}): Promise<RfAccountItem[]> {
  const data = await freeeRead<{ account_items: { id: number; name: string; account_category?: string; walletable_id?: number | null }[] }>(
    "account_items",
    ACCOUNTING_BASE_URL,
    "/api/1/account_items",
    { company_id: companyId },
    deps
  );
  return data.account_items.map((a) => ({ id: a.id, name: a.name, category: a.account_category ?? "", walletableId: a.walletable_id ?? null }));
}

export async function listRfPartners(companyId: number, deps: ForecastClientDeps = {}): Promise<Map<number, string>> {
  const rows = await readAllPages("partners", async (offset) => {
    const data = await freeeRead<{ partners: { id: number; name: string }[] }>(
      "partners",
      ACCOUNTING_BASE_URL,
      "/api/1/partners",
      { company_id: companyId, limit: PAGE_LIMIT, offset },
      deps
    );
    return data.partners;
  });
  return new Map(rows.map((p) => [p.id, p.name]));
}

export interface RfWalletTxn {
  id: number;
  date: string;
  entrySide: "income" | "expense";
  amount: number;
  description: string;
  walletableType: string;
  walletableId: number;
  status: number;
}

export async function listRfWalletTxns(companyId: number, startDate: string, endDate: string, deps: ForecastClientDeps = {}): Promise<RfWalletTxn[]> {
  return readAllPages("wallet_txns", async (offset) => {
    const data = await freeeRead<{
      wallet_txns: {
        id: number;
        date: string;
        entry_side: "income" | "expense";
        amount: number;
        description?: string | null;
        walletable_type: string;
        walletable_id: number;
        status: number;
      }[];
    }>("wallet_txns", ACCOUNTING_BASE_URL, "/api/1/wallet_txns", { company_id: companyId, start_date: startDate, end_date: endDate, limit: PAGE_LIMIT, offset }, deps);
    return data.wallet_txns.map((t) => ({
      id: t.id,
      date: t.date,
      entrySide: t.entry_side,
      amount: t.amount,
      description: t.description ?? "",
      walletableType: t.walletable_type,
      walletableId: t.walletable_id,
      status: t.status,
    }));
  });
}

export interface RfTransfer {
  date: string;
  amount: number;
  fromWalletableId: number;
  toWalletableId: number;
}

export async function listRfTransfers(companyId: number, startDate: string, endDate: string, deps: ForecastClientDeps = {}): Promise<RfTransfer[]> {
  return readAllPages("transfers", async (offset) => {
    const data = await freeeRead<{ transfers: { date: string; amount: number; from_walletable_id: number; to_walletable_id: number }[] }>(
      "transfers",
      ACCOUNTING_BASE_URL,
      "/api/1/transfers",
      { company_id: companyId, start_date: startDate, end_date: endDate, limit: PAGE_LIMIT, offset },
      deps
    );
    return data.transfers.map((t) => ({ date: t.date, amount: t.amount, fromWalletableId: t.from_walletable_id, toWalletableId: t.to_walletable_id }));
  });
}

export interface RfWalletable {
  id: number;
  name: string;
  type: string;
  /** freeeの口座の最終更新日(銀行との同期日の目安) */
  updateDate: string | null;
  /** freeeに登録済みの明細の残高(last_balance。2026-12-11〜。取得していない記録・入力では undefined) */
  lastBalance?: number | null;
}

export async function listRfWalletables(companyId: number, deps: ForecastClientDeps = {}): Promise<RfWalletable[]> {
  const data = await freeeRead<{ walletables: { id: number; name: string; type: string; update_date?: string | null; last_balance?: number | null }[] }>(
    "walletables",
    ACCOUNTING_BASE_URL,
    "/api/1/walletables",
    { company_id: companyId, with_balance: "true" },
    deps
  );
  return data.walletables.map((w) => ({ id: w.id, name: w.name, type: w.type, updateDate: w.update_date ?? null, lastBalance: typeof w.last_balance === "number" ? w.last_balance : null }));
}

export interface RfDeal {
  id: number;
  type: "income" | "expense";
  issueDate: string;
  dueDate: string | null;
  amount: number;
  dueAmount: number;
  partnerId: number | null;
  details: { accountName: string; amount: number; description: string }[];
  payments: { date: string; amount: number; walletableType: string | null; walletableId: number | null }[];
}

interface RawRfDeal {
  id: number;
  type: "income" | "expense";
  issue_date: string;
  due_date?: string | null;
  amount: number;
  due_amount?: number;
  partner_id?: number | null;
  details?: { account_item_id: number; amount: number; description?: string | null }[];
  payments?: { date: string; amount: number; from_walletable_type?: string | null; from_walletable_id?: number | null }[];
}

export async function listRfDeals(
  companyId: number,
  query: { type: "income" | "expense"; startIssueDate?: string; endIssueDate?: string; accountItemId?: number },
  accountNames: Map<number, string>,
  deps: ForecastClientDeps = {}
): Promise<RfDeal[]> {
  const raws = await readAllPages("deals", async (offset) => {
    const data = await freeeRead<{ deals: RawRfDeal[] }>(
      "deals",
      ACCOUNTING_BASE_URL,
      "/api/1/deals",
      {
        company_id: companyId,
        type: query.type,
        start_issue_date: query.startIssueDate,
        end_issue_date: query.endIssueDate,
        account_item_id: query.accountItemId,
        limit: PAGE_LIMIT,
        offset,
      },
      deps
    );
    return data.deals;
  });
  return raws.map((r) => ({
    id: r.id,
    type: r.type,
    issueDate: r.issue_date,
    dueDate: r.due_date ?? null,
    amount: r.amount,
    dueAmount: r.due_amount ?? 0,
    partnerId: r.partner_id ?? null,
    details: (r.details ?? []).map((d) => ({ accountName: accountNames.get(d.account_item_id) ?? "", amount: d.amount, description: d.description ?? "" })),
    payments: (r.payments ?? []).map((p) => ({
      date: p.date,
      amount: p.amount,
      walletableType: p.from_walletable_type ?? null,
      walletableId: p.from_walletable_id ?? null,
    })),
  }));
}

export interface RfManualJournal {
  issueDate: string;
  details: { accountName: string; entrySide: "debit" | "credit"; amount: number; description: string }[];
}

export async function listRfManualJournals(
  companyId: number,
  query: { startIssueDate: string; endIssueDate?: string; accountItemId?: number },
  accountNames: Map<number, string>,
  deps: ForecastClientDeps = {}
): Promise<RfManualJournal[]> {
  const raws = await readAllPages("manual_journals", async (offset) => {
    const data = await freeeRead<{
      manual_journals: { issue_date: string; details: { account_item_id: number; entry_side: "debit" | "credit"; amount: number; description?: string | null }[] }[];
    }>(
      "manual_journals",
      ACCOUNTING_BASE_URL,
      "/api/1/manual_journals",
      {
        company_id: companyId,
        start_issue_date: query.startIssueDate,
        end_issue_date: query.endIssueDate,
        account_item_id: query.accountItemId,
        limit: PAGE_LIMIT,
        offset,
      },
      deps
    );
    return data.manual_journals;
  });
  return raws.map((j) => ({
    issueDate: j.issue_date,
    details: j.details.map((d) => ({
      accountName: accountNames.get(d.account_item_id) ?? "",
      entrySide: d.entry_side,
      amount: d.amount,
      description: d.description ?? "",
    })),
  }));
}

export interface RfTrialBsRow {
  accountName: string;
  categoryName: string;
  closing: number;
  items: { name: string; closing: number }[];
}

/** 試算表(貸借対照表)。range: 日付指定(start/end)か、会計年度の期首月〜指定月 */
export async function getRfTrialBs(
  companyId: number,
  range: { startDate: string; endDate: string } | { fiscalYear: number; endMonth: number },
  withItems: boolean,
  deps: ForecastClientDeps = {}
): Promise<RfTrialBsRow[]> {
  const params: Record<string, string | number | undefined> = { company_id: companyId };
  if ("startDate" in range) {
    params.start_date = range.startDate;
    params.end_date = range.endDate;
  } else {
    params.fiscal_year = range.fiscalYear;
    params.start_month = 9;
    params.end_month = range.endMonth;
  }
  if (withItems) params.breakdown_display_type = "item";
  const data = await freeeRead<{
    trial_bs: {
      balances: {
        account_item_name?: string;
        account_category_name?: string;
        closing_balance?: number;
        items?: { name?: string; closing_balance?: number }[];
      }[];
    };
  }>("trial_bs", ACCOUNTING_BASE_URL, "/api/1/reports/trial_bs", params, deps);
  return data.trial_bs.balances
    .filter((b) => b.account_item_name)
    .map((b) => ({
      accountName: b.account_item_name ?? "",
      categoryName: b.account_category_name ?? "",
      closing: b.closing_balance ?? 0,
      items: (b.items ?? []).map((i) => ({ name: i.name ?? "", closing: i.closing_balance ?? 0 })),
    }));
}

/** 給与明細の月合計(人事労務)。明細の無い月はnull */
export interface RfPayrollMonth {
  count: number;
  fixed: number;
  transfer: number;
  expense: number;
  calculatedAt: string;
  workedZero: number;
  payDate: string;
  /** 賞与の「1か月分」の基準(基本給＋役員報酬の合計。通勤手当・残業代・経費精算は含めない)。2026-12-10 */
  bonusBase?: number;
  /** 社員(役員以外)の基本給の合計(社員賞与の「1か月分」の基準) */
  employeeBase?: number;
  /** 役員の役員報酬の合計(役員賞与は社員と別に扱う) */
  boardRemuneration?: number;
  /** 社会保険料の本人負担(健康・介護・厚生年金・子ども・子育て支援金)の合計 */
  socialEmployee?: number;
  /** 社会保険料の会社負担の合計(明細の total_deduction_employer_share) */
  employerShare?: number;
  /** 源泉所得税(控除の「所得税」)の合計(2026-12-11) */
  incomeTax?: number;
  /** 年末調整の過不足(控除の「年末調整…」。還付は負の値)。無ければ 0 */
  yearEndAdjustment?: number;
  /** 住民税(控除の「住民税」)の合計 */
  residentTax?: number;
  /** 控除の社会保険料の本人負担の内訳(健康・介護・厚生年金・子ども・子育て支援金) */
  socialEmployeeByName?: Record<string, number>;
  /** 会社負担の内訳(名前ごと。雇用保険料を含む) */
  employerShareByName?: Record<string, number>;
}

/** 賞与明細の月合計 */
export interface RfBonusMonth {
  count: number;
  fixed: number;
  gross: number;
  deductions: number;
  net: number;
  payDate: string;
  /** 控除の内訳(2026-12-10): 源泉所得税・社会保険料の本人負担・雇用保険料。会社負担は賞与明細に無い */
  incomeTax?: number;
  socialEmployee?: number;
  employmentInsurance?: number;
  /** 役員の賞与の総支給(同じ月の給与明細の役員区分で判定。給与明細が無ければ undefined) */
  boardGross?: number;
  /** 賞与を受けた役員の数 / 役員の数 */
  boardPaidCount?: number;
  boardCount?: number;
}

async function hrStatements(
  companyId: number,
  kind: "salaries" | "bonuses",
  ym: string,
  deps: ForecastClientDeps
): Promise<Record<string, unknown>[] | null> {
  const source = kind === "salaries" ? "salary_statements" : "bonus_statements";
  try {
    const rows = await readAllPages(source, async (offset) => {
      const data = await freeeRead<{ employee_payroll_statements?: Record<string, unknown>[] }>(
        source,
        HR_BASE_URL,
        `/api/v1/${kind}/employee_payroll_statements`,
        { company_id: companyId, year: Number(ym.slice(0, 4)), month: Number(ym.slice(5, 7)), limit: PAGE_LIMIT, offset },
        deps
      );
      return data.employee_payroll_statements ?? [];
    });
    return rows.length === 0 ? null : rows;
  } catch (error) {
    if (error instanceof FreeeReadError && error.kind === "not_found") return null;
    throw error;
  }
}

const num = (v: unknown) => Math.trunc(Number(v ?? 0) || 0);

/** 社会保険料(口座振替で毎月末に納付するもの)の控除名。雇用保険料は労働保険の年度更新で納付するため含めない */
const SOCIAL_DEDUCTIONS = ["健康保険料", "介護保険料", "厚生年金保険料", "子ども・子育て支援金"];

function deductionSum(rows: Record<string, unknown>[], pick: (name: string) => boolean): number {
  let s = 0;
  for (const r of rows) {
    const ds = Array.isArray(r.deductions) ? (r.deductions as { name?: unknown; amount?: unknown }[]) : [];
    for (const d of ds) if (pick(String(d.name ?? ""))) s += num(d.amount);
  }
  return s;
}
const isSocial = (name: string) => SOCIAL_DEDUCTIONS.includes(name);
const prevYm = (ym: string) => {
  const t = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 2;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

export async function getRfPayrollMonth(companyId: number, ym: string, deps: ForecastClientDeps = {}): Promise<RfPayrollMonth | null> {
  const rows = await hrStatements(companyId, "salaries", ym, deps);
  if (!rows) return null;
  return {
    count: rows.length,
    fixed: rows.filter((r) => r.fixed === true).length,
    transfer: rows.reduce((s, r) => s + num(r.total_transfer_amount), 0),
    expense: rows.reduce((s, r) => s + num(r.total_expense_amount), 0),
    calculatedAt: rows.map((r) => String(r.calculated_at ?? "").slice(0, 10)).sort().at(-1) ?? "",
    workedZero: rows.filter((r) => Number(r.total_worked_days_count ?? 0) === 0).length,
    payDate: mostCommon(rows.map((r) => String(r.pay_date ?? ""))),
    bonusBase: rows.reduce((s, r) => s + num(r.basic_pay_amount) + num(r.board_member_remuneration_amount), 0),
    employeeBase: rows.filter((r) => r.is_board_member !== true).reduce((s, r) => s + num(r.basic_pay_amount), 0),
    boardRemuneration: rows.filter((r) => r.is_board_member === true).reduce((s, r) => s + num(r.board_member_remuneration_amount), 0),
    socialEmployee: deductionSum(rows, isSocial),
    employerShare: rows.reduce((s, r) => s + num(r.total_deduction_employer_share), 0),
    incomeTax: deductionSum(rows, (n) => n === "所得税"),
    yearEndAdjustment: deductionSum(rows, (n) => n.startsWith("年末調整")),
    residentTax: deductionSum(rows, (n) => n === "住民税"),
    socialEmployeeByName: Object.fromEntries(SOCIAL_DEDUCTIONS.map((n) => [n, deductionSum(rows, (x) => x === n)])),
    employerShareByName: employerShareByName(rows),
  };
}

/** 会社負担の名前ごとの合計(明細の deductions_employer_share。無ければ空) */
function employerShareByName(rows: Record<string, unknown>[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const ds = Array.isArray(r.deductions_employer_share) ? (r.deductions_employer_share as { name?: unknown; amount?: unknown }[]) : [];
    for (const d of ds) {
      const n = String(d.name ?? "");
      if (n) out[n] = (out[n] ?? 0) + num(d.amount);
    }
  }
  return out;
}

export async function getRfBonusMonth(companyId: number, ym: string, deps: ForecastClientDeps = {}): Promise<RfBonusMonth | null> {
  const rows = await hrStatements(companyId, "bonuses", ym, deps);
  if (!rows) return null;
  // 役員かどうかは賞与明細に無いため、同じ月(無ければ前月)の給与明細の役員区分で判定する。社員ごとのIDは返さない
  const salaryRows = (await hrStatements(companyId, "salaries", ym, deps)) ?? (await hrStatements(companyId, "salaries", prevYm(ym), deps));
  const boardIds = salaryRows ? new Set(salaryRows.filter((r) => r.is_board_member === true).map((r) => String(r.employee_id))) : null;
  const boardRows = boardIds ? rows.filter((r) => boardIds.has(String(r.employee_id))) : null;
  return {
    ...(boardRows && boardIds
      ? {
          boardGross: boardRows.reduce((s, r) => s + num(r.gross_payment_amount), 0),
          boardPaidCount: boardRows.filter((r) => num(r.gross_payment_amount) > 0).length,
          boardCount: boardIds.size,
        }
      : {}),
    count: rows.length,
    fixed: rows.filter((r) => r.fixed === true).length,
    gross: rows.reduce((s, r) => s + num(r.gross_payment_amount), 0),
    deductions: rows.reduce((s, r) => s + num(r.total_deduction_amount), 0),
    net: rows.reduce((s, r) => s + num(r.net_payment_amount), 0),
    payDate: mostCommon(rows.map((r) => String(r.pay_date ?? ""))),
    incomeTax: deductionSum(rows, (n) => n === "所得税"),
    socialEmployee: deductionSum(rows, isSocial),
    employmentInsurance: deductionSum(rows, (n) => n === "雇用保険料"),
  };
}

/**
 * 会計年度の税引前当期純損益(損益計算書の集計行、期首〜期末)。法人税の中間申告の要否の目安に使う(2026-12-10)。
 * 取得できなければ null(0円にしない)
 */
/**
 * その月に仕掛品の月末評価(製造原価報告書の[製]期末仕掛品の貸方)が計上されているか(2026-12-11 Phase 6)。
 * 経理の月末調整が済んだ月の目安(wipTransfer.ts と同じ判定)。取得できなければ null
 */
export async function getRfWipValued(companyId: number, fiscalYear: number, month: number, deps: ForecastClientDeps = {}): Promise<boolean | null> {
  const data = await freeeRead<{ trial_cr: { balances: { account_item_name?: string; credit_amount?: number }[] } }>(
    "trial_cr",
    ACCOUNTING_BASE_URL,
    "/api/1/reports/trial_cr",
    { company_id: companyId, fiscal_year: fiscalYear, start_month: month, end_month: month },
    deps
  );
  const row = data.trial_cr.balances.find((b) => b.account_item_name === "[製]期末仕掛品");
  return (row?.credit_amount ?? 0) !== 0;
}

/** 税引前当期純損益(期首〜endMonth。endMonth を省くと期末まで)。2026-12-11 に endMonth を追加 */
export async function getRfPreTaxIncome(companyId: number, fiscalYear: number, deps: ForecastClientDeps = {}, endMonth?: number): Promise<number | null> {
  const data = await freeeRead<{
    trial_pl: { balances: { account_category_name?: string; account_item_name?: string; total_line?: boolean; closing_balance?: number }[] };
  }>("trial_pl", ACCOUNTING_BASE_URL, "/api/1/reports/trial_pl", { company_id: companyId, fiscal_year: fiscalYear, ...(endMonth ? { end_month: endMonth } : {}) }, deps);
  const row = data.trial_pl.balances.find((b) => b.total_line && !b.account_item_name && b.account_category_name === "税引前当期純損益金額");
  return typeof row?.closing_balance === "number" ? row.closing_balance : null;
}
