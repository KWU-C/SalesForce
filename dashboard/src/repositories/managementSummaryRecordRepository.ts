import { getFirestoreClient } from "@/services/firestore/firestoreClient";
import { assertProductionDataWritable } from "@/services/firestore/productionDataWriteGuard";
import { parseStoredSummaryRecord } from "@/features/management-dashboard/managementSummaryRecords";
import type { ManagementSummaryRecord, SummaryRecordVersion } from "@/features/management-dashboard/managementSummaryRecords";

/**
 * 経営サマリーの実績の記録(2026-12-10)。ドキュメントID=累計の最終月(YYYY-MM)。
 * 記録は追加だけ(初回の版、訂正版)。前の版は消さず、freeeの再取得・資金予測の再計算からは書き込まない。実額はFirestoreにだけ置く。
 */
const COLLECTION = "managementSummaryRecords";

export class SummaryRecordExistsError extends Error {}
export class SummaryRecordMissingError extends Error {}

export interface ManagementSummaryRecordStore {
  listAll(): Promise<unknown[]>;
  readModifyWrite(throughMonth: string, update: (current: unknown | null) => ManagementSummaryRecord): Promise<ManagementSummaryRecord>;
}

function createFirestoreStore(): ManagementSummaryRecordStore {
  return {
    async listAll() {
      const snapshot = await getFirestoreClient().collection(COLLECTION).get();
      return snapshot.docs.map((doc) => doc.data());
    },
    async readModifyWrite(throughMonth, update) {
      assertProductionDataWritable(COLLECTION);
      const db = getFirestoreClient();
      const ref = db.collection(COLLECTION).doc(throughMonth);
      return db.runTransaction(async (tx) => {
        const doc = await tx.get(ref);
        const next = update(doc.exists ? (doc.data() ?? null) : null);
        tx.set(ref, next);
        return next;
      });
    },
  };
}

export async function listManagementSummaryRecords(store: ManagementSummaryRecordStore = createFirestoreStore()): Promise<ManagementSummaryRecord[]> {
  const docs = await store.listAll();
  return docs.map(parseStoredSummaryRecord).filter((r): r is ManagementSummaryRecord => r !== null);
}

/**
 * 版を追加する。初回(initial)は記録が無いときだけ、訂正(correction)は記録があるときだけ受け付ける。
 * makeVersion には次の版番号を渡す。読み込みと書き込みは1トランザクション
 */
export async function appendManagementSummaryVersion(
  input: { throughMonth: string; term: number; kind: "initial" | "correction"; makeVersion: (version: number) => SummaryRecordVersion },
  store: ManagementSummaryRecordStore = createFirestoreStore()
): Promise<ManagementSummaryRecord> {
  return store.readModifyWrite(input.throughMonth, (raw) => {
    const current = raw === null ? null : parseStoredSummaryRecord(raw);
    if (raw !== null && current === null) throw new SummaryRecordExistsError("既存の記録の形が不正です");
    if (input.kind === "initial" && current) throw new SummaryRecordExistsError();
    if (input.kind === "correction" && !current) throw new SummaryRecordMissingError();
    const versions = current?.versions ?? [];
    return { throughMonth: input.throughMonth, term: input.term, kind: "actual", versions: [...versions, input.makeVersion(versions.length + 1)] };
  });
}
