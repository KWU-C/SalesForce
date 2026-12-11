// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FundSummaryDetailSection, FundSummarySection, PaymentReserveSection, PaymentScheduleSection } from "./FundSummarySection";
import { buildActualRow, buildForecastState } from "./fundSummary";
import { targetMonth } from "./overviewComparison";
import { fixtureRecord } from "./referenceForecast.fixture";
import type { ReferenceScheduledPayment } from "./referenceForecast";

afterEach(cleanup);

describe("納税・賞与の支払見込額（参考）", () => {
  it("予測への反映を月末予測ごとの列に分け、含まれる支払は控除しない", () => {
    render(<PaymentReserveSection record={fixtureRecord()} />);
    expect(screen.getByRole("columnheader", { name: "11月末予測" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "12月末予測" })).toBeTruthy();
    const bonusRow = screen.getByText("bonusNet").closest("tr");
    const cells = Array.from(bonusRow?.querySelectorAll("td") ?? []).map((c) => c.textContent);
    expect(cells.slice(-2)).toEqual(["含まない → 控除", "含む（控除しない）"]);
  });

  it("控除後は「将来支払控除後」とし、準備額控除後と別の計算であることを示し、資金余力として出さず、未算入の項目をすぐ下に出す", () => {
    render(<PaymentReserveSection record={{ ...fixtureRecord(), paymentReserve: { ...fixtureRecord().paymentReserve!, notIncluded: ["会社負担の社会保険料"] } }} />);
    expect(screen.getByText("将来支払控除後（当座・普通預金、標準ケース）")).toBeTruthy();
    expect(screen.getByText(/概要の「準備額控除後」とは別の計算です/)).toBeTruthy();
    expect(screen.queryByText(/^資金余力/)).toBeNull();
    expect(screen.getByText("将来支払控除後に算入していない支払")).toBeTruthy();
    expect(screen.getByText("会社負担の社会保険料")).toBeTruthy();
  });

  it("支払見込額の計算日時・データ取得日時と、月末予測の計算日時を分けて出す", () => {
    render(<PaymentReserveSection record={fixtureRecord()} />);
    expect(screen.getByText(/^支払見込額の計算日時：2026-11-17 15:00／データ取得日時（freee）：/)).toBeTruthy();
    expect(screen.getByText("将来支払控除後に使う月末予測の計算日時：2026-11-17 09:14（支払見込額の追加時に予測は再計算していない）")).toBeTruthy();
  });
});

// 月末後に取得した借入状況(実績の月の短期借入控除はこの値を使う)
function loan(fiscalYear: number, month: number, shortTerm: number) {
  return {
    fiscalYear,
    month,
    fetchedAt: new Date("2026-11-16T08:00:00Z"),
    lines: [{ key: "shortTerm" as const, label: "短期借入金", openingBalance: 0, currentBalance: shortTerm, newBorrowing: 0, repayment: 0 }],
    totalOpening: 0,
    totalCurrent: shortTerm,
    totalNewBorrowing: 0,
    totalRepayment: 0,
    netChange: 0,
  };
}

function fundProps() {
  const now = new Date("2026-11-17T00:00:00Z");
  const snap = (cs: number, td: number) => ({ cashClosing: cs + td + 5, checkingSavingsClosing: cs, timeDepositClosing: td, cashOnHandClosing: 5, fetchedAt: new Date("2026-11-16T08:00:00Z") });
  return {
    actualRows: [
      buildActualRow(targetMonth(50, 9), snap(1500, 480), now, loan(2026, 9, 800)),
      buildActualRow(targetMonth(50, 10), snap(1200, 490), now, loan(2026, 10, 800)),
    ],
    forecast: buildForecastState(fixtureRecord(), targetMonth(50, 11)),
    record: fixtureRecord(),
  };
}

describe("資金サマリー（概要の主表）", () => {
  it("経理資料の資金繰り表に倣い、月ごとに月末残高・準備額・準備額控除後の3行、列は控除後の預金総合計・当座普通・短期借入控除・定期", () => {
    render(<FundSummarySection {...fundProps()} />);
    for (const name of ["預金総合計（差引）", "当座・普通預金", "短期借入控除", "定期預金"]) {
      expect(screen.getByRole("columnheader", { name })).toBeTruthy();
    }
    const groups = screen.getAllByRole("rowheader").map((h) => h.textContent);
    expect(groups).toEqual(["9月", "10月", "11月"]);
    const rows = screen.getAllByRole("row").slice(1).map((r) => Array.from(r.querySelectorAll("td")).map((c) => c.textContent));
    expect(rows.map((r) => r[0])).toEqual([
      "月末残高（実績）", "納税・賞与の準備額（推計）", "準備額控除後",
      "月末残高（実績）", "納税・賞与の準備額（推計）", "準備額控除後",
      "月末残高（予測）", "納税・賞与の準備額（推計）", "準備額控除後",
    ]);
    // 10月: 当座普通1,200＋定期490＝1,690、短期借入800 → 890。準備額160 → 730 / 1,040
    expect(rows[3]).toEqual(["月末残高（実績）", "890", "1,200", "-800", "490"]);
    expect(rows[4]).toEqual(["納税・賞与の準備額（推計）", "160", "", ""]);
    expect(rows[5]).toEqual(["準備額控除後", "730", "1,040", "", ""]);
  });

  it("実績の月は予測記録に控除額・準備額が無くても差引を出し、準備額は「—」のまま(補完しない)", () => {
    const props = fundProps();
    const record = { ...props.record, monthEndReserve: { ...props.record.monthEndReserve!, months: props.record.monthEndReserve!.months.filter((m) => m.kind !== "実績") } };
    render(<FundSummarySection {...props} record={record} />);
    const rows = screen.getAllByRole("row").slice(1).map((r) => Array.from(r.querySelectorAll("td")).map((c) => c.textContent));
    expect(rows[3]).toEqual(["月末残高（実績）", "890", "1,200", "-800", "490"]);
    expect(rows[4]).toEqual(["納税・賞与の準備額（推計）", "—", "", ""]);
    expect(rows[5]).toEqual(["準備額控除後", "—", "—", "", ""]);
  });

  it("概要には長い計算式・ケース比較・支払見込額を出さない", () => {
    render(<FundSummarySection {...fundProps()} />);
    expect(screen.queryByText(/慎重ケース/)).toBeNull();
    expect(screen.queryByText(/将来支払控除後/)).toBeNull();
    expect(screen.getByText(/経理資料の「担保」と同じ意味かは確認していません/)).toBeTruthy();
  });

  it("詳細タブ: 月末ごとの計算式(預金合計（控除前）→預金総合計（差引）→準備額控除後)を円で示す", () => {
    render(<FundSummaryDetailSection {...fundProps()} />);
    expect(screen.getByText("預金総合計（差引） 890円 ＝ 預金合計（控除前） 1,690円 − 短期借入金 800円（freeeの同じ月末の残高）")).toBeTruthy();
    expect(screen.getByText("賞与の準備額 120円 ＝ 見込額 160円 × 3/4か月")).toBeTruthy();
    expect(screen.getByText("準備額控除後 730円 ＝ 預金総合計（差引） 890円 − 納税・賞与の準備額（推計） 160円")).toBeTruthy();
    expect(screen.getByText(/＋ 仮定の発生額 27円 × 1か月/)).toBeTruthy();
  });
});

describe("人件費・納税の支払予定(2026-12-10)", () => {
  const item = (p: Partial<ReferenceScheduledPayment>): ReferenceScheduledPayment => ({
    id: "x",
    kind: "消費税",
    label: "項目",
    targetPeriod: "期間",
    payDate: "2026-12-20",
    dueDate: null,
    amount: 1000,
    amountStatus: "推計",
    dateStatus: "推計",
    source: "出所",
    basis: "根拠",
    inForecastMonth: null,
    forecastNote: "",
    ...p,
  });
  it("予測期間内と今後の主な支払予定を分け、金額未確定は0円にせず、推計は暫定とする", () => {
    const rec = fixtureRecord();
    render(
      <PaymentScheduleSection
        record={{
          ...rec,
          paymentSchedule: {
            items: [
              item({ id: "a", label: "期間内の推計", inForecastMonth: rec.cash.cases[0].months[0].month, forecastNote: "予測に計上" }),
              item({ id: "b", label: "期間外の確定", amountStatus: "確定", payDate: "2027-07-01", forecastNote: "予測期間外（今後の主な支払予定）" }),
              item({ id: "c", label: "未確定の税", amount: null, amountStatus: "金額未確定", payDate: "2027-11-01" }),
            ],
            assumptions: ["前提1"],
            checks: [],
            unknowns: ["不明1"],
          },
        }}
      />
    );
    const inTable = screen.getByRole("table", { name: "予測期間内の人件費・納税" });
    const laterTable = screen.getByRole("table", { name: "今後の主な支払予定" });
    expect(within(inTable).getByText("期間内の推計")).toBeTruthy();
    expect(within(inTable).getByText("推計（暫定）")).toBeTruthy();
    expect(within(laterTable).getByText("期間外の確定")).toBeTruthy();
    // 金額は確定でも、支払日が推計なら支払日の欄は暫定(金額と支払日の確認状況を分ける。2026-12-11)
    expect(within(laterTable).getByText("確定（明細・通知）")).toBeTruthy();
    expect(within(laterTable).getAllByText("推計（予定日は未確定）（暫定）")).toHaveLength(2);
    expect(within(inTable).getByText("推計（予定日は未確定）（暫定）")).toBeTruthy();
    expect(within(laterTable).getByText("金額未確定")).toBeTruthy();
    expect(within(laterTable).getByText("金額未確定（暫定）")).toBeTruthy();
    expect(within(laterTable).queryByText("0")).toBeNull();
  });
  it("支払予定の無い古い記録はその旨を出す", () => {
    render(<PaymentScheduleSection record={fixtureRecord()} />);
    expect(screen.getByText(/人件費・納税の支払予定がありません/)).toBeTruthy();
  });
});
