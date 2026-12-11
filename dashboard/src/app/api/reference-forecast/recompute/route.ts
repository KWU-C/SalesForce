import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isDevDeployment } from "@/config/deployEnvironment";
import { isManagementDashboardAuthorized } from "@/config/managementDashboardAccess";
import { isReferenceForecastEnabled } from "@/features/management-dashboard/referenceForecast";
import { buildReferenceForecastRecord } from "@/features/management-dashboard/referenceForecastEngine/buildRecord";
import { collectReferenceForecastInputs, ReferenceForecastInputError } from "@/features/management-dashboard/referenceForecastEngine/collectInputs";
import { addReferenceForecast, addReserveReconciliations, getLatestReferenceForecast, listRecentReferenceForecasts } from "@/repositories/referenceForecastRepository";
import { verifyIapJwt } from "@/services/iap/verifyIapJwt";

export const dynamic = "force-dynamic";

/** 直前の記録からこの時間内は再計算しない(二重押し・同時実行の防止) */
const MIN_INTERVAL_MS = 2 * 60 * 1000;

/**
 * 資金・損益の参考予測の再計算(DEV 2026-11-18、本番 2026-11-19)。IAPで検証した、経営タブの閲覧許可リストの人だけが使える。
 * freee・Salesforceの最新データで資金予測・入金照合・準備額・支払見込額を計算し、新しい記録として追加する
 * (既存の記録は上書きしない。月末後に予測と実績を照合できるよう過去の記録は残す)。保存先は書き込みガードで
 * 本番のサービス→本番のデータベース、dev2→devのデータベースに限る。
 */
export async function POST(request: NextRequest) {
  if (!isReferenceForecastEnabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const verification = await verifyIapJwt(request.headers);
  if (!verification.ok || !isManagementDashboardAuthorized(verification.email)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const previous = await getLatestReferenceForecast();
    if (previous && Date.now() - new Date(previous.createdAt).getTime() < MIN_INTERVAL_MS) {
      return NextResponse.json({ error: "too_soon", message: "直前に計算した記録があります。2分ほどおいてから再計算してください" }, { status: 409 });
    }
    const inputs = await collectReferenceForecastInputs();
    // 答え合わせ(2026-12-11 Phase 6): 過去の記録の推計を、その後の freee の支払実績と照合する
    const pastRecords = await listRecentReferenceForecasts();
    const dev = isDevDeployment();
    const { record, warnings } = buildReferenceForecastRecord(inputs, {
      createdBy: `${dev ? "DEV" : "本番"}の再計算(${verification.email})`,
      codeCommit: process.env.APP_COMMIT_SHA || process.env.K_REVISION || "local",
      codeRevision: process.env.K_REVISION,
      computeMode: dev ? "devRecompute" : "prodRecompute",
      previous,
      pastRecords,
    });
    await addReferenceForecast(record);
    // 照合の記録は予測の記録の後に追加する(既にある照合は書かない)。失敗しても予測の記録は残る
    let reconciliation: { added: number; existing: number } | { error: string };
    try {
      reconciliation = await addReserveReconciliations(record.reserveReconciliation?.entries ?? []);
    } catch (e) {
      reconciliation = { error: e instanceof Error ? e.message.slice(0, 200) : "unknown" };
      console.error(`[reference-forecast recompute] reconciliation: ${"error" in reconciliation ? reconciliation.error : ""}`);
    }
    return NextResponse.json({ id: record.id, baseDate: record.baseDate, warnings, reconciliation });
  } catch (e) {
    // 基準日を決められない(未処理の銀行明細が古くから残る)など、入力の問題。記録は保存せず、前の記録を使う(2026-12-10)
    if (e instanceof ReferenceForecastInputError) {
      return NextResponse.json({ error: "input", message: e.message }, { status: 409 });
    }
    // freee・Salesforceの応答本文は実データを含み得るため、種類と短い説明だけを返す
    const name = e instanceof Error ? e.name : "Error";
    const message = e instanceof Error ? e.message.slice(0, 200) : "unknown";
    console.error(`[reference-forecast recompute] ${name}: ${message}`);
    return NextResponse.json({ error: "failed", message: `${name}: ${message}` }, { status: 500 });
  }
}
