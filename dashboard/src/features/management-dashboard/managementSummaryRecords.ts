// クライアントコンポーネント(ManagementSummaryRecordForm)からも読み込むため、freee/Firestoreに依存するモジュールは
// importしない(型・検証・行の組み立てだけを置く)。
import { isTargetMonth, monthEndBoundary, targetMonthPeriod } from "./accountingReports";
import type { PerformanceColumn } from "./overviewComparison";

/**
 * 経営サマリーの記録(2026-12-10、ユーザー指示)。経理報告(「1）50期（2026）X月_経理報告」)に対応する、期首からの累計の記録。
 * - 実績: 経理報告の時点で、freeeの連携値(業績・採算タブの月次の合計)を記録として保存する。後日のfreeeの更新(再取得)では上書きしない
 * - 後日修正があれば訂正版を追加し(versions に足す)、前の版は残す
 * - PDFは照合資料。連携値と違っても合わせず、差額・理由を記録する
 * - 予測(損益予測)は、実績が確認できた月までの累計に未確定月の損益予測を加えるもの。資金残高の予測とは別
 * 実額はFirestoreにだけ置き、コード・テスト・Gitには書かない。
 */

export interface SummaryAmounts {
  revenue: number;
  ordinaryProfit: number;
  operatingProfit: number;
}

export interface SummaryPdfComparison {
  /** PDF(経理報告)の値。資料に無ければ null */
  revenue: number | null;
  ordinaryProfit: number | null;
  operatingProfit: number | null;
  documentName: string | null;
  /** 差額の理由。未入力なら画面で「原因未確認」 */
  explanation: string | null;
}

export interface SummaryRecordVersion extends SummaryAmounts {
  version: number;
  kind: "initial" | "correction";
  /** 累計の対象月(暦月、期首から) */
  months: number[];
  /** 連携値(月次業績)の取得日時の範囲(ISO) */
  freeeFetchedFrom: string | null;
  freeeFetchedTo: string | null;
  recordedAt: string;
  recordedBy: string;
  /** 経理報告の報告日(YYYY-MM-DD)。不明なら null */
  reportDate: string | null;
  /** 記録の注記(例: 報告時点の値が保存されていなかったため記録日時点の連携値) */
  note: string | null;
  /** 訂正の理由(訂正版だけ) */
  reason: string | null;
  pdf: SummaryPdfComparison | null;
}

export interface ManagementSummaryRecord {
  /** 累計の最終月(YYYY-MM)。ドキュメントIDと同じ */
  throughMonth: string;
  term: number;
  kind: "actual";
  /** 古い順。最後が現在の版 */
  versions: SummaryRecordVersion[];
}

export interface RecordRequest {
  throughMonth: string;
  kind: "initial" | "correction";
  reportDate: string | null;
  note: string | null;
  reason: string | null;
  pdf: SummaryPdfComparison | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max = 400): string | null | undefined =>
  v === null || v === undefined || v === "" ? null : typeof v === "string" && v.length <= max ? v : undefined;
const yenOrNull = (v: unknown): number | null | undefined =>
  v === null || v === undefined || v === "" ? null : typeof v === "number" && Number.isSafeInteger(v) ? v : undefined;

/** 記録の要求の検証。対象月は月末を経過していること。訂正は理由が必須。不正なら undefined */
export function parseRecordRequest(body: unknown, now: Date): RecordRequest | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const b = body as Record<string, unknown>;
  if (!isTargetMonth(b.throughMonth) || now.getTime() < monthEndBoundary(b.throughMonth).getTime()) return undefined;
  if (b.kind !== "initial" && b.kind !== "correction") return undefined;
  const reportDate = str(b.reportDate, 10);
  if (reportDate === undefined || (reportDate !== null && !DATE.test(reportDate))) return undefined;
  const note = str(b.note);
  const reason = str(b.reason);
  if (note === undefined || reason === undefined) return undefined;
  if (b.kind === "correction" && !reason) return undefined;
  let pdf: SummaryPdfComparison | null = null;
  if (b.pdf !== null && b.pdf !== undefined) {
    if (typeof b.pdf !== "object") return undefined;
    const p = b.pdf as Record<string, unknown>;
    const revenue = yenOrNull(p.revenue);
    const ordinaryProfit = yenOrNull(p.ordinaryProfit);
    const operatingProfit = yenOrNull(p.operatingProfit);
    const documentName = str(p.documentName, 200);
    const explanation = str(p.explanation);
    if ([revenue, ordinaryProfit, operatingProfit, documentName, explanation].some((v) => v === undefined)) return undefined;
    if (revenue !== null || ordinaryProfit !== null || operatingProfit !== null) {
      pdf = {
        revenue: revenue ?? null,
        ordinaryProfit: ordinaryProfit ?? null,
        operatingProfit: operatingProfit ?? null,
        documentName: documentName ?? null,
        explanation: explanation ?? null,
      };
    }
  }
  return { throughMonth: b.throughMonth, kind: b.kind, reportDate, note, reason, pdf };
}

/** 累計(連携値)から記録の版を作る。欠けた月がある・月末後の取得でない月がある場合は作らない(null) */
export function versionFromColumn(
  column: PerformanceColumn | null,
  req: RecordRequest,
  version: number,
  recordedBy: string,
  now: Date
): SummaryRecordVersion | null {
  if (!column || column.missingMonths.length > 0) return null;
  const revenue = column.amounts.revenue.current;
  const ordinaryProfit = column.amounts.ordinaryProfit.current;
  const operatingProfit = column.amounts.operatingProfit.current;
  if (revenue === null || ordinaryProfit === null || operatingProfit === null) return null;
  return {
    version,
    kind: req.kind,
    revenue,
    ordinaryProfit,
    operatingProfit,
    months: column.months,
    freeeFetchedFrom: column.fetchedFrom?.toISOString() ?? null,
    freeeFetchedTo: column.fetchedTo?.toISOString() ?? null,
    recordedAt: now.toISOString(),
    recordedBy,
    reportDate: req.reportDate,
    note: req.note,
    reason: req.kind === "correction" ? req.reason : null,
    pdf: req.pdf,
  };
}

export function parseStoredSummaryRecord(data: unknown): ManagementSummaryRecord | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  if (!isTargetMonth(d.throughMonth) || d.kind !== "actual" || !Array.isArray(d.versions) || d.versions.length === 0) return null;
  const ok = d.versions.every(
    (v) =>
      typeof v === "object" &&
      v !== null &&
      ["revenue", "ordinaryProfit", "operatingProfit", "version"].every((k) => Number.isFinite((v as Record<string, unknown>)[k])) &&
      typeof (v as Record<string, unknown>).recordedAt === "string"
  );
  return ok ? (d as unknown as ManagementSummaryRecord) : null;
}

export const currentVersion = (r: ManagementSummaryRecord): SummaryRecordVersion => r.versions[r.versions.length - 1];

/** PDFとの差(連携値 − PDF)。PDFの値が無ければ null */
export function pdfDifference(v: SummaryRecordVersion): { revenue: number | null; ordinaryProfit: number | null; operatingProfit: number | null } | null {
  if (!v.pdf) return null;
  const d = (a: number, b: number | null) => (b === null ? null : a - b);
  return { revenue: d(v.revenue, v.pdf.revenue), ordinaryProfit: d(v.ordinaryProfit, v.pdf.ordinaryProfit), operatingProfit: d(v.operatingProfit, v.pdf.operatingProfit) };
}

/** 損益予測の状態。使えないときは理由(古い参考試算を最新予測として出さない) */
export type PlForecastStatus = { available: false; reason: string };

export interface SummaryRow {
  /** 例: 9月 / 9月～10月 */
  periodLabel: string;
  /** 例: 実績・9月経理報告時点 / 実績・今回の経営会議報告値 / 予測 */
  category: string;
  kind: "actual" | "actualUnrecorded" | "forecast";
  throughMonth: string;
  amounts: SummaryAmounts | null;
  /** 報告日・記録日(実績)、計算日(予測) */
  dateLabel: string;
  record: ManagementSummaryRecord | null;
  /** 予測が出せない理由・未記録の注記 */
  note: string | null;
}

const monthNum = (key: string) => Number(key.slice(5, 7));
const ymd = (iso: string) => {
  const j = new Date(new Date(iso).getTime() + 9 * 3600 * 1000);
  return j.toISOString().slice(0, 10);
};

function addMonth(key: string, n: number): string {
  const t = Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

/**
 * 経営サマリーの行(2026-12-10)。
 * - 実績: 期首〜経理確認済みの月までの各月の記録(記録がある月だけ)。最後の月は「今回の経営会議報告値」、前の月は「X月経理報告時点」。
 *   経理確認済みの月に記録が無ければ、freeeの現在値を「未記録」として出す(記録を促す)
 * - 予測: 経理確認済みの月の翌月から当月まで。損益予測が使えなければ金額は出さず理由を出す
 */
export function buildSummaryRows(input: {
  records: ManagementSummaryRecord[];
  /** 経理確認済みの月(YYYY-MM)。無ければ行を作らない */
  confirmedThrough: string | null;
  /** 各月までのfreeeの現在の累計(未記録の月に参考として出す) */
  liveByMonth: Record<string, SummaryAmounts | null>;
  /** 当月(YYYY-MM) */
  currentMonth: string;
  plForecast: PlForecastStatus;
}): SummaryRow[] {
  const { records, confirmedThrough, liveByMonth, currentMonth, plForecast } = input;
  if (!confirmedThrough) return [];
  const { term, fiscalYear } = targetMonthPeriod(confirmedThrough);
  const termStart = `${fiscalYear}-09`;
  const label = (through: string) => (through === termStart ? `${monthNum(through)}月` : `${monthNum(termStart)}月～${monthNum(through)}月`);
  const rows: SummaryRow[] = [];
  for (let m = termStart; m <= confirmedThrough; m = addMonth(m, 1)) {
    const r = records.find((x) => x.term === term && x.throughMonth === m) ?? null;
    const isLatest = m === confirmedThrough;
    const category = isLatest ? "実績・今回の経営会議報告値" : `実績・${monthNum(m)}月経理報告時点`;
    if (r) {
      const v = currentVersion(r);
      rows.push({
        periodLabel: label(m),
        category,
        kind: "actual",
        throughMonth: m,
        amounts: { revenue: v.revenue, ordinaryProfit: v.ordinaryProfit, operatingProfit: v.operatingProfit },
        dateLabel: `${v.reportDate ? `報告 ${v.reportDate}／` : ""}記録 ${ymd(v.recordedAt)}${r.versions.length > 1 ? `（訂正版 第${v.version}版）` : ""}`,
        record: r,
        note: v.note,
      });
    } else {
      rows.push({
        periodLabel: label(m),
        category: `${category}（未記録）`,
        kind: "actualUnrecorded",
        throughMonth: m,
        amounts: liveByMonth[m] ?? null,
        dateLabel: "未記録",
        record: null,
        note: "経理報告の時点の値として記録していません。表示はfreeeの現在値（後日のfreeeの更新で変わります）",
      });
    }
  }
  for (let m = addMonth(confirmedThrough, 1); m <= currentMonth && monthNum(m) !== 9; m = addMonth(m, 1)) {
    rows.push({ periodLabel: label(m), category: "予測", kind: "forecast", throughMonth: m, amounts: null, dateLabel: "—", record: null, note: plForecast.reason });
  }
  return rows;
}
