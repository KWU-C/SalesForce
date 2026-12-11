// クライアントコンポーネント(RevenueTargetForm)からも読み込むため、Firestore等に依存するモジュールはimportしない。

/**
 * 売上高の年間目標(2026-12-11、ユーザー指定)。経営サマリーの「対目標」に使う。
 * 目標額は業務データのためGitに置かず、Firestore(revenueTargets/current)に期ごとに保存する。画面の「売上目標を設定」で入力する。
 * 対目標の目標＝年間目標を月割りにして期首からの月数を掛けたもの(1円未満は四捨五入)。
 */
export interface RevenueTargets {
  /** 期 → 年間の売上目標(円) */
  annualByTerm: Record<string, number>;
  updatedBy: string;
  /** ISO文字列 */
  updatedAt: string;
  /** 上書き前の値(古い順) */
  revisions: { annualByTerm: Record<string, number>; updatedBy: string; updatedAt: string }[];
}

/** 期首から monthsFromStart か月分の売上目標(年間目標÷12×月数)。年間目標が無ければ null */
export function cumulativeRevenueTarget(annual: number | null, monthsFromStart: number): number | null {
  if (annual === null) return null;
  return Math.round((annual * monthsFromStart) / 12);
}

/** 保存要求の検証: 期は1〜999の整数、年間目標は正の整数(円)または null(削除)。それ以外は undefined */
export function parseRevenueTargetInput(body: unknown): { term: number; annual: number | null } | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { term, annual } = body as Record<string, unknown>;
  if (typeof term !== "number" || !Number.isInteger(term) || term < 1 || term > 999) return undefined;
  if (annual === null) return { term, annual: null };
  if (typeof annual !== "number" || !Number.isSafeInteger(annual) || annual <= 0) return undefined;
  return { term, annual };
}

/** Firestoreの値を読む。形が違えば未設定として扱う */
export function parseStoredRevenueTargets(data: unknown): RevenueTargets | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  const m = d.annualByTerm;
  if (
    typeof m !== "object" ||
    m === null ||
    !Object.values(m).every((v) => typeof v === "number" && Number.isFinite(v) && v > 0) ||
    typeof d.updatedBy !== "string" ||
    typeof d.updatedAt !== "string" ||
    !Array.isArray(d.revisions)
  ) {
    return null;
  }
  return d as unknown as RevenueTargets;
}
