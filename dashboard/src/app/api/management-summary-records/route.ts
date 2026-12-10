import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isManagementDashboardAuthorized } from "@/config/managementDashboardAccess";
import { targetMonthPeriod } from "@/features/management-dashboard/accountingReports";
import { parseRecordRequest, versionFromColumn } from "@/features/management-dashboard/managementSummaryRecords";
import { getStoredTermPerformance } from "@/features/management-dashboard/monthlyPerformanceService";
import { summarizePerformanceColumn, targetMonth } from "@/features/management-dashboard/overviewComparison";
import {
  appendManagementSummaryVersion,
  SummaryRecordExistsError,
  SummaryRecordMissingError,
} from "@/repositories/managementSummaryRecordRepository";
import { verifyIapJwt } from "@/services/iap/verifyIapJwt";

/**
 * 経営サマリーの実績の記録(2026-12-10)。経理報告の時点で、freeeの連携値(保存済みの月次業績の合計)を記録する。
 * 金額はサーバーで保存済みの月次業績から求め、画面からは受け取らない(PDFの値は照合用として別に保存)。
 * 本文: { throughMonth, kind: "initial"|"correction", reportDate, note, reason, pdf }。経営タブの閲覧許可リストの人だけ。
 */
export async function POST(request: NextRequest) {
  const verification = await verifyIapJwt(request.headers);
  if (!verification.ok || !isManagementDashboardAuthorized(verification.email)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const now = new Date();
  const req = parseRecordRequest(body, now);
  if (!req) return NextResponse.json({ error: "invalid_request" }, { status: 400 });

  const { term, fiscalYear, month } = targetMonthPeriod(req.throughMonth);
  try {
    const snapshots = await getStoredTermPerformance(fiscalYear, month);
    const lookup = (fy: number, m: number) => snapshots.find((s) => s !== null && s.fiscalYear === fy && s.month === m) ?? null;
    const column = summarizePerformanceColumn(targetMonth(term, month), lookup, { requireMonthEnd: true });
    if (!versionFromColumn(column, req, 1, verification.email, now)) {
      return NextResponse.json({ error: "missing_months", message: "月末後に取得した月次業績が揃っていません" }, { status: 409 });
    }
    const saved = await appendManagementSummaryVersion({
      throughMonth: req.throughMonth,
      term,
      kind: req.kind,
      makeVersion: (v) => versionFromColumn(column, req, v, verification.email, now)!,
    });
    return NextResponse.json({ throughMonth: saved.throughMonth, version: saved.versions.length });
  } catch (e) {
    if (e instanceof SummaryRecordExistsError) return NextResponse.json({ error: "exists", message: "記録済みです。訂正版として追加してください" }, { status: 409 });
    if (e instanceof SummaryRecordMissingError) return NextResponse.json({ error: "missing", message: "訂正する記録がありません" }, { status: 409 });
    console.error("[management-summary-records POST] 保存に失敗しました");
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
