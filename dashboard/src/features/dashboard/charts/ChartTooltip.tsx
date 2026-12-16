"use client";

import type { ReactNode } from "react";
import type { TooltipContentProps } from "recharts";

export function ChartTooltip({
  active,
  payload,
  label,
  valueFormatter,
  headingFormatter = (l) => `${l}月`,
  footer,
}: TooltipContentProps & {
  valueFormatter: (v: number) => string;
  /** 見出しの書式。既定は月別グラフ用の「◯月」 */
  headingFormatter?: (label: unknown) => string;
  /** 系列の下（一番下）に出す補足行 */
  footer?: ReactNode;
}) {
  if (!active || !payload || payload.length === 0) return null;

  return (
    <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-2 text-sm shadow-sm">
      <p className="mb-1 text-xs text-[var(--text-muted)]">{headingFormatter(label)}</p>
      {payload.map((entry, i) => (
        <div key={i} className="flex items-center gap-2">
          <span
            className="inline-block h-[2px] w-3"
            style={{ backgroundColor: entry.color }}
          />
          <span className="font-medium tabular-nums text-[var(--text-primary)]">
            {typeof entry.value === "number"
              ? valueFormatter(entry.value)
              : entry.value}
          </span>
          <span className="text-[var(--text-secondary)]">{entry.name}</span>
        </div>
      ))}
      {footer && (
        <div className="mt-1 border-t border-[var(--border-hairline)] pt-1">{footer}</div>
      )}
    </div>
  );
}
