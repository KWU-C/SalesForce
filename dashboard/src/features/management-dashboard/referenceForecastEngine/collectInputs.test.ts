import { describe, expect, it } from "vitest";
import { determineForecastBase, ReferenceForecastInputError } from "./collectInputs";

const t = (date: string, status: number, walletableType = "bank_account") => ({ date, status, walletableType });

describe("予測の基準日(未処理の銀行明細が無いことを確認できる最後の日)", () => {
  it("未処理が無ければ銀行明細の最終同期日", () => {
    expect(determineForecastBase([t("2026-12-08", 2), t("2026-12-10", 2)], "2026-12-10")).toMatchObject({ base: "2026-12-10", statementsThrough: "2026-12-10", firstUnprocessed: null });
  });
  it("未処理があれば最も古い未処理の明細の前日。最終同期日とは別に返す。カードの未処理は見ない", () => {
    const r = determineForecastBase([t("2026-12-03", 2), t("2026-12-04", 1), t("2026-12-10", 1), t("2026-12-01", 1, "credit_card")], "2026-12-10");
    expect(r).toMatchObject({ base: "2026-12-03", statementsThrough: "2026-12-10", firstUnprocessed: "2026-12-04", unprocessedCount: 2 });
  });
  it("未処理のうち積金・定期の入金を満期とみられる入金として返す(出金・他の入金は含めない)", () => {
    const r = determineForecastBase(
      [
        t("2026-12-03", 2),
        { ...t("2026-12-04", 1), entrySide: "income", amount: 6_006_930, description: "ﾂﾐｷﾝ ﾏﾝｷ" },
        { ...t("2026-12-05", 1), entrySide: "expense", amount: 500_000, description: "ﾂﾐｷﾝ" },
        { ...t("2026-12-06", 1), entrySide: "income", amount: 100_000, description: "ﾌﾘｺﾐ ｶ)ABC" },
      ],
      "2026-12-10"
    );
    expect(r.timeDepositInflows).toEqual([{ date: "2026-12-04", amount: 6_006_930, description: "ﾂﾐｷﾝ ﾏﾝｷ" }]);
  });
  it("未処理が前月より前から残っていれば決められない(記録を保存しない)", () => {
    expect(() => determineForecastBase([t("2026-10-20", 1), t("2026-12-10", 2)], "2026-12-10")).toThrow(ReferenceForecastInputError);
  });
});
