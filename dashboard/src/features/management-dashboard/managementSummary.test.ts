import { describe, expect, it } from "vitest";
import { buildManagementSummaryRows } from "./managementSummary";
import { targetMonth } from "./overviewComparison";
import type { MonthlyPerformanceSnapshot } from "./monthlyPerformance";

// 金額はすべて架空
const snap = (fiscalYear: number, month: number, revenue: number, fetchedAt: string) =>
  ({ fiscalYear, month, revenue, grossProfit: 0, operatingProfit: revenue / 10, ordinaryProfit: revenue / 5, fetchedAt: new Date(fetchedAt) }) as unknown as MonthlyPerformanceSnapshot;

describe("経営サマリーの行", () => {
  const term = targetMonth(50, 9).term;
  const fy = targetMonth(term, 9).fiscalYear;
  const snaps = [snap(fy, 9, 1_000, "2026-10-05T00:00:00Z"), snap(fy, 10, 2_000, "2026-11-05T00:00:00Z"), snap(fy, 11, 3_000, "2026-12-05T00:00:00Z")];
  const lookup = (y: number, m: number) => snaps.find((s) => s.fiscalYear === y && s.month === m) ?? null;

  it("9月 実績・9月～10月 実績・9月～11月 予測・9月～12月 予測。実績はfreeeの取得値の累計、予測は未計算", () => {
    const rows = buildManagementSummaryRows({
      actualThrough: targetMonth(term, 10),
      currentMonth: targetMonth(term, 12),
      lookup,
      plForecastUnavailableReason: "未計算の理由",
    });
    expect(rows.map((r) => [r.periodLabel, r.kind, r.amounts?.revenue ?? null])).toEqual([
      ["9月", "actual", 1_000],
      ["9月～10月", "actual", 3_000],
      ["9月～11月", "forecast", null],
      ["9月～12月", "forecast", null],
    ]);
    expect(rows[1].fetchedFrom?.toISOString()).toBe("2026-10-05T00:00:00.000Z");
    expect(rows[1].fetchedTo?.toISOString()).toBe("2026-11-05T00:00:00.000Z");
    expect(rows[2].note).toBe("未計算の理由");
  });

  it("実績の最終月が無ければ予測の行だけ", () => {
    const rows = buildManagementSummaryRows({ actualThrough: null, currentMonth: targetMonth(term, 10), lookup, plForecastUnavailableReason: "x" });
    expect(rows.map((r) => r.kind)).toEqual(["forecast", "forecast"]);
  });

  it("売上高累計の対目標: 年間の売上目標を月割りにして期首からの月数を掛けた目標との差。予測が未計算なら対目標も未計算", () => {
    // 目標なし(未設定)なら対目標を出さない
    const none = buildManagementSummaryRows({ actualThrough: targetMonth(term, 10), currentMonth: targetMonth(term, 11), lookup, plForecastUnavailableReason: "未計算" });
    expect(none.map((r) => [r.revenueTarget, r.revenueVsTarget])).toEqual([[null, null], [null, null], [null, null]]);
    // 年間目標(架空) 100,000 → 1か月分 8,333、2か月分 16,667(四捨五入)
    const rows = buildManagementSummaryRows({ actualThrough: targetMonth(term, 10), currentMonth: targetMonth(term, 11), lookup, plForecastUnavailableReason: "未計算", annualRevenueTarget: 100_000 });
    expect(rows.map((r) => [r.monthsFromStart, r.revenueTarget, r.revenueVsTarget])).toEqual([
      [1, 8_333, 1_000 - 8_333],
      [2, 16_667, 3_000 - 16_667],
      [3, 25_000, null],
    ]);
  });
});
