"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 経営サマリーの実績を記録する(2026-12-10)。金額はサーバーがfreeeの連携値(保存済みの月次業績)から求める。
 * PDF(経理報告)の値は照合用で、連携値を合わせることはしない(差額と理由を残す)。記録済みなら訂正版として追加する。
 */
export function ManagementSummaryRecordForm({ throughMonth, label, recorded }: { throughMonth: string; label: string; recorded: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ reportDate: "", note: "", reason: "", pdfRevenue: "", pdfOrdinary: "", pdfOperating: "", documentName: "", explanation: "" });
  const [status, setStatus] = useState<{ saving: boolean; message?: string }>({ saving: false });
  const kind = recorded ? "correction" : "initial";
  const yen = (v: string) => (v.trim() === "" ? null : Number(v.replace(/[,，\s]/g, "").replace(/^▲/, "-")));

  async function save() {
    const pdf = { revenue: yen(f.pdfRevenue), ordinaryProfit: yen(f.pdfOrdinary), operatingProfit: yen(f.pdfOperating), documentName: f.documentName || null, explanation: f.explanation || null };
    if ([pdf.revenue, pdf.ordinaryProfit, pdf.operatingProfit].some((v) => v !== null && !Number.isSafeInteger(v))) {
      return setStatus({ saving: false, message: "PDFの金額は円の整数で入力してください" });
    }
    if (kind === "correction" && !f.reason.trim()) return setStatus({ saving: false, message: "訂正の理由を入力してください" });
    setStatus({ saving: true });
    try {
      const response = await fetch("/api/management-summary-records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ throughMonth, kind, reportDate: f.reportDate || null, note: f.note || null, reason: f.reason || null, pdf }),
      });
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      if (!response.ok) {
        return setStatus({ saving: false, message: response.status === 403 ? "権限がありません" : (body.message ?? "保存に失敗しました") });
      }
      setStatus({ saving: false });
      setOpen(false);
      router.refresh();
    } catch {
      setStatus({ saving: false, message: "保存に失敗しました" });
    }
  }

  const button = "rounded border border-[var(--border-hairline)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-50";
  const input = "rounded border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]";
  if (!open) {
    return (
      <button type="button" className={button} onClick={() => setOpen(true)}>
        {recorded ? "訂正版を追加" : "この値を記録"}
      </button>
    );
  }
  const field = (key: keyof typeof f, text: string, type = "text") => (
    <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
      {text}
      <input type={type} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} className={input} />
    </label>
  );
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] p-3 text-left whitespace-normal">
      <p className="text-xs text-[var(--text-secondary)]">{`${label}の累計を、freeeの連携値（月末後に取得した月次業績の合計）で${recorded ? "訂正版として追加" : "記録"}します。前の版は残ります。`}</p>
      <div className="flex flex-wrap gap-2">
        {field("reportDate", "経理報告の報告日", "date")}
        {field("note", "注記（任意）")}
        {recorded && field("reason", "訂正の理由（必須）")}
      </div>
      <p className="text-xs text-[var(--text-secondary)]">PDF（照合資料）の値（任意。連携値は変えず、差額と理由を記録します）</p>
      <div className="flex flex-wrap gap-2">
        {field("documentName", "資料名")}
        {field("pdfRevenue", "売上高累計")}
        {field("pdfOrdinary", "経常利益累計")}
        {field("pdfOperating", "営業利益累計")}
        {field("explanation", "差額の理由")}
      </div>
      <div className="flex gap-2">
        <button type="button" className={button} disabled={status.saving} onClick={save}>
          {status.saving ? "保存中…" : "保存"}
        </button>
        <button type="button" className={button} onClick={() => setOpen(false)}>
          閉じる
        </button>
        {status.message && <span className="text-xs text-[var(--status-serious)]">{status.message}</span>}
      </div>
    </div>
  );
}
