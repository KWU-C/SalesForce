/**
 * 資金予測の出来事ごとの「確度」と「採用根拠」、同じ取引の重複を除く台帳(2026-12-11 ユーザー承認の改修 Phase 1)。
 *
 * データの採用順位(上ほど優先): 確定実績 ＞ 確定予定 ＞ 最新情報からの算出 ＞ Salesforceの予定情報 ＞ 過去実績による推計。
 * 同じ取引を2つのデータから置かないため、置いた出来事を台帳に記録し、下位のデータを置く前に台帳と照合する。
 * 重複の判定は「種類×対象期間×取引先」の一致だけでは行わない(同じ取引先の複数の案件を誤って除かないため):
 *   1. 取引ID・案件ID・請求番号などのIDが1つでも同じ → 同じ取引
 *   2. 種類が「対象期間に1回だけ」の支払(毎月の社会保険料・住民税・源泉所得税・カードの引落しなど)で、種類と対象期間が同じ → 同じ支払
 *   3. 種類・対象期間・取引先が同じで、金額も一致(1円または1%以内) → 同じ取引
 *   種類・対象期間・取引先が同じでも金額が違うものは別の取引として扱い、「確認が必要な近い取引」として記録する。
 */

export type Confidence = "確定実績" | "確定予定" | "最新情報からの算出" | "SF予定情報" | "過去実績による推計";

/** 上ほど確度が高い(採用順位) */
export const CONFIDENCE_ORDER: readonly Confidence[] = ["確定実績", "確定予定", "最新情報からの算出", "SF予定情報", "過去実績による推計"];

export const CONFIDENCE_DESCRIPTION: Record<Confidence, string> = {
  確定実績: "基準日より後に決済済みの入出金（freeeの決済・振替の記録）",
  確定予定: "freeeに登録済みの未決済の取引、確定した給与明細など、金額と支払日が決まっているもの",
  最新情報からの算出: "最新の明細（未確定の給与明細・カードの利用明細など）から算出したもの",
  SF予定情報: "Salesforceの入金予定・原価（freee未登録）から置いたもの",
  過去実績による推計: "過去の銀行明細・支払実績の平均・中央値などから推計したもの",
};

export const confidenceRank = (c: Confidence) => CONFIDENCE_ORDER.indexOf(c);

/** 出来事の採用根拠(重複の判定に使う)。ID・取引先名は記録に保存しない(件数・金額・理由だけを残す) */
export interface Claim {
  /** 支払・入金の種類(例: "外注", "社会保険料(毎月)") */
  type: string;
  /** 対象期間(仕入月・給与月・利用月・請求月など、YYYY-MM)。分からなければ null */
  period: string | null;
  /** 取引先(正規化した名前またはID)。分からなければ null */
  partner: string | null;
  /** 取引ID・案件ID・請求番号など。同じIDを持つものは同じ取引 */
  ids: string[];
  /** 対象期間に1回だけの支払(毎月の社会保険料など)。種類と対象期間で同じ支払と判定する */
  unique?: boolean;
  amount: number;
  date: string;
  confidence: Confidence;
  /** 表示用の短い説明(取引先名を含めない) */
  label: string;
}

export interface DuplicateMatch {
  claim: Claim;
  reason: "同じID" | "対象期間に1回の同じ種類の支払" | "種類・対象期間・取引先・金額が一致";
}

export interface SkipRecord {
  scope: string;
  date: string;
  amount: number;
  type: string;
  period: string | null;
  confidence: Confidence;
  label: string;
  /** 除いた理由 */
  reason: string;
  /** 優先して置いた側(あれば) */
  keptConfidence: Confidence | null;
  keptLabel: string | null;
}

export interface NearRecord {
  scope: string;
  type: string;
  period: string | null;
  candidateAmount: number;
  existingAmount: number;
  label: string;
}

const sameAmount = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= Math.max(1, Math.abs(b) * 0.01);

export class DedupeLedger {
  private readonly placed = new Map<string, Claim[]>();
  readonly skipped: SkipRecord[] = [];
  /** 種類・対象期間・取引先は同じだが金額が違い、別の取引として置いたもの(確認用) */
  readonly near: NearRecord[] = [];
  /** 同じIDの出来事を2回置いたもの(二重計上の検出。0件であるべき) */
  readonly collisions: { scope: string; id: string; labels: string[] }[] = [];

  /** 置いた出来事を記録する。同じスコープ(ケース)で同じIDが既にあれば二重計上として collisions に残す */
  place(scope: string, claim: Claim): void {
    const list = this.placed.get(scope) ?? [];
    for (const id of claim.ids) {
      const prev = list.find((c) => c.ids.includes(id));
      if (prev) this.collisions.push({ scope, id, labels: [prev.label, claim.label] });
    }
    list.push(claim);
    this.placed.set(scope, list);
  }

  /** 候補と同じ取引が既に置いてあれば返す。近いが別の取引と判定したものは near に残す */
  findDuplicate(scope: string, candidate: Omit<Claim, "date" | "confidence" | "label"> & { label?: string }): DuplicateMatch | null {
    const list = this.placed.get(scope) ?? [];
    for (const c of list) if (candidate.ids.some((id) => c.ids.includes(id))) return { claim: c, reason: "同じID" };
    if (candidate.unique)
      for (const c of list) if (c.unique && c.type === candidate.type && c.period === candidate.period) return { claim: c, reason: "対象期間に1回の同じ種類の支払" };
    if (candidate.partner === null || candidate.period === null) return null;
    let near: Claim | null = null;
    for (const c of list) {
      if (c.type !== candidate.type || c.period !== candidate.period || c.partner !== candidate.partner) continue;
      if (sameAmount(candidate.amount, c.amount)) return { claim: c, reason: "種類・対象期間・取引先・金額が一致" };
      near = c;
    }
    if (near)
      this.near.push({ scope, type: candidate.type, period: candidate.period, candidateAmount: candidate.amount, existingAmount: near.amount, label: candidate.label ?? candidate.type });
    return null;
  }

  /** 置かなかった出来事を理由とともに記録する */
  skip(scope: string, candidate: { date: string; amount: number; type: string; period: string | null; confidence: Confidence; label: string }, reason: string, kept?: Claim | null): void {
    this.skipped.push({ scope, ...candidate, reason, keptConfidence: kept?.confidence ?? null, keptLabel: kept?.label ?? null });
  }

  claims(scope: string): readonly Claim[] {
    return this.placed.get(scope) ?? [];
  }
}

/** 既存の根拠グループ(登録済み・推計・仮定など)からの既定の確度。出来事ごとに明示した確度があればそちらを使う */
export function defaultConfidence(group: string): Confidence {
  if (group === "登録済み") return "確定予定";
  if (group === "SF予定" || group === "SF補完") return "SF予定情報";
  return "過去実績による推計";
}
