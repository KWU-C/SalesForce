import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isManagementDashboardAuthorized } from "@/config/managementDashboardAccess";
import { parseRevenueTargetInput } from "@/features/management-dashboard/revenueTarget";
import { saveRevenueTarget } from "@/repositories/revenueTargetRepository";
import { verifyIapJwt } from "@/services/iap/verifyIapJwt";

/**
 * 売上高の年間目標の保存API(2026-12-11)。経営タブの閲覧許可リストの人だけが使える。IAPのJWTをサーバー側で
 * 検証し、検証済みのemailを更新者に記録する。本文: { term: number, annual: number | null }(null=削除)。
 */
export async function PUT(request: NextRequest) {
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
  const input = parseRevenueTargetInput(body);
  if (input === undefined) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  try {
    await saveRevenueTarget({ ...input, updatedBy: verification.email });
    return NextResponse.json({ ok: true });
  } catch {
    console.error("[revenue-target PUT] Firestoreへの保存に失敗しました");
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
