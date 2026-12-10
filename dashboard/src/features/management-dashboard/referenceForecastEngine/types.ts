import type {
  RfBonusMonth,
  RfDeal,
  RfManualJournal,
  RfPayrollMonth,
  RfTransfer,
  RfTrialBsRow,
  RfWalletable,
  RfWalletTxn,
} from "@/services/freee/freeeReferenceForecastClient";

export type { RfBonusMonth, RfDeal, RfManualJournal, RfPayrollMonth, RfTransfer, RfTrialBsRow, RfWalletable, RfWalletTxn };

/** Salesforceの案件(Process__c)のうち、入金照合に使う項目 */
export interface RfSfProcess {
  id: string;
  phase: string;
  probability: string;
  billedDate: string | null;
  plannedReceiptDate: string | null;
  amountTaxIncluded: number;
  billToName: string;
}

/** Salesforceの原価(Cost__c)のうち、未登録の外注の確認に使う項目 */
export interface RfSfCost {
  purchaseDate: string | null;
  amountTaxIncluded: number;
  vendorName: string;
  /** 原価の支払予定日(読めない・空欄なら null) */
  paymentDueDate?: string | null;
  /** 支払先(取引先)の支払条件(読めない・空欄なら null) */
  vendorTerms?: { closing: string | null; pattern: string | null; holiday: string | null } | null;
}

/** 参考予測の計算に使う入力(freee・Salesforceから集めたもの)。計算は純粋関数で行う */
export interface RfInputs {
  /** 計算した日時(ISO、日本時間) */
  computedAt: string;
  /**
   * 予測の基準日(2026-12-10): 未処理の銀行明細が無いことを確認できる最後の日(最も古い未処理の明細の前日。無ければ銀行明細の最終同期日)。
   * 起点残高(登録済みの試算表)と揃え、この翌日から入出金を予測する。名前は過去の記録との互換のため
   */
  bankSyncedThrough: string;
  /** 銀行明細の最終同期日(連携口座の明細がある最後の日)。予測の基準日とは別に表示する */
  bankStatementsThrough?: string;
  /** 未処理の銀行明細(最も古い日・件数)。無ければ null */
  unprocessedBank?: { firstDate: string; count: number } | null;
  /** 口座ごとのfreeeの最終更新日の範囲(表示用) */
  walletableUpdateRange: { min: string | null; max: string | null };
  /** 基準日の口座残高(freeeの試算表、現金・預金の科目) */
  baseBalances: { checking: number; timeDeposit: number; cash: number };
  partners: Map<number, string>;
  walletables: RfWalletable[];
  /** 基準日の13か月前の月初〜基準日の翌月末 */
  walletTxns: RfWalletTxn[];
  transfers: RfTransfer[];
  incomeDeals: RfDeal[];
  expenseDeals: RfDeal[];
  /** 月(YYYY-MM)ごとの給与明細の合計。直近3か月・当月・翌月・翌月の前年同月 */
  payroll: Record<string, RfPayrollMonth | null>;
  /** 月ごとの賞与明細の合計(当月・翌月) */
  bonus: Record<string, RfBonusMonth | null>;
  /** 賞与の支給実績(前年の同じ月の振替伝票・取引から) */
  bonusHistory: Record<string, { payDate: string | null; gross: number; deductions: number; net: number }>;
  sfProcesses: RfSfProcess[];
  /** 前月(とその前後の月)の仕入日の原価。読めなかったとき(連携ユーザーに参照権限が無いなど)は null */
  sfCosts: RfSfCost[] | null;
  /** 原価の支払予定日・支払先の支払条件をSalesforceから読めたか */
  sfCostTermsReadable?: boolean;
  reserve: RfReserveInputs;
  /** 法人税等の納付の確認に使う入力(2026-12-10)。無ければ法人税等は「金額未確定」 */
  corporateTax?: RfCorporateTaxInputs;
  /** 経理報告・通知書などで把握した納付額(DEVのFirestoreの設定。Gitには置かない)。無ければ推計だけ */
  knownPayments?: RfKnownPayment[];
}

export interface RfCorporateTaxInputs {
  /** 前期の税引前当期純損益(freeeの損益計算書)。取得できなければ null */
  priorPreTaxIncome: number | null;
  /** 未払法人税等の取引(前期の期首以降) */
  payableDeals: RfDeal[];
}

/** 経理報告・通知書から把握した納付額(id は支払予定の id と同じ。例: consumptionTaxInterim-2027-01) */
export interface RfKnownPayment {
  id: string;
  amount: number;
  /** 出所(例: 経理報告 2026-12-09) */
  source: string;
  /** 税務署等の通知書と照合済みか */
  noticeChecked: boolean;
}

/** 準備額・支払見込額の計算に使う入力 */
export interface RfReserveInputs {
  /** 月(YYYY-MM)ごとの試算表(期首〜その月末、品目の内訳つき)。締まった直近2か月と基準日の月 */
  trialBsByMonth: Record<string, RfTrialBsRow[]>;
  /** 仮払税金の取引(前期の期首以降) */
  provisionalTaxDeals: RfDeal[];
  /** 未払消費税等の取引(前期の期首以降) */
  consumptionTaxPayableDeals: RfDeal[];
  /** 未払消費税等の振替伝票(前期の期首以降) */
  consumptionTaxPayableJournals: RfManualJournal[];
  /** 前期末の仮受消費税の振替伝票(決算振替) */
  closingJournals: RfManualJournal[];
}
