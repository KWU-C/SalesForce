import { currentVersion, pdfDifference } from "./managementSummaryRecords";
import type { SummaryRow } from "./managementSummaryRecords";
import { ManagementSummaryRecordForm } from "./ManagementSummaryRecordForm";

const th = "px-2 py-1.5 text-center text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)]";
const td = "px-2 py-1.5 text-center whitespace-nowrap tabular-nums text-[var(--text-primary)]";
const signed = (v: number) => (v < 0 ? `▲${Math.abs(v).toLocaleString("ja-JP")}` : v.toLocaleString("ja-JP"));
const COLUMNS = [
  { key: "revenue", label: "売上高累計" },
  { key: "ordinaryProfit", label: "経常利益累計" },
  { key: "operatingProfit", label: "営業利益累計" },
] as const;

/**
 * 経営サマリー(2026-12-10、ユーザー指定): 経理報告「1）50期（2026）X月_経理報告」に対応する記録の表。
 * 行: 期首からの各月までの実績(その経理報告の時点の記録)、経理確認済みの月の翌月から当月までの予測(損益予測)。
 */
export function ManagementSummaryRecordsTable({ rows, termLabel }: { rows: SummaryRow[]; termLabel: string }) {
  if (rows.length === 0) {
    return <p className="text-sm text-[var(--status-serious)]">経理確認の対象月が無いため、経営サマリーの記録を表示していません。</p>;
  }
  const notes = rows.flatMap((r) => {
    const out: string[] = [];
    if (r.record) {
      const v = currentVersion(r.record);
      const d = pdfDifference(v);
      if (d && v.pdf) {
        const parts = COLUMNS.filter((c) => d[c.key] !== null).map((c) => `${c.label} ${d[c.key] === 0 ? "差なし" : `差 ${signed(d[c.key]!)}`}`);
        out.push(`${r.periodLabel}：PDF${v.pdf.documentName ? `「${v.pdf.documentName}」` : ""}との照合（連携値−PDF）${parts.join("・")}。理由：${v.pdf.explanation ?? "原因未確認"}`);
      }
      if (r.record.versions.length > 1) {
        out.push(`${r.periodLabel}：訂正版あり（${r.record.versions.map((x) => `第${x.version}版 ${x.recordedAt.slice(0, 10)}${x.reason ? `：${x.reason}` : ""}`).join("／")}）`);
      }
      if (v.note) out.push(`${r.periodLabel}：${v.note}`);
    }
    return out;
  });
  const forecastNote = rows.find((r) => r.kind === "forecast")?.note;
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)]">
        <table className="min-w-full text-sm">
          <caption className="sr-only">{`${termLabel} 経営サマリー`}</caption>
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={th}>対象期間</th>
              <th className={th}>区分</th>
              {COLUMNS.map((c) => (
                <th key={c.key} className={th}>
                  {c.label}
                </th>
              ))}
              <th className={th}>報告日・計算日</th>
              <th className={th}>
                <span className="sr-only">記録</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.throughMonth} className="border-b border-[var(--gridline)] last:border-b-0">
                <th scope="row" className={`${td} font-semibold`}>
                  {r.periodLabel}
                </th>
                <td className={`${td} text-[var(--text-secondary)]`}>{r.category}</td>
                {r.kind === "forecast" ? (
                  <td colSpan={3} className={`${td} whitespace-normal text-[var(--text-muted)]`}>
                    未計算
                  </td>
                ) : (
                  COLUMNS.map((c) => {
                    const v = r.amounts?.[c.key] ?? null;
                    return (
                      <td key={c.key} className={`${td} ${r.kind === "actualUnrecorded" ? "text-[var(--text-muted)]" : "font-semibold"} ${v !== null && v < 0 ? "text-[var(--status-serious)]" : ""}`}>
                        {v === null ? "未取得" : signed(v)}
                      </td>
                    );
                  })
                )}
                <td className={`${td} text-xs text-[var(--text-secondary)]`}>{r.dateLabel}</td>
                <td className={td}>
                  {r.kind !== "forecast" && <ManagementSummaryRecordForm throughMonth={r.throughMonth} label={r.periodLabel} recorded={r.kind === "actual"} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex list-disc flex-col gap-0.5 pl-5 text-xs text-[var(--text-secondary)]">
        <li>単位：円。▲はマイナス。実績は経理報告の時点で記録した値で、後日のfreeeの更新では変わりません（修正は訂正版を追加し、前の版を残します）。</li>
        <li>「未記録」の行はfreeeの現在値です（記録するまでは後日の更新で変わります）。</li>
        <li>予測は損益予測（実績を確認できた月までの累計＋未確定月の損益予測）で、資金残高の予測とは別です。{forecastNote ? `現在：${forecastNote}` : ""}</li>
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  );
}
