import { describe, expect, it } from "vitest";
import { DedupeLedger, defaultConfidence } from "./provenance";

// 金額・取引先はすべて架空の値
const claim = (over: Partial<Parameters<DedupeLedger["place"]>[1]> = {}) => ({
  type: "外注",
  period: "2026-11",
  partner: "a社",
  ids: [] as string[],
  amount: -100_000,
  date: "2026-12-31",
  confidence: "確定予定" as const,
  label: "テスト",
  ...over,
});

describe("DedupeLedger", () => {
  it("同じIDなら同じ取引と判定する", () => {
    const l = new DedupeLedger();
    l.place("standard", claim({ ids: ["freee:deal:1"] }));
    expect(l.findDuplicate("standard", { ...claim({ ids: ["freee:deal:1"], partner: "別名" }) })?.reason).toBe("同じID");
  });

  it("種類・対象期間・取引先が同じでも金額が違えば別の取引として扱い、確認用に残す", () => {
    const l = new DedupeLedger();
    l.place("standard", claim({ ids: ["freee:deal:1"] }));
    expect(l.findDuplicate("standard", claim({ ids: ["sf:2"], amount: -250_000 }))).toBeNull();
    expect(l.near).toHaveLength(1);
  });

  it("種類・対象期間・取引先・金額(1%以内)が一致すれば同じ取引", () => {
    const l = new DedupeLedger();
    l.place("standard", claim({ ids: ["freee:deal:1"] }));
    expect(l.findDuplicate("standard", claim({ ids: ["sf:2"], amount: -100_500 }))?.reason).toBe("種類・対象期間・取引先・金額が一致");
  });

  it("対象期間に1回の支払は種類と期間で判定し、ケースごとに分ける", () => {
    const l = new DedupeLedger();
    l.place("standard", claim({ type: "社会保険料", unique: true, partner: null, amount: -10 }));
    expect(l.findDuplicate("standard", claim({ type: "社会保険料", unique: true, partner: null, amount: -99 }))?.reason).toBe("対象期間に1回の同じ種類の支払");
    expect(l.findDuplicate("cautious", claim({ type: "社会保険料", unique: true, partner: null }))).toBeNull();
  });

  it("同じIDを2回置くと二重計上として記録する", () => {
    const l = new DedupeLedger();
    l.place("standard", claim({ ids: ["x"] }));
    l.place("standard", claim({ ids: ["x"] }));
    expect(l.collisions).toHaveLength(1);
  });

  it("根拠グループから既定の確度を決める", () => {
    expect(defaultConfidence("登録済み")).toBe("確定予定");
    expect(defaultConfidence("SF予定")).toBe("SF予定情報");
    expect(defaultConfidence("過去明細(定例)")).toBe("過去実績による推計");
  });
});
