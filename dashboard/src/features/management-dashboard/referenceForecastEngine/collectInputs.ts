import { getFreeeCompanyId } from "@/repositories/freeeAuthRepository";
import { getSalesforceJwtConfig } from "@/config/salesforce";
import { SalesforceClient, type SalesforceQueryClient } from "@/services/salesforce/salesforceClient";
import {
  getRfBonusMonth,
  getRfPreTaxIncome,
  getRfWipValued,
  getRfPayrollMonth,
  getRfTrialBs,
  listRfAccountItems,
  listRfDeals,
  listRfManualJournals,
  listRfPartners,
  listRfTransfers,
  listRfWalletables,
  listRfWalletTxns,
} from "@/services/freee/freeeReferenceForecastClient";
import type { ForecastClientDeps } from "@/services/freee/freeeForecastClient";
import { actualMonthsThrough, addDays, addMonths, fiscalYearOf, lastDayOfMonth, ym } from "./calendar";
import { bonusActual } from "./buildRecord";
import { bonusPlan } from "./reserve";
import type { RfInputs, RfSfCost, RfSfProcess } from "./types";

/**
 * DEVの再計算の入力を freee・Salesforce から集める(2026-11-18)。読み取りのみ。
 * 基準日 = 銀行明細の最終日(連携口座の明細がある最後の日、今日まで)。
 */

function jstNow(now: Date): { iso: string; date: string } {
  const j = new Date(now.getTime() + 9 * 3600 * 1000);
  const iso = `${j.toISOString().slice(0, 19)}+09:00`;
  return { iso, date: iso.slice(0, 10) };
}

export interface CollectDeps {
  now?: () => Date;
  freee?: ForecastClientDeps;
  getCompanyId?: () => Promise<number | null>;
  salesforce?: SalesforceQueryClient;
}

export class ReferenceForecastInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReferenceForecastInputError";
  }
}

/**
 * 予測の基準日(2026-12-10、ユーザー指示): 未処理の銀行明細が無いことを確認できる最後の日(最も古い未処理の明細の前日)。
 * 未処理が無ければ銀行明細の最終同期日。起点残高(登録済みの試算表)に入らない入出金を「基準日以前だから済んだ」として
 * 予測からも落とさないため。未処理の明細を起点に自動で足すことはしない。基準日が最終同期日の前月より前になるときは
 * 決められないとして止める(新しい記録は保存せず、前の記録を使う)
 */
export function determineForecastBase(
  walletTxns: { walletableType: string; date: string; status: number; entrySide?: string; amount?: number; description?: string }[],
  today: string
) {
  const bankDates = walletTxns.filter((t) => t.walletableType === "bank_account" && t.date <= today).map((t) => t.date);
  if (bankDates.length === 0) throw new ReferenceForecastInputError("銀行明細がありません");
  const statementsThrough = bankDates.sort().at(-1) as string;
  const unprocessed = walletTxns.filter((t) => t.walletableType === "bank_account" && t.status === 1 && t.date <= statementsThrough);
  const firstUnprocessed = unprocessed.map((t) => t.date).sort()[0] ?? null;
  const base = firstUnprocessed ? addDays(firstUnprocessed, -1) : statementsThrough;
  if (base < `${addMonths(ym(statementsThrough), -1)}-01`) {
    throw new ReferenceForecastInputError(
      `未処理の銀行明細が${firstUnprocessed}から残っている（${unprocessed.length}件）ため、予測の基準日を決められません。新しい記録は保存せず、前の記録を使います。freeeで明細を処理してから再計算してください`
    );
  }
  // 未処理のうち、積金・定期の満期・解約とみられる入金(2026-12-11)。freeeで定期からの振替として登録されるまで、
  // 当座・普通の起点にも予測にも入らず、定期預金の起点からも減っていない。予測は補正せず注記し、登録後の再計算で解消する
  const timeDepositInflows = unprocessed
    .filter((t) => t.entrySide === "income" && /ﾂﾐｷﾝ|ﾃｲｷ|定期|積金|積立/.test(t.description ?? ""))
    .map((t) => ({ date: t.date, amount: t.amount ?? 0, description: t.description ?? "" }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { base, statementsThrough, firstUnprocessed, unprocessedCount: unprocessed.length, timeDepositInflows };
}

export async function collectReferenceForecastInputs(deps: CollectDeps = {}): Promise<RfInputs> {
  const { iso: computedAt, date: today } = jstNow((deps.now ?? (() => new Date()))());
  const companyId = await (deps.getCompanyId ?? getFreeeCompanyId)();
  if (companyId === null) throw new ReferenceForecastInputError("freeeに接続されていません");
  const f = deps.freee ?? {};
  const todayMonth = ym(today);

  const accountItems = await listRfAccountItems(companyId, f);
  const names = new Map(accountItems.map((a) => [a.id, a.name]));
  const idOf = (name: string) => accountItems.find((a) => a.name === name)?.id;
  const walletables = await listRfWalletables(companyId, f);
  const txnFrom = `${addMonths(todayMonth, -13)}-01`;
  const txnTo = lastDayOfMonth(addMonths(todayMonth, 1));
  const walletTxns = await listRfWalletTxns(companyId, txnFrom, txnTo, f);
  const { base, statementsThrough, firstUnprocessed, unprocessedCount, timeDepositInflows } = determineForecastBase(walletTxns, today);
  const M = ym(base);
  const N = addMonths(M, 1);
  const H = [addMonths(M, -3), addMonths(M, -2), addMonths(M, -1)];
  const fy = fiscalYearOf(M);
  const bankUpdates = walletables.filter((w) => w.type === "bank_account" && w.updateDate).map((w) => w.updateDate as string).sort();

  const transfers = await listRfTransfers(companyId, txnFrom, txnTo, f);
  const partners = await listRfPartners(companyId, f);
  const incomeDeals = await listRfDeals(companyId, { type: "income", startIssueDate: `${addMonths(M, -10)}-01` }, names, f);
  const expenseDeals = await listRfDeals(companyId, { type: "expense", startIssueDate: `${addMonths(M, -13)}-01` }, names, f);

  const plan = bonusPlan(M);
  // 賞与の前年同季・前回の支給月の給与明細(基本給・人数。賞与の見込額と答え合わせの差の分解に使う。2026-12-11 Phase 6)
  // 答え合わせのバックテスト用: 直近の支給月の前年同季・前月の給与明細(2026-12-11 Phase 6)
  const paidBonusMonths = [plan.lastMonth, ...(plan.nextMonth <= M ? [plan.nextMonth] : [])];
  const payrollMonths = [
    ...new Set([...H, M, N, addMonths(N, -12), plan.prevSameMonth, plan.lastMonth, ...paidBonusMonths.flatMap((m) => [m, addMonths(m, -1), addMonths(m, -12)])]),
  ];
  const payroll: RfInputs["payroll"] = {};
  for (const m of payrollMonths) payroll[m] = await getRfPayrollMonth(companyId, m, f);
  const bonus: RfInputs["bonus"] = {};
  // 賞与(7月・12月): 前月〜11か月後の支給月(支払予定)と、直近2回(控除率・会社負担・振込日の元)。2026-12-10
  const bonusMonths = new Set([M, N, plan.nextMonth]);
  for (let i = -17; i <= 11; i++) {
    const m = addMonths(M, i);
    if (m.endsWith("-07") || m.endsWith("-12")) bonusMonths.add(m);
  }
  for (const m of [...bonusMonths].sort()) bonus[m] = await getRfBonusMonth(companyId, m, f);
  const bonusHistory: RfInputs["bonusHistory"] = {};
  for (const m of [...new Set([plan.prevSameMonth, plan.lastMonth, addMonths(M, -12), addMonths(N, -12)])]) {
    const from = `${m}-01`;
    const to = `${m}-20`;
    const journals = await listRfManualJournals(companyId, { startIssueDate: from, endIssueDate: to }, names, f);
    bonusHistory[m] = bonusActual(journals, expenseDeals, from, to);
  }

  // 基準日の現金・預金の残高(試算表、期首〜基準日)
  const bs = await getRfTrialBs(companyId, { startDate: `${fy}-09-01`, endDate: base }, false, f);
  const baseBalances = { checking: 0, timeDeposit: 0, cash: 0 };
  for (const b of bs) {
    if (b.categoryName !== "現金・預金") continue;
    if (b.accountName.startsWith("定期")) baseBalances.timeDeposit += b.closing;
    else if (b.accountName.includes("現金")) baseBalances.cash += b.closing;
    else baseBalances.checking += b.closing;
  }

  // 準備額・支払見込額
  const trialBsByMonth: RfInputs["reserve"]["trialBsByMonth"] = {};
  for (const m of [...actualMonthsThrough(addMonths(M, -1)), M]) {
    trialBsByMonth[m] = await getRfTrialBs(companyId, { fiscalYear: fiscalYearOf(m), endMonth: Number(m.slice(5, 7)) }, true, f);
  }
  const since = `${fy - 1}-09-01`;
  const prevEnd = `${fy}-08-31`;
  const provisionalId = idOf("仮払税金");
  const payableId = idOf("未払消費税等");
  const receivedId = idOf("仮受消費税");
  const provisionalTaxDeals = provisionalId ? await listRfDeals(companyId, { type: "expense", startIssueDate: since, accountItemId: provisionalId }, names, f) : [];
  const consumptionTaxPayableDeals = payableId ? await listRfDeals(companyId, { type: "expense", startIssueDate: since, accountItemId: payableId }, names, f) : [];
  const consumptionTaxPayableJournals = payableId ? await listRfManualJournals(companyId, { startIssueDate: since, accountItemId: payableId }, names, f) : [];
  const closingJournals = receivedId ? await listRfManualJournals(companyId, { startIssueDate: prevEnd, endIssueDate: prevEnd, accountItemId: receivedId }, names, f) : [];
  // 法人税等の準備額(2026-12-11 Phase 6): 当期の締まった月までの税引前損益と、過去9期の税引前損益(繰越欠損金の目安)
  // 答え合わせのバックテスト用: 前々期の納税の取引(予測・準備額の計算には使わない)
  const olderSince = `${fy - 2}-09-01`;
  const olderTo = addDays(since, -1);
  const backtestTax = {
    since: olderSince,
    provisionalTaxDeals: provisionalId ? (await listRfDeals(companyId, { type: "expense", startIssueDate: olderSince, endIssueDate: olderTo, accountItemId: provisionalId }, names, f)) : [],
    consumptionTaxPayableDeals: payableId ? (await listRfDeals(companyId, { type: "expense", startIssueDate: olderSince, endIssueDate: olderTo, accountItemId: payableId }, names, f)) : [],
    consumptionTaxPayableJournals: payableId ? await listRfManualJournals(companyId, { startIssueDate: olderSince, endIssueDate: olderTo, accountItemId: payableId }, names, f) : [],
  };
  const preTaxIncomeByMonth: Record<string, number | null> = {};
  const wipValuedByMonth: Record<string, boolean | null> = {};
  for (const m of actualMonthsThrough(addMonths(M, -1))) {
    preTaxIncomeByMonth[m] = await getRfPreTaxIncome(companyId, fiscalYearOf(m), f, Number(m.slice(5, 7))).catch(() => null);
    wipValuedByMonth[m] = await getRfWipValued(companyId, fiscalYearOf(m), Number(m.slice(5, 7)), f).catch(() => null);
  }
  const priorPreTaxIncomes: Record<string, number | null> = {};
  for (let y = fy - 9; y <= fy - 1; y++) priorPreTaxIncomes[String(y)] = await getRfPreTaxIncome(companyId, y, f).catch(() => null);

  // 法人税等(2026-12-10): 前期の税引前損益(中間申告の要否の目安)と未払法人税等の支払(前期の確定納付)
  const corporatePayableId = idOf("未払法人税等");
  const corporateTax: RfInputs["corporateTax"] = {
    priorPreTaxIncome: await getRfPreTaxIncome(companyId, fy - 1, f).catch(() => null),
    payableDeals: corporatePayableId ? await listRfDeals(companyId, { type: "expense", startIssueDate: since, accountItemId: corporatePayableId }, names, f) : [],
  };

  // Salesforce
  const sf = deps.salesforce ?? new SalesforceClient(getSalesforceJwtConfig());
  const sinceBilled = `${addMonths(M, -1)}-01`;
  const processes = await sf.query<{
    Id: string;
    phase__c: string | null;
    juchukakudo__c: string | null;
    seikyuubi__c: string | null;
    nyuukin_yoteibi__c: string | null;
    uriage_tax__c: number | null;
    seikyuusakimei__r: { Name: string | null } | null;
  }>(
    `SELECT Id, phase__c, juchukakudo__c, seikyuubi__c, nyuukin_yoteibi__c, uriage_tax__c, seikyuusakimei__r.Name FROM Process__c WHERE seikyuubi__c >= ${sinceBilled}`
  );
  // 原価(Cost__c)は慎重ケースの未登録外注にだけ使う。読めない(権限不足・取得失敗)ときは止めずに null(未取得。0円ではない)にし、慎重ケースに含められていない支出として示す
  // 仕入月(前月)と、前後の月のfreee取引が同一の支払か確かめるためにその前後の月も読む。
  // 支払予定日・支払先の支払条件は、読めなければ(項目の参照権限が無いなど)基本の項目だけで読み直し、支払日はfreeeの実績から推定する
  type CostRow = {
    shiirebi__c: string | null;
    zeikomikingaku__c: number | null;
    shiharaiyoteibi__c?: string | null;
    shiharaisakimei__r: {
      Name: string | null;
      shimebi__c?: string | null;
      shiharaipatammei__c?: string | null;
      kyuujitsunotoriatsukai_shiharai__c?: string | null;
    } | null;
  };
  const costWhere = `WHERE shiirebi__c >= ${addMonths(M, -2)}-01 AND shiirebi__c <= ${lastDayOfMonth(M)}`;
  let costs: CostRow[] | null = null;
  let sfCostTermsReadable = false;
  try {
    costs = await sf.query<CostRow>(
      `SELECT shiirebi__c, zeikomikingaku__c, shiharaiyoteibi__c, shiharaisakimei__r.Name, shiharaisakimei__r.shimebi__c, shiharaisakimei__r.shiharaipatammei__c, shiharaisakimei__r.kyuujitsunotoriatsukai_shiharai__c FROM Cost__c ${costWhere}`
    );
    sfCostTermsReadable = true;
  } catch {
    try {
      costs = await sf.query<CostRow>(`SELECT shiirebi__c, zeikomikingaku__c, shiharaisakimei__r.Name FROM Cost__c ${costWhere}`);
    } catch {
      costs = null;
    }
  }
  const sfProcesses: RfSfProcess[] = processes.map((r) => ({
    id: r.Id,
    phase: r.phase__c ?? "",
    probability: r.juchukakudo__c ?? "",
    billedDate: r.seikyuubi__c,
    plannedReceiptDate: r.nyuukin_yoteibi__c,
    amountTaxIncluded: r.uriage_tax__c ?? 0,
    billToName: r.seikyuusakimei__r?.Name ?? "",
  }));
  const sfCosts: RfSfCost[] | null =
    costs === null
      ? null
      : costs.map((r) => {
          const a = r.shiharaisakimei__r;
          const hasTerms = !!(a?.shimebi__c || a?.shiharaipatammei__c || a?.kyuujitsunotoriatsukai_shiharai__c);
          return {
            purchaseDate: r.shiirebi__c,
            amountTaxIncluded: r.zeikomikingaku__c ?? 0,
            vendorName: a?.Name ?? "",
            paymentDueDate: r.shiharaiyoteibi__c ?? null,
            vendorTerms: hasTerms
              ? { closing: a?.shimebi__c ?? null, pattern: a?.shiharaipatammei__c ?? null, holiday: a?.kyuujitsunotoriatsukai_shiharai__c ?? null }
              : null,
          };
        });

  return {
    computedAt,
    bankSyncedThrough: base,
    bankStatementsThrough: statementsThrough,
    unprocessedBank: firstUnprocessed ? { firstDate: firstUnprocessed, count: unprocessedCount, timeDepositInflows } : null,
    walletableUpdateRange: { min: bankUpdates[0] ?? null, max: bankUpdates.at(-1) ?? null },
    baseBalances,
    partners,
    walletables,
    walletTxns,
    transfers,
    incomeDeals,
    expenseDeals,
    payroll,
    bonus,
    bonusHistory,
    sfProcesses,
    sfCosts,
    sfCostTermsReadable,
    reserve: { trialBsByMonth, provisionalTaxDeals, consumptionTaxPayableDeals, consumptionTaxPayableJournals, closingJournals, preTaxIncomeByMonth, wipValuedByMonth, priorPreTaxIncomes, taxSince: since, backtestTax },
    corporateTax,
  };
}
