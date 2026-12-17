"use client";

import { useMemo, useState } from "react";
import { CrTabs } from "@/components/CrTabs";
import { StatCard } from "@/components/StatCard";
import { MonthlyTable } from "@/components/MonthlyTable";
import { MonthlyCumulativeTable } from "@/components/MonthlyCumulativeTable";
import { CrossCrProgressTable } from "@/components/CrossCrProgressTable";
import { ClientRankingTable } from "@/components/ClientRankingTable";
import { LeaderRankingTable } from "@/components/LeaderRankingTable";
import { PeriodSummarySection } from "@/components/PeriodSummarySection";
import { CategoryPieChart } from "@/components/CategoryPieChart";
import { MonthlyOrderSummaryCard } from "@/components/MonthlyOrderSummaryCard";
import { PipelineDealsSection } from "@/components/PipelineDealsSection";
import { NewInquiriesSection } from "@/components/NewInquiriesSection";
import { CumulativeProgressChart } from "./charts/CumulativeProgressChart";
import { PeriodComparisonChart } from "./charts/PeriodComparisonChart";
import { summarizePeriod } from "@/features/sales-progress/aggregate";
import { buildCategorySlices } from "@/features/sales-progress/categoryChart";
import {
  extractNewInquiryDeals,
  sumConfidenceForecastByMonth,
} from "@/features/sales-progress/pipelineGrouping";
import { FULL_YEAR, HALVES, QUARTERS, fiscalTermDateRange } from "@/config/fiscalPeriods";
import { getConcreteCrIdsForTerm, getCrListForTerm } from "@/domain/types";
import type { CrId, CrProgress, ProcessMemo } from "@/domain/types";
import { formatTime } from "@/utils/format";

/** 全社の右に置く「新規」タブ(各CRの受注確度Cを集めた一覧、ユーザー指示2026-12-14) */
const NEW_INQUIRIES_TAB = "NEW";
type DashboardTab = CrId | typeof NEW_INQUIRIES_TAB;

interface DashboardClientProps {
  progressByCr: CrProgress[];
  currentMonth: number;
  /** 表示中の期が今期か。過去の期では現在月の赤線を出さない */
  isCurrentTerm: boolean;
  term: number;
  /** データ取得時刻。ヘッダーと同じ値を使い、フッターにも取得元・取得日時を表示する */
  fetchedAt: Date;
  /** "Salesforce"/"モックデータ"等、取得元を示す短いラベル */
  dataSourceLabel: string;
  /** ダッシュボード独自メモ（Firestore、processId基準）。CR別タブ下部の案件一覧でのみ使う */
  processMemosByProcessId: Record<string, ProcessMemo>;
}

export function DashboardClient({
  progressByCr,
  currentMonth,
  isCurrentTerm,
  term,
  fetchedAt,
  dataSourceLabel,
  processMemosByProcessId: initialProcessMemosByProcessId,
}: DashboardClientProps) {
  const [selectedTab, setSelectedTab] = useState<DashboardTab>("ALL");
  const showNewInquiries = selectedTab === NEW_INQUIRIES_TAB;
  const selectedCr: CrId = showNewInquiries ? "ALL" : selectedTab;
  // SSR取得時点のスナップショットをそのまま子へ渡すと、CRタブ切替でその行が
  // アンマウント→再マウントされた際に保存直後の値が失われる(ユーザー報告、
  // 2026-09-13)。保存成功のたびにここへ反映し、以後はこの状態を正とする
  const [processMemosByProcessId, setProcessMemosByProcessId] = useState(
    initialProcessMemosByProcessId
  );
  function handleMemoSaved(processId: string, memo: ProcessMemo) {
    setProcessMemosByProcessId((prev) => ({ ...prev, [processId]: memo }));
  }
  const crList = useMemo(() => getCrListForTerm(term), [term]);
  const tabList = useMemo(
    () => [crList[0], { id: NEW_INQUIRIES_TAB as DashboardTab, label: "新規" }, ...crList.slice(1)],
    [crList]
  );
  const newInquiriesByCr = useMemo(
    () =>
      getConcreteCrIdsForTerm(term).map((crId) => ({
        crId,
        deals: extractNewInquiryDeals(progressByCr.find((p) => p.crId === crId)?.pipelineDeals ?? []),
      })),
    [progressByCr, term]
  );
  // CR一覧は事業期によって変わる(48・49期はCR1〜3、50期以降はCR1〜4、
  // ユーザー確定2026-09-01)。CR4選択中に48/49期へ切り替えるなど、選択中のCRが
  // 新しい期に存在しない場合は表示上は全社(ALL)へフォールバックする
  // (existingのselectedCr自体は変更しない。存在しないcrIdでfindするとクラッシュするため)
  const effectiveCr = crList.some((cr) => cr.id === selectedCr) ? selectedCr : "ALL";

  const current = useMemo(
    () => progressByCr.find((p) => p.crId === effectiveCr) ?? progressByCr[0],
    [progressByCr, effectiveCr]
  );

  const orderYearSummary = summarizePeriod(
    FULL_YEAR.label,
    FULL_YEAR.months,
    current.order
  );
  const completedYearSummary = summarizePeriod(
    FULL_YEAR.label,
    FULL_YEAR.months,
    current.completed
  );

  const orderQuarterSummaries = QUARTERS.map((q) =>
    summarizePeriod(q.label, q.months, current.order)
  );
  const orderHalfSummaries = HALVES.map((h) =>
    summarizePeriod(h.label, h.months, current.order)
  );

  const completedQuarterSummaries = QUARTERS.map((q) =>
    summarizePeriod(q.label, q.months, current.completed)
  );
  const completedHalfSummaries = HALVES.map((h) =>
    summarizePeriod(h.label, h.months, current.completed)
  );

  // 月別受注サマリーの確度A・確度B表示用。当月の受注予測に入っている未確定(提案・見積)分で、
  // 「◯月の受注（確定分）」とは重複しない（ユーザー確定、2026-10-01）
  const [confidenceAForecast, confidenceBForecast] = useMemo(() => {
    const deals = current.pipelineDeals ?? [];
    const dateRange = fiscalTermDateRange(term);
    return [
      sumConfidenceForecastByMonth(deals, dateRange, "A ").get(currentMonth) ?? null,
      sumConfidenceForecastByMonth(deals, dateRange, "B ").get(currentMonth) ?? null,
    ];
  }, [current.pipelineDeals, term, currentMonth]);

  // 当月単月の受注・完了（全タブ共通、ユーザー確定2026-09-14）。累計ではなくその月単体の実績
  const currentMonthOrder = current.order.find((m) => m.month === currentMonth) ?? null;
  const currentMonthCompleted = current.completed.find((m) => m.month === currentMonth) ?? null;
  // 全社タブの月別完了・受注累計・完了累計グラフで、縦の目盛り線を赤にする月（ユーザー指示2026-12-17）
  const currentMonthLine = isCurrentTerm ? currentMonth : undefined;
  // 全社タブの当月受注・完了カードに並べるCR別の粗利達成率(ユーザー指示、2026-10-24)。CRはその期の一覧順
  const crRatesFor = (kind: "order" | "completed") =>
    crList
      .filter((cr) => cr.id !== "ALL")
      .map((cr) => ({
        label: cr.label,
        rate:
          progressByCr.find((p) => p.crId === cr.id)?.[kind].find((m) => m.month === currentMonth)?.achievementRate ??
          null,
      }));

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
      <CrTabs<DashboardTab>
        crList={tabList}
        selected={showNewInquiries ? NEW_INQUIRIES_TAB : effectiveCr}
        onSelect={setSelectedTab}
      />

      {showNewInquiries ? (
        <NewInquiriesSection
          byCr={newInquiriesByCr}
          memosByProcessId={processMemosByProcessId}
          onMemoSaved={handleMemoSaved}
        />
      ) : (
        <>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StatCard
            title={`${currentMonth}月の受注`}
            sales={currentMonthOrder?.sales ?? null}
            grossProfit={currentMonthOrder?.grossProfit ?? null}
            targetGrossProfit={currentMonthOrder?.targetGrossProfit ?? 0}
            achievementRate={currentMonthOrder?.achievementRate ?? null}
            crRates={effectiveCr === "ALL" ? crRatesFor("order") : undefined}
          />
          <StatCard
            title={`${currentMonth}月の完了`}
            sales={currentMonthCompleted?.sales ?? null}
            grossProfit={currentMonthCompleted?.grossProfit ?? null}
            targetGrossProfit={currentMonthCompleted?.targetGrossProfit ?? 0}
            achievementRate={currentMonthCompleted?.achievementRate ?? null}
            crRates={effectiveCr === "ALL" ? crRatesFor("completed") : undefined}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StatCard
            title="累計（通年受注）"
            sales={orderYearSummary.sales}
            grossProfit={orderYearSummary.grossProfit}
            targetGrossProfit={orderYearSummary.targetGrossProfit}
            achievementRate={orderYearSummary.achievementRate}
          />
          <StatCard
            title="累計（通年完了）"
            sales={completedYearSummary.sales}
            grossProfit={completedYearSummary.grossProfit}
            targetGrossProfit={completedYearSummary.targetGrossProfit}
            achievementRate={completedYearSummary.achievementRate}
          />
        </div>

        <hr className="mt-[76px] border-t-2 border-[var(--baseline)]" />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <PeriodComparisonChart
            title="月別受注：前期／今期"
            current={current.order}
            previous={current.previousOrder}
            currentColorVar="--series-1"
          />
          <PeriodComparisonChart
            title="月別完了：前期／今期"
            current={current.completed}
            previous={current.previousCompleted}
            currentColorVar="--series-2"
            highlightMonth={effectiveCr === "ALL" ? currentMonthLine : undefined}
          />
        </div>

        {effectiveCr === "ALL" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <CumulativeProgressChart
              title="受注累計：今期／前期／目標"
              current={current.order}
              previous={current.previousOrder}
              currentColorVar="--series-1"
              highlightMonth={currentMonthLine}
            />
            <CumulativeProgressChart
              title="完了累計：今期／前期／目標"
              current={current.completed}
              previous={current.previousCompleted}
              currentColorVar="--series-2"
              highlightMonth={currentMonthLine}
            />
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <MonthlyCumulativeTable title="受注" data={current.order} />
          <MonthlyCumulativeTable title="完了" data={current.completed} />
        </div>

        {effectiveCr === "ALL" && (
          <>
            <hr className="mt-[76px] border-t-2 border-[var(--baseline)]" />

            <CrossCrProgressTable progressByCr={progressByCr} currentMonth={currentMonth} term={term} series="order" />
            <CrossCrProgressTable progressByCr={progressByCr} currentMonth={currentMonth} term={term} series="completed" />

            <div>
              <h3 className="mb-4 text-sm font-medium text-[var(--text-secondary)]">
                区分別（受注）
              </h3>
              <CategoryPieChart
                title="全社"
                slices={buildCategorySlices(current.orderByCategory, current.orderByCategory)}
              />
              <div className="mt-4 flex flex-wrap justify-center gap-6">
                {crList
                  .filter((cr) => cr.id !== "ALL")
                  .map((cr) => {
                    const crProgress = progressByCr.find((p) => p.crId === cr.id);
                    if (!crProgress) return null;
                    return (
                      <CategoryPieChart
                        key={cr.id}
                        title={cr.label}
                        slices={buildCategorySlices(current.orderByCategory, crProgress.orderByCategory)}
                        compact
                      />
                    );
                  })}
              </div>
            </div>
          </>
        )}

        {effectiveCr !== "ALL" && (
          <>
            <hr className="mt-[75px] border-t-2 border-[var(--baseline)]" />

            <div className="flex flex-col gap-6 rounded-lg bg-[var(--surface-sunken)] p-4">
              <MonthlyOrderSummaryCard
                currentMonth={currentMonth}
                confirmedOrder={currentMonthOrder}
                confidenceAForecast={confidenceAForecast}
                confidenceBForecast={confidenceBForecast}
              />
              <PipelineDealsSection
                crId={effectiveCr}
                deals={current.pipelineDeals ?? []}
                memosByProcessId={processMemosByProcessId}
                onMemoSaved={handleMemoSaved}
              />
            </div>
          </>
        )}

        <hr className="mt-[76px] border-t-2 border-[var(--baseline)]" />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <ClientRankingTable
            title="受注額（粗利）トップ20クライアント"
            clients={current.topOrderClients}
            accentColorVar="--series-1"
          />
          <ClientRankingTable
            title="完了額（粗利）トップ20クライアント"
            clients={current.topCompletedClients}
            accentColorVar="--series-2"
          />
        </div>

        {effectiveCr === "ALL" ? (
          <>
            <hr className="mt-[76px] border-t-2 border-[var(--baseline)]" />

            <div>
              <h3 className="mb-2 text-sm font-medium text-[var(--text-secondary)]">
                全社月別詳細
              </h3>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <MonthlyTable title="受注" data={current.order} total={orderYearSummary} />
                <MonthlyTable title="完了" data={current.completed} total={completedYearSummary} />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <PeriodSummarySection title="受注：四半期累計" summaries={orderQuarterSummaries} />
              <PeriodSummarySection
                title="受注：上半期・下半期累計"
                summaries={orderHalfSummaries}
                spaced
              />
              <PeriodSummarySection
                title="完了：四半期累計"
                summaries={completedQuarterSummaries}
              />
              <PeriodSummarySection
                title="完了：上半期・下半期累計"
                summaries={completedHalfSummaries}
                spaced
              />
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <LeaderRankingTable
                title="受注（粗利）リーダー別"
                leaders={current.topOrderLeaders}
                accentColorVar="--series-1"
              />
              <LeaderRankingTable
                title="完了（粗利）リーダー別"
                leaders={current.topCompletedLeaders}
                accentColorVar="--series-2"
              />
            </div>
          </>
        )}
        </>
      )}

      <p className="pb-2 text-center text-xs text-[var(--text-muted)]">
        表示中: {currentMonth}月時点までの実績（{dataSourceLabel}、取得日時 {formatTime(fetchedAt)}）
      </p>
    </div>
  );
}
