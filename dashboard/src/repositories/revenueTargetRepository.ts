import { getFirestoreClient } from "@/services/firestore/firestoreClient";
import { parseStoredRevenueTargets } from "@/features/management-dashboard/revenueTarget";
import type { RevenueTargets } from "@/features/management-dashboard/revenueTarget";

/**
 * 売上高の年間目標(2026-12-11)。1ドキュメント(revenueTargets/current)に期ごとの目標を持ち、上書き前の値は revisions に残す。
 */
const COLLECTION = "revenueTargets";
const DOC_ID = "current";

export interface RevenueTargetStore {
  read(): Promise<unknown | null>;
  /** 読んでから書くまでを1トランザクションで行う */
  readModifyWrite(update: (current: unknown | null) => RevenueTargets): Promise<RevenueTargets>;
}

function createFirestoreStore(): RevenueTargetStore {
  return {
    async read() {
      const doc = await getFirestoreClient().collection(COLLECTION).doc(DOC_ID).get();
      return doc.exists ? (doc.data() ?? null) : null;
    },
    async readModifyWrite(update) {
      const db = getFirestoreClient();
      const ref = db.collection(COLLECTION).doc(DOC_ID);
      return db.runTransaction(async (tx) => {
        const doc = await tx.get(ref);
        const next = update(doc.exists ? (doc.data() ?? null) : null);
        tx.set(ref, next);
        return next;
      });
    },
  };
}

export async function getRevenueTargets(store: RevenueTargetStore = createFirestoreStore()): Promise<RevenueTargets | null> {
  return parseStoredRevenueTargets(await store.read());
}

/** 期の年間目標を保存(null=削除)する。updatedByはAPIルートがIAP検証済みJWTから渡す値 */
export async function saveRevenueTarget(
  input: { term: number; annual: number | null; updatedBy: string; now?: Date },
  store: RevenueTargetStore = createFirestoreStore()
): Promise<RevenueTargets> {
  const at = (input.now ?? new Date()).toISOString();
  return store.readModifyWrite((raw) => {
    const current = parseStoredRevenueTargets(raw);
    const annualByTerm = { ...(current?.annualByTerm ?? {}) };
    if (input.annual === null) delete annualByTerm[String(input.term)];
    else annualByTerm[String(input.term)] = input.annual;
    return {
      annualByTerm,
      updatedBy: input.updatedBy,
      updatedAt: at,
      revisions: current
        ? [...current.revisions, { annualByTerm: current.annualByTerm, updatedBy: current.updatedBy, updatedAt: current.updatedAt }]
        : [],
    };
  });
}
