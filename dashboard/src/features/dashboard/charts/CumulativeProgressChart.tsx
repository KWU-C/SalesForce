"use client";

import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { MonthlyProgress } from "@/domain/types";
import { buildCumulativeProgress } from "@/features/sales-progress/cumulativeProgress";
import { useCssVar } from "@/utils/useCssVar";
import { formatPercent, formatYen } from "@/utils/format";
import { ChartTooltip } from "./ChartTooltip";

interface CumulativeProgressChartProps {
  title: string;
  current: MonthlyProgress[];
  previous: MonthlyProgress[];
  /** 今期の色に使うCSS変数名（--series-1=受注, --series-2=完了） */
  currentColorVar: "--series-1" | "--series-2";
  /** 縦の目盛り線を赤で示す月（現在月）。未指定なら表示しない */
  highlightMonth?: number;
}

function yenAxisTick(v: number): string {
  return `${Math.round(v / 10000).toLocaleString("ja-JP")}万`;
}

/** 期首からの粗利累計を今期・前期・目標で重ねる塗りつぶしグラフ（全社タブ専用、ユーザー指示2026-12-16） */
export function CumulativeProgressChart({
  title,
  current,
  previous,
  currentColorVar,
  highlightMonth,
}: CumulativeProgressChartProps) {
  const seriesCurrent = useCssVar(currentColorVar, "#2a78d6");
  const seriesPrevious = useCssVar("--series-previous", "#c4c1ba");
  const seriesTarget = useCssVar("--series-3", "#1baf7a");
  const gridline = useCssVar("--gridline", "#e1e0d9");
  const muted = useCssVar("--text-muted", "#898781");
  const baseline = useCssVar("--baseline", "#c3c2b7");
  const highlight = useCssVar("--current-month-line", "#d78a69");
  const secondary = useCssVar("--text-secondary", "#52514e");

  const data = buildCumulativeProgress(current, previous);

  function achievementRateText(month: unknown): string {
    const rate = data.find((d) => d.month === month)?.achievementRate ?? null;
    return rate === null ? "―" : formatPercent(rate);
  }

  return (
    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] p-4">
      <h3 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">{title}</h3>
      <ResponsiveContainer width="100%" height={280}>
        <AreaChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
          {/* 横線は実線、各月の縦線は点線 */}
          <CartesianGrid stroke={gridline} vertical={false} />
          <CartesianGrid stroke={gridline} horizontal={false} strokeDasharray="3 3" />
          <XAxis
            dataKey="month"
            tickFormatter={(m) => `${m}月`}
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
          <Tooltip
            content={(props) => (
              <ChartTooltip
                {...props}
                valueFormatter={formatYen}
                headingFormatter={(m) => (m === 9 ? "9月" : `9月〜${m}月の累計`)}
                footer={
                  <div className="flex items-center justify-center gap-2">
                    <span className="text-[var(--text-secondary)]">達成率</span>
                    <span className="font-medium tabular-nums text-[var(--text-primary)]">
                      {achievementRateText(props.label)}
                    </span>
                  </div>
                }
              />
            )}
          />
          {/* 凡例は既定だと名前順に並ぶため、描画順(目標→前期→今期)のまま表示する */}
          <Legend itemSorter={null} wrapperStyle={{ fontSize: 12, color: secondary }} />
          {highlightMonth !== undefined && (
            <ReferenceLine x={highlightMonth} stroke={highlight} shapeRendering="crispEdges" strokeDasharray="3 3" />
          )}
          <Area
            type="linear"
            dataKey="target"
            name="目標"
            stroke={seriesTarget}
            strokeWidth={2}
            strokeDasharray="4 4"
            fill={seriesTarget}
            fillOpacity={0.1}
          />
          <Area
            type="linear"
            dataKey="previous"
            name="前期"
            stroke={seriesPrevious}
            strokeWidth={2}
            fill={seriesPrevious}
            fillOpacity={0.35}
          />
          <Area
            type="linear"
            dataKey="current"
            name="今期"
            stroke={seriesCurrent}
            strokeWidth={2}
            fill={seriesCurrent}
            fillOpacity={0.3}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
