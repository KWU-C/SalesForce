import {
  addDays,
  addMonths,
  businessDaysBefore,
  businessDaysBetween,
  dayInMonth,
  daysBetween,
  lastBusinessDayOfMonth,
  lastDayOfMonth,
  monthEndNext,
  isBankHoliday,
  nextBusinessDay,
  previousBusinessDay,
  ym,
} from "./calendar";
import { normalizeName, partnerRel, type SfReceiptEvent } from "./salesMatching";
import type { RfDeal, RfInputs, RfPayrollMonth, RfWalletTxn } from "./types";
import { computePaymentSchedule, type PaymentScheduleResult } from "./paymentSchedule";
import { computeUnregisteredGaichu, type UnregisteredGaichuItem } from "./unregisteredGaichu";
import { CONFIDENCE_ORDER, DedupeLedger, defaultConfidence, type Confidence } from "./provenance";

/**
 * 資金の参考予測(当月の基準日の翌日〜翌月末、日別)。scripts/reference-forecast/engine.py(2026-11-18版)の移植で、
 * 手で置いていた仮定の金額をデータから毎回算出する(ユーザー確定、2026-11-18):
 * - 起点: 銀行明細の最終日を基準日とし、その日の試算表の現金・預金の残高
 * - 定例の出金: 直近3か月の銀行明細で、同じ摘要(摘要が番号だけのものは金額)が3か月中2か月以上ある出金の平均(慎重は最大)
 * - 月末一括振込: 直近3か月の月末(最終3営業日)の最大の振込。外注の支払と一般経費に分け、同じ分類の登録済み支払だけを差し引く
 * - 給与: 給与明細の振込額(経費精算を含む)＋振込と明細の差。振込日は過去の「支給日の何営業日前か」から推定
 * - 賞与・納税: paymentSchedule.ts の支払予定(賞与の振込・源泉所得税・社会保険料、消費税・法人税等・労働保険)を期間内なら置く(2026-12-10)
 * - 仮定: 請求日＝入金予定日のSalesforce追加分は翌月末、電子債権の取引先は約2か月後に現金化、慎重は遅延実績のある取引先の入金が遅れる
 * 出来事一覧1つから日別残高・根拠別・分類別を作り、内訳の合計＝残高の増減を検算する。
 */

export type CaseId = "standard" | "cautious" | "yearEndSlip" | "cautiousYearEndSlip";
type Assume = "標準" | "慎重";
type YearEnd = "to_12_30" | "receipts_to_next_year";
type Acct = "当座普通" | "定期";
type PayClass = "借入返済" | "税・社会保険" | "外注" | "一般経費" | "人件費";

const CASES: Record<CaseId, { label: string; assume: Assume; yearEnd: YearEnd }> = {
  standard: { label: "標準", assume: "標準", yearEnd: "to_12_30" },
  cautious: { label: "慎重", assume: "慎重", yearEnd: "to_12_30" },
  yearEndSlip: { label: "年末入金が翌年へずれる", assume: "標準", yearEnd: "receipts_to_next_year" },
  cautiousYearEndSlip: { label: "慎重＋年末入金が翌年へずれる", assume: "慎重", yearEnd: "receipts_to_next_year" },
};

interface Ev {
  date: string;
  amount: number;
  cat: string;
  group: string;
  basis: string;
  acct: Acct;
  pclass: PayClass | null;
  /** 確度(採用順位。2026-12-11) */
  confidence: Confidence;
}

/** 出来事の採用根拠(重複の判定用。記録には件数・金額・理由だけを残す) */
interface EvMeta {
  confidence?: Confidence;
  /** 取引ID・案件IDなど(同じIDは同じ取引) */
  ids?: string[];
  type?: string;
  period?: string | null;
  partner?: string | null;
  unique?: boolean;
}

const TAX_SOCIAL = ["法定福利費", "預り金", "租税公課", "未払法人税", "未払消費税", "未払費用"];

export function payClass(d: RfDeal): PayClass {
  const names = d.details.map((x) => x.accountName);
  if (names.some((n) => n.includes("借入"))) return "借入返済";
  // 給与・賞与の取引(2026-12-10)。一般経費に入れると、10日前後・月末の振込の推計から差し引かれてしまう
  if (names.some((n) => /賞与|給料|役員報酬|賃金/.test(n) && !/引当/.test(n))) return "人件費";
  if (names.length > 0 && names.every((n) => TAX_SOCIAL.some((k) => n.includes(k)))) return "税・社会保険";
  if (names.some((n) => n.includes("外注"))) return "外注";
  return "一般経費";
}

const mean = (xs: number[]) => (xs.length === 0 ? 0 : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length));
const max = (xs: number[]) => (xs.length === 0 ? 0 : Math.max(...xs));
const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};
const man = (v: number) => `${Math.round(v / 10000).toLocaleString("ja-JP")}万円`;
const mdLabel = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const monthLabel = (m: string) => `${Number(m.slice(5, 7))}月`;

const isVendorTxn = (t: RfWalletTxn) => t.description.trim() === "ﾌﾘｺﾐ" || t.description.startsWith("W21");
export interface CashComparison {
  /** 除いた口座(名前・基準日の残高)。判定できなければ空 */
  excludedAccounts: { name: string; balanceAtBase: number }[];
  total: number;
  rule: string;
}

const isTimeDepositDesc = (t: RfWalletTxn) => /ﾂﾐｷﾝ|ﾃｲｷ|定期/.test(t.description);

export interface AfterWindowItem {
  date: string;
  amount: number;
  cat: string;
  basis: string;
  confidence: Confidence;
  /** 期日(名目の日)が予測期間の中で、休業日の補正で外へ出たもの */
  shiftedFrom?: string;
}
export interface AfterWindow {
  /** 予測期間の最終日の翌日〜この日(予測期間の最終日の後の最初の営業日) */
  from: string;
  through: string;
  items: AfterWindowItem[];
  total: number;
  /** 予測期間の最終日の残高(当座・普通)−上の支払 */
  balanceAfter: number;
}

export interface CashEngineOutput {
  baseDate: string;
  months: [string, string];
  startBalances: { checking: number; timeDeposit: number; cash: number };
  cases: {
    id: CaseId;
    label: string;
    /** このケースに含めるべきだが、データを取得できず含められていない支出(無ければ省略) */
    missingOutflows?: string[];
    /** 予測期間の後〜翌営業日の支払(補足。月末が休業日で翌月へずれる支払など。残高には入れない。2026-12-11 Phase 6) */
    afterWindow?: AfterWindow;
    months: {
      month: string;
      start: number;
      end: number;
      minEndOfDay: { date: string | null; amount: number };
      minIntraday: number;
      byBasis: Record<string, number>;
      byCategory: Record<string, number>;
      /** 確度別の増減(2026-12-11)。合計は月の増減と一致する */
      byConfidence: Record<string, number>;
    }[];
  }[];
  dec31Receipts: { sfAdded: number; sfAddedStandardKinds: number; freeeUnsettled: number };
  checks: Record<string, unknown>;
  notes: { basis: string[]; estimates: string[]; limits: string[] };
  /** 人件費・納税の支払予定(2026-12-10) */
  paymentSchedule: PaymentScheduleResult;
  /** 源泉所得税(給与分)の毎月の一定額(過去の納付と明細の所得税の差の中央値)。源泉所得税の行が見つからなければ null。準備額の還付の相殺に使う */
  withholdingOther: number | null;
  /** 日別の出来事(標準ケース)。記録には入れず、確認用 */
  dailyStandard: { date: string; amount: number; cat: string; group: string; basis: string; acct: Acct }[];
  /** 経理資料との比較用(2026-12-11 Phase 5)。納税用とみられる口座の基準日の残高。比較用残高＝予測残高−合計 */
  comparison: CashComparison;
  /** 日別の出来事(全ケース)。記録には入れず、改修前後の比較・確認用(2026-12-11) */
  dailyByCase: { id: CaseId; events: { date: string; amount: number; cat: string; group: string; basis: string; acct: Acct; confidence: Confidence }[] }[];
}

/**
 * opts.legacyMethod: 2026-12-10 より前の計算方法(賞与は前年同月の振込額、人件費・納税の支払予定を置かない、定例の出金は外注の支払とも
 * 金額で重ねない判定をする)。同じ入力で新旧の差(計算方法の修正による差)を記録に残すためだけに使う
 */
export function computeCash(inp: RfInputs, sfEvents: SfReceiptEvent[], opts: { legacyMethod?: boolean } = {}): CashEngineOutput {
  const legacy = opts.legacyMethod === true;
  const BASE = inp.bankSyncedThrough;
  const M = ym(BASE);
  const N = addMonths(M, 1);
  const H = [addMonths(M, -3), addMonths(M, -2), addMonths(M, -1)];
  const WIN: Record<string, [string, string]> = { [M]: [addDays(BASE, 1), lastDayOfMonth(M)], [N]: [`${N}-01`, lastDayOfMonth(N)] };
  const BANK = inp.walletTxns.filter((t) => t.walletableType === "bank_account" && t.date <= BASE);
  const BANK_OUT = BANK.filter((t) => t.entrySide === "expense");
  const walletName = new Map(inp.walletables.map((w) => [w.id, w.name]));
  const isTimeDepositWallet = (id: number) => (walletName.get(id) ?? "").startsWith("定期");
  const walletType = new Map(inp.walletables.map((w) => [w.id, w.type]));
  /** 銀行明細の最終同期日(基準日より後の明細も見えている範囲) */
  const SYNC = inp.bankStatementsThrough && inp.bankStatementsThrough > BASE ? inp.bankStatementsThrough : BASE;
  const BANK_OUT_AFTER = inp.walletTxns.filter((t) => t.walletableType === "bank_account" && t.entrySide === "expense" && t.date > BASE && t.date <= SYNC);
  const PAY = inp.payroll;

  const asof = (d: RfDeal) => d.dueAmount + d.payments.filter((p) => p.date > BASE).reduce((s, p) => s + p.amount, 0);

  // ---------- 自社振替 ----------
  const ownTransfer = (t: RfWalletTxn): "confirmed" | "pending" | null => {
    const pair = BANK.filter(
      (u) => u.id !== t.id && u.date === t.date && u.amount === t.amount && u.entrySide !== t.entrySide && u.walletableId !== t.walletableId
    );
    if (pair.length === 0) return null;
    for (const u of pair) {
      const [src, dst] = t.entrySide === "expense" ? [t, u] : [u, t];
      if (
        inp.transfers.some(
          (x) => x.date === t.date && x.amount === t.amount && x.fromWalletableId === src.walletableId && x.toWalletableId === dst.walletableId
        )
      )
        return "confirmed";
    }
    return "pending";
  };
  /** 振替記録(振替元が一致)のある出金。相手口座の明細が無くても振替として扱う */
  const hasTransferRecord = (t: RfWalletTxn) =>
    inp.transfers.some((x) => x.date === t.date && x.amount === t.amount && x.fromWalletableId === t.walletableId);
  /** 自社の銀行口座(定期預金を含む)への振替記録のある出金。カード等(銀行口座以外)への振替は含めない(2026-12-10) */
  const hasBankTransferRecord = (t: RfWalletTxn) =>
    inp.transfers.some(
      (x) => x.date === t.date && x.amount === t.amount && x.fromWalletableId === t.walletableId && (walletType.get(x.toWalletableId) ?? "bank_account") === "bank_account"
    );

  // ---------- 過去の給与振込・月末一括振込 ----------
  /** 自社の口座間の振替(振替記録がある、または相手口座に同日同額の入金がある)。取引先への振込として数えない */
  const isOwnMove = (t: RfWalletTxn) => hasTransferRecord(t) || ownTransfer(t) !== null;
  const payrollTxn = (month: string, statement: RfPayrollMonth | null | undefined, tolerance = 0.05): RfWalletTxn | null => {
    if (!statement) return null;
    const cand = BANK_OUT.filter(
      (t) =>
        ym(t.date) === month &&
        Number(t.date.slice(8, 10)) >= 10 &&
        Number(t.date.slice(8, 10)) <= 28 &&
        t.description.trim() === "ﾌﾘｺﾐ" &&
        !isOwnMove(t) &&
        Math.abs(t.amount - statement.transfer) <= statement.transfer * tolerance
    );
    return cand.sort((a, b) => Math.abs(a.amount - statement.transfer) - Math.abs(b.amount - statement.transfer))[0] ?? null;
  };
  const payrollTxnIds = new Set<number>();
  const payrollHist = H.map((h) => {
    const t = payrollTxn(h, PAY[h]);
    if (t) payrollTxnIds.add(t.id);
    return { month: h, txn: t, statement: PAY[h] ?? null };
  });

  const bulkTxn = (month: string): RfWalletTxn | null => {
    const from = businessDaysBefore(lastBusinessDayOfMonth(month), 2);
    const cand = BANK_OUT.filter(
      (t) => t.date >= from && t.date <= lastDayOfMonth(month) && t.description.trim() === "ﾌﾘｺﾐ" && !payrollTxnIds.has(t.id) && !isOwnMove(t)
    );
    return cand.sort((a, b) => b.amount - a.amount)[0] ?? null;
  };
  const paidBy = (date: string, walletableId: number, cls: PayClass | null) =>
    inp.expenseDeals
      .filter((d) => cls === null || payClass(d) === cls)
      .flatMap((d) => d.payments)
      .filter((p) => p.date === date && p.walletableId === walletableId)
      .reduce((s, p) => s + p.amount, 0);
  const bulkTxnIds = new Set<number>();
  const bulkParts = H.map((h) => {
    const t = bulkTxn(h);
    if (!t) return null;
    bulkTxnIds.add(t.id);
    const gaichu = Math.min(t.amount, paidBy(t.date, t.walletableId, "外注"));
    return { date: t.date, bulk: t.amount, gaichu, general: t.amount - gaichu };
  }).filter((x): x is NonNullable<typeof x> => x !== null);
  const prevYearN = addMonths(N, -12);
  const prevYearBulkTxn = bulkTxn(prevYearN);
  const monthEndGaichu = H.map((h) => {
    const last = lastDayOfMonth(h);
    const lo = addDays(last, -2);
    const amount = inp.expenseDeals
      .filter((d) => payClass(d) === "外注" && (d.dueDate ?? "") >= lo && (d.dueDate ?? "") <= last)
      .flatMap((d) => d.payments)
      .reduce((s, p) => s + p.amount, 0);
    return { month: h, amount };
  });

  // ---------- 給与の振込日・明細との差 ----------
  const offsets: number[] = [];
  const gaps = payrollHist
    .filter((p) => p.txn && p.statement)
    .map((p) => {
      const txn = p.txn as RfWalletTxn;
      const st = p.statement as RfPayrollMonth;
      offsets.push(businessDaysBetween(txn.date, previousBusinessDay(st.payDate || dayInMonth(p.month, 25))));
      return { month: p.month, bankDate: txn.date, bank: txn.amount, statement: st.transfer, gap: txn.amount - st.transfer };
    });
  const payOffset = offsets.length > 0 ? median(offsets) : 3;
  const prevYearGap = (() => {
    const st = PAY[prevYearN];
    // 前年同月(12月は年末調整などで明細との差が大きい)は、明細の±25%の振込を探す
    const t = payrollTxn(prevYearN, st, 0.25);
    return st && t ? { month: prevYearN, bank: t.amount, statement: st.transfer, gap: t.amount - st.transfer } : null;
  })();
  const recentExpense = mean(H.map((h) => PAY[h]?.expense ?? 0).filter((v) => v > 0));

  // ---------- 人件費・納税の支払予定 ----------
  const schedule = computePaymentSchedule(inp, { base: BASE, windowEnd: WIN[N][1], payrollOffset: payOffset, bankOut: BANK_OUT });

  // ---------- 前月末期日の繰越(休日で翌月初に払ったもの) ----------
  const carryoverDay = (date: string, walletableId: number, month: string) => {
    const dayTotal = BANK_OUT.filter((t) => isVendorTxn(t) && !isOwnMove(t) && t.date === date && t.walletableId === walletableId).reduce((s, t) => s + t.amount, 0);
    const prev = addMonths(month, -1);
    const prevMe = inp.expenseDeals
      .filter((d) => (d.dueDate ?? "") >= addDays(lastDayOfMonth(prev), -3) && (d.dueDate ?? "") <= lastDayOfMonth(prev))
      .flatMap((d) => d.payments)
      .filter((p) => p.date === date && p.walletableId === walletableId)
      .reduce((s, p) => s + p.amount, 0);
    return dayTotal > 0 && prevMe >= dayTotal * 0.9;
  };
  const midMonths = Number(BASE.slice(8, 10)) >= 16 ? [H[1], H[2], M] : H;
  const vendorMid = midMonths.map((h) => {
    const txns = BANK_OUT.filter(
      (t) =>
        ym(t.date) === h &&
        Number(t.date.slice(8, 10)) <= 16 &&
        isVendorTxn(t) &&
        !isOwnMove(t) &&
        !payrollTxnIds.has(t.id) &&
        !bulkTxnIds.has(t.id) &&
        !carryoverDay(t.date, t.walletableId, h)
    );
    return { month: h, amount: txns.reduce((s, t) => s + t.amount, 0) };
  });

  // ---------- 定例の出金(摘要ごと) ----------
  const histFrom = `${H[0]}-01`;
  const histTo = addDays(lastDayOfMonth(H[2]), 3);
  const histOut = BANK_OUT.filter(
    (t) =>
      t.date >= histFrom &&
      t.date <= histTo &&
      !isVendorTxn(t) &&
      !payrollTxnIds.has(t.id) &&
      !bulkTxnIds.has(t.id) &&
      // カードの引落し(カードへの振替)は定例に含める。自社の口座間の振替は含めない(2026-12-10、振替で処理したカード引落しが予測から漏れていた)
      !hasBankTransferRecord(t) &&
      ownTransfer(t) !== "confirmed" &&
      !isTimeDepositDesc(t)
  );
  const descKey = (t: RfWalletTxn) => t.description.normalize("NFKC").replace(/[0-9\s()（）-]/g, "");
  const keyed: { t: RfWalletTxn; key: string }[] = [];
  const amountClusters: { center: number; key: string }[] = [];
  for (const t of histOut) {
    const k = descKey(t);
    if (k.length >= 2) {
      keyed.push({ t, key: `D:${k}` });
      continue;
    }
    let c = amountClusters.find((x) => Math.abs(x.center - t.amount) <= x.center * 0.03);
    if (!c) {
      c = { center: t.amount, key: `A:${t.amount}` };
      amountClusters.push(c);
    }
    keyed.push({ t, key: c.key });
  }
  const byKey = new Map<string, RfWalletTxn[]>();
  for (const { t, key } of keyed) byKey.set(key, [...(byKey.get(key) ?? []), t]);
  interface RecurringLine {
    key: string;
    label: string;
    bucket: "early" | "late";
    day: number;
    months: string[];
    meanAmount: number;
    maxAmount: number;
    /** 直近3か月の銀行明細の出金日 */
    dates: string[];
    txns: RfWalletTxn[];
  }
  const recurring: RecurringLine[] = [];
  for (const [key, ts] of byKey) {
    const hasLate = ts.some((t) => Number(t.date.slice(8, 10)) >= 27);
    const assigned = ts.map((t) => {
      const day = Number(t.date.slice(8, 10));
      if (day <= 3 && hasLate) return { t, month: addMonths(ym(t.date), -1), day: 31 };
      // 月の末日(30日の月の30日など)に引き落とされたものは月末の引落しとみなす(2026-12-11 Phase 2。12月に30日へ置き、実際の12/31→翌営業日を外していた)
      if (!legacy && day >= 28 && t.date === lastDayOfMonth(ym(t.date))) return { t, month: ym(t.date), day: 31 };
      return { t, month: ym(t.date), day };
    });
    for (const bucket of ["early", "late"] as const) {
      const xs = assigned.filter((a) => H.includes(a.month) && (bucket === "early" ? a.day <= 15 : a.day > 15));
      const byMonth = new Map<string, number>();
      for (const a of xs) byMonth.set(a.month, (byMonth.get(a.month) ?? 0) + a.t.amount);
      if (byMonth.size < 2) continue;
      const sums = [...byMonth.values()];
      const latest = byMonth.get([...byMonth.keys()].sort().at(-1) as string) ?? 0;
      recurring.push({
        key,
        label: key.startsWith("D:") ? key.slice(2, 14) : `摘要なし（${man(Number(key.slice(2)))}前後）`,
        bucket,
        day: median(xs.map((a) => a.day)),
        months: [...byMonth.keys()].sort(),
        // 標準は月ごとの合計の中央値(賞与月の社会保険料など一時的に大きい月に引っぱられない)。慎重は中央値と直近の月の大きい方
        meanAmount: median(sums),
        maxAmount: Math.max(median(sums), latest),
        dates: xs.map((a) => a.t.date).sort(),
        txns: xs.map((a) => a.t),
      });
    }
  }
  /** 定例の出金の支払分類: 過去の出金と同じ日・口座・金額のfreeeの支払の分類(過半数)。無ければ null(カードの引落し・口座振替など) */
  const lineClassCache = new Map<string, PayClass | null>();
  const lineClass = (line: RecurringLine): PayClass | null => {
    const key = `${line.key}|${line.bucket}`;
    if (lineClassCache.has(key)) return lineClassCache.get(key) ?? null;
    const cnt = new Map<PayClass, number>();
    for (const t of line.txns) {
      const d = inp.expenseDeals.find((x) => x.payments.some((p) => p.date === t.date && p.walletableId === t.walletableId && p.amount === t.amount));
      if (d) cnt.set(payClass(d), (cnt.get(payClass(d)) ?? 0) + 1);
    }
    const top = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0];
    const c = top && top[1] * 2 > line.txns.length ? top[0] : null;
    lineClassCache.set(key, c);
    return c;
  };

  /**
   * 毎月の源泉所得税(給与分)の定例の出金(2026-12-11 Phase 3)。直近の月の出金の合計が「前月の給与明細の所得税＋一定額(別口の源泉など)」と
   * 2か月以上そろう行を源泉所得税とみなし、一定額(差の中央値)を返す。給与明細の所得税が無い・合わなければ null
   */
  const withholdingFit = (line: RecurringLine): { other: number; spread: number } | null => {
    if (legacy || line.bucket !== "early") return null;
    const diffs: number[] = [];
    for (const m of line.months) {
      const tax = inp.payroll[addMonths(m, -1)]?.incomeTax;
      if (tax === undefined || tax <= 0) continue;
      const sum = line.txns.filter((t) => ym(t.date) === m).reduce((a, t) => a + t.amount, 0);
      diffs.push(sum - tax);
    }
    if (diffs.length < 2) return null;
    const mid = median(diffs);
    const spread = Math.max(...diffs.map((d) => Math.abs(d - mid)));
    // 差がほぼ一定(1,000円以内)のものだけ。住民税など、金額が近いだけの別の納付を取り違えない
    return mid >= 0 && spread <= 1_000 ? { other: mid, spread } : null;
  };
  /** 源泉所得税とみなす定例の行(条件に合う行のうち差のばらつきが最も小さい1行) */
  const withholdingLine = (() => {
    const fits = recurring.map((l) => ({ l, f: withholdingFit(l) })).filter((x) => x.f !== null);
    return fits.sort((a, b) => a.f!.spread - b.f!.spread)[0] ?? null;
  })();
  const withholdingOther = (line: RecurringLine): number | null => (withholdingLine && withholdingLine.l === line ? withholdingLine.f!.other : null);

  /**
   * 給与明細・カードの利用明細から金額を算出する定例の出金(2026-12-11 Phase 4)。過去の出金の月合計と明細からの算出額が
   * 2か月以上一致(1,000円以内。カードは5%以内)する行だけを対象にし、合わない行は過去明細の中央値のまま置く。
   *   社会保険料: その月の給与明細の本人負担(健康・介護・厚生年金・子ども・子育て支援金)＋会社負担(雇用保険料を除く)。月末の口座振替
   *   住民税: 前月の給与明細の住民税。10日の納付
   *   カード: 前月の利用明細(月末締め)の合計。カードへの振替(引落し)と金額がそろうカードだけ
   */
  const socialFromPayroll = (m: string): number | undefined => {
    const p = inp.payroll[m];
    if (!p || p.socialEmployee === undefined || p.employerShare === undefined || !p.employerShareByName) return undefined;
    return p.socialEmployee + p.employerShare - (p.employerShareByName["雇用保険料(会社負担分)"] ?? 0);
  };
  const residentFromPayroll = (m: string): number | undefined => inp.payroll[addMonths(m, -1)]?.residentTax;
  const cardWallets = inp.walletables.filter((w) => w.type === "credit_card").map((w) => w.id);
  const cardUsage = (wid: number, m: string) =>
    inp.walletTxns.filter((t) => t.walletableId === wid && ym(t.date) === m).reduce((a, t) => a + (t.entrySide === "expense" ? t.amount : -t.amount), 0);
  /** 月末締め・翌月引落しの型に合うカード(直近3回の振替が前月の利用合計と5%以内) */
  const monthEndCards = cardWallets.filter((wid) => {
    const xs = inp.transfers.filter((x) => x.toWalletableId === wid && x.date <= BASE && x.amount >= 10_000).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 3);
    return xs.length >= 3 && xs.every((x) => Math.abs(cardUsage(wid, addMonths(ym(x.date), -1)) - x.amount) <= x.amount * 0.05);
  });
  const cardOfLine = (line: RecurringLine): number | null => {
    for (const wid of monthEndCards) {
      const hit = line.txns.filter((t) => inp.transfers.some((x) => x.toWalletableId === wid && x.date === t.date && x.amount === t.amount)).length;
      if (hit >= 2 && hit * 2 > line.txns.length) return wid;
    }
    return null;
  };
  const payrollFits = (line: RecurringLine, value: (m: string) => number | undefined): boolean => {
    if (legacy) return false;
    let ok = 0;
    for (const m of line.months) {
      const v = value(m);
      if (v === undefined || v <= 0) continue;
      const sum = line.txns.filter((t) => (line.bucket === "late" && Number(t.date.slice(8, 10)) <= 3 ? addMonths(ym(t.date), -1) : ym(t.date)) === m).reduce((a, t) => a + t.amount, 0);
      if (Math.abs(sum - v) > 1_000) return false;
      ok += 1;
    }
    return ok >= 2;
  };
  type StatementLine = { kind: "社会保険料" | "住民税" | "カード"; value: (nominal: string) => { amount: number; fixed: boolean; closed: boolean } | null };
  const statementLineCache = new Map<RecurringLine, StatementLine | null>();
  const statementLine = (line: RecurringLine): StatementLine | null => {
    if (statementLineCache.has(line)) return statementLineCache.get(line) ?? null;
    const fixed = (m: string) => {
      const p = inp.payroll[m];
      return !!p && p.count > 0 && p.fixed === p.count;
    };
    let r: StatementLine | null = null;
    if (!legacy && payrollFits(line, socialFromPayroll))
      r = { kind: "社会保険料", value: (n) => (socialFromPayroll(n) === undefined ? null : { amount: socialFromPayroll(n)!, fixed: fixed(n), closed: true }) };
    else if (!legacy && line.bucket === "early" && payrollFits(line, residentFromPayroll))
      r = { kind: "住民税", value: (n) => (residentFromPayroll(n) === undefined ? null : { amount: residentFromPayroll(n)!, fixed: fixed(addMonths(n, -1)), closed: true }) };
    else if (!legacy) {
      const wid = cardOfLine(line);
      if (wid !== null) r = { kind: "カード", value: (n) => ({ amount: cardUsage(wid, addMonths(n, -1)), fixed: false, closed: lastDayOfMonth(addMonths(n, -1)) <= BASE }) };
    }
    statementLineCache.set(line, r);
    return r;
  };

  // 定期への積立(振替記録、または摘要が積金・定期の出金)
  const tdOut = BANK_OUT.filter((t) => t.date >= histFrom && t.date <= histTo && (isTimeDepositDesc(t) || (hasTransferRecord(t) && inp.transfers.some((x) => x.date === t.date && x.amount === t.amount && x.fromWalletableId === t.walletableId && isTimeDepositWallet(x.toWalletableId)))));
  const tdByKey = new Map<string, { amount: number; months: Set<string>; days: number[] }>();
  for (const t of tdOut) {
    const day = Number(t.date.slice(8, 10));
    const month = day <= 3 ? addMonths(ym(t.date), -1) : ym(t.date);
    if (!H.includes(month)) continue;
    const key = `${descKey(t)}\u0000${t.amount}`;
    const e = tdByKey.get(key) ?? { amount: t.amount, months: new Set<string>(), days: [] };
    e.months.add(month);
    e.days.push(day <= 3 ? 31 : day);
    tdByKey.set(key, e);
  }
  const timeDepositLines = [...tdByKey.values()].filter((v) => v.months.size >= 2).map((v) => ({ amount: v.amount, day: median(v.days) }));

  /** 口座振替(引落)の日: 休業日なら翌営業日(月末の引落は翌月にずれる。10/31→11/2、12/31→1/5)。
   *  慎重は、予測の最終月で翌月にずれる引落を月内(前の営業日)に置く */
  /** afterWindow: 予測の最終月で、その月の分が翌月初(予測期間の後の翌営業日まで)にずれるものも返す(補足表示用。2026-12-11 Phase 6) */
  const debitDays = (month: string, day: number, cautious: boolean, afterWindow = false): { date: string; nominal: string }[] => {
    const out: { date: string; nominal: string }[] = [];
    for (const m of [addMonths(month, -1), month]) {
      const d = day >= 31 ? lastDayOfMonth(m) : dayInMonth(m, day);
      let nb = nextBusinessDay(d);
      if (cautious && m === month && month === N && ym(nb) !== month) nb = previousBusinessDay(d);
      if (ym(nb) === month) out.push({ date: nb, nominal: m });
      else if (afterWindow && !legacy && m === month && month === N && nb <= nextBusinessDay(addDays(lastDayOfMonth(month), 1))) out.push({ date: nb, nominal: m });
    }
    return out;
  };

  // ---------- 毎月の社会保険料(口座振替) ----------
  // 社会保険料の取引(法定福利費・預り金だけで、摘要に保険料)の支払日と、定例の出金の出金日が2回以上重なる行を社会保険料とみなす
  const isSocialDeal = (d: RfDeal) =>
    d.details.length > 0 && d.details.every((x) => x.accountName.includes("法定福利費") || x.accountName.includes("預り金")) && d.details.some((x) => x.description.includes("保険料"));
  // 日・口座ごとの社会保険料の取引の支払額の合計。定例の出金の明細がこの合計と同額(±3%)の日が2回以上ある行を社会保険料とみなす
  // (2026-12-10: 日付だけで見ると、月末に引き落とされる別の口座振替も社会保険料と取り違えた)
  const socialPaid = new Map<string, number>();
  for (const d of inp.expenseDeals.filter(isSocialDeal))
    for (const p of d.payments) socialPaid.set(`${p.date}\u0000${p.walletableId}`, (socialPaid.get(`${p.date}\u0000${p.walletableId}`) ?? 0) + p.amount);
  const isSocialLine = (line: { txns: RfWalletTxn[] }) =>
    line.txns.filter((t) => {
      const paid = socialPaid.get(`${t.date}\u0000${t.walletableId}`) ?? 0;
      return paid > 0 && Math.abs(paid - t.amount) <= t.amount * 0.03;
    }).length >= 2;
  const socialPlacements: { caseId: CaseId; nominal: string; date: string; amount: number; skipped: string | null; line: string; history: string[] }[] = [];

  // ---------- 電子債権の取引先・入金が遅れる取引先 ----------
  const notesWallet = inp.walletables.find((w) => w.name === "受取手形・電子債権")?.id ?? null;
  const notesPartners = new Set<number>();
  {
    const by = new Map<number, boolean[]>();
    for (const d of inp.incomeDeals)
      for (const p of d.payments)
        if (p.date >= `${addMonths(M, -6)}-01` && d.partnerId !== null) by.set(d.partnerId, [...(by.get(d.partnerId) ?? []), p.walletableId === notesWallet]);
    for (const [pid, xs] of by) if (notesWallet !== null && xs.length >= 3 && xs.every(Boolean)) notesPartners.add(pid);
  }
  /** 手形・電子債権の取引先の正規化した名前(Salesforceの請求先との照合用) */
  const notesNames = [...notesPartners].map((pid) => normalizeName(inp.partners.get(pid) ?? "")).filter((n) => n.length > 0);
  const lateLag = new Map<number, number>();
  {
    const overdue = new Set<number>();
    for (const d of inp.incomeDeals) {
      const dd = d.dueDate ?? "";
      if (dd >= `${addMonths(M, -5)}-01` && dd <= lastDayOfMonth(addMonths(M, -1)) && Number(dd.slice(8, 10)) >= 28) {
        for (const p of d.payments) {
          const lag = daysBetween(dd, p.date);
          if (lag >= 20 && d.partnerId !== null) lateLag.set(d.partnerId, Math.max(lateLag.get(d.partnerId) ?? 0, lag));
        }
      }
      if (d.issueDate <= BASE && asof(d) > 0 && dd && dd < WIN[M][0] && d.partnerId !== null) overdue.add(d.partnerId);
    }
    for (const pid of [...lateLag.keys()]) if (!overdue.has(pid)) lateLag.delete(pid);
  }

  // ---------- Salesforce原価でfreee未登録の外注(慎重の支払候補。同じ仕入月で照合し、支払日を推定) ----------
  const unregisteredGaichu = computeUnregisteredGaichu({
    month: addMonths(M, -1),
    baseDate: BASE,
    sfCosts: inp.sfCosts,
    termsReadable: inp.sfCostTermsReadable ?? false,
    expenseDeals: inp.expenseDeals,
    partners: inp.partners,
  });
  /**
   * 基準日の月(当月)の仕入の原価でfreee未登録のもの(2026-12-11 Phase 3)。支払条件から支払日を算出し、予測期間に入るものだけ置く。
   * 当月の仕入は月の途中のため原価の登録も途中(下限の値)。前月の仕入と同じ照合(同じ仕入月のfreee取引・前後の月の同額)で二重計上を防ぐ
   */
  const unregisteredGaichuCurrent = legacy
    ? null
    : computeUnregisteredGaichu({ month: M, baseDate: BASE, sfCosts: inp.sfCosts, termsReadable: inp.sfCostTermsReadable ?? false, expenseDeals: inp.expenseDeals, partners: inp.partners });
  /** 慎重は、予測の最終月の月末の支払が休業日で翌月初めになるものを月内の最終営業日に置く(登録済みの外注と同じ扱い) */
  const cautiousUnregDate = (d: string) =>
    !legacy && d > lastDayOfMonth(N) && daysBetween(lastDayOfMonth(N), d) <= 3 ? lastBusinessDayOfMonth(N) : d;
  type PlacedUnreg = UnregisteredGaichuItem & { costMonth: string; date: string };
  /** ケースごとに個別に置く未登録外注(標準は支払予定日・支払条件から支払月を推定できたものだけ、慎重はすべて)。date はケースの支払日 */
  const placedUnreg = (assume: Assume): PlacedUnreg[] =>
    [
      ...unregisteredGaichu.items.map((x) => ({ ...x, costMonth: unregisteredGaichu.month })),
      ...(unregisteredGaichuCurrent?.items ?? []).map((x) => ({ ...x, costMonth: M })),
    ]
      .filter((x) => assume === "慎重" || x.inStandard)
      .map((x) => ({ ...x, date: assume === "慎重" ? cautiousUnregDate(x.payDate) : x.payDate }));
  /** 個別に置いた未登録外注のうち、過去平均の推計と同じ支払枠(その月の lo〜hi)に入るもの。推計から同額を引いて重複させない */
  const placedIn = (assume: Assume, lo2: string, hi2: string) => placedUnreg(assume).filter((x) => x.date >= lo2 && x.date <= hi2);

  // ---------- 統計 ----------
  const generalStat = { mean: mean(bulkParts.map((b) => b.general)), max: max(bulkParts.map((b) => b.general)) };
  const gaichuMeMean = mean(monthEndGaichu.map((g) => g.amount));
  const gapStat = { mean: mean(gaps.map((g) => g.gap)), max: max(gaps.map((g) => g.gap)) };
  // 直近3回(当月の16日まで明細があれば当月を含む)の中央値
  const vendorMidMean = median(vendorMid.map((v) => v.amount));

  const checks = {
    ownTransfers: { confirmed: 0, pending: 0 } as Record<string, number>,
    excludedFromBulk: new Map<string, number>(),
    skippedRecurring: [] as { month: string; label: string; amount: number; reason: string }[],
    /** 休業日の期日を補正した取引(2026-12-11) */
    businessDayShifts: [] as { case: string; kind: string; due: string; date: string; amount: number }[],
  };
  const applied: Record<string, Record<string, unknown>> = {};
  /** 置いた出来事・重複として置かなかった出来事の台帳(ケースごと。2026-12-11) */
  const ledger = new DedupeLedger();
  for (const t of BANK_OUT.filter((t) => t.date >= `${M}-01` && t.date <= BASE)) {
    const ot = ownTransfer(t);
    if (ot) checks.ownTransfers[ot] += 1;
  }

  // ---------- 入金予定(ケースごとに日付を動かす) ----------
  const incomeEvents = (caseId: CaseId) => {
    const k = CASES[caseId].assume;
    const rec: Record<string, unknown[]> = { notes: [], lateSlip: [], sfMoved: [], sfExcluded: [] };
    const out: (Omit<Ev, "acct" | "pclass" | "confidence"> & { sfKind?: string; meta: EvMeta })[] = [];
    for (const d of inp.incomeDeals) {
      const dd = d.dueDate ?? "";
      // 基準日より後に決済済みの入金は、決済日に置く(起点残高に入っていないため。2026-12-10)
      for (const p of d.payments) {
        if (p.date > BASE && p.date <= WIN[N][1] && p.walletableType === "bank_account") {
          out.push({ date: p.date, amount: p.amount, cat: "入金:売掛", group: "登録済み", basis: "登録済み(freeeで基準日より後に決済済み)", meta: { confidence: "確定実績", ids: [`freee:deal:${d.id}:paid:${p.date}`] } });
        }
      }
      const due = d.dueAmount;
      if (!(d.issueDate <= BASE && due > 0 && dd >= WIN[M][0] && dd <= WIN[N][1])) continue;
      if (d.partnerId !== null && notesPartners.has(d.partnerId)) {
        rec.notes.push({ due: dd, amount: due, assumedCashMonth: ym(monthEndNext(monthEndNext(dd))) });
        ledger.skip(caseId, { date: dd, amount: due, type: "売掛金の入金", period: ym(dd), confidence: "確定予定", label: "freeeの未決済の売上（電子債権・手形の取引先）" }, "電子債権・手形で受け取り、約2か月後に現金化と置くため預金の入金に置かない");
        continue;
      }
      const lag = d.partnerId !== null ? lateLag.get(d.partnerId) : undefined;
      if (k === "慎重" && lag !== undefined && dd <= WIN[M][1]) {
        const slip = addDays(dd, lag) > WIN[N][1] ? WIN[N][1] : addDays(dd, lag);
        rec.lateSlip.push({ due: dd, amount: due, assumedDate: slip });
        out.push({
          date: slip,
          amount: due,
          cat: "入金:売掛(入金遅れの仮定)",
          group: "推計・仮定",
          basis: `仮定(慎重: ${dd}期日の売上が翌月へずれる。月末期日を${lag}日遅れて入金した実績と期日超過の未入金がある取引先)`,
          meta: { confidence: "過去実績による推計", ids: [`freee:deal:${d.id}`] },
        });
        continue;
      }
      const st = legacy ? { date: dd, shifted: false } : settleDate(dd, "income", k);
      if (st.shifted) checks.businessDayShifts.push({ case: caseId, kind: "入金", due: dd, date: st.date, amount: due });
      out.push({ date: st.date, amount: due, cat: "入金:売掛", group: "登録済み", basis: `登録済み(freeeの未決済の売上)${st.shifted ? settleNote(dd, st.date) : ""}`, meta: { confidence: "確定予定", ids: [`freee:deal:${d.id}`] } });
    }
    for (const e of sfEvents) {
      // 手形・電子債権で受け取る取引先(直近6か月の入金がすべて受取手形・電子債権)は、Salesforceの入金予定も預金の入金に置かない(2026-12-11 Phase 3)。
      // freeeの未決済の売上と同じ扱い(約2か月後に現金化と記録し、予測期間の預金には入れない)
      if (!legacy && e.billToKey && notesNames.some((n) => partnerRel(n, e.billToKey as string) !== null)) {
        // このケース・月で置く種類のSalesforceの予定だけを記録する(慎重の当月など、もともと置かないものは記録しない)
        if (!includeSf[k][e.date <= WIN[M][1] ? "M" : "N"].includes(e.kind)) continue;
        rec.notes.push({ due: e.date, amount: e.amount, assumedCashMonth: ym(monthEndNext(monthEndNext(e.date))), source: "Salesforce" });
        ledger.skip(caseId, { date: e.date, amount: e.amount, type: "売掛金の入金", period: ym(e.billed), confidence: "SF予定情報", label: "Salesforceの入金予定（手形・電子債権の取引先）" }, "手形・電子債権で受け取る取引先のため預金の入金に置かない（約2か月後に現金化）");
        continue;
      }
      let { date } = e;
      let group = e.kind === "SF予定" ? "SF予定" : "SF補完";
      let basis: string = e.kind;
      let cat = "入金:売掛(SF追加)";
      if (e.kind === "SF予定" && date >= WIN[M][0] && date <= WIN[M][1] && e.billed === date) {
        if (e.freeeSameAmountLater) {
          rec.sfExcluded.push({ sfId: e.sfId, amount: e.amount, reason: "同じ取引先に同額のfreee取引が請求月以降にあるため加えない" });
          ledger.skip(caseId, { date, amount: e.amount, type: "売掛金の入金", period: ym(e.billed), confidence: "SF予定情報", label: "Salesforceの入金予定（freee未登録）" }, "同じ取引先に同額のfreee取引が請求月以降にあるため（freeeの取引を優先）");
          continue;
        }
        const to = monthEndNext(e.billed);
        rec.sfMoved.push({ sfId: e.sfId, amount: e.amount, from: date, to });
        date = to;
        group = "推計・仮定";
        basis = `仮定(Salesforceの入金予定日が請求日と同じ${mdLabel(e.billed)}のため、請求の翌月末に入金と仮定。確定情報ではない)`;
        cat = "入金:売掛(SF追加・入金月は仮定)";
      }
      out.push({ date, amount: e.amount, cat, group, basis, sfKind: e.kind, meta: { confidence: "SF予定情報", ids: [`sf:${e.sfId}`] } });
    }
    // build() が同じオブジェクトに書き足すため、置き換えずに加える
    Object.assign((applied[caseId] ??= {}), rec);
    return out;
  };
  const incomeCache = new Map<CaseId, ReturnType<typeof incomeEvents>>();
  const incomeFor = (c: CaseId) => {
    if (!incomeCache.has(c)) incomeCache.set(c, incomeEvents(c));
    return incomeCache.get(c) as ReturnType<typeof incomeEvents>;
  };
  const includeSf: Record<Assume, Record<"M" | "N", string[]>> = {
    標準: { M: ["SF予定"], N: ["SF予定", "SF補完(空欄)", "SF補完(異常日付)"] },
    慎重: { M: [], N: ["SF予定"] },
  };

  const shiftDate = (date: string, sign: "in" | "out", mode: YearEnd): string | null => {
    if (date.slice(5) !== "12-31") return date;
    if (mode === "receipts_to_next_year" && sign === "in") return null;
    return previousBusinessDay(date);
  };

  /**
   * 休業日が期日の取引の決済日(2026-12-11 Phase 2)。期日が営業日ならそのまま(明示的な決済日を優先)。
   * 休業日のときの補正は過去実績(2026年の銀行明細)による推計で、種類ごとに分ける:
   *   入金: 月末の期日は前の営業日(5/31・10/31の期日はほぼすべて前営業日に入金)、それ以外は次の営業日
   *   一般経費: 月末の期日は前の営業日(月末一括振込)、それ以外は次の営業日
   *   外注・借入返済・税社保など: 次の営業日(月末・10日の期日が休業日の外注は翌営業日に支払った実績)。
   *     慎重は、次の営業日が翌月になる場合は前の営業日に置く(支出を予測期間の外へ出さない)
   *   12/31 は従来どおり shiftDate(年末のケースごとの扱い)に任せる
   */
  const settleDate = (due: string, kind: "income" | PayClass, k: Assume): { date: string; shifted: boolean } => {
    if (!due || !isBankHoliday(due) || due.slice(5) === "12-31") return { date: due, shifted: false };
    const monthEnd = due === lastDayOfMonth(ym(due));
    if ((kind === "income" || kind === "一般経費") && monthEnd) return { date: previousBusinessDay(due), shifted: true };
    const next = nextBusinessDay(due);
    if (kind !== "income" && k === "慎重" && ym(next) !== ym(due)) return { date: previousBusinessDay(due), shifted: true };
    return { date: next, shifted: true };
  };
  const settleNote = (due: string, date: string) => `／期日${due}は休業日のため${date}に補正(過去実績による推計)`;

  const afterByCase: Partial<Record<CaseId, AfterWindowItem[]>> = {};
  const afterRange: Partial<Record<CaseId, { from: string; through: string }>> = {};
  const build = (month: string, caseId: CaseId): Ev[] => {
    const E: Ev[] = [];
    const { assume: k, yearEnd } = CASES[caseId];
    const [lo, hi] = WIN[month];
    const isM = month === M;
    const rec = (applied[caseId] ??= {});
    /** 休業日の補正で予測期間の外へ出た登録済みの支払(期日・分類・金額) */
    const pushedOut: { due: string; cls: PayClass; amount: number }[] = [];
    // 予測期間の後〜翌営業日の支払(補足表示。残高には入れない。2026-12-11 Phase 6)。予測の最終月だけ
    const A: (AfterWindowItem & { pclass: PayClass | null; group: string })[] = [];
    const afterHi = !legacy && month === N ? nextBusinessDay(addDays(hi, 1)) : hi;
    const inAfter = (d: string) => d > hi && d <= afterHi;
    const ev = (date: string, amount: number, cat: string, group: string, basis: string, acct: Acct = "当座普通", pclass: PayClass | null = null, meta: EvMeta = {}) => {
      const d = shiftDate(date, amount > 0 ? "in" : "out", yearEnd);
      if (d === null || Math.round(amount) === 0) return;
      const confidence = meta.confidence ?? defaultConfidence(group);
      if (inAfter(d)) {
        if (amount < 0) A.push({ date: d, amount: Math.round(amount), cat, basis, confidence, pclass, group });
        return;
      }
      E.push({ date: d, amount: Math.round(amount), cat, group, basis, acct, pclass, confidence });
      // 定期への積立の入金側(定期口座)は、同じ振替の片側なので台帳には出金側だけを記録する
      if (acct === "当座普通")
        ledger.place(caseId, {
          type: meta.type ?? cat,
          period: meta.period ?? null,
          partner: meta.partner ?? null,
          ids: meta.ids ?? [],
          unique: meta.unique,
          amount: Math.round(amount),
          date: d,
          confidence,
          label: cat,
        });
    };
    const inWin = (d: string) => d >= lo && d <= hi;
    /** 予測期間か、その後の翌営業日まで(補足表示の対象) */
    const inWinX = (d: string) => inWin(d) || inAfter(d);

    for (const x of incomeFor(caseId)) {
      if (!inWin(x.date)) continue;
      if (x.sfKind && !includeSf[k][isM ? "M" : "N"].includes(x.sfKind)) continue;
      ev(x.date, x.amount, x.cat, x.group, x.basis, "当座普通", null, x.meta);
    }

    // 給与明細の経費精算は給与振込に含まれる。支給日期日で登録済みの経費精算の支払は、明細の経費精算と同額なら数えない
    const st = PAY[month] ?? null;
    const payDate = st?.payDate || dayInMonth(month, 25);
    const reimb = inp.expenseDeals.filter(
      (d) => asof(d) > 0 && d.dueDate === payDate && (payClass(d) === "一般経費" || payClass(d) === "税・社会保険")
    );
    const reimbSum = reimb.reduce((s, d) => s + asof(d), 0);
    const reimbDedupe = !!st && st.expense > 0 && Math.abs(reimbSum - st.expense) <= Math.max(1000, st.expense * 0.01);
    rec[`reimbursement_${month}`] = { payDate, registered: reimbSum, statementExpense: st?.expense ?? 0, excluded: reimbDedupe };
    const reimbIds = new Set(reimbDedupe ? reimb.map((d) => d.id) : []);
    if (reimbDedupe && inWin(payDate))
      ledger.skip(caseId, { date: payDate, amount: -reimbSum, type: "経費精算", period: month, confidence: "確定予定", label: "支給日期日で登録済みの経費精算" }, "給与明細の振込額に含まれる経費精算と同額のため（給与明細を優先）");

    for (const d of inp.expenseDeals) {
      const dd = d.dueDate ?? "";
      if (reimbIds.has(d.id)) continue;
      const c = payClass(d);
      const cat = { 借入返済: "出金:借入返済", "税・社会保険": "出金:税社保", 外注: "出金:外注", 一般経費: "出金:一般経費", 人件費: "出金:給与・賞与(登録済み)" }[c];
      // 基準日より後に決済済みの支払は、決済日に置く(起点残高に入っていないため。期日ではなく実際の出金日。2026-12-10)
      for (const p of d.payments) {
        if (p.date > BASE && inWin(p.date) && p.walletableType === "bank_account")
          ev(p.date, -p.amount, cat, "登録済み", "登録済み(freeeで基準日より後に決済済み)", "当座普通", c, { confidence: "確定実績", ids: [`freee:deal:${d.id}:paid:${p.date}`] });
      }
      // 未決済の残り。支払は発生日が基準日より後でも、登録済み(借入返済の予定など)なら数える(2026-11-18、Python版は発生日で絞って12月の借入返済が漏れていた)
      if (d.dueAmount > 0 && !inWin(dd) && inAfter(dd)) {
        const st = settleDate(dd, c, k);
        if (inAfter(st.date)) A.push({ date: st.date, amount: -d.dueAmount, cat, basis: "登録済み(freeeの未決済の支払。期日が予測期間の後)", confidence: "確定予定", pclass: c, group: "登録済み" });
      }
      if (d.dueAmount > 0 && inWin(dd)) {
        const st = legacy ? { date: dd, shifted: false } : settleDate(dd, c, k);
        if (st.shifted) checks.businessDayShifts.push({ case: caseId, kind: c, due: dd, date: st.date, amount: -d.dueAmount });
        if (inWin(st.date))
          ev(st.date, -d.dueAmount, cat, "登録済み", `登録済み(freeeの未決済の支払)${st.shifted ? settleNote(dd, st.date) : ""}`, "当座普通", c, { confidence: "確定予定", ids: [`freee:deal:${d.id}`] });
        else {
          // 期日はこの月だが、休業日の補正で決済日が翌月(予測期間の外)になるもの。月末の支払枠の推計では登録済みとして数える
          pushedOut.push({ due: dd, cls: c, amount: d.dueAmount });
          if (inAfter(st.date)) A.push({ date: st.date, amount: -d.dueAmount, cat, basis: `登録済み(freeeの未決済の支払)${settleNote(dd, st.date)}`, confidence: "確定予定", shiftedFrom: dd, pclass: c, group: "登録済み" });
          ledger.skip(caseId, { date: st.date, amount: -d.dueAmount, type: c, period: ym(dd), confidence: "確定予定", label: `freeeの未決済の支払（${c}）` }, `期日${dd}が休業日で、決済は${st.date}（予測期間の外）の見込みのため`);
        }
      }
    }
    // 基準日より後に登録済みの、銀行口座からカード等(銀行口座以外)への振替。起点残高に入っていないため振替日に置く(2026-12-10)
    for (const x of inp.transfers) {
      if (x.date > BASE && inWin(x.date) && walletType.get(x.fromWalletableId) === "bank_account" && (walletType.get(x.toWalletableId) ?? "bank_account") !== "bank_account") {
        ev(x.date, -x.amount, "出金:カード等への振替(登録済み)", "登録済み", `登録済み(freeeの振替、${walletName.get(x.toWalletableId) ?? "カード等"}へ)`, "当座普通", null, {
          confidence: "確定実績",
          ids: [`freee:transfer:${x.date}:${x.amount}:${x.fromWalletableId}:${x.toWalletableId}`],
        });
      }
    }
    const registered = (cls: PayClass, lo2: string, hi2: string) => {
      let s = pushedOut.filter((x) => x.cls === cls && x.due >= lo2 && x.due <= hi2).reduce((a, x) => a + x.amount, 0);
      for (const e of E) {
        if (e.group !== "登録済み" || e.amount >= 0 || e.date < lo2 || e.date > hi2 || !e.pclass) continue;
        if (e.pclass === cls) s += -e.amount;
        else if (e.pclass !== "外注" && e.pclass !== "一般経費") {
          const key = `${caseId}\u0000${month}\u0000${e.pclass}`;
          checks.excludedFromBulk.set(key, (checks.excludedFromBulk.get(key) ?? 0) + -e.amount);
        }
      }
      return s;
    };
    const statLabel = k === "慎重" ? "最大" : "平均";

    // 給与
    const alreadyPaid = isM && !!st && BANK_OUT.some((t) => ym(t.date) === M && t.description.trim() === "ﾌﾘｺﾐ" && Math.abs(t.amount - st.transfer) <= st.transfer * 0.05);
    // 給与の取引が登録済み(基準日より後に決済、または未決済)なら、資金予測の「登録済み」に入っているため明細から置き直さない(2026-12-10)
    const registeredPayroll = E.filter((e) => e.pclass === "人件費" && ym(e.date) === month && e.date <= addDays(payDate, 3) && Number(e.date.slice(8, 10)) >= 15).reduce((s2, e) => s2 - e.amount, 0);
    const payrollRegistered = !!st && registeredPayroll >= st.transfer * 0.5;
    rec[`payroll_${month}`] = { alreadyPaid, registered: registeredPayroll, payrollRegistered, offsetBusinessDays: payOffset };
    if (st && payrollRegistered)
      ledger.skip(caseId, { date: payDate, amount: -st.transfer, type: "給与振込", period: month, confidence: "最新情報からの算出", label: "給与明細の振込額" }, "給与の取引がfreeeに登録済みのため（登録済みの取引を優先）");
    if (!alreadyPaid && !payrollRegistered) {
      let bankDay = businessDaysBefore(previousBusinessDay(payDate), payOffset);
      if (bankDay < lo) bankDay = nextBusinessDay(lo);
      const fallback = st ?? PAY[addMonths(month, -1)] ?? null;
      if (fallback) {
        const fixed = !!st && st.fixed === st.count;
        const draft = !st || st.workedZero > st.count * 0.5 || st.expense === 0;
        const group = fixed || !draft ? "登録済み" : "推計・仮定";
        const basis = !st
          ? `推計(${monthLabel(month)}の給与明細が無いため前月の振込額)`
          : fixed
            ? `登録済み(給与明細の振込額・確定${st.count}件、経費精算を含む)`
            : draft
              ? `推計(給与明細の下書き${st.count}件・未確定。${st.calculatedAt}計算で勤怠と経費精算が未反映)`
              : `登録済み(給与明細の振込額・未確定${st.count - st.fixed}件、勤怠反映済み、経費精算を含む)`;
        ev(bankDay, -fallback.transfer, "出金:給与", group, `${basis}／振込日は支給日の${payOffset}営業日前(過去の振込から推定)`, "当座普通", null, {
          confidence: !st ? "過去実績による推計" : fixed ? "確定予定" : "最新情報からの算出",
          ids: [`payroll:${month}`],
          type: "給与振込",
          period: month,
          unique: true,
        });
        // 慎重の翌月は、前年同月の差(12月は年末調整などで大きい)も含めた最大
        const usePrevYear = k === "慎重" && month === N && prevYearGap !== null;
        const gap = k === "慎重" ? Math.max(gapStat.max, usePrevYear ? (prevYearGap as NonNullable<typeof prevYearGap>).gap : 0) : gapStat.mean;
        ev(bankDay, -gap, "出金:給与(明細との差)", "推計・仮定", `推計(直近3か月の給与振込と明細の差の${statLabel}${usePrevYear ? `・前年${monthLabel(N)}の差を含む` : ""})`);
        if (draft) {
          const exp = Math.max(0, recentExpense - (reimbDedupe ? 0 : reimbSum));
          ev(bankDay, -exp, "出金:給与(経費精算の見込)", "推計・仮定", "推計(給与明細の下書きに経費精算が無いため、直近3か月の明細の経費精算の平均−支給日期日で登録済みの経費精算)");
        }
      }
    }

    // 旧方式(比較用): 賞与は当年の明細が確定していればその額、無ければ前年同月の支給実績(慎重は＋10%)
    if (legacy) {
      const hist = inp.bonusHistory[addMonths(month, -12)];
      const bonusSt = inp.bonus[month] ?? null;
      if (hist && hist.net > 0) {
        const paid = BANK_OUT.some((t) => ym(t.date) === month && t.date <= BASE && Math.abs(t.amount - hist.net) <= hist.net * 0.15);
        if (!paid) {
          const fixed = !!bonusSt && bonusSt.fixed === bonusSt.count;
          const up = !fixed && k === "慎重" ? 0.1 : 0;
          const amount = fixed ? (bonusSt as NonNullable<typeof bonusSt>).net : hist.net * (1 + up);
          let date = previousBusinessDay(dayInMonth(month, Number((bonusSt?.payDate || hist.payDate || `${month}-05`).slice(8, 10))));
          if (date < lo) date = nextBusinessDay(lo);
          ev(date, -amount, "出金:賞与", fixed ? "登録済み" : "推計・仮定", fixed ? "登録済み(賞与明細の振込額)" : "仮定(前年同月の賞与振込額)");
        }
      }
    }
    // 人件費・納税の支払予定(賞与の振込・源泉所得税・社会保険料、消費税・法人税等・労働保険。2026-12-10)。
    // 登録済みの未決済の支払として既に入っているもの・支払済み・金額未確定のものは置かない
    for (const it of legacy ? [] : schedule.items) {
      if (it.amount === null || it.amount <= 0 || it.amountStatus === "支払済み" || it.placedByRecurring) continue;
      const date = k === "慎重" ? (it.cautiousPayDate ?? it.payDate) : it.payDate;
      // 期日の登録された支払は freee の取引の側で補足に入れる(同じ支払を二重にしない)
      if (date <= BASE || !(inWin(date) || (inAfter(date) && it.dateStatus !== "登録済み"))) continue;
      if (it.registeredInForecast) {
        ledger.skip(caseId, { date, amount: -it.amount, type: it.kind, period: it.targetPeriod, confidence: "最新情報からの算出", label: it.label }, "freeeに登録済みの未決済の取引として計上済みのため（登録済みの取引を優先）");
        continue;
      }
      const amount = k === "慎重" ? (it.cautiousAmount ?? it.amount) : it.amount;
      // 金額が明細等で分かっても、支払日が推計なら確定・登録済みとは扱わない(2026-12-11 ユーザー指示)
      const dateFixed = it.dateStatus !== "推計";
      const group = it.amountStatus !== "推計" && dateFixed ? "登録済み" : "推計・仮定";
      const statusText = it.amountStatus === "推計" ? "推計" : dateFixed ? it.amountStatus : `金額${it.amountStatus}・支払日推計`;
      ev(date, -amount, it.category, group, `${statusText}(${it.label}・${it.targetPeriod}。${it.source}${k === "慎重" && amount !== it.amount ? "。慎重は＋10%" : ""})`, "当座普通", null, {
        confidence: it.amountStatus === "推計" ? "過去実績による推計" : dateFixed ? "確定予定" : "最新情報からの算出",
        ids: [`schedule:${it.id}`],
        type: it.kind,
        period: it.targetPeriod,
      });
    }

    // 定例の出金
    // 予測期間の中の定例は、予測期間の中の登録済みとだけ比べる(補足の支払と重ねて予測から落とさない)
    const regNear = (date: string) => (inWin(date) ? E : [...E, ...A]).filter((e) => e.group === "登録済み" && e.amount < 0 && Math.abs(daysBetween(e.date, date)) <= 3);
    for (const line of recurring) {
      for (const { date, nominal } of debitDays(month, line.day, k === "慎重", true)) {
        if (!inWinX(date)) continue;
        let amount = k === "慎重" ? line.maxAmount : line.meanAmount;
        // 源泉所得税(給与分): 前月(給与の月)の給与明細の所得税＋年末調整の過不足＋一定額で置く(2026-12-11 Phase 3)。
        // 年末調整の還付は、未確定の明細なら標準だけに反映し、慎重は反映しない(確定後は両方)
        const whOther = withholdingOther(line);
        const whSt = whOther !== null ? inp.payroll[addMonths(nominal, -1)] : null;
        let whBasis: string | null = null;
        let whConfidence: Confidence | null = null;
        if (whOther !== null && whSt?.incomeTax !== undefined) {
          const fixedSt = whSt.count > 0 && whSt.fixed === whSt.count;
          const adj = k === "慎重" && !fixedSt ? 0 : (whSt.yearEndAdjustment ?? 0);
          amount = whSt.incomeTax + adj + whOther;
          whConfidence = fixedSt ? "確定予定" : "最新情報からの算出";
          whBasis = `${fixedSt ? "確定" : "未確定"}の${monthLabel(addMonths(nominal, -1))}給与明細の所得税${man(whSt.incomeTax)}${adj ? `＋年末調整の過不足${man(adj)}` : ""}＋毎月の一定額${man(whOther)}（過去の納付と前月の明細の所得税の差の中央値）${(whSt.yearEndAdjustment ?? 0) !== 0 && adj === 0 ? "。年末調整の還付は明細が未確定のため慎重では見込まない" : ""}`;
        }
        // 給与明細・カードの利用明細から算出できる行(Phase 4)。未締めのカードは、利用の途中の合計と過去明細の大きい方
        const sl = whBasis === null ? statementLine(line) : null;
        const sv = sl ? sl.value(nominal) : null;
        let slBasis: string | null = null;
        let slConfidence: Confidence | null = null;
        if (sl && sv) {
          if (sl.kind === "カード" && !sv.closed) {
            if (sv.amount > amount) {
              slBasis = `${monthLabel(addMonths(nominal, -1))}のカードの利用（${mdLabel(BASE)}までの途中の合計）${man(sv.amount)}が過去明細より大きいため利用の合計`;
              amount = sv.amount;
              slConfidence = "最新情報からの算出";
            }
          } else {
            const label = sl.kind === "社会保険料" ? `${monthLabel(nominal)}給与明細の社会保険料（本人＋会社負担、雇用保険料を除く）` : sl.kind === "住民税" ? `${monthLabel(addMonths(nominal, -1))}給与明細の住民税` : `${monthLabel(addMonths(nominal, -1))}のカードの利用明細の合計（月末締め）`;
            slBasis = `${label}${sv.fixed ? "（確定）" : sl.kind === "カード" ? "" : "（未確定）"}${man(sv.amount)}`;
            amount = sv.amount;
            slConfidence = sv.fixed ? "確定予定" : "最新情報からの算出";
          }
        }
        const social = isSocialLine(line);
        // 登録済みの支払と重ねない: 1件で同額に近い、または同じ分類の合計が同額に近い(借入返済の複数口など)
        const near = regNear(date);
        // 銀行明細が同期済みの日(基準日の翌日〜最終同期日)は、同じ摘要の出金が同じ月・同じ時期にあれば実際の出金がわかっている。
        // 処理済みなら登録済みの取引・振替として置いてあるので推計を置かない(金額が少し違っても二重にしない)。未処理なら推計を残す
        const observed =
          date <= SYNC
            ? BANK_OUT_AFTER.filter(
                (t) =>
                  ym(t.date) === month &&
                  (Number(t.date.slice(8, 10)) <= 15) === (line.bucket === "early") &&
                  (line.key.startsWith("D:") ? `D:${descKey(t)}` === line.key : Math.abs(t.amount - line.meanAmount) <= line.meanAmount * 0.03)
              )
            : [];
        if (observed.length > 0 && observed.every((t) => t.status !== 1)) {
          if (caseId === "standard" && inWin(date)) checks.skippedRecurring.push({ month, label: line.label, amount, reason: `基準日より後の銀行明細で処理済み（${observed.map((t) => t.date).join("・")}、登録済みの取引・振替で計上）` });
          ledger.skip(caseId, { date, amount: -amount, type: "定例の出金", period: nominal, confidence: "過去実績による推計", label: `定例の出金（${line.label}）` }, "基準日より後の銀行明細で処理済み（登録済みの取引・振替を優先）");
          continue;
        }
        // 外注の支払(取引先への振込)は定例の出金(口座振替など)と同じ支払にならない。金額が近くても重ねない判定に使わない(2026-12-10:
        // 12月の社会保険料が、近い日の同額に近い外注の支払と重なると判定されて漏れていた)
        // 支払予定(賞与・納税、pclass なし)も登録済みの未決済の取引ではないため使わない(賞与の社会保険料と毎月の社会保険料を取り違えない)
        // 2026-12-11 Phase 2: 定例の出金の支払分類(過去の出金に対応するfreeeの取引の分類)と違う分類の登録済みの支払は、金額が近くても同じ支払としない
        // (休業日の補正で借入返済が1/12になり、1/14のカードの引落し(定例)を同額に近い借入返済と取り違えた)。分類が分からない定例は借入返済とは重ねない
        const lc = legacy ? undefined : lineClass(line);
        const classOk = (c: PayClass | null) => legacy || (lc ? c === lc : c !== "借入返済");
        const single = near.some((e) => (legacy || (e.pclass !== null && e.pclass !== "外注")) && classOk(e.pclass) && Math.abs(-e.amount - amount) <= amount * 0.02);
        // 分類の合計で重ねないのは借入返済・税社保だけ(外注・一般経費は月末一括振込・10日前後の推計の側で差し引く)
        const byClass = new Map<string, number>();
        for (const e of near) if ((e.pclass === "借入返済" || e.pclass === "税・社会保険") && (legacy || !lc || e.pclass === lc)) byClass.set(e.pclass, (byClass.get(e.pclass) ?? 0) + -e.amount);
        const classSum = [...byClass.values()].some((v) => Math.abs(v - amount) <= amount * 0.03);
        // 予測期間の後(補足表示)の分は、社会保険料の支払予定の判定・記録に入れない
        if (social && inWin(date)) {
          socialPlacements.push({ caseId, nominal, date, amount, skipped: single || classSum ? "登録済みの支払と重なるため置かない" : null, line: line.label, history: line.dates });
        }
        if (single || classSum) {
          if (caseId === "standard" && inWin(date)) checks.skippedRecurring.push({ month, label: line.label, amount, reason: single ? "同額に近い登録済みの支払が近い日にあるため" : "同じ分類の登録済みの支払の合計が同額に近いため" });
          ledger.skip(caseId, { date, amount: -amount, type: "定例の出金", period: nominal, confidence: "過去実績による推計", label: `定例の出金（${line.label}）` }, single ? "同額に近い登録済みの支払が近い日にあるため（登録済みを優先）" : "同じ分類の登録済みの支払の合計が同額に近いため（登録済みを優先）");
          continue;
        }
        if (whBasis !== null) {
          // 源泉所得税は納期限(10日)の前に納付している(休業日なら前の営業日。2026年の銀行明細)。口座振替の翌営業日の補正は使わない
          const whDate = previousBusinessDay(dayInMonth(nominal, line.day));
          if (whDate <= BASE || !inWin(whDate)) continue;
          // 還付が給与分の所得税を上回るときは、同じ月に納める賞与の源泉所得税から差し引く(同じ納付書で相殺)。賞与の源泉が無ければ差し引かない
          ev(whDate, -Math.max(0, amount), "出金:源泉所得税(給与分)", "推計・仮定", `源泉所得税（給与分）：${whBasis}`, "当座普通", null, {
            confidence: whConfidence ?? "最新情報からの算出",
            ids: [`withholding:${nominal}`],
            type: "源泉所得税(給与分)",
            period: nominal,
            unique: true,
          });
          if (amount < 0) {
            const bonusWh = E.filter((e) => e.cat === "出金:賞与の源泉所得税" && ym(e.date) === ym(whDate) && e.amount < 0);
            const room = bonusWh.reduce((a, e) => a + -e.amount, 0);
            const offset = Math.min(-amount, room);
            if (offset > 0)
              ev(bonusWh[0].date, offset, "出金:源泉所得税(年末調整の還付の相殺)", "推計・仮定", `年末調整の還付${man(-amount)}のうち、同じ月に納める賞与の源泉所得税から差し引く分`, "当座普通", null, {
                confidence: whConfidence ?? "最新情報からの算出",
                ids: [`withholdingRefundOffset:${nominal}`],
              });
            if (-amount > offset) rec[`withholdingRefundCarry_${nominal}`] = { notOffset: -amount - offset, note: "相殺しきれない還付は翌月以降の納付から差し引く(予測には入れない)" };
          }
          continue;
        }
        if (slBasis !== null && sl) {
          const cat = sl.kind === "社会保険料" ? "出金:社会保険料(給与明細から算出)" : sl.kind === "住民税" ? "出金:住民税(給与明細から算出)" : "出金:カードの引落し(利用明細から算出)";
          ev(date, -amount, cat, "推計・仮定", `${slBasis}（過去の出金と明細の算出額が一致する行）`, "当座普通", null, {
            confidence: slConfidence ?? "最新情報からの算出",
            ids: [`recurring:${line.key}:${line.bucket}:${nominal}`, `${sl.kind}:${nominal}`],
            type: sl.kind,
            period: nominal,
            unique: true,
          });
          continue;
        }
        ev(date, -amount, "出金:定例(過去の銀行明細)", "過去明細(定例)", `過去明細(直近3か月のうち${line.months.length}か月にある出金の${k === "慎重" ? "中央値と直近の月の大きい方" : "中央値"}、${line.label})`, "当座普通", null, {
          ids: [`recurring:${line.key}:${line.bucket}:${nominal}`],
          type: "定例の出金",
          period: nominal,
        });
      }
    }
    for (const td of timeDepositLines) {
      for (const { date } of debitDays(month, td.day, false)) {
        if (!inWin(date)) continue;
        ev(date, -td.amount, "振替:定期積立", "過去明細(定例)", "過去明細(定例。直近3か月の定期への積立)");
        ev(date, td.amount, "振替:定期積立", "過去明細(定例)", "過去明細(定例。直近3か月の定期への積立)", "定期");
      }
    }

    // 10日前後の取引先への振込(未登録分)
    const day10 = nextBusinessDay(dayInMonth(month, 10));
    if (inWin(day10)) {
      const reg = registered("外注", `${month}-01`, `${month}-16`) + registered("一般経費", `${month}-01`, `${month}-16`);
      const lessItems = placedIn(k, `${month}-01`, `${month}-16`);
      const less = lessItems.reduce((s2, x) => s2 + x.unregistered, 0);
      // 振込日まで銀行明細が同期済みで、基準日より後の取引先への振込がすべて処理済みなら、実際の振込は登録済みの取引として
      // 置いてあるので未登録分の推計は置かない(2026-12-10)
      const vendorAfter = BANK_OUT_AFTER.filter((t) => isVendorTxn(t) && t.date.startsWith(month) && Number(t.date.slice(8, 10)) <= 16);
      const observedDone = day10 <= SYNC && vendorAfter.every((t) => t.status !== 1);
      const amount = observedDone ? 0 : Math.max(0, vendorMidMean - reg - less);
      rec[`mid_${month}`] = { vendorMidMean, registered: reg, lessUnregisteredPlacedSamePeriod: less, lessVendors: lessItems.map((x) => x.vendor), amount, observedInBankStatements: observedDone };
      ev(day10, -amount, "出金:外注・一般(10日前後の振込の未登録分)", "推計・仮定",
        `推計(直近3回の1〜16日の取引先への振込(前月末分の繰越を除く)の中央値−同じ支払分類の登録済み${less ? `−同じ期間(1〜16日)に個別に置いた未登録外注(${lessItems.map((x) => x.vendor).join("・")})` : ""})`);
    }

    // 月末一括振込(一般経費と外注を分ける)
    const lb = lastBusinessDayOfMonth(month);
    if (inWin(lb)) {
      const wlo = businessDaysBefore(lb, 2);
      const whi = lastDayOfMonth(month);
      const regGen = registered("一般経費", wlo, whi);
      const regGai = registered("外注", wlo, whi);
      const general = k === "慎重" ? generalStat.max : generalStat.mean;
      ev(lb, -Math.max(0, general - regGen), "出金:一般経費(月末一括振込の未登録分)", "推計・仮定",
        `推計(直近3か月の月末一括振込のうち外注以外の${statLabel}−登録済みの一般経費)`);
      let gaiEst = 0;
      let gaiBasis = "";
      if (isM) {
        gaiEst = regGai;
        gaiBasis = "登録済みの外注のみ(未登録外注は支払日を推定して別に置く)";
      } else if (k === "慎重" && !legacy) {
        // 2026-12-11 Phase 2: 慎重は、直近3か月の最大・平均(標準と同じ)・前年同月の一括振込から一般経費の最大を引いた額のうち最も大きいもの。
        // 前年同月の式だけだと、前年の一括振込に外注がほぼ無い月(一般経費の最大とほぼ同額)で外注が0円になり、標準より少なかった
        const recentMax = max(monthEndGaichu.map((g) => g.amount));
        const prevYear = prevYearBulkTxn ? Math.max(0, prevYearBulkTxn.amount - generalStat.max) : 0;
        gaiEst = Math.max(recentMax, gaichuMeMean, prevYear);
        const pick = gaiEst === recentMax ? "直近3か月の月末期日の外注の支払の最大" : gaiEst === gaichuMeMean ? "直近3か月の月末期日の外注の支払の平均" : `前年${monthLabel(month)}の月末一括振込−一般経費の最大`;
        gaiBasis = `推計(慎重: ${pick}。直近3か月の最大・平均、前年同月の一括振込−一般経費の最大のうち大きい方−登録済みの外注)`;
      } else if (k === "慎重" && prevYearBulkTxn) {
        gaiEst = prevYearBulkTxn.amount - generalStat.max;
        gaiBasis = `推計(慎重: 前年${monthLabel(month)}の月末一括振込−一般経費の最大を外注分とし、登録済みの外注を差し引く)`;
      } else {
        gaiEst = k === "慎重" ? max(monthEndGaichu.map((g) => g.amount)) : gaichuMeMean;
        gaiBasis = `推計(直近3か月の月末期日の外注の支払の${statLabel}−登録済みの外注)`;
      }
      // 個別に置いた未登録外注のうち、同じ月末の支払枠(最終3営業日〜月末)に入るものは、過去平均の外注の推計から引く
      const meItems = isM ? [] : placedIn(k, wlo, whi);
      const meLess = meItems.reduce((s2, x) => s2 + x.unregistered, 0);
      const gaiUnreg = Math.max(0, gaiEst - regGai - meLess);
      if (meLess > 0) gaiBasis += `−同じ月末の支払枠に個別に置いた未登録外注(${meItems.map((x) => x.vendor).join("・")})`;
      // 外注の月末支払は、月末が休業日なら翌営業日(過去実績。登録済みの外注と同じ補正。慎重は翌月になるなら最終営業日)
      const gaiSt = legacy ? { date: lb, shifted: false } : settleDate(lastDayOfMonth(month), "外注", k);
      const gaiDate = gaiSt.shifted ? gaiSt.date : lb;
      if (inWin(gaiDate)) ev(gaiDate, -gaiUnreg, isM ? "出金:外注(未登録)" : "出金:外注(月末の未登録分)", "推計・仮定", `${gaiBasis}${gaiSt.shifted ? settleNote(lastDayOfMonth(month), gaiDate) : ""}`);
      else if (gaiUnreg > 0) {
        if (inAfter(gaiDate))
          A.push({ date: gaiDate, amount: -gaiUnreg, cat: "出金:外注(月末の未登録分)", basis: `${gaiBasis}${settleNote(lastDayOfMonth(month), gaiDate)}`, confidence: "過去実績による推計", shiftedFrom: lastDayOfMonth(month), pclass: "外注", group: "推計・仮定" });
        ledger.skip(caseId, { date: gaiDate, amount: -gaiUnreg, type: "外注", period: month, confidence: "過去実績による推計", label: "外注(月末の未登録分)の推計" }, `月末${lastDayOfMonth(month)}が休業日で、支払は${gaiDate}（予測期間の外）の見込みのため`);
      }
      rec[`bulk_${month}`] = { general, registeredGeneral: regGen, gaichuEstimate: gaiEst, registeredGaichu: regGai, lessUnregisteredPlacedSamePeriod: meLess, unregisteredGaichu: gaiUnreg };
    }

    // Salesforceの原価でfreee未登録の外注を、推定した支払日に個別に置く(根拠は記録の unregisteredGaichu.items)。
    // 標準は支払予定日・支払条件から支払月を推定できたものだけ、慎重はすべて
    for (const x of placedUnreg(k)) {
      if (!inWinX(x.date)) continue;
      ev(x.date, -x.unregistered, "出金:外注(未登録・支払日は推定)", "推計・仮定",
        `仮定(Salesforceの${monthLabel(x.costMonth)}仕入の原価でfreee未登録${x.inStandard ? "" : `。慎重だけに置く理由: ${x.cautiousOnlyReason}`}。支払日の根拠: ${x.payDateBasis}${x.date !== x.payDate ? `。慎重は月内の最終営業日${x.date}に置く` : ""})`, "当座普通", "外注", {
          confidence: "SF予定情報",
          ids: [`sfcost:${x.vendor}:${x.costMonth}`],
          type: "外注",
          period: x.costMonth,
          partner: `${x.costMonth}:${x.vendor}`,
        });
    }
    if (A.length > 0) afterByCase[caseId] = A.map((x) => ({ date: x.date, amount: x.amount, cat: x.cat, basis: x.basis, confidence: x.confidence, ...(x.shiftedFrom ? { shiftedFrom: x.shiftedFrom } : {}) })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.amount - b.amount));
    afterRange[caseId] = { from: addDays(hi, 1), through: afterHi };
    return E.sort((a, b) => (a.date === b.date ? b.amount - a.amount : a.date < b.date ? -1 : 1));
  };

  const run = (month: string, caseId: CaseId, start: Record<Acct, number>) => {
    const E = build(month, caseId);
    const bal = { ...start };
    const rows = E.map((e) => {
      bal[e.acct] += e.amount;
      return { ...e, checking: bal["当座普通"] };
    });
    const eod = new Map<string, number>();
    for (const r of rows) eod.set(r.date, r.checking);
    const low = [...eod.entries()].reduce<[string | null, number]>((m, [d, v]) => (m[0] === null || v < m[1] ? [d, v] : m), [null, start["当座普通"]]);
    let worst = start["当座普通"];
    let b = start["当座普通"];
    for (const d of [...eod.keys()].sort()) {
      const day = E.filter((e) => e.date === d && e.acct === "当座普通");
      worst = Math.min(worst, b + day.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0));
      b += day.reduce((s, e) => s + e.amount, 0);
    }
    const delta = E.filter((e) => e.acct === "当座普通").reduce((s, e) => s + e.amount, 0);
    if (start["当座普通"] + delta !== bal["当座普通"]) throw new Error("検算: 出来事の合計が残高の増減と一致しません");
    return { E, bal, low, worst };
  };

  const baseBal: Record<Acct, number> = { 当座普通: inp.baseBalances.checking, 定期: inp.baseBalances.timeDeposit };
  let dailyStandard: CashEngineOutput["dailyStandard"] = [];
  const dailyByCaseRaw: CashEngineOutput["dailyByCase"][number][] = [];
  const dailyByCase = { push: (x: CashEngineOutput["dailyByCase"][number]) => dailyByCaseRaw.push(x) };
  const cases = (Object.keys(CASES) as CaseId[]).map((caseId) => {
    let start = { ...baseBal };
    const months = [M, N].map((month) => {
      const { E, bal, low, worst } = run(month, caseId, start);
      const byBasis: Record<string, number> = {};
      const byCategory: Record<string, number> = {};
      const byConfidence: Record<string, number> = {};
      for (const e of E) {
        if (e.acct !== "当座普通") continue;
        byBasis[e.group] = (byBasis[e.group] ?? 0) + e.amount;
        byCategory[e.cat] = (byCategory[e.cat] ?? 0) + e.amount;
        byConfidence[e.confidence] = (byConfidence[e.confidence] ?? 0) + e.amount;
      }
      const sum = Object.values(byBasis).reduce((a, b) => a + b, 0);
      if (sum !== bal["当座普通"] - start["当座普通"]) throw new Error("検算: 根拠別の合計が残高の増減と一致しません");
      if (Object.values(byConfidence).reduce((a, b) => a + b, 0) !== sum) throw new Error("検算: 確度別の合計が残高の増減と一致しません");
      dailyByCase.push({ id: caseId, events: E.map(({ date, amount, cat, group, basis, acct, confidence }) => ({ date, amount, cat, group, basis, acct, confidence })) });
      if (caseId === "standard") dailyStandard = [...dailyStandard, ...E.map(({ date, amount, cat, group, basis, acct }) => ({ date, amount, cat, group, basis, acct }))];
      const out = { month, start: start["当座普通"], end: bal["当座普通"], minEndOfDay: { date: low[0], amount: low[1] }, minIntraday: worst, byBasis, byCategory, byConfidence };
      start = bal;
      return out;
    });
    const missingOutflows =
      CASES[caseId].assume === "慎重" && unregisteredGaichu.status === "未取得"
        ? [`未登録外注（Salesforceの${monthLabel(unregisteredGaichu.month)}の仕入でfreee未登録の外注）：未取得のため含めていない`]
        : [];
    // 予測期間の後〜翌営業日の支払(補足。2026-12-11 Phase 6)。最終月の build で集めたもの
    const range = afterRange[caseId];
    const aItems = afterByCase[caseId] ?? [];
    const afterWindow: AfterWindow | undefined =
      !legacy && range
        ? { from: range.from, through: range.through, items: aItems, total: aItems.reduce((s2, x) => s2 + x.amount, 0), balanceAfter: months[1].end + aItems.reduce((s2, x) => s2 + x.amount, 0) }
        : undefined;
    return { id: caseId, label: CASES[caseId].label, ...(missingOutflows.length > 0 ? { missingOutflows } : {}), ...(afterWindow ? { afterWindow } : {}), months };
  });

  // 毎月の社会保険料を支払予定の一覧にも出す(対象月と支払月を分ける。予測には定例の出金として既に入っているため置き直さない)
  if (!legacy) {
    for (const nominal of [...new Set(socialPlacements.map((p) => p.nominal))].sort()) {
      const std = socialPlacements.find((p) => p.caseId === "standard" && p.nominal === nominal) ?? null;
      const cau = socialPlacements.find((p) => p.caseId === "cautious" && p.nominal === nominal) ?? null;
      const any = std ?? cau;
      if (!any) continue;
      const nominalDue = nextBusinessDay(lastDayOfMonth(nominal));
      const reg = inp.expenseDeals.filter((d) => isSocialDeal(d) && asof(d) > 0 && ym(d.issueDate) === nominal && Number(d.issueDate.slice(8, 10)) > 15);
      const regSum = reg.reduce((s2, d) => s2 + asof(d), 0);
      const regDue = reg.find((d) => d.dueDate)?.dueDate ?? null;
      const histText = any.history.join("・");
      const stdDate = std?.date ?? nominalDue;
      schedule.items.push({
        id: `monthlySocialInsurance-${nominal}`,
        kind: "社会保険料",
        category: "出金:定例(過去の銀行明細)",
        label: "毎月の社会保険料（本人負担＋会社負担、口座振替）",
        targetPeriod: `${monthLabel(addMonths(nominal, -1))}分の保険料（${monthLabel(nominal)}末納付）`,
        payDate: stdDate,
        dueDate: lastDayOfMonth(nominal),
        cautiousPayDate: cau?.date ?? stdDate,
        amount: std?.amount ?? cau?.amount ?? null,
        amountStatus: "推計",
        dateStatus: "推計",
        source: `過去の銀行明細の口座振替（${any.line}、${histText}）の中央値${reg.length > 0 ? `。${monthLabel(nominal)}発生の登録済み取引${reg.length}件 ${regSum.toLocaleString("ja-JP")}円（期日${regDue ?? "なし"}）あり` : ""}`,
        basis: `慎重は直近の月との大きい方 ${(cau?.amount ?? 0).toLocaleString("ja-JP")}円`,
        dateBasis: `引落日は過去の銀行明細の実績（${histText}：月末、休業日は翌営業日）に合わせる${
          regDue ? `。登録済み取引の期日${regDue}は過去の実際の引落日（月末）と一致しないため使わない` : ""
        }。${
          std && cau && std.date !== cau.date
            ? `標準${std.date}・慎重${cau.date}`
            : !std && cau
              ? `標準は月末（${lastDayOfMonth(nominal)}）が休業日のため翌営業日${nominalDue}（予測期間外）。慎重は予測の最終月の月末の引落を月内の前の営業日${cau.date}に置く`
              : "標準・慎重とも同じ日"
        }${std?.skipped ? `。${std.skipped}` : ""}`,
        inForecastMonth: std && !std.skipped ? ym(std.date) : null,
        forecastNote: std && !std.skipped ? "予測に計上（過去明細の定例の出金として）" : cau && !cau.skipped ? `標準は予測期間外（${nominalDue}）。慎重だけ${cau.date}に計上` : "予測に含めない",
        placedByRecurring: true,
      });
    }
    schedule.items.sort((a, b) => (a.payDate === b.payDate ? 0 : a.payDate < b.payDate ? -1 : 1));
  }

  const stdIncome = incomeFor("standard");
  const yearEndDay = `${N.slice(0, 4)}-12-31`;
  const dec31Receipts = {
    sfAdded: stdIncome.filter((e) => e.date === yearEndDay && e.sfKind).reduce((s, e) => s + e.amount, 0),
    sfAddedStandardKinds: stdIncome.filter((e) => e.date === yearEndDay && e.sfKind && includeSf["標準"].N.includes(e.sfKind)).reduce((s, e) => s + e.amount, 0),
    freeeUnsettled: inp.incomeDeals.filter((d) => d.issueDate <= BASE && asof(d) > 0 && d.dueDate === yearEndDay).reduce((s, d) => s + asof(d), 0),
  };

  const std = applied.standard ?? {};
  const cau = applied.cautious ?? {};
  const sumOf = (xs: unknown) => (Array.isArray(xs) ? xs.reduce((s: number, x: { amount: number }) => s + x.amount, 0) : 0);
  const sfMoved = (std.sfMoved as { amount: number; from: string; to: string }[]) ?? [];
  const notesMoved = (std.notes as { amount: number; due: string; assumedCashMonth: string }[]) ?? [];
  const lateSlip = (cau.lateSlip as { amount: number; due: string; assumedDate: string }[]) ?? [];
  const yearEndRelevant = N.slice(5) === "12";

  const notes = {
    basis: [
      `起点（${BASE}）は銀行明細の最終日。当座・普通預金${man(inp.baseBalances.checking)}・定期預金${man(inp.baseBalances.timeDeposit)}・現金${man(inp.baseBalances.cash)}（freeeの試算表の基準日時点の現金・預金の残高）`,
      "登録済み：freeeの未決済の売上・支払（基準日時点。基準日より後の決済は戻して数えた）と、給与明細の振込額（経費精算を含む）",
      `SF予定：freeeに未登録で、Salesforceに入金予定日があるもの。SF補完：入金予定日が空欄・請求日より前のものを請求翌月末で補ったもの（標準の${monthLabel(N)}だけに含める）`,
      `過去明細（定例）：直近3か月（${H.map(monthLabel).join("・")}）の銀行明細で、同じ摘要（摘要が番号だけのものは金額）の出金が2か月以上あるものの月ごとの合計の中央値（慎重は中央値と直近の月の大きい方）。口座振替は休業日なら翌営業日（月末の引落は翌月にずれる。慎重は予測の最終月の月末分を月内に置く）。同額に近い登録済みの支払が近い日にあるものは数えない（${checks.skippedRecurring.length}件）`,
      `自社振替：同日・同額・入出金が逆・別口座で、freeeの振替記録があるものだけを除外。当月の基準日までは確認済み${checks.ownTransfers.confirmed}件・保留${checks.ownTransfers.pending}件`,
      `月末一括振込：直近3か月の月末（最終3営業日）の最大の振込を、同日の外注の支払と一般経費に分けて推計し、それぞれ同じ分類の登録済み支払だけを差し引く（${bulkParts
        .map((b) => `${mdLabel(b.date)} ${man(b.bulk)}＝外注${man(b.gaichu)}＋一般${man(b.general)}`)
        .join("、")}）`,
      "経費精算：給与明細の振込額に含まれる。支給日期日で登録済みの経費精算の支払が明細の経費精算と同額なら、給与と重複させない",
      `入金照合：Salesforce確定案件（確度A・前月以降の請求）をfreeeの売上取引と取引先・請求月・金額で照合。曖昧なものは「判定保留（曖昧）」として予測に加えない`,
    ],
    estimates: [
      `給与：振込日は支給日の${payOffset}営業日前（直近の振込から推定）。振込と明細の差は直近3か月の平均${man(gapStat.mean)}（慎重は最大${man(gapStat.max)}${prevYearGap ? `、前年${monthLabel(N)}の差${man(prevYearGap.gap)}を含む` : ""}）。下書きの明細には直近3か月の経費精算の平均${man(recentExpense)}を加える`,
      `一般経費（月末一括振込の未登録分）：外注以外の平均${man(generalStat.mean)}（慎重は最大${man(generalStat.max)}）−登録済みの一般経費`,
      `外注：${monthLabel(M)}末は登録済みのみ。Salesforceの${monthLabel(unregisteredGaichu.month)}仕入でfreee未登録の外注${unregisteredGaichu.status === "未取得" ? "は、Salesforceの原価を取得できず未取得（慎重ケースはこの支出を含めていない）" : `${man(unregisteredGaichu.amount ?? 0)}（${unregisteredGaichu.vendors}社・原価${unregisteredGaichu.lines}件。同じ仕入月で照合し、前後の月のfreee取引は同じ支払先・同額のものだけ同一の支払と推定して差し引く）は、支払予定日→支払先の支払条件→freeeの同じ支払先の支払実績→翌月末の順で推定した日に個別に置く。標準は支払予定日・支払条件から支払月を推定できたもの（${man(unregisteredGaichu.items.filter((x) => x.inStandard).reduce((s2, x) => s2 + x.unregistered, 0))}）、慎重はすべて${unregisteredGaichu.termsReadable ? "" : "（Salesforceの支払予定日・支払条件は読めないため、標準には置かない）"}`}。個別に置いた分は、同じ月の同じ支払枠（1〜16日、または月末の最終3営業日〜月末）の過去平均の推計から引く。${monthLabel(N)}末の外注は直近3か月の月末期日の外注の平均${man(gaichuMeMean)}−登録済み（慎重は${prevYearBulkTxn ? `前年${monthLabel(N)}の月末一括振込${man(prevYearBulkTxn.amount)}−一般経費の最大` : "最大"}）`,

      `10日前後の取引先への振込：直近3回の1〜16日の振込（前月末分の繰越を除く）の中央値${man(vendorMidMean)}−登録済み`,
      "賞与：支払済み＞確定の賞与明細＞未確定の賞与明細＞最新の給与明細の基本給＋役員報酬×1か月（慎重は明細の無い推計を＋10%）。振込（手取り）・源泉所得税（翌月10日）・社会保険料（本人＋会社負担、翌月末）を別の日に置く",
      "納税：消費税の中間納付（freeeの前期の納付実績から算定。経理資料（PDF）の額は使わない）・法人税等・労働保険は、予測期間内の分だけ日別予測に置く。期間外・金額未確定のものは「今後の主な支払予定」に出す",
      ...(sfMoved.length > 0
        ? [`仮定（確定情報ではない）：Salesforceの追加分のうち、請求日と入金予定日が同じ${sfMoved.length}件（${sfMoved.map((x) => man(x.amount)).join("、")}）は、請求の翌月末に入金と置く。移動先の月に同じ取引先の同額のfreee取引が無いことを確認（二重に数えない）`]
        : []),
      ...(notesMoved.length > 0
        ? [`仮定（確定情報ではない）：電子債権で決済する取引先の売上（${notesMoved.map((x) => `${mdLabel(x.due)}期日 ${man(x.amount)}`).join("、")}）は、期日前後に電子債権で受け取り約2か月後に現金化すると置き、予測期間に入れない`]
        : []),
      ...(lateSlip.length > 0 ? [`慎重の仮定：月末期日の入金を大きく遅れた実績と期日超過の未入金がある取引先の${monthLabel(M)}期日分（${man(sumOf(lateSlip))}）を${mdLabel(lateSlip[0].assumedDate)}へずらす`] : []),
      ...(yearEndRelevant
        ? [`年末：標準・慎重は12/31予定の入出金を前の営業日に寄せる。「年末入金が翌年へずれる」は12/31予定の入金（Salesforce ${man(dec31Receipts.sfAddedStandardKinds)}・freee ${man(dec31Receipts.freeeUnsettled)}）を翌年に回す`]
        : []),
    ],
    limits: [
      "ケースの違いは、確認した条件を置き換えた比較であり、未把握の支出や入金の遅れを含む予測誤差の範囲ではない",
      "定例の出金は過去3か月の銀行明細の型から置いたもので、その月だけの支払（税の納付など）は含まない。賞与・消費税・法人税等・労働保険は支払予定として別に置く（金額未確定のものは含まない）",
      "同じ取引先・同じ月に同額の案件が複数あるとき、どのfreee取引と対応するかは件数で割り当てている（判定の合計額は変わらない）",
      "日末残高は同じ日の入金と出金の順序に依存しない。同じ日の出金がすべて入金より先に起きたと仮定した最低は「支払先行を仮定した参考最低残高」として詳細に示す（実際の入出金の順序は確認していない）",
      "PDF（経理報告・資金繰り表）の数値は計算に使っていない",
    ],
  };

  // ---------- 経理資料との比較用残高(2026-12-11 Phase 5) ----------
  // 経理の収支予定表は納税用の口座を含めていない。口座を名前・番号で決め打ちせず、直近12か月の動きが
  // 「入金は自社の口座からの振替・定期の満期・利息だけ、出金は税金の支払だけ」の預金口座を納税用とみなす。残高はfreeeの明細残高から基準日に戻す
  const comparison: CashComparison = (() => {
    const rule = "直近12か月の入金が自社の口座からの振替・定期の満期・利息だけで、出金が税金の支払だけの預金口座を、経理資料と同じ範囲にするため除く（基準日の残高を一律に差し引く。予測期間中の口座の動きは見込まない）";
    if (legacy) return { excludedAccounts: [], total: 0, rule };
    const from = addDays(BASE, -365);
    const out: CashComparison["excludedAccounts"] = [];
    for (const w of inp.walletables.filter((x) => x.type === "bank_account" && typeof x.lastBalance === "number")) {
      const ts = inp.walletTxns.filter((t) => t.walletableId === w.id && t.date >= from && t.date <= BASE);
      const ins = ts.filter((t) => t.entrySide === "income");
      const outs = ts.filter((t) => t.entrySide === "expense");
      if (ins.length < 3 || outs.length < 1) continue;
      const paidBy = (t: RfWalletTxn, deals: RfDeal[]) => deals.find((d) => d.payments.some((p) => p.date === t.date && p.amount === t.amount && p.walletableId === w.id));
      const inOk = ins.every((t) => isOwnMove(t) || isTimeDepositDesc(t) || paidBy(t, inp.incomeDeals) !== undefined || inp.transfers.some((x) => x.toWalletableId === w.id && x.date === t.date && x.amount === t.amount));
      const outOk = outs.every((t) => {
        const d = paidBy(t, inp.expenseDeals);
        // 税金の支払: 科目がすべて税金(仮払税金・未払消費税等・未払法人税等・租税公課など)
        return d !== undefined && d.details.length > 0 && d.details.every((x) => x.accountName.includes("税"));
      });
      if (!inOk || !outOk) continue;
      const after = inp.walletTxns.filter((t) => t.walletableId === w.id && t.date > BASE).reduce((a, t) => a + (t.entrySide === "income" ? t.amount : -t.amount), 0);
      out.push({ name: w.name, balanceAtBase: (w.lastBalance as number) - after });
    }
    return { excludedAccounts: out, total: out.reduce((a, x) => a + x.balanceAtBase, 0), rule };
  })();

  return {
    comparison,
    baseDate: BASE,
    months: [M, N],
    startBalances: inp.baseBalances,
    cases,
    dec31Receipts,
    checks: {
      // 基準日の翌日〜銀行明細の最終同期日(2026-12-10): 日別予測に置いた入出金と、実際の銀行明細(処理済み・未処理)。
      // 起点にも予測にも入らない入出金・重複が無いかを、記録だけで照合するため(口座間の振替は銀行明細の合計で相殺される)
      postBase: (() => {
        const through = inp.bankStatementsThrough ?? BASE;
        const placed = dailyStandard.filter((e) => e.date > BASE && e.date <= through).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        const bank = inp.walletTxns.filter((t) => t.walletableType === "bank_account" && t.date > BASE && t.date <= through);
        const signed = (t: RfWalletTxn) => (t.entrySide === "income" ? t.amount : -t.amount);
        return {
          from: BASE,
          through,
          placed: placed.map(({ date, amount, cat, group, basis }) => ({ date, amount, cat, group, basis })),
          placedTotal: placed.reduce((a, e) => a + e.amount, 0),
          bankProcessed: bank.filter((t) => t.status !== 1).reduce((a, t) => a + signed(t), 0),
          bankUnprocessed: bank.filter((t) => t.status === 1).map((t) => ({ date: t.date, amount: signed(t), walletableId: t.walletableId })),
        };
      })(),
      // 確度と重複の確認(2026-12-11)。取引先名・IDは残さず、件数・金額・理由だけ
      dedupe: {
        confidenceOrder: CONFIDENCE_ORDER,
        skipped: summarizeSkips(ledger.skipped),
        near: ledger.near.map(({ scope, type, period, candidateAmount, existingAmount }) => ({ case: scope, type, period, candidateAmount, existingAmount })),
        collisions: ledger.collisions.map(({ scope, labels }) => ({ case: scope, labels })),
      },
      // 休業日の期日を補正した取引(ケース・種類・期日・決済日・金額)。取引先名は残さない
      businessDayShifts: checks.businessDayShifts,
      ownTransfers: checks.ownTransfers,
      excludedFromBulk: [...checks.excludedFromBulk.entries()].map(([key, amount]) => {
        const [c, m, cls] = key.split("\u0000");
        return { case: c, month: m, class: cls, amount };
      }),
      bulkReference: bulkParts.map((b) => ({ date: b.date, bulk: b.bulk, byClass: { 外注: b.gaichu, 一般経費: b.general }, bulkClassesTotal: b.bulk })),
      payrollDecember: PAY[N] ?? null,
      adjustments: {
        bulkParts,
        monthEndGaichu,
        payrollGaps: gaps,
        prevYearGap,
        payrollOffsetBusinessDays: payOffset,
        vendorMid,
        generalBulk: generalStat,
        gaichuMonthEndMean: gaichuMeMean,
        payrollGap: gapStat,
        recentExpense,
        prevYearBulk: prevYearBulkTxn ? { date: prevYearBulkTxn.date, amount: prevYearBulkTxn.amount } : null,
        recurring: recurring.map((r) => ({ label: r.label, bucket: r.bucket, day: r.day, months: r.months, meanAmount: r.meanAmount, maxAmount: r.maxAmount })),
        timeDeposit: timeDepositLines,
        skippedRecurring: checks.skippedRecurring,
        notesPartnerCount: notesPartners.size,
        latePartnerCount: lateLag.size,
        unregisteredGaichu,
        unregisteredGaichuCurrent,
        byCase: applied,
      },
    },
    notes,
    paymentSchedule: schedule,
    withholdingOther: withholdingLine ? withholdingLine.f!.other : null,
    dailyStandard,
    dailyByCase: mergeDaily(dailyByCaseRaw),
  };
}

/** 月ごとに分かれた日別の出来事をケースごとにまとめる */
function mergeDaily(xs: CashEngineOutput["dailyByCase"]): CashEngineOutput["dailyByCase"] {
  const by = new Map<CaseId, CashEngineOutput["dailyByCase"][number]["events"]>();
  for (const x of xs) by.set(x.id, [...(by.get(x.id) ?? []), ...x.events]);
  return [...by.entries()].map(([id, events]) => ({ id, events }));
}

/** 重複として置かなかった出来事を、ケース・月・種類・理由ごとに集計する(取引先名を残さない) */
function summarizeSkips(xs: DedupeLedger["skipped"]) {
  const by = new Map<string, { case: string; month: string; type: string; label: string; reason: string; keptConfidence: Confidence | null; count: number; amount: number }>();
  for (const x of xs) {
    const month = x.date.slice(0, 7);
    const key = [x.scope, month, x.type, x.label, x.reason].join("\u0000");
    const e = by.get(key) ?? { case: x.scope, month, type: x.type, label: x.label, reason: x.reason, keptConfidence: x.keptConfidence, count: 0, amount: 0 };
    e.count += 1;
    e.amount += x.amount;
    by.set(key, e);
  }
  return [...by.values()].sort((a, b) => (a.case === b.case ? (a.month === b.month ? a.type.localeCompare(b.type) : a.month < b.month ? -1 : 1) : a.case < b.case ? -1 : 1));
}

