// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AfterWindowNote } from "./ReferenceForecastSections";
import { ReserveReconciliationSection } from "./ReserveReconciliationSection";
import { fixtureRecord } from "./referenceForecast.fixture";
import type { ReserveReconciliationEntry } from "./referenceForecastEngine/reserveReconciliation";

afterEach(cleanup);

// 値はすべて架空(2026-12-11 Phase 6)
const entry = (recordId: string, createdAt: string, method: string, estimate: number): ReserveReconciliationEntry => ({
  id: `bonus:2026-12__${recordId}__v`,
  eventId: "bonus:2026-12",
  kind: "賞与",
  label: "12月賞与（2026年）",
  actualDate: "2026-12-07",
  actualAmount: 2_550_000,
  actualSource: "freee人事労務の賞与明細",
  recordId,
  recordBaseDate: createdAt.slice(0, 10),
  recordCreatedAt: createdAt,
  recordReserveMethod: method,
  estimateKind: "賞与の見込額",
  estimate,
  estimateStatus: "推計",
  diff: 2_550_000 - estimate,
  errorRate: (2_550_000 - estimate) / 2_550_000,
  logicDiff: 2_550_000 - estimate - 200_000,
  logicErrorRate: (2_550_000 - estimate - 200_000) / 2_550_000,
  factors: [{ label: "支給月数の差（1.00→1.10か月分）", amount: 200_000, cause: "経営判断・制度変更" }],
  reconciledAt: "2027-02-05T12:00:00+09:00",
  reconciliationMethod: "v",
});

describe("準備額の答え合わせ", () => {
  it("同じ支払・同じ計算方法は最も新しい記録を代表にし、経営判断を除いた誤差率も出す", () => {
    const record = {
      ...fixtureRecord(),
      reserveReconciliation: {
        method: "v",
        reserveMethod: "reserve-2026-12-11",
        events: [],
        entries: [entry("a", "2026-11-16T10:00:00+09:00", "reserve-v1", 1_800_000), entry("b", "2026-12-03T10:00:00+09:00", "reserve-v1", 1_800_000), entry("c", "2026-12-03T11:00:00+09:00", "reserve-2026-12-11", 2_315_000)],
        backtest: [],
        limits: ["係数は自動では変えない"],
      },
    };
    render(<ReserveReconciliationSection record={record} />);
    expect(screen.getByText("納税・賞与の準備額の答え合わせ（推計と実績）")).toBeTruthy();
    expect(screen.getAllByText("12月賞与（2026年）（2026-12-07）")).toHaveLength(2);
    expect(screen.getByText("2026-12-03基準（reserve-v1）")).toBeTruthy();
    expect(screen.queryByText("2026-11-16基準（reserve-v1）")).toBeNull();
    expect(screen.getByText("+1.4%")).toBeTruthy(); // (2,550,000−2,315,000−200,000)÷2,550,000
  });

  it("照合の結果が無い記録では何も出さない", () => {
    const { container } = render(<ReserveReconciliationSection record={fixtureRecord()} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("予測期間の後の支払（補足）", () => {
  it("翌営業日の支払と支払後の参考残高を、月末の残高とは別に出す", () => {
    const r = fixtureRecord();
    r.cash.cases = r.cash.cases.map((c) => ({
      ...c,
      afterWindow: { from: "2027-02-01", through: "2027-02-01", items: [{ date: "2027-02-01", amount: -300_000, cat: "出金:社会保険料(給与明細から算出)", basis: "架空", confidence: "確定予定", shiftedFrom: "2027-01-31" }], total: -300_000, balanceAfter: c.months.at(-1)!.end - 300_000 },
    }));
    render(<AfterWindowNote cases={r.cash.cases} />);
    expect(screen.getByText("予測期間の後の支払（補足：2/1、翌営業日まで）")).toBeTruthy();
    expect(screen.getAllByText("▲300,000").length).toBeGreaterThan(0);
  });
});
