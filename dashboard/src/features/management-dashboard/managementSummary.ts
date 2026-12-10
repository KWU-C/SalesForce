import { FISCAL_MONTH_ORDER } from "@/config/fiscalPeriods";
import { summarizePerformanceColumn, targetMonth } from "./overviewComparison";
import type { PerformanceLookup, TargetMonth } from "./overviewComparison";

/**
 * 経営サマリー(2026-12-10、ユーザー指定)。行は「9月 実績」「9月～10月 実績」…「9月～X月 予測」。
 * - 根拠はfreee(月次業績の取得値)・Salesforceと、明示した推計ルールだけ。経理資料(PDF)の値は使わない
 * - 実績: 期首〜経理確認済みの月(指定が無い間は仕掛品振替が確認できた月)までの各月の累計。freeeの取得値と取得日時を出す
 * - 予測: その翌月〜当月の累計(損益予測)。損益予測を計算する仕組みが無い間は「未計算」とし、古い参考試算や他の資料で埋めない
 */
export interface SummaryAmounts {
  revenue: number | null;
  ordinaryProfit: number | null;
  operatingProfit: number | null;
}

export interface SummaryRow {
  /** 例: 9月 / 9月～10月 */
  periodLabel: string;
  kind: "actual" | "forecast";
  throughMonth: string;
  /** 予測は損益予測が未計算なら null */
  amounts: SummaryAmounts | null;
  /** freeeの取得日時の範囲(実績)。無ければ null */
  fetchedFrom: Date | null;
  fetchedTo: Date | null;
  /** 欠けた月(実績)・未計算の理由(予測) */
  note: string | null;
}

export function buildManagementSummaryRows(input: {
  /** 実績の最終月。無ければ実績行を作らず、予測行は期首から */
  actualThrough: TargetMonth | null;
  /** 当月(予測の最終月) */
  currentMonth: TargetMonth;
  lookup: PerformanceLookup;
  /** 損益予測が使えない理由(使えるようになるまでは常に指定) */
  plForecastUnavailableReason: string;
}): SummaryRow[] {
  const { actualThrough, currentMonth, lookup, plForecastUnavailableReason } = input;
  const term = currentMonth.term;
  const order = FISCAL_MONTH_ORDER;
  const startLabel = `${order[0]}月`;
  const label = (m: number) => (m === order[0] ? startLabel : `${startLabel}～${m}月`);
  const rows: SummaryRow[] = [];
  const actualIdx = actualThrough && actualThrough.term === term ? order.indexOf(actualThrough.month) : -1;
  const currentIdx = order.indexOf(currentMonth.month);
  for (let i = 0; i <= Math.max(actualIdx, currentIdx); i++) {
    const t = targetMonth(term, order[i]);
    if (i <= actualIdx) {
      const c = summarizePerformanceColumn(t, lookup, { requireMonthEnd: true });
      rows.push({
        periodLabel: label(t.month),
        kind: "actual",
        throughMonth: t.key,
        amounts: { revenue: c.amounts.revenue.current, ordinaryProfit: c.amounts.ordinaryProfit.current, operatingProfit: c.amounts.operatingProfit.current },
        fetchedFrom: c.fetchedFrom,
        fetchedTo: c.fetchedTo,
        note: c.missingMonths.length > 0 ? `${c.missingMonths.join("・")}月の月末後のfreee取得値が無いため未取得` : null,
      });
    } else {
      rows.push({ periodLabel: label(t.month), kind: "forecast", throughMonth: t.key, amounts: null, fetchedFrom: null, fetchedTo: null, note: plForecastUnavailableReason });
    }
  }
  return rows;
}
