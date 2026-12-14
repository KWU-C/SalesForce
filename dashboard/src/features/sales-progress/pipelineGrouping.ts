import type { PipelineDeal } from "@/domain/types";

export interface PipelineDealGroup {
  confidence: string;
  deals: PipelineDeal[];
  /** 受注確度A・Bグループのみ粗利合計を持つ（ユーザー確定、それ以外はnull） */
  grossProfitSubtotal: number | null;
  /** 受注確度A・Bグループのみ売上合計を持つ（粗利合計と同じ基準、それ以外はnull） */
  salesSubtotal: number | null;
}

/** 受注確度ラベルが"A "または"B "で始まる場合のみ合計行を追加する（ユーザー確定） */
function hasSubtotal(confidence: string): boolean {
  return confidence.startsWith("A ") || confidence.startsWith("B ");
}

export interface ConfidenceForecast {
  grossProfit: number;
  sales: number;
}

/**
 * 指定した受注確度(confidencePrefix、"A "/"B ")のパイプライン案件(提案・見積＝未確定)を
 * 受注予定日(expectedOrderDate)の暦月ごとに合算する。
 * 月別受注サマリーの「◯月の受注（確度A）」「◯月の受注（確度B）」表示用で、「◯月の受注（確定分）」には
 * 含まれないその月の受注予測分を表す（ユーザー確定、2026-10-01）。
 * 対象は受注予定日がdateRange(表示中の事業期、両端含むYYYY-MM-DD)内の案件のみ。
 * 受注予定日が未入力の案件はどの月にも計上しない。該当案件の無い月はキー自体を持たない。
 */
export function sumConfidenceForecastByMonth(
  deals: PipelineDeal[],
  dateRange: { start: string; end: string },
  confidencePrefix: "A " | "B "
): Map<number, ConfidenceForecast> {
  const byMonth = new Map<number, ConfidenceForecast>();
  for (const deal of deals) {
    const date = deal.expectedOrderDate;
    if (!deal.confidence.startsWith(confidencePrefix) || !date) continue;
    if (date < dateRange.start || date > dateRange.end) continue;
    const month = Number(date.slice(5, 7));
    const total = byMonth.get(month) ?? { grossProfit: 0, sales: 0 };
    total.grossProfit += deal.grossProfit ?? 0;
    total.sales += deal.sales ?? 0;
    byMonth.set(month, total);
  }
  return byMonth;
}

/**
 * パイプライン案件を受注確度ごとにグルーピングし、A・Bグループのみ粗利・売上合計を付与する。
 * グループの並び順は受注確度ラベルの文字列順（A, B, C, D...の順に自然に揃う）。
 */
export function groupPipelineDealsByConfidence(deals: PipelineDeal[]): PipelineDealGroup[] {
  const byConfidence = new Map<string, PipelineDeal[]>();
  for (const deal of deals) {
    const group = byConfidence.get(deal.confidence);
    if (group) {
      group.push(deal);
    } else {
      byConfidence.set(deal.confidence, [deal]);
    }
  }

  return [...byConfidence.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([confidence, groupDeals]) => ({
      confidence,
      deals: groupDeals,
      grossProfitSubtotal: hasSubtotal(confidence)
        ? groupDeals.reduce((sum, d) => sum + (d.grossProfit ?? 0), 0)
        : null,
      salesSubtotal: hasSubtotal(confidence)
        ? groupDeals.reduce((sum, d) => sum + (d.sales ?? 0), 0)
        : null,
    }));
}

/**
 * 受注確度「C (新規問い合わせ)」の案件だけを取り出す(新規タブ用、ユーザー指示2026-12-14)。
 * ラベルの括弧内の表記揺れに左右されないよう、他の確度判定と同じく先頭の"C "で判定する。
 * 並び順は元の配列順を保つ。
 */
export function extractNewInquiryDeals(deals: PipelineDeal[]): PipelineDeal[] {
  return deals.filter((deal) => deal.confidence.startsWith("C "));
}
