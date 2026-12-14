"use client";

import { NewInquiryDealRow } from "@/components/NewInquiryDealRow";
import type { ConcreteCrId, PipelineDeal, ProcessMemo } from "@/domain/types";
import { sortHighlightedFirst } from "@/features/sales-progress/resolveHighlighted";

interface NewInquiriesSectionProps {
  /** その期のCR順。各CRの受注確度C(新規問い合わせ)の案件 */
  byCr: { crId: ConcreteCrId; deals: PipelineDeal[] }[];
  memosByProcessId: Record<string, ProcessMemo>;
  onMemoSaved: (processId: string, memo: ProcessMemo) => void;
}

/**
 * 新規タブ: 各CRタブの「C (新規問い合わせ)」をCRごとの表に分けて並べる(ユーザー指示、2026-12-14)。
 * 並び順はCRタブの案件一覧と同じく色付け済みの案件を上にする。
 */
export function NewInquiriesSection({ byCr, memosByProcessId, onMemoSaved }: NewInquiriesSectionProps) {
  return (
    <div className="flex flex-col gap-6 rounded-lg bg-[var(--surface-sunken)] p-4">
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-medium text-[var(--text-secondary)]">
          新規問い合わせ（受注確度C）
        </h3>
        <span className="text-xs text-[var(--text-muted)]">粗利単位：千円</span>
      </div>
      {byCr.map(({ crId, deals }) => (
        <div
          key={crId}
          className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)]"
        >
          <div className="flex items-baseline justify-between border-b border-[var(--border-hairline)] px-4 py-2">
            <h4 className="text-sm font-medium text-[var(--text-primary)]">{crId}新規</h4>
            <span className="text-xs text-[var(--text-muted)]">{deals.length}件</span>
          </div>
          {deals.length === 0 ? (
            <p className="px-4 py-4 text-center text-sm text-[var(--text-muted)]">対象データなし</p>
          ) : (
            <table className="w-full table-fixed text-sm">
              <thead>
                <tr className="border-b border-[var(--gridline)] text-left text-xs text-[var(--text-muted)]">
                  <th className="w-[15%] px-4 py-1.5 font-normal">クライアント名</th>
                  <th className="w-[25%] px-2 py-1.5 font-normal">案件名</th>
                  <th className="w-[10%] px-2 py-1.5 text-right font-normal">粗利</th>
                  <th className="w-1/2 px-2 py-1.5 font-normal">メモ</th>
                </tr>
              </thead>
              <tbody>
                {sortHighlightedFirst(deals, memosByProcessId).map((deal) => (
                  <NewInquiryDealRow
                    key={deal.processId}
                    deal={deal}
                    crId={crId}
                    memo={memosByProcessId[deal.processId]}
                    onMemoSaved={onMemoSaved}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}
