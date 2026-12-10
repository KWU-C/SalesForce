import { getFirestoreClient } from "@/services/firestore/firestoreClient";
import { assertProductionDataWritable } from "@/services/firestore/productionDataWriteGuard";
import type { MonthlyPerformanceSnapshot } from "@/features/management-dashboard/monthlyPerformance";

// 月次業績・採算(当期と前期の各月)。経理月次報告との比較に使うmonthlyPlSnapshotsとは別コレクションで、
// そちらには一切書き込まない(ユーザー確定、2026-10-27)。
const COLLECTION = "monthlyPerformanceSnapshots";

// (fiscalYear, month)で1件に決まるIDにする。再取得のたびに同じドキュメントを上書きするため、
// 何度実行しても同じ月が二重に計上されない(前回の取得値は history に残す)
function docId(fiscalYear: number, month: number): string {
  return `${fiscalYear}-${month}`;
}

interface FirestoreTimestampLike {
  toDate(): Date;
}

// 2026-12-10より前の保存値は wipReversal・wipValuation を持たず、wipTransferDetected(戻しだけでも true)を持つ
type StoredFields = Omit<MonthlyPerformanceSnapshot, "fetchedAt" | "wipReversal" | "wipValuation"> & {
  fetchedAt: FirestoreTimestampLike;
  wipReversal?: number;
  wipValuation?: number;
  wipTransferDetected?: boolean;
};

export interface MonthlyPerformanceStore {
  get(fiscalYear: number, month: number): Promise<MonthlyPerformanceSnapshot | null>;
  save(snapshot: MonthlyPerformanceSnapshot): Promise<void>;
}

function toSnapshot(data: StoredFields): MonthlyPerformanceSnapshot {
  // 旧形式の wipTransferDetected は判定に使わない(借方・貸方が無い保存値は「未確認」。次の更新で取り直す)
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { wipTransferDetected, wipReversal, wipValuation, ...rest } = data;
  return { ...rest, wipReversal: wipReversal ?? null, wipValuation: wipValuation ?? null, fetchedAt: data.fetchedAt.toDate() };
}

function createFirestoreStore(): MonthlyPerformanceStore {
  return {
    async get(fiscalYear, month) {
      const doc = await getFirestoreClient().collection(COLLECTION).doc(docId(fiscalYear, month)).get();
      if (!doc.exists) return null;
      return toSnapshot(doc.data() as StoredFields);
    },
    async save(snapshot) {
      assertProductionDataWritable(COLLECTION);
      // mergeせず丸ごと置き換える(古い算出バージョンのフィールドを残さない)。置き換える前の取得値は、
      // 履歴(サブコレクション history、ID=前回の取得日時)に残す(2026-12-10、ユーザー指定: 履歴は取得値で持つ)
      const db = getFirestoreClient();
      const ref = db.collection(COLLECTION).doc(docId(snapshot.fiscalYear, snapshot.month));
      await db.runTransaction(async (tx) => {
        const prev = await tx.get(ref);
        if (prev.exists) {
          const data = prev.data() as StoredFields;
          const prevAt = typeof data.fetchedAt?.toDate === "function" ? data.fetchedAt.toDate().toISOString() : String(Date.now());
          tx.set(ref.collection("history").doc(prevAt), { ...data, supersededAt: new Date() });
        }
        tx.set(ref, snapshot);
      });
    },
  };
}

export async function getMonthlyPerformanceSnapshot(
  fiscalYear: number,
  month: number,
  store: MonthlyPerformanceStore = createFirestoreStore()
): Promise<MonthlyPerformanceSnapshot | null> {
  return store.get(fiscalYear, month);
}

export async function saveMonthlyPerformanceSnapshot(
  snapshot: MonthlyPerformanceSnapshot,
  store: MonthlyPerformanceStore = createFirestoreStore()
): Promise<void> {
  await store.save(snapshot);
}
