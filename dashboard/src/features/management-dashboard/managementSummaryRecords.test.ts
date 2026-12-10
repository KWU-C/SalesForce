import { describe, expect, it } from "vitest";
import { buildSummaryRows, parseRecordRequest, pdfDifference } from "./managementSummaryRecords";
import type { ManagementSummaryRecord, SummaryRecordVersion } from "./managementSummaryRecords";
import { appendManagementSummaryVersion, SummaryRecordExistsError } from "@/repositories/managementSummaryRecordRepository";
import type { ManagementSummaryRecordStore } from "@/repositories/managementSummaryRecordRepository";

// 金額はすべて架空
const ver = (version: number, revenue: number, extra: Partial<SummaryRecordVersion> = {}): SummaryRecordVersion => ({
  version,
  kind: version === 1 ? "initial" : "correction",
  revenue,
  ordinaryProfit: 1_000,
  operatingProfit: 900,
  months: [9],
  freeeFetchedFrom: null,
  freeeFetchedTo: null,
  recordedAt: "2026-10-15T01:00:00.000Z",
  recordedBy: "a@example.com",
  reportDate: "2026-10-15",
  note: null,
  reason: null,
  pdf: null,
  ...extra,
});
const rec = (throughMonth: string, versions: SummaryRecordVersion[]): ManagementSummaryRecord => ({ throughMonth, term: 50, kind: "actual", versions });
const plForecast = { available: false as const, reason: "損益予測は未計算です" };

describe("経営サマリーの行", () => {
  it("9月(記録)・9月～10月(今回)・9月～11月/12月(予測)の順。予測は損益予測が未計算なら金額を出さない", () => {
    const rows = buildSummaryRows({
      records: [rec("2026-09", [ver(1, 10_000)]), rec("2026-10", [ver(1, 25_000)])],
      confirmedThrough: "2026-10",
      liveByMonth: { "2026-09": { revenue: 99_999, ordinaryProfit: 0, operatingProfit: 0 } },
      currentMonth: "2026-12",
      plForecast,
    });
    expect(rows.map((r) => [r.periodLabel, r.category, r.amounts?.revenue ?? null])).toEqual([
      ["9月", "実績・9月経理報告時点", 10_000],
      ["9月～10月", "実績・今回の経営会議報告値", 25_000],
      ["9月～11月", "予測", null],
      ["9月～12月", "予測", null],
    ]);
    expect(rows[2].note).toBe("損益予測は未計算です");
  });

  it("記録が無い月はfreeeの現在値を未記録として出す。訂正版があれば最新の版を出し、前の版も残る", () => {
    const rows = buildSummaryRows({
      records: [rec("2026-10", [ver(1, 25_000), ver(2, 24_000, { reason: "売上の計上漏れ" })])],
      confirmedThrough: "2026-10",
      liveByMonth: { "2026-09": { revenue: 11_000, ordinaryProfit: 0, operatingProfit: 0 } },
      currentMonth: "2026-10",
      plForecast,
    });
    expect(rows[0]).toMatchObject({ kind: "actualUnrecorded", category: "実績・9月経理報告時点（未記録）", amounts: { revenue: 11_000 } });
    expect(rows[1]).toMatchObject({ kind: "actual", amounts: { revenue: 24_000 } });
    expect(rows[1].dateLabel).toContain("訂正版 第2版");
    expect(rows[1].record?.versions).toHaveLength(2);
  });

  it("PDFとの差は連携値−PDF。合わせずに差額を残す", () => {
    expect(pdfDifference(ver(1, 10_000, { pdf: { revenue: 10_500, ordinaryProfit: null, operatingProfit: 900, documentName: "x", explanation: null } }))).toEqual({
      revenue: -500,
      ordinaryProfit: null,
      operatingProfit: 0,
    });
  });
});

describe("記録の要求", () => {
  const now = new Date("2026-12-10T03:00:00Z");
  it("月末前の月・理由の無い訂正は受け付けない", () => {
    expect(parseRecordRequest({ throughMonth: "2026-12", kind: "initial" }, now)).toBeUndefined();
    expect(parseRecordRequest({ throughMonth: "2026-10", kind: "correction" }, now)).toBeUndefined();
    expect(parseRecordRequest({ throughMonth: "2026-10", kind: "initial", reportDate: "2026-11-15" }, now)).toMatchObject({ throughMonth: "2026-10", pdf: null });
  });
  it("金額は受け取らない(サーバーが連携値から求める)", () => {
    const r = parseRecordRequest({ throughMonth: "2026-10", kind: "initial", revenue: 1 }, now);
    expect(r).not.toHaveProperty("revenue");
  });
});

describe("記録の保存(上書きしない)", () => {
  const memory = () => {
    const docs = new Map<string, unknown>();
    const store: ManagementSummaryRecordStore = {
      listAll: async () => [...docs.values()],
      readModifyWrite: async (id, update) => {
        const next = update(docs.get(id) ?? null);
        docs.set(id, next);
        return next;
      },
    };
    return { docs, store };
  };
  it("初回は記録が無いときだけ。訂正は版を足し、前の版は残る", async () => {
    const { store } = memory();
    await appendManagementSummaryVersion({ throughMonth: "2026-10", term: 50, kind: "initial", makeVersion: (v) => ver(v, 25_000) }, store);
    await expect(appendManagementSummaryVersion({ throughMonth: "2026-10", term: 50, kind: "initial", makeVersion: (v) => ver(v, 30_000) }, store)).rejects.toThrow(SummaryRecordExistsError);
    const r = await appendManagementSummaryVersion({ throughMonth: "2026-10", term: 50, kind: "correction", makeVersion: (v) => ver(v, 24_000, { reason: "訂正" }) }, store);
    expect(r.versions.map((v) => [v.version, v.revenue])).toEqual([
      [1, 25_000],
      [2, 24_000],
    ]);
  });
});
