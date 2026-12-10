// クライアントコンポーネントからも読み込むため、freee/Firestoreに依存するモジュールはimportしない。

/**
 * その月の仕掛品振替の状況(2026-12-10、12/9の経理報告照合で判明した誤判定の修正)。
 * freeeの月次試算表の[製]期末仕掛品は、借方＝前月末の仕掛品の戻し(月初の洗替)、貸方＝当月末の評価計上
 * (49期9月〜50期11月の全月で、借方＝前月末のBS仕掛品、貸方＝当月末のBS仕掛品と一致することを確認)。
 * - valued: 当月末の評価計上(貸方)がある → 反映あり
 * - reversalOnly: 前月分の戻し(借方)だけ → 未確認。月末評価が未計上か、評価額が0円かを判定できない
 * - noEntry: 仕訳なし → 未確認(前月末も今月末も0円か、未計上か判定できない)
 * - unknown: 借方・貸方を保存していない旧形式の保存値 → 未確認(次の更新で取り直すまで)
 * 仕掛品残高が0でないことは判定に使わない(評価額が正しく0円の月がありうる)。0円評価で確定した月は
 * 経理確認の対象月の指定で累計に含める。
 */
export type WipTransferStatus = "valued" | "reversalOnly" | "noEntry" | "unknown";

export interface WipTransferAmounts {
  /** [製]期末仕掛品の当月の借方(前月末分の戻し)。旧形式の保存値はnull */
  wipReversal: number | null;
  /** [製]期末仕掛品の当月の貸方(当月末の評価計上)。旧形式の保存値はnull */
  wipValuation: number | null;
}

export function wipTransferStatus(amounts: WipTransferAmounts): WipTransferStatus {
  const { wipReversal, wipValuation } = amounts;
  if (wipReversal === null || wipValuation === null) return "unknown";
  if (wipValuation !== 0) return "valued";
  if (wipReversal !== 0) return "reversalOnly";
  return "noEntry";
}

/** 当月末の仕掛品の評価計上が確認できた月か(累計・仕掛品振替反映分の対象) */
export function isWipValued(amounts: WipTransferAmounts): boolean {
  return wipTransferStatus(amounts) === "valued";
}

const LABELS: Record<WipTransferStatus, string> = {
  valued: "反映あり",
  reversalOnly: "未確認（戻しのみ）",
  noEntry: "未確認（仕訳なし）",
  unknown: "未確認（再取得待ち）",
};

export function wipTransferStatusLabel(amounts: WipTransferAmounts): string {
  return LABELS[wipTransferStatus(amounts)];
}

const REASONS: Record<WipTransferStatus, string> = {
  valued: "当月末の評価計上あり",
  reversalOnly: "前月分の戻しのみ",
  noEntry: "仕訳なし",
  unknown: "再取得待ち",
};

/** 未確認の理由の短い説明(概要の対象外の月の注記用) */
export function wipTransferReason(amounts: WipTransferAmounts): string {
  return REASONS[wipTransferStatus(amounts)];
}
