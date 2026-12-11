import { getFirestoreClient } from "@/services/firestore/firestoreClient";
import { PRODUCTION_DATABASE_ID, resolveFirestoreDatabaseId } from "@/services/firestore/databaseId";
import { assertProductionDataWritable, DEV_DATABASE_ID } from "@/services/firestore/productionDataWriteGuard";
import type { ReserveReconciliationEntry } from "@/features/management-dashboard/referenceForecastEngine/reserveReconciliation";
import {
  isReferenceForecastEnabled,
  validateReferenceForecastRecord,
  type ReferenceForecastRecord,
} from "@/features/management-dashboard/referenceForecast";

/**
 * 資金・損益の参考予測の保存先(2026-11-17、本番でも使用 2026-11-19)。
 * - referenceForecasts/{基準日}_{作成日時}: 1回の計算＝1件。create で追加し、同じIDがあれば失敗させる(上書きしない)
 * - 書き込めるのは本番(dashboard)とdev(dashboard-dev)だけ。どちらに書けるかは書き込みガード
 *   (assertProductionDataWritable: 本番のサービス→dashboard、dev2→dashboard-dev)で決まる。DEVの記録は本番へ移さない
 */
export const REFERENCE_FORECASTS = "referenceForecasts";
/**
 * 準備額・支払予定の答え合わせ(2026-12-11 Phase 6)。reserveReconciliations/{支払}__{記録}__{照合の版}。
 * create で追加し、同じIDがあれば書かない(照合の記録も上書きしない)
 */
export const RESERVE_RECONCILIATIONS = "reserveReconciliations";

export interface ReferenceForecastStore {
  create(id: string, doc: ReferenceForecastRecord): Promise<void>;
  getLatest(): Promise<ReferenceForecastRecord | null>;
  /** 答え合わせ用: 新しい順に最大 limit 件 */
  listRecent?(limit: number): Promise<ReferenceForecastRecord[]>;
  /** 照合の記録を追加。あれば false(書かない) */
  createReconciliation?(id: string, doc: ReserveReconciliationEntry): Promise<boolean>;
}

function createFirestoreStore(): ReferenceForecastStore {
  return {
    async create(id, doc) {
      await getFirestoreClient().collection(REFERENCE_FORECASTS).doc(id).create(JSON.parse(JSON.stringify(doc)));
    },
    async getLatest() {
      const snap = await getFirestoreClient().collection(REFERENCE_FORECASTS).orderBy("createdAt", "desc").limit(1).get();
      return snap.empty ? null : (snap.docs[0].data() as ReferenceForecastRecord);
    },
    async listRecent(limit) {
      const snap = await getFirestoreClient().collection(REFERENCE_FORECASTS).orderBy("createdAt", "desc").limit(limit).get();
      return snap.docs.map((d) => d.data() as ReferenceForecastRecord);
    },
    async createReconciliation(id, doc) {
      try {
        await getFirestoreClient().collection(RESERVE_RECONCILIATIONS).doc(id).create(JSON.parse(JSON.stringify(doc)));
        return true;
      } catch (e) {
        // ALREADY_EXISTS(gRPC 6)は既にある記録: 書かない
        if ((e as { code?: number }).code === 6) return false;
        throw e;
      }
    },
  };
}

export class ReferenceForecastWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReferenceForecastWriteError";
  }
}

/** 記録を1件追加する。本番・dev以外のデータベース、実行環境と接続先の組み合わせが許可されていない場合、形の崩れた記録は書かずに止める。既にあるIDは上書きしない(Firestoreのcreateが失敗する) */
export async function addReferenceForecast(
  doc: ReferenceForecastRecord,
  store: ReferenceForecastStore = createFirestoreStore(),
  databaseId: string = resolveFirestoreDatabaseId()
): Promise<void> {
  if (databaseId !== DEV_DATABASE_ID && databaseId !== PRODUCTION_DATABASE_ID) {
    throw new ReferenceForecastWriteError(`参考予測は ${PRODUCTION_DATABASE_ID}・${DEV_DATABASE_ID} にだけ保存します(接続先: ${databaseId})`);
  }
  assertProductionDataWritable(REFERENCE_FORECASTS);
  const errors = validateReferenceForecastRecord(doc);
  if (errors.length > 0) throw new ReferenceForecastWriteError(`記録の検査で止めました: ${errors.join(" / ")}`);
  await store.create(doc.id, doc);
}

/** 最新の記録。本番・dev以外のデータベースでは読まずに null を返す */
export async function getLatestReferenceForecast(
  store: ReferenceForecastStore = createFirestoreStore(),
  databaseId: string = resolveFirestoreDatabaseId()
): Promise<ReferenceForecastRecord | null> {
  if (!isReferenceForecastEnabled(databaseId)) return null;
  return store.getLatest();
}


/** 答え合わせに使う過去の記録(新しい順、最大 limit 件)。本番・dev以外のデータベースでは空 */
export async function listRecentReferenceForecasts(
  limit = 200,
  store: ReferenceForecastStore = createFirestoreStore(),
  databaseId: string = resolveFirestoreDatabaseId()
): Promise<ReferenceForecastRecord[]> {
  if (!isReferenceForecastEnabled(databaseId) || !store.listRecent) return [];
  return store.listRecent(limit);
}

/** 照合の記録を追加する(既にあるIDは書かない)。書き込める接続先は参考予測と同じ */
export async function addReserveReconciliations(
  entries: ReserveReconciliationEntry[],
  store: ReferenceForecastStore = createFirestoreStore(),
  databaseId: string = resolveFirestoreDatabaseId()
): Promise<{ added: number; existing: number }> {
  if (databaseId !== DEV_DATABASE_ID && databaseId !== PRODUCTION_DATABASE_ID) {
    throw new ReferenceForecastWriteError(`照合の記録は ${PRODUCTION_DATABASE_ID}・${DEV_DATABASE_ID} にだけ保存します(接続先: ${databaseId})`);
  }
  assertProductionDataWritable(RESERVE_RECONCILIATIONS);
  let added = 0;
  let existing = 0;
  for (const e of entries) {
    if (!store.createReconciliation) break;
    if (await store.createReconciliation(e.id.replace(/\//g, "_"), e)) added += 1;
    else existing += 1;
  }
  return { added, existing };
}
