"use client";

import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartTooltip } from "@/features/dashboard/charts/ChartTooltip";
import { useCssVar } from "@/utils/useCssVar";
import { formatPercent, formatYen } from "@/utils/format";

export interface FocusVsOtherBar {
  label: string;
  target: number | null;
  completed: number | null;
  rate: number | null;
}

function yenAxisTick(v: number): string {
  return `${Math.round(v / 10000).toLocaleString("ja-JP")}万`;
}

/**
 * CRタブの「注力クライアント」と「その他」の目標・完了の棒グラフ(ユーザー指示、2026-12-14、sample_1214.png)。
 * 営業進捗タブの月別グラフと同じ書式で、目標は前期と同じグレー、完了は注力=青(--series-1)・その他=オレンジ(--series-2)。
 * 完了の棒の上に達成率を出す。
 */
export function FocusVsOtherChart({ focus, other }: { focus: FocusVsOtherBar; other: FocusVsOtherBar }) {
  const seriesFocus = useCssVar("--series-1", "#2a78d6");
  const seriesOther = useCssVar("--series-2", "#eb6834");
  const seriesTarget = useCssVar("--series-previous", "#c4c1ba");
  const gridline = useCssVar("--gridline", "#e1e0d9");
  const muted = useCssVar("--text-muted", "#898781");
  const baseline = useCssVar("--baseline", "#c3c2b7");
  const secondary = useCssVar("--text-secondary", "#52514e");

  const bars = [focus, other];
  const data = bars.map((b) => ({
    label: b.label,
    目標: b.target,
    完了: b.completed,
    rateLabel: b.rate === null ? "" : formatPercent(b.rate),
  }));
  const completedColors = [seriesFocus, seriesOther];

  return (
    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] p-4">
      <h3 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">注力クライアント・その他の達成率（粗利）</h3>
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={data} margin={{ top: 20, right: 16, left: 0, bottom: 0 }} barGap={8} barCategoryGap="30%">
          <CartesianGrid stroke={gridline} vertical={false} />
          <XAxis
            dataKey="label"
            stroke={muted}
            tick={{ fill: muted, fontSize: 12 }}
            axisLine={{ stroke: baseline }}
            tickLine={false}
          />
          <YAxis
            tickFormatter={yenAxisTick}
            stroke={muted}
            tick={{ fill: muted, fontSize: 12 }}
            axisLine={{ stroke: baseline }}
            tickLine={false}
            width={64}
          />
          <Tooltip content={(props) => <ChartTooltip {...props} valueFormatter={formatYen} headingFormatter={(l) => String(l)} />} />
          <Bar dataKey="目標" fill={seriesTarget} radius={[4, 4, 0, 0]} maxBarSize={56} />
          <Bar dataKey="完了" radius={[4, 4, 0, 0]} maxBarSize={56}>
            {data.map((d, i) => (
              <Cell key={d.label} fill={completedColors[i]} />
            ))}
            <LabelList dataKey="rateLabel" position="top" style={{ fill: secondary, fontSize: 12 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <div className="mt-2 flex flex-wrap justify-center gap-4 text-xs text-[var(--text-secondary)]">
        <LegendItem color={seriesTarget} label="目標" />
        <LegendItem color={seriesFocus} label="注力クライアントの完了" />
        <LegendItem color={seriesOther} label="その他の完了" />
      </div>
    </div>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}
