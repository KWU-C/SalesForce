import type { ReserveReconciliationResult } from "./referenceForecastEngine/reserveReconciliation";
/**
 * 資金・損益の参考予測(DEVのみ、2026-11-17)。
 *
 * 計算はローカルの scripts/reference-forecast(Python)か、DEVの画面の再計算(referenceForecastEngine、2026-11-18)で行い、
 * 結果の集計だけを referenceForecasts に1件ずつ追加保存する(既存の記録は上書きしない。月末後に予測と実績を照合できるよう過去の記録は残す)。
 * 画面は最新の1件を表示する。取引先名・個人名・口座番号は持たない。
 *
 * 表示の方針(ユーザー確定、2026-11-17):
 * - 資金は標準・慎重・年末入金が翌年へずれるケース。ケースの違いは条件の比較で、予測誤差の範囲ではない
 * - 損益のA〜Cは「仮定別の参考試算」で、予測の上限・下限として扱わない
 * - 主表示は万円単位。根拠・推計・限界は詳細欄にまとめる
 * - PDFの数値は計算に使わない。本番には出さない(本番のデータベースでは読み書きしない)
 */
import { PRODUCTION_DATABASE_ID, resolveFirestoreDatabaseId } from "@/services/firestore/databaseId";

export const REFERENCE_FORECAST_SCHEMA_VERSION = 1;

export interface ReferenceCashMonth {
  month: string;
  start: number;
  end: number;
  minEndOfDay: { date: string | null; amount: number };
  /** 支払先行を仮定した参考最低残高: 同じ日の出金がすべて入金より先に起きたと仮定した最低(参考。実際の順序は未確認) */
  minIntraday: number;
  byBasis: Record<string, number>;
  byCategory: Record<string, number>;
  /** 確度別の増減(2026-12-11〜。それより前の記録には無い)。確定実績・確定予定・最新情報からの算出・SF予定情報・過去実績による推計 */
  byConfidence?: Record<string, number>;
}

/** 重複として置かなかった予定の集計(2026-12-11〜)。取引先名・IDは残さない */
export interface ReferenceDedupeChecks {
  confidenceOrder: string[];
  skipped: { case: string; month: string; type: string; label: string; reason: string; keptConfidence: string | null; count: number; amount: number }[];
  near: { case: string; type: string; period: string | null; candidateAmount: number; existingAmount: number }[];
  collisions: { case: string; labels: string[] }[];
}

export interface ReferenceCashCase {
  id: string;
  label: string;
  /** 含めるべきだが、データを取得できず含められていない支出(2026-11-18〜。無ければ省略) */
  missingOutflows?: string[];
  /**
   * 予測期間の後〜翌営業日の支払(補足。2026-12-11 Phase 6〜)。予測期間の最終日が休業日などで翌月初へずれる支払を、
   * 予測期間の境界で見えなくしないために残す。月末の残高・最低残高には入れない
   */
  afterWindow?: {
    from: string;
    through: string;
    items: { date: string; amount: number; cat: string; basis: string; confidence: string; shiftedFrom?: string }[];
    total: number;
    balanceAfter: number;
  };
  months: ReferenceCashMonth[];
}

export interface ReferencePlMonth {
  month: string;
  revenue: number;
  grossProfit: number;
  ordinaryProfit: number;
  wipChange: number | null;
  basis: string;
}

export interface ReferencePlScenario {
  id: string;
  label: string;
  months: ReferencePlMonth[];
  cumulative: { revenue: number; ordinaryProfit: number };
}

export interface ReferenceForecastRecord {
  schemaVersion: number;
  id: string;
  baseDate: string;
  createdAt: string;
  createdBy: string;
  codeCommit: string;
  dataFetchedAt: { freee: string; salesforce: string };
  cash: {
    startBalance: number;
    startTimeDeposit: number;
    startCash: number;
    cases: ReferenceCashCase[];
    dec31Receipts: { sfAdded: number; sfAddedStandardKinds: number; freeeUnsettled: number };
    /** 経理資料との比較用(2026-12-11〜)。比較用残高＝予測残高−total(納税用とみられる口座の基準日の残高) */
    comparison?: { excludedAccounts: { name: string; balanceAtBase: number }[]; total: number; rule: string };
    checks: {
      ownTransfers: Record<string, number>;
      excludedFromBulk: { case: string; month: string; class: string; amount: number }[];
      bulkReference: { date: string; bulk: number; byClass: Record<string, number>; bulkClassesTotal: number }[];
      payrollDecember: { count: number; fixed: number; transfer: number; expense: number; calculatedAt: string; workedZero: number } | null;
      /** 推計に使った過去明細からの集計・ケースごとの仮定(2026-11-18) */
      adjustments?: Record<string, unknown>;
      /** 確度と重複の確認(2026-12-11〜) */
      dedupe?: ReferenceDedupeChecks;
      /** 休業日の期日を補正した取引(2026-12-11〜)。補正は過去実績による推計 */
      businessDayShifts?: { case: string; kind: string; due: string; date: string; amount: number }[];
    };
  };
  matching: {
    byClass: { label: string; count: number; amount: number }[];
    ambiguous: { class: string; reason: string; count: number; amount: number }[];
    freeeUnmatchedUnsettled: { count: number; amount: number };
    /** 照合保留の入金予定月別・理由別(2026-12-11〜) */
    holdByMonth?: { month: string; count: number; amount: number }[];
    holdByMonthReason?: { month: string; class: string; reason: string; count: number; amount: number }[];
  };
  pl: { scenarios: ReferencePlScenario[] };
  notes: { basis: string[]; estimates: string[]; limits: string[] };
  /** 元の記録から資金・損益を引き継いだ記録の、元の記録ID(2026-11-17、支払準備の追加) */
  derivedFrom?: string;
  /** 資金予測を計算した日時。無ければ createdAt */
  cashComputedAt?: string;
  /** 納税・賞与の支払準備(参考)。freeeの実績・予定からの集計(scripts/reference-forecast/payment_reserve.py) */
  paymentReserve?: ReferencePaymentReserve;
  /**
   * 計算方法の修正による差(2026-12-10)。同じ入力に旧方式(2026-11-18版)を当てた月末残高との差。
   * 前の記録との差のうち、この差以外はデータの更新による差
   */
  methodComparison?: ReferenceMethodComparison;
  /** 人件費・納税の支払予定(2026-12-10)。予測期間内は日別予測に計上し、期間外は「今後の主な支払予定」に出す */
  paymentSchedule?: ReferencePaymentSchedule;
  /** 資金サマリーの控除額(短期借入)・納税・賞与の準備額。月末ごと(scripts/reference-forecast/month_end_reserve.py、2026-11-17) */
  monthEndReserve?: ReferenceMonthEndReserve;
  /** 納税・賞与の準備額・支払予定の答え合わせ(2026-12-11 Phase 6〜。同じ内容を reserveReconciliations に追加保存する) */
  reserveReconciliation?: ReserveReconciliationResult;
  /** 計算の方法(2026-11-18)。devRecompute=DEVの画面の再計算、prodRecompute=本番の画面の再計算(2026-11-19)。無ければローカルの手動計算 */
  computeMode?: "devRecompute" | "prodRecompute";
  /** 計算方法の版(2026-11-19)。engine=参考予測の計算方法、cashFlowActuals=入出金の実績(月次資金収支)の算出版 */
  methodVersion?: { engine: string; cashFlowActuals: string };
  /** 計算した実行環境のリビジョン(Cloud RunのK_REVISION、2026-11-19)。codeCommitはGitのコミット */
  codeRevision?: string;
  /**
   * 銀行明細の最終同期日。2026-12-10 より前の記録は予測の基準日と同じ。以後は予測の基準日(baseDate:
   * 未処理の銀行明細が無いことを確認できる最後の日)と別
   */
  bankSyncedThrough?: string;
  /** 未処理の銀行明細(基準日を決めたとき。最も古い日・件数)。無ければ null(2026-12-10) */
  unprocessedBank?: {
    firstDate: string;
    count: number;
    /** 未処理のうち積金・定期の満期・解約とみられる入金(2026-12-11)。予測は補正せず注記する */
    timeDepositInflows?: { date: string; amount: number; description: string }[];
  } | null;
  /** freeeの口座の最終更新日の範囲(銀行口座) */
  walletableUpdateRange?: { min: string | null; max: string | null };
  /** 準備額・支払見込額を計算した日時 */
  reserveComputedAt?: string;
  /** 損益(pl)を引き継いだ元の記録ID(DEVの再計算では損益を再計算しない) */
  plCarriedFrom?: string;
  /** 損益・準備額を引き継いだ元の記録ID(ローカルの再計算、2026-11-18) */
  carriedFrom?: string;
}

/**
 * 月末の準備額(手元に残しておく額の目安)。支払見込額(次に支払う額)とは別の計算。
 * - 消費税: 月末までに発生し未納付の額 = 未払消費税等 + 仮受 − 仮払 − 当期の中間納付済み (+ 予測月は仮定の月次発生額 × 月数)
 * - 賞与: 次回支給見込額 × 経過月数 ÷ 積立月数
 */
export interface ReferenceMonthEndReserveMonth {
  /** YYYY-MM */
  month: string;
  kind: "実績" | "予測";
  /** freeeの短期借入金の月末残高(予測の月は取得時点) */
  shortTermBorrowing: number;
  shortTermBorrowingByBank: { bank: string; amount: number }[];
  /** 短期借入金の品目がすべて当座貸越か */
  overdraftOnly: boolean;
  consumptionTax: {
    payable: number;
    received: number;
    paid: number;
    interimPaid: number;
    /** 予測の月だけ: 直近の締まった月末から加えた仮定の月数と1か月分の発生額 */
    assumedMonths: number;
    assumedMonthly: number;
    amount: number;
  };
  bonus: {
    estimate: number;
    elapsedMonths: number;
    spanMonths: number;
    amount: number;
    /** 見込額の内訳(2026-12-11 Phase 6〜。それより前の記録には無い。見込額＝総支給の見込み＋会社負担の社会保険料) */
    parts?: ReferenceBonusEstimateParts;
    /** 支給後、月末に未納付の源泉所得税・社会保険料(準備額 amount に含む。2026-12-11 最終確認〜) */
    unpaidAfterPayment?: {
      amount: number;
      items: {
        id: string;
        label: string;
        payDate: string;
        amount: number;
        status: string;
        /** 相殺前の額(源泉所得税で年末調整の還付があるとき。2026-12-11b〜) */
        grossAmount?: number;
        /** 年末調整の還付との相殺(offset は確定の明細のときだけ。amount ＝ grossAmount − offset) */
        refundOffset?: { refund: number; salaryWithholding: number; offset: number; fixed: boolean };
      }[];
    };
  };
  /** 法人税等の準備額(2026-12-11 Phase 6〜。それより前の記録には無く、合計にも入っていない) */
  corporateTax?: ReferenceCorporateTaxReserve;
  reserveTotal: number;
}

/** 賞与の見込額の内訳と根拠(答え合わせで差を分解するために残す) */
export interface ReferenceBonusEstimateParts {
  status: "推計" | "確定";
  /** 総支給の見込み */
  gross: number;
  /** 会社負担の社会保険料の見込み(健康・介護・厚生年金・子ども・子育て支援金・拠出金。雇用保険は労働保険で別に納付するため含めない) */
  employerSocial: number;
  /** 本人負担の社会保険料の見込み(総支給から差し引かれ、会社がまとめて納付する。見込額の総支給に含まれる) */
  employeeSocial: number;
  /** 前年同季の支給実績(総支給)・その月の基本給の合計(役員報酬を含む)・支給人数 */
  prevGross: number;
  prevBase: number | null;
  prevCount: number | null;
  /** 現在の基本給の合計(役員報酬を含む)・人数(給与明細) */
  baseNow: number | null;
  countNow: number | null;
  /** 前年同季の支給月数(総支給÷基本給)。同じ月数を現在の基本給に掛ける(支給月数の変更＝経営判断は予測しない) */
  months: number | null;
  /** 会社負担の率(会社負担÷本人負担、直近の給与明細) */
  employerRate: number | null;
  /** 2026-12-11 より前の計算方法(前年同季の総支給そのまま)の見込額。改善の効果の比較用 */
  estimateV1: number;
  basis: string;
}

/** 法人税等の準備額(所得にかかる分＋均等割＋前期分の未払) */
export interface ReferenceCorporateTaxReserve {
  /** 未払法人税等の月末残高(前期分の未納付) */
  payable: number;
  /** 予測の月に払う(払った)前期分の未払法人税等(予測の残高で控除されるため準備額から除く) */
  payableSettledInForecast?: number;
  /** 期末月で、決算の当期分の税額が未払法人税等に計上済み(概算は足さない) */
  closingBooked?: boolean;
  /** 均等割の年額(前期の確定納付から)と経過月数分 */
  perCapitaAnnual: number;
  perCapitaAccrued: number;
  /** 期首〜月末の税引前損益(締まった月の値。予測の月は直近の締まった月の値) */
  preTaxIncome: number | null;
  preTaxIncomeMonth: string | null;
  /** 繰越欠損金の目安(会計の損失の累計) */
  lossCarryforward: number;
  /** 所得にかかる税の概算(法定の標準税率) */
  incomeTax: number;
  /** 当期の中間納付済み(予測に置いた納付を含む) */
  interimPaid: number;
  elapsedMonths: number;
  amount: number;
  status: "推計" | "金額未確定";
  basis: string;
}

export interface ReferenceMonthEndReserve {
  fetchedAt: string;
  months: ReferenceMonthEndReserveMonth[];
  /** 準備額の計算の仮定 */
  assumptions: string[];
  /** 控除額(短期借入)の確認。経理資料の「担保」と同じ意味とはしていない理由 */
  deductionCheck: string[];
}

/**
 * 人件費・納税の支払予定(1件、2026-12-10)。支払時期の見込み(dateStatus)と金額の確度(amountStatus)を分けて持つ。
 * 金額を計算できないものは amount=null・amountStatus="金額未確定"(0円にしない)。
 * 支払済み・確定以外は「暫定」: 月が替わっても確定扱いにせず、翌月以降に実績(freee)と照合する
 */
export interface ReferenceScheduledPayment {
  id: string;
  kind: "賞与" | "源泉所得税" | "社会保険料" | "消費税" | "法人税等" | "労働保険";
  label: string;
  /** 対象期間(例: 2026年12月賞与、50期 中間 第1回) */
  targetPeriod: string;
  /** 予測上の出金日(銀行の出金日の見込み) */
  payDate: string;
  /** 法定の納期限・支給日など(無ければ null) */
  dueDate: string | null;
  /** 慎重ケースの出金日(標準と違うときに意味がある)。無ければ payDate と同じ */
  cautiousPayDate?: string;
  /** 出金日の根拠(登録済みの期日・過去の銀行引落の実績)と、標準・慎重で日付が違う理由 */
  dateBasis?: string;
  amount: number | null;
  amountStatus: "支払済み" | "登録済み" | "確定" | "推計" | "金額未確定";
  dateStatus: "実績" | "登録済み" | "推計";
  /** 金額の出所(明細・登録済みの取引・通知・経理報告・過去の申告と納付からの推計) */
  source: string;
  basis: string;
  /** 標準ケースの日別予測に出金として含めた月(YYYY-MM)。含めていなければ null */
  inForecastMonth: string | null;
  /** 予測への反映の説明(予測に計上・登録済みの支払として計上・予測期間外・支払済み・金額未確定) */
  forecastNote: string;
}

export interface ReferenceMethodComparison {
  legacyMethod: string;
  cases: {
    id: string;
    months: { month: string; end: number; legacyEnd: number; diff: number; byCategoryDiff: Record<string, number> }[];
  }[];
  /**
   * 前の記録(同じ基準日のとき)と、今の入力に旧方式を当てた結果の差。データの更新と、旧方式で前の記録を再現できない部分が混ざる
   * (前の記録の入力は保存していないため分けられない)。未分解の差として扱う
   */
  previous?: {
    id: string;
    cases: { id: string; months: { month: string; previousEnd: number; legacyEnd: number; diff: number; byCategoryDiff: Record<string, number> }[] }[];
  };
}

export interface ReferencePaymentSchedule {
  items: ReferenceScheduledPayment[];
  /** 推計の前提(賞与の「1か月分」の定義など) */
  assumptions: string[];
  /** 確認結果(前回賞与と給与の比、会社負担の推計と登録済みの比較など) */
  checks: string[];
  /** 分からないこと・未確認のこと */
  unknowns: string[];
}

/** 将来の支払見込(1件)。会計上の引当金残高・管理上の準備額ではない */
export interface ReferencePaymentReserveItem {
  id: string;
  label: string;
  /** 支払う月(YYYY-MM) */
  targetMonth: string;
  amount: number;
  /** 予定: freeeに登録済み・確定の明細 / 推計: 実績からの推計(根拠に式を書く) */
  kind: "予定" | "推計";
  /** 資金予測に出金として含まれている場合、その月(YYYY-MM)。含まれていなければ null */
  reflectedInForecastFrom: string | null;
  basis: string;
}

export interface ReferencePaymentReserve {
  fetchedAt: string;
  /** 会計上の残高(試算表、前月末)。支払見込額・準備額ではない */
  accounting: {
    asOf: string;
    bonusProvision: number;
    consumptionTaxPayable: number;
    consumptionTaxReceived: number;
    consumptionTaxPaid: number;
  };
  items: ReferencePaymentReserveItem[];
  history: {
    consumptionTax: { date: string; amount: number; kind: string }[];
    bonus: { label: string; payDate: string | null; gross: number; deductions: number; net: number }[];
  };
  limits: string[];
  /** 集計の確かめ(年度・税目・範囲・決算振替との照合) */
  verification?: { consumptionTax: string[] };
  /** 参考残高に含めていない支払(資金余力ではない理由) */
  notIncluded?: string[];
}

/** 主表示に出す資金のケース(順序どおり)。それ以外のケースは詳細欄に出す */
export const MAIN_CASH_CASE_IDS = ["standard", "cautious", "yearEndSlip"] as const;

/** 参考予測は本番のデータベースでは扱わない(読み書きとも)。DEV(dashboard-dev)とローカル試験だけ */
export function isReferenceForecastEnabled(databaseId: string = resolveFirestoreDatabaseId()): boolean {
  // 2026-11-19: 本番(dashboard)でも計算・保存する(ユーザー指示)。書き込みは「実行環境×接続先DB」の書き込みガードで
  // 本番のサービスは dashboard、dev2 は dashboard-dev にだけ書ける。それ以外の接続先では使わない
  return databaseId === PRODUCTION_DATABASE_ID || databaseId === REFERENCE_FORECAST_DEV_DATABASE_ID;
}

/** devのデータベース名(productionDataWriteGuard.DEV_DATABASE_IDと同じ。Firestore SDKに依存させないためここに置く) */
const REFERENCE_FORECAST_DEV_DATABASE_ID = "dashboard-dev";

/**
 * 参考予測の計算方法の版(2026-11-19、2026-12-10 人件費・納税の支払予定を追加、2026-12-11 支払日が推計の支払予定を「推計・仮定」に区分・未処理の積金満期を記録)。資金予測・入金照合・準備額・支払見込額の計算方法を変えたら上げる。
 * 来月の予実照合で、どの方法で計算した記録かを確かめるために記録に保存する
 */
export const REFERENCE_FORECAST_ENGINE_VERSION = "reference-forecast-engine-2026-12-11-accuracy";

/** 保存前の検査。形が崩れた記録・金額でない値・取引先名らしき項目を持つ記録は保存しない */
export function validateReferenceForecastRecord(value: unknown): string[] {
  const errors: string[] = [];
  const r = value as Partial<ReferenceForecastRecord> | null;
  if (!r || typeof r !== "object") return ["記録がオブジェクトではありません"];
  if (r.schemaVersion !== REFERENCE_FORECAST_SCHEMA_VERSION) errors.push("schemaVersion が想定と違います");
  if (typeof r.id !== "string" || !/^\d{4}-\d{2}-\d{2}_\d{8}T\d{6}$/.test(r.id)) errors.push("id の形式が違います(基準日_作成日時)");
  if (typeof r.baseDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.baseDate)) errors.push("baseDate の形式が違います");
  if (r.id && r.baseDate && !r.id.startsWith(`${r.baseDate}_`)) errors.push("id が基準日で始まっていません");
  const cases = r.cash?.cases ?? [];
  for (const id of MAIN_CASH_CASE_IDS) {
    if (!cases.some((c) => c.id === id)) errors.push(`資金のケース ${id} がありません`);
  }
  for (const c of cases) {
    for (const m of c.months) {
      if (![m.start, m.end, m.minEndOfDay?.amount, m.minIntraday].every(Number.isFinite)) errors.push(`${c.id} ${m.month} の金額が数値ではありません`);
      const sum = Object.values(m.byBasis).reduce((a, b) => a + b, 0);
      if (sum !== m.end - m.start) errors.push(`${c.id} ${m.month} の根拠別の合計(${sum})が残高の増減(${m.end - m.start})と一致しません`);
      if (m.byConfidence) {
        const cs = Object.values(m.byConfidence).reduce((a, b) => a + b, 0);
        if (cs !== m.end - m.start) errors.push(`${c.id} ${m.month} の確度別の合計(${cs})が残高の増減(${m.end - m.start})と一致しません`);
      }
    }
  }
  for (const item of r.paymentReserve?.items ?? []) {
    if (!Number.isFinite(item.amount) || item.amount < 0) errors.push(`支払準備 ${item.id} の金額が正の数値ではありません`);
    if (!/^\d{4}-\d{2}$/.test(item.targetMonth)) errors.push(`支払準備 ${item.id} の対象月の形式が違います`);
    if (item.reflectedInForecastFrom !== null && !/^\d{4}-\d{2}$/.test(item.reflectedInForecastFrom)) {
      errors.push(`支払準備 ${item.id} の予測への反映月の形式が違います`);
    }
  }
  for (const m of r.monthEndReserve?.months ?? []) {
    if (!/^\d{4}-\d{2}$/.test(m.month)) errors.push(`準備額 ${m.month} の月の形式が違います`);
    const parts = [m.shortTermBorrowing, m.consumptionTax?.amount, m.bonus?.amount, m.reserveTotal];
    if (!parts.every((v) => Number.isFinite(v) && v >= 0)) errors.push(`準備額 ${m.month} の金額が正の数値ではありません`);
    else if (m.consumptionTax.amount + m.bonus.amount + (m.corporateTax?.amount ?? 0) !== m.reserveTotal) errors.push(`準備額 ${m.month} の合計が内訳と一致しません`);
  }
  // 損益の参考試算はローカルの手動計算(前回の計算表が必要)で、画面の再計算では作らない。本番の最初の記録のように
  // 引き継ぐ記録が無い場合は空になり、画面では「未計算」と表示する(2026-11-19)
  if (!Array.isArray(r.pl?.scenarios)) errors.push("損益の参考試算の形式が違います");
  const text = JSON.stringify(value);
  if (/"(partner|partnerName|取引先名|employee_name|employee_display_name|account_number)"/.test(text)) errors.push("取引先名・個人名・口座番号らしき項目があります");
  return errors;
}

/** 万円単位(整数、桁区切り)。主表示用。例: 7,973万円 / ▲1,234万円 */
export function formatManYenInt(amount: number): string {
  const man = Math.round(amount / 10000);
  return `${man < 0 ? "▲" : ""}${Math.abs(man).toLocaleString("ja-JP")}万円`;
}

/** 万円単位の符号付き(増減用)。例: ＋2,326万円 / ▲875万円 */
export function formatManYenDelta(amount: number): string {
  const man = Math.round(amount / 10000);
  if (man === 0) return "±0万円";
  return `${man < 0 ? "▲" : "＋"}${Math.abs(man).toLocaleString("ja-JP")}万円`;
}

/** 円・3桁区切り(財務・資金繰り、業績・採算タブ。2026-11-18、万円から円へ)。例: 66,311,876円 / ▲80,000,000円 */
export function formatYenInt(amount: number): string {
  const v = Math.round(amount);
  return `${v < 0 ? "▲" : ""}${Math.abs(v).toLocaleString("ja-JP")}円`;
}

/** 円の符号付き(増減用)。例: ＋23,260,000円 / ▲875,000円 */
export function formatYenDelta(amount: number): string {
  const v = Math.round(amount);
  if (v === 0) return "±0円";
  return `${v < 0 ? "▲" : "＋"}${Math.abs(v).toLocaleString("ja-JP")}円`;
}

/** "2026-12-18" → "12/18" */
export function formatMonthDay(date: string | null): string {
  if (!date) return "—";
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/**
 * 未処理の積金・定期の満期入金の注記(2026-12-11 ユーザー指示)。予測は補正しない。
 * 経理がfreeeで定期預金からの振替として登録した後、再計算すると解消する運用。
 */
export function unprocessedTimeDepositNote(record: Pick<ReferenceForecastRecord, "unprocessedBank" | "baseDate">): string | null {
  const xs = record.unprocessedBank?.timeDepositInflows ?? [];
  if (xs.length === 0) return null;
  const total = xs.reduce((s, x) => s + x.amount, 0);
  const list = xs.map((x) => `${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8, 10))} ${x.amount.toLocaleString("ja-JP")}円`).join("・");
  return (
    `積金・定期の満期とみられる入金（${list}、計${total.toLocaleString("ja-JP")}円）がfreeeで未処理です。` +
    `予測の起点（${record.baseDate}）にも日別予測にも入っていないため、当座・普通預金の予測はこの額だけ少なく、` +
    `定期預金の予測（起点の定期＋積立）は満期分が減っておらずこの額だけ多い見込みです（預金合計は変わりません）。` +
    "経理で定期預金からの振替として登録された後、再計算すると解消します"
  );
}
