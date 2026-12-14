"use client";

import { useState } from "react";
import { ProcessMemoEditor } from "@/components/ProcessMemoEditor";
import type { ConcreteCrId, PipelineDeal, ProcessMemo } from "@/domain/types";
import { isMemoStale } from "@/features/sales-progress/memoStaleness";
import { resolveHighlighted } from "@/features/sales-progress/resolveHighlighted";
import { formatDateTime, formatThousandYen } from "@/utils/format";

interface NewInquiryDealRowProps {
  deal: PipelineDeal;
  crId: ConcreteCrId;
  /** DashboardClientが持つ独自メモ(CRタブと共通の状態)。保存するとCRタブ側にも反映される */
  memo: ProcessMemo | undefined;
  onMemoSaved: (processId: string, memo: ProcessMemo) => void;
}

/**
 * 新規タブ(受注確度C)の1行(ユーザー指示、2026-12-14)。
 * クライアント名の頭はCRタブのチェックボックスではなく▶/▼の開閉ボタンで、
 * 閉じているときはメモを3行まで表示し、開くと全文・最終更新日・独自メモの編集欄を出す。
 * 独自メモはCRタブの案件一覧と同じデータ(processId基準)で、どちらで保存しても同じ値になる。
 * 行の色付け(●・手動チェック)はCRタブ側で操作し、ここでは表示だけする。
 */
export function NewInquiryDealRow({ deal, crId, memo, onMemoSaved }: NewInquiryDealRowProps) {
  const [open, setOpen] = useState(false);
  const highlighted = resolveHighlighted({
    salesforceMemo: deal.salesforceMemo,
    salesforceMemoUpdatedAt: deal.salesforceMemoUpdatedAt,
    dashboardHighlighted: memo?.highlighted ?? false,
    dashboardHighlightedUpdatedAt: memo?.highlightedUpdatedAt,
  });
  const memoStale = isMemoStale(deal.salesforceMemoUpdatedAt);
  const memoId = `new-inquiry-memo-${deal.processId}`;

  return (
    <tr
      className={`border-b border-[var(--gridline)] align-top last:border-b-0 ${
        highlighted ? "bg-[#fdf3d0]" : ""
      }`}
    >
      <td className="px-4 py-2 text-[var(--text-primary)]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={memoId}
          className="flex items-start gap-2 text-left"
        >
          <span aria-hidden className="mt-0.5 w-3 shrink-0 text-[10px] text-[var(--text-muted)]">
            {open ? "▼" : "▶"}
          </span>
          <span>{deal.clientName ?? "—"}</span>
        </button>
      </td>
      <td className="px-2 py-2 text-[var(--text-primary)]">{deal.dealName}</td>
      <td className="px-2 py-2 text-right font-medium tabular-nums text-[var(--text-primary)]">
        {deal.grossProfit === null ? "—" : formatThousandYen(deal.grossProfit)}
      </td>
      <td className="px-2 py-2">
        <div id={memoId} className="flex flex-col gap-2">
          <p
            className={`whitespace-pre-wrap text-[var(--text-primary)] ${open ? "" : "line-clamp-3"}`}
          >
            {deal.salesforceMemo || "—"}
          </p>
          {open ? (
            <>
              <p
                className={`text-[10px] ${
                  memoStale
                    ? "self-start rounded-sm bg-[#e6cdcd] px-1 font-bold text-[var(--status-critical)]"
                    : "text-[var(--text-muted)]"
                }`}
              >
                案件: 最終更新日 {formatDateTime(new Date(deal.salesforceMemoUpdatedAt))}
              </p>
              <ProcessMemoEditor
                processId={deal.processId}
                crId={crId}
                initialMemo={memo}
                onSaved={onMemoSaved}
              />
            </>
          ) : (
            memo?.memo && (
              <p className="line-clamp-3 whitespace-pre-wrap rounded bg-[var(--surface-sunken)] px-2 py-1 text-xs text-[var(--text-secondary)]">
                {memo.memo}
              </p>
            )
          )}
        </div>
      </td>
    </tr>
  );
}
