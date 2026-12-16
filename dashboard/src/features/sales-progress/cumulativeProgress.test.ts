import { describe, expect, it } from "vitest";
import type { MonthlyProgress } from "@/domain/types";
import { FISCAL_MONTH_ORDER } from "@/config/fiscalPeriods";
import { buildCumulativeProgress } from "./cumulativeProgress";

function rows(values: (number | null)[], target = 100): MonthlyProgress[] {
  return FISCAL_MONTH_ORDER.map((month, i) => ({
    crId: "ALL",
    kind: "order",
    month,
    sales: null,
    grossProfit: values[i] ?? null,
    targetGrossProfit: target,
    achievementRate: null,
  }));
}

describe("buildCumulativeProgress", () => {
  it("9月始まりで今期・前期・目標を累計する", () => {
    const points = buildCumulativeProgress(rows([10, 20, 30]), rows(Array(12).fill(5), 0));
    expect(points.map((p) => p.month)).toEqual(FISCAL_MONTH_ORDER);
    expect(points.slice(0, 3).map((p) => p.current)).toEqual([10, 30, 60]);
    expect(points[11].previous).toBe(60);
    expect(points[11].target).toBe(1200);
  });

  it("途中の未入力月は前月の累計を引き継ぎ、最後の入力月より後はnullにする", () => {
    const points = buildCumulativeProgress(rows([10, null, 30]), []);
    expect(points.slice(0, 4).map((p) => p.current)).toEqual([10, 10, 40, null]);
    expect(points.every((p) => p.previous === null)).toBe(true);
  });

  it("達成率は今期累計÷目標累計(小数1桁)。今期の累計が無い月・目標0円はnull", () => {
    const points = buildCumulativeProgress(rows([50, 75.55]), []);
    expect(points.slice(0, 3).map((p) => p.achievementRate)).toEqual([50, 62.8, null]);
    expect(buildCumulativeProgress(rows([50], 0), [])[0].achievementRate).toBeNull();
  });
});
