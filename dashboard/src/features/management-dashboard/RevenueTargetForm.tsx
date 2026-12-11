"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 売上高の年間目標の設定(2026-12-11)。経営サマリーの「対目標」に使う。目標額はGitに置かずFirestoreに保存する。
 * 保存API側でもIAP検証と許可リストを確認する。
 */
export function RevenueTargetForm({ term, currentAnnual }: { term: number; currentAnnual: number | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(currentAnnual === null ? "" : currentAnnual.toLocaleString("ja-JP"));
  const [status, setStatus] = useState<{ type: "idle" | "saving" | "error"; message?: string }>({ type: "idle" });

  async function save(annual: number | null) {
    if (annual !== null && !(Number.isSafeInteger(annual) && annual > 0)) {
      return setStatus({ type: "error", message: "年間の売上目標を円で入力してください" });
    }
    setStatus({ type: "saving" });
    try {
      const response = await fetch("/api/revenue-target", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ term, annual }),
      });
      if (!response.ok) {
        return setStatus({ type: "error", message: response.status === 403 ? "権限がありません" : response.status === 400 ? "入力を確認してください" : "保存に失敗しました" });
      }
      setStatus({ type: "idle" });
      setOpen(false);
      router.refresh();
    } catch {
      setStatus({ type: "error", message: "保存に失敗しました" });
    }
  }

  const buttonClass = "rounded border border-[var(--border-hairline)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-50";
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={`self-start ${buttonClass}`}>
        {`${term}期の売上目標を設定`}
      </button>
    );
  }
  const parsed = Number(value.replace(/[,，\s円]/g, ""));
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] p-3">
      <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
        {`${term}期の年間売上目標（円。対目標は月割り×期首からの月数と比べます）`}
        <input
          type="text"
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="rounded border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2 py-1 text-right text-sm text-[var(--text-primary)] tabular-nums"
        />
      </label>
      <button type="button" onClick={() => save(parsed)} disabled={status.type === "saving"} className={buttonClass}>
        {status.type === "saving" ? "保存中…" : "保存"}
      </button>
      {currentAnnual !== null && (
        <button type="button" onClick={() => save(null)} disabled={status.type === "saving"} className={buttonClass}>
          目標を削除
        </button>
      )}
      <button type="button" onClick={() => setOpen(false)} className={buttonClass}>
        閉じる
      </button>
      {status.message && <span className="text-xs text-[var(--status-serious)]">{status.message}</span>}
    </div>
  );
}
