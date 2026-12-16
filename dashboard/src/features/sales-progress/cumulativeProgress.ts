import type { MonthlyProgress } from "@/domain/types";
import { FISCAL_MONTH_ORDER } from "@/config/fiscalPeriods";

export interface CumulativeProgressPoint {
  /** 暦月 */
  month: number;
  /** 期首からの粗利累計。最後に入力のある月より後はnull(線を止める) */
  current: number | null;
  previous: number | null;
  /** 期首からの粗利目標累計 */
  target: number;
}

/**
 * 期首(9月)から各月までの粗利累計。途中の未入力月は加算せず前月の累計を引き継ぎ、
 * 最後に入力のある月より後はnullにする(データの無い月へ横ばいの線を伸ばさない)。
 */
function cumulativeGrossProfit(rows: MonthlyProgress[]): (number | null)[] {
  const values = FISCAL_MONTH_ORDER.map(
    (month) => rows.find((r) => r.month === month)?.grossProfit ?? null
  );
  const lastEntered = values.findLastIndex((v) => v !== null);
  let sum = 0;
  return values.map((v, i) => {
    sum += v ?? 0;
    return i <= lastEntered ? sum : null;
  });
}

/** 累計進捗グラフ(今期・前期・目標)用のデータ */
export function buildCumulativeProgress(
  current: MonthlyProgress[],
  previous: MonthlyProgress[]
): CumulativeProgressPoint[] {
  const currentTotals = cumulativeGrossProfit(current);
  const previousTotals = cumulativeGrossProfit(previous);
  let target = 0;
  return FISCAL_MONTH_ORDER.map((month, i) => {
    target += current.find((r) => r.month === month)?.targetGrossProfit ?? 0;
    return { month, current: currentTotals[i], previous: previousTotals[i], target };
  });
}
