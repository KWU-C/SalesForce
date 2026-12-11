import { formatDateTime } from "@/utils/format";
import type { SummaryRow } from "./managementSummary";

const th = "px-2 py-1.5 text-center text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)]";
const td = "px-2 py-1.5 text-center whitespace-nowrap tabular-nums text-[var(--text-primary)]";
const signed = (v: number) => (v < 0 ? `▲${Math.abs(v).toLocaleString("ja-JP")}` : v.toLocaleString("ja-JP"));
const COLUMNS = [
  { key: "revenue", label: "売上高累計" },
  { key: "ordinaryProfit", label: "経常利益累計" },
  { key: "operatingProfit", label: "営業利益累計" },
] as const;

/** 売上高累計の下の小さい文字の対目標の数字(括弧なし)。「対目標」の文字は区分(実績・予測)の下に出す。目標の無い期は出さない */
function VsTarget({ row }: { row: SummaryRow }) {
  if (row.revenueTarget === null) return null;
  const v = row.revenueVsTarget;
  return (
    <span className={`block text-xs font-normal ${v !== null && v < 0 ? "text-[var(--status-serious)]" : "text-[var(--text-secondary)]"}`}>
      {v === null ? "未計算" : signed(v)}
    </span>
  );
}

function fetchedLabel(r: SummaryRow): string {
  if (r.kind === "forecast") return "未計算";
  if (!r.fetchedFrom || !r.fetchedTo) return "—";
  const a = formatDateTime(r.fetchedFrom);
  const b = formatDateTime(r.fetchedTo);
  return a === b ? `freee取得 ${a}` : `freee取得 ${a}〜${b}`;
}

/**
 * 経営サマリー(2026-12-10、ユーザー指定): 9月 実績 / 9月～10月 実績 / 9月～11月 予測 / 9月～12月 予測。
 * 実績はfreeeの月次業績の取得値(業績・採算タブの月次の合計)、予測は損益予測。経理資料(PDF)の値は使わない。
 * 売上高累計の下に小さい文字で対目標(売上高累計−年間売上目標÷12×月数)を出す(2026-12-11、ユーザー指定)。予測が未計算の行は「未計算」
 */
export function ManagementSummaryTable({ rows, basisNote, action }: { rows: SummaryRow[]; basisNote: string; action?: React.ReactNode }) {
  const forecastNote = rows.find((r) => r.kind === "forecast")?.note;
  const actualNotes = rows.filter((r) => r.kind === "actual" && r.note).map((r) => `${r.periodLabel}：${r.note}`);
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)]">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={th}>対象期間</th>
              <th className={th}>区分</th>
              {COLUMNS.map((c) => (
                <th key={c.key} className={th}>
                  {c.label}
                </th>
              ))}
              <th className={th}>データ取得・計算日時</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.throughMonth} className="border-b border-[var(--gridline)] last:border-b-0">
                <th scope="row" className={`${td} font-semibold`}>
                  {r.periodLabel}
                </th>
                <td className={`${td} ${r.kind === "actual" ? "text-[var(--text-secondary)]" : "text-[var(--status-critical)]"}`}>
                  {r.kind === "actual" ? "実績" : "予測"}
                  {/* 「対目標」の文字は区分の下に、実績と同じ文字色で(2026-12-11、ユーザー指定) */}
                  {r.revenueTarget !== null && <span className="block text-xs font-normal text-[var(--text-secondary)]">対目標</span>}
                </td>
                {r.kind === "forecast"
                  ? COLUMNS.map((c) => (
                      <td key={c.key} className={`${td} text-[var(--text-muted)]`}>
                        未計算
                        {c.key === "revenue" && <VsTarget row={r} />}
                      </td>
                    ))
                  : COLUMNS.map((c) => {
                      const v = r.amounts?.[c.key] ?? null;
                      return (
                        <td key={c.key} className={`${td} font-semibold ${v !== null && v < 0 ? "text-[var(--status-serious)]" : ""}`}>
                          {v === null ? <span className="text-[var(--text-muted)]">未取得</span> : signed(v)}
                          {c.key === "revenue" && <VsTarget row={r} />}
                        </td>
                      );
                    })}
                <td className={`${td} text-xs text-[var(--text-secondary)]`}>{fetchedLabel(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex list-disc flex-col gap-0.5 pl-5 text-xs text-[var(--text-secondary)]">
        <li>単位：円。▲はマイナス。実績はfreeeの月次業績（業績・採算タブの月次）の期首からの合計です。経理資料（PDF）の値は使っていません。</li>
        <li>{basisNote}</li>
        {rows.some((r) => r.revenueTarget !== null) && (
          <li>{`対目標＝売上高累計−売上目標。売上目標は年間${rows.find((r) => r.annualRevenueTarget !== null)!.annualRevenueTarget!.toLocaleString("ja-JP")}円を月割りにし、期首からの月数を掛けたもの（${rows
            .filter((r) => r.revenueTarget !== null)
            .map((r) => `${r.periodLabel} ${r.revenueTarget!.toLocaleString("ja-JP")}`)
            .join("／")}）。予測が未計算の行は対目標も未計算です。`}</li>
        )}
        <li>{`予測は損益予測（資金残高の予測とは別）です。${forecastNote ?? ""}`}</li>
        {actualNotes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      {action}
    </div>
  );
}
