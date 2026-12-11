/**
 * 納税・賞与の準備額(推計)と実績の答え合わせ(2026-12-11 Phase 6、ユーザー承認)。
 *
 * - 実績は freee から取得した値だけを使う(経理資料(PDF)の数値は使わない)
 * - 過去の予測記録(referenceForecasts)の推計を、その後に確定した支払と比べ、差額・誤差率・要因を記録する。
 *   記録は追加だけ(同じ照合IDがあれば書かない)で、過去の推計記録も照合の記録も上書きしない
 * - 要因は「推計ロジック」と「経営判断・制度変更」と「未判定」に分ける。賞与の支給月数の変更は経営判断(推計ロジックの誤差に含めない)
 * - 照合の結果で係数を自動では変えない。改善するかは照合の記録を見て判断する
 * - バックテスト: 記録が無い過去の支払にも、同じ時点で手に入った freee の値から現行・旧の方法で推計し直し、方法どうしを比べる
 */
import type { RfInputs } from "./types";
import type { ReferenceBonusEstimateParts, ReferenceForecastRecord, ReferenceScheduledPayment } from "../referenceForecast";
import { addMonths, ym } from "./calendar";
import { bonusPlan, consumptionTaxHistory, RESERVE_METHOD_VERSION } from "./reserve";

export const RECONCILIATION_METHOD_VERSION = "reconcile-2026-12-11";

export type ReconFactorCause = "推計ロジック" | "経営判断・制度変更" | "未判定";

export interface ReconFactor {
  label: string;
  amount: number;
  cause: ReconFactorCause;
  note?: string;
}

/** 実績の支払(freee)。1回の支払(または1回の賞与)＝1件 */
export interface ReserveActualEvent {
  eventId: string;
  kind: "賞与" | "消費税" | "法人税等";
  label: string;
  /** 支払日(賞与は振込日) */
  date: string;
  /** 比べる実績額(賞与は総支給＋会社負担の社会保険料。会社負担が未確定なら総支給だけ) */
  amount: number;
  source: string;
  /** 賞与の内訳 */
  bonus?: { month: string; gross: number; employerSocial: number | null; base: number | null; count: number | null };
  /** 消費税・法人税等の区分 */
  taxType?: "中間" | "確定";
}

export interface ReserveReconciliationEntry {
  /** `${eventId}__${recordId}__${版}`。この ID で追加し、あれば書かない */
  id: string;
  eventId: string;
  kind: ReserveActualEvent["kind"];
  label: string;
  actualDate: string;
  actualAmount: number;
  actualSource: string;
  recordId: string;
  recordBaseDate: string;
  recordCreatedAt: string;
  /** 推計した記録の準備額の計算方法の版(2026-12-11 より前の記録は reserve-v1) */
  recordReserveMethod: string;
  /** 比べた推計の種類 */
  estimateKind: "賞与の見込額" | "支払予定";
  estimate: number | null;
  estimateStatus: string;
  /** 実績−推計(推計が無ければ null) */
  diff: number | null;
  /** 差÷実績 */
  errorRate: number | null;
  /** 経営判断・制度変更による差を除いた差(推計ロジック＋未判定) */
  logicDiff: number | null;
  logicErrorRate: number | null;
  factors: ReconFactor[];
  reconciledAt: string;
  reconciliationMethod: string;
}

export interface ReserveBacktestRow {
  kind: "賞与" | "消費税の中間納付";
  target: string;
  actual: number;
  /** 方法の名前 → 推計額。logicErrorRate は経営判断(賞与の支給月数)の差を除いた誤差率 */
  estimates: { method: string; amount: number | null; errorRate: number | null; logicErrorRate?: number | null }[];
  factors: ReconFactor[];
  note: string;
}

export interface ReserveReconciliationResult {
  method: string;
  reserveMethod: string;
  events: ReserveActualEvent[];
  entries: ReserveReconciliationEntry[];
  backtest: ReserveBacktestRow[];
  limits: string[];
}

const SETTLED = new Set(["支払済み", "登録済み"]);

function rate(diff: number | null, actual: number): number | null {
  if (diff === null || actual === 0) return null;
  return Math.round((diff / actual) * 10000) / 10000;
}

/** 実績の支払(freee): 賞与・消費税・法人税等。base(基準日)までに支払が確認できたものだけ */
export function actualReserveEvents(inp: RfInputs, schedule: ReferenceScheduledPayment[], base: string): ReserveActualEvent[] {
  const events: ReserveActualEvent[] = [];
  // 賞与: 確定した賞与明細があり、振込済み(振込日が基準日以前)の月
  for (const bm of Object.keys(inp.bonus).sort()) {
    const b = inp.bonus[bm];
    if (!b || b.count <= 0 || b.fixed !== b.count || b.gross <= 0) continue;
    // 振込日: freeeの支払実績(支払予定の「支払済み」)、無ければ振替伝票の実績、最後に明細の支給日
    const netItem = schedule.find((i) => i.id === `bonusNet-${bm}` && i.amountStatus === "支払済み");
    const paid = netItem?.payDate ?? inp.bonusHistory[bm]?.payDate ?? null;
    const date = paid ?? b.payDate;
    if (!date || date > base) continue;
    const si = schedule.find((i) => i.id === `bonusSocialInsurance-${bm}`);
    const employer = si && si.amount !== null && SETTLED.has(si.amountStatus) && b.socialEmployee !== undefined ? si.amount - b.socialEmployee : null;
    const pay = inp.payroll[bm];
    events.push({
      eventId: `bonus:${bm}`,
      kind: "賞与",
      label: `${Number(bm.slice(5, 7))}月賞与（${bm.slice(0, 4)}年）`,
      date,
      amount: b.gross + (employer ?? 0),
      source:
        employer === null
          ? "freee人事労務の賞与明細（確定）の総支給。会社負担の社会保険料は納付額が未登録のため含めていない"
          : "freee人事労務の賞与明細（確定）の総支給＋会社負担の社会保険料（freeeに登録された賞与の社会保険料−明細の本人負担）",
      bonus: { month: bm, gross: b.gross, employerSocial: employer, base: pay?.bonusBase ?? null, count: pay?.count ?? null },
    });
  }
  // 消費税: 中間納付(仮払税金)・確定納付(未払消費税等)の支払
  const tax = consumptionTaxHistory(inp);
  for (const x of tax.interim) if (x.date <= base) events.push({ eventId: `ctax:interim:${x.date}`, kind: "消費税", label: `消費税 中間納付（${x.date}）`, date: x.date, amount: x.amount, source: "freeeの取引（仮払税金・消費税）", taxType: "中間" });
  for (const x of tax.final) if (x.date <= base) events.push({ eventId: `ctax:final:${x.date}`, kind: "消費税", label: `消費税 確定納付（${x.date}）`, date: x.date, amount: x.amount, source: "freeeの取引・振替伝票（未払消費税等の支払）", taxType: "確定" });
  // 法人税等: 確定納付(未払法人税等の支払)・中間納付(仮払税金の法人税・住民税・事業税)
  for (const d of inp.corporateTax?.payableDeals ?? []) {
    const date = d.payments.at(-1)?.date ?? d.issueDate;
    if (date > base) continue;
    events.push({ eventId: `ctax-corp:final:${date}`, kind: "法人税等", label: `法人税等 確定納付（${date}）`, date, amount: d.amount, source: "freeeの取引（未払法人税等の支払）", taxType: "確定" });
  }
  for (const d of inp.reserve.provisionalTaxDeals) {
    const amt = d.details.filter((x) => x.accountName === "仮払税金" && /法人|住民税|事業税/.test(x.description)).reduce((s, x) => s + x.amount, 0);
    if (amt <= 0 || d.issueDate > base) continue;
    events.push({ eventId: `ctax-corp:interim:${d.issueDate}`, kind: "法人税等", label: `法人税等 中間納付（${d.issueDate}）`, date: d.issueDate, amount: amt, source: "freeeの取引（仮払税金・法人税等）", taxType: "中間" });
  }
  // 同じ日の同じ種類はまとめる(複数の取引に分けて登録された納付)
  const merged = new Map<string, ReserveActualEvent>();
  for (const e of events) {
    const m = merged.get(e.eventId);
    if (m && e.kind !== "賞与") m.amount += e.amount;
    else if (!m) merged.set(e.eventId, { ...e });
  }
  return [...merged.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.eventId < b.eventId ? -1 : 1));
}

/**
 * 賞与の差の分解。推計＝月数e×基本給e(人数e)、実績＝月数a×基本給a(人数a)として
 *   人数の差      ＝ 月数e × 1人あたり基本給e × (人数a−人数e)              … 推計ロジック(人数の変化を見込んでいない)
 *   1人あたりの差 ＝ 月数e × 人数a × (1人あたり基本給a−1人あたり基本給e)   … 推計ロジック(昇給などを見込んでいない)
 *   支給月数の差  ＝ (月数a−月数e) × 基本給a                                  … 経営判断(支給月数の決定は予測しない)
 *   会社負担の差  ＝ 会社負担a − 会社負担e                                    … 推計ロジック
 *   残り          ＝ 差−上の合計(端数・基本給に入らない手当など)               … 未判定
 */
export function bonusFactors(
  est: { gross: number; employerSocial: number; months: number | null; base: number | null; count: number | null },
  act: { gross: number; employerSocial: number | null; base: number | null; count: number | null }
): ReconFactor[] {
  const factors: ReconFactor[] = [];
  const total = act.gross + (act.employerSocial ?? 0) - (est.gross + (act.employerSocial === null ? 0 : est.employerSocial));
  if (est.months !== null && est.base && est.count && act.base && act.count) {
    const avgE = est.base / est.count;
    const avgA = act.base / act.count;
    const monthsA = act.gross / act.base;
    const head = Math.round(est.months * avgE * (act.count - est.count));
    const per = Math.round(est.months * act.count * (avgA - avgE));
    const mon = Math.round((monthsA - est.months) * act.base);
    factors.push({ label: `人数の差（${est.count}人→${act.count}人）`, amount: head, cause: "推計ロジック" });
    factors.push({ label: "1人あたり基本給の差", amount: per, cause: "推計ロジック" });
    factors.push({ label: `支給月数の差（${est.months.toFixed(2)}→${monthsA.toFixed(2)}か月分）`, amount: mon, cause: "経営判断・制度変更", note: "支給月数の決定は経営判断で、推計ロジックの誤差に含めない" });
  } else {
    factors.push({ label: "総支給の差（基本給・人数が取れず分解できない）", amount: act.gross - est.gross, cause: "未判定" });
  }
  if (act.employerSocial !== null) factors.push({ label: "会社負担の社会保険料の差", amount: act.employerSocial - est.employerSocial, cause: "推計ロジック" });
  const rest = total - factors.reduce((s, f) => s + f.amount, 0);
  if (rest !== 0) factors.push({ label: "残り（端数・基本給に入らない手当など）", amount: rest, cause: "未判定" });
  return factors;
}

function recordReserveMethod(r: ReferenceForecastRecord): string {
  const a = r.monthEndReserve?.assumptions ?? [];
  const v = a.map((t) => t.match(/計算方法の版：(\S+)/)?.[1]).find(Boolean);
  return v ?? "reserve-v1";
}

/** その記録の賞与の見込額(対象の賞与月の分)。2026-12-11 より前の記録は内訳が無い(見込額＝前年同季の振込＋預り分、会社負担なし) */
function recordBonusEstimate(r: ReferenceForecastRecord, bm: string): { estimate: number; parts: ReferenceBonusEstimateParts | null } | null {
  const months = r.monthEndReserve?.months ?? [];
  const m = months.at(-1);
  if (!m) return null;
  if (bonusPlan(m.month).nextMonth !== bm) return null;
  return { estimate: m.bonus.estimate, parts: m.bonus.parts ?? null };
}

/** 過去の記録の推計と実績を照合する(純粋関数。保存は呼び出し側) */
export function reconcileReserves(
  inp: RfInputs,
  schedule: ReferenceScheduledPayment[],
  base: string,
  records: ReferenceForecastRecord[],
  now: string
): ReserveReconciliationResult {
  const events = actualReserveEvents(inp, schedule, base);
  const entries: ReserveReconciliationEntry[] = [];
  for (const ev of events) {
    for (const r of records) {
      // 支払より前の基準日で推計した記録だけ
      if (!(r.baseDate < ev.date)) continue;
      const common = {
        eventId: ev.eventId,
        kind: ev.kind,
        label: ev.label,
        actualDate: ev.date,
        actualAmount: ev.amount,
        actualSource: ev.source,
        recordId: r.id,
        recordBaseDate: r.baseDate,
        recordCreatedAt: r.createdAt,
        recordReserveMethod: recordReserveMethod(r),
        reconciledAt: now,
        reconciliationMethod: RECONCILIATION_METHOD_VERSION,
      };
      if (ev.kind === "賞与" && ev.bonus) {
        const e = recordBonusEstimate(r, ev.bonus.month);
        if (!e) continue;
        const plan = bonusPlan(ev.bonus.month);
        const prevPay = inp.payroll[plan.prevSameMonth];
        const p = e.parts;
        // 旧方法(内訳なし): 総支給の見込み＝見込額、会社負担0、月数・基本給は前年同季の実績(freee)から
        const estGross = p ? p.gross : e.estimate;
        const estEmployer = p ? p.employerSocial : 0;
        const estMonths = p ? p.months : prevPay?.bonusBase ? (inp.bonusHistory[plan.prevSameMonth]?.gross ?? inp.bonus[plan.prevSameMonth]?.gross ?? 0) / prevPay.bonusBase : null;
        const estBase = p ? (p.status === "確定" ? ev.bonus.base : p.baseNow) : (prevPay?.bonusBase ?? null);
        const estCount = p ? (p.status === "確定" ? ev.bonus.count : p.countNow) : (prevPay?.count ?? null);
        const factors = bonusFactors(
          { gross: estGross, employerSocial: estEmployer, months: estMonths, base: estBase ?? null, count: estCount ?? null },
          { gross: ev.bonus.gross, employerSocial: ev.bonus.employerSocial, base: ev.bonus.base, count: ev.bonus.count }
        );
        // 会社負担が未確定の実績とは、推計の会社負担を除いて比べる
        const estimate = estGross + (ev.bonus.employerSocial === null ? 0 : estEmployer);
        const diff = ev.amount - estimate;
        const policy = factors.filter((f) => f.cause === "経営判断・制度変更").reduce((s, f) => s + f.amount, 0);
        entries.push({
          id: `${ev.eventId}__${r.id}__${RECONCILIATION_METHOD_VERSION}`,
          ...common,
          estimateKind: "賞与の見込額",
          estimate,
          estimateStatus: p ? p.status : "推計（旧方法：前年同季の振込＋預り分、会社負担なし）",
          diff,
          errorRate: rate(diff, ev.amount),
          logicDiff: diff - policy,
          logicErrorRate: rate(diff - policy, ev.amount),
          factors,
        });
        continue;
      }
      // 納税: 記録の支払予定のうち、同じ種類・同じ月(中間/確定)のもの
      const items = (r.paymentSchedule?.items ?? []).filter((i) => i.kind === ev.kind && ym(i.payDate) === ym(ev.date) && (ev.taxType === "中間" ? /中間/.test(i.label) : !/中間/.test(i.label)));
      if (items.length === 0) continue;
      const known = items.filter((i) => i.amount !== null);
      const estimate = known.length > 0 ? known.reduce((s, i) => s + (i.amount as number), 0) : null;
      const status = [...new Set(items.map((i) => i.amountStatus))].join("・");
      const diff = estimate === null ? null : ev.amount - estimate;
      const factors: ReconFactor[] = [];
      if (diff !== null && diff !== 0) {
        if (items.every((i) => SETTLED.has(i.amountStatus))) factors.push({ label: "登録済みの額と支払額の差", amount: diff, cause: "未判定", note: "freeeの登録の修正・分割払いなど" });
        else if (ev.taxType === "中間")
          factors.push({ label: "中間納付額の差（前期の確定税額からの推計と通知額）", amount: diff, cause: "推計ロジック", note: "前期の納付実績から求めた額。端数・申告の修正があれば未判定に分ける" });
        else
          factors.push({ label: "確定税額の差（課税対象額の変動・中間納付・税額調整）", amount: diff, cause: "未判定", note: "申告書の内訳はfreeeに無く、要因を分けられない。経理の申告内容で確認する" });
      }
      entries.push({
        id: `${ev.eventId}__${r.id}__${RECONCILIATION_METHOD_VERSION}`,
        ...common,
        estimateKind: "支払予定",
        estimate,
        estimateStatus: status,
        diff,
        errorRate: rate(diff, ev.amount),
        logicDiff: diff,
        logicErrorRate: rate(diff, ev.amount),
        factors,
      });
    }
  }
  return {
    method: RECONCILIATION_METHOD_VERSION,
    reserveMethod: RESERVE_METHOD_VERSION,
    events,
    entries,
    backtest: backtestReserves(inp),
    limits: [
      "実績はfreeeの値（賞与明細・取引・振替伝票）だけで照合する。経理資料（PDF）の数値は照合の基準にしない",
      "照合は、支払より前の基準日の記録だけを対象にする。照合の記録は追加だけで、過去の推計の記録は書き換えない",
      "賞与の支給月数の差は経営判断として、推計ロジックの誤差（logicDiff）から除く",
      "消費税・法人税等の確定納付の差は、申告書の内訳がfreeeに無いため「未判定」とする",
      "照合の結果で係数を自動では変えない。改善は照合の記録を見て判断する",
    ],
  };
}

/**
 * バックテスト: 過去の支払を、その時点で手に入った freee の値から推計し直し、方法どうしを比べる。
 * - 賞与: 旧方法(前年同季の総支給)と現行(前年同季の月数×支給月の前月の基本給)の総支給を比べる(会社負担は過去の納付額が取れないため比べない)
 * - 消費税の中間納付: 前期の納付実績(中間＋確定)から求めた額と、実際の中間納付を比べる
 */
export function backtestReserves(inp: RfInputs): ReserveBacktestRow[] {
  const rows: ReserveBacktestRow[] = [];
  for (const bm of Object.keys(inp.bonus).sort()) {
    const b = inp.bonus[bm];
    if (!b || b.count <= 0 || b.fixed !== b.count || b.gross <= 0) continue;
    const prev = addMonths(bm, -12);
    const prevGross = inp.bonusHistory[prev]?.gross || inp.bonus[prev]?.gross || 0;
    const prevPay = inp.payroll[prev];
    const nowPay = inp.payroll[addMonths(bm, -1)];
    const actPay = inp.payroll[bm];
    if (prevGross <= 0) continue;
    const months = prevPay?.bonusBase ? prevGross / prevPay.bonusBase : null;
    const v2 = months !== null && nowPay?.bonusBase ? Math.round(months * nowPay.bonusBase) : null;
    const act = { gross: b.gross, employerSocial: null, base: actPay?.bonusBase ?? null, count: actPay?.count ?? null };
    const factors = v2 !== null && actPay?.bonusBase ? bonusFactors({ gross: v2, employerSocial: 0, months, base: nowPay?.bonusBase ?? null, count: nowPay?.count ?? null }, act) : [];
    const factorsV1 = actPay?.bonusBase ? bonusFactors({ gross: prevGross, employerSocial: 0, months, base: prevPay?.bonusBase ?? null, count: prevPay?.count ?? null }, act) : [];
    const policy = (fs: ReconFactor[]) => fs.filter((x) => x.cause === "経営判断・制度変更").reduce((s, x) => s + x.amount, 0);
    const logicRate = (est: number, fs: ReconFactor[]) => (fs.length === 0 ? null : rate(b.gross - est - policy(fs), b.gross));
    rows.push({
      kind: "賞与",
      target: bm,
      actual: b.gross,
      estimates: [
        { method: "旧：前年同季の総支給", amount: prevGross, errorRate: rate(b.gross - prevGross, b.gross), logicErrorRate: logicRate(prevGross, factorsV1) },
        { method: "現行：前年同季の月数×前月の基本給", amount: v2, errorRate: v2 === null ? null : rate(b.gross - v2, b.gross), logicErrorRate: v2 === null ? null : logicRate(v2, factors) },
      ],
      factors,
      note: v2 === null ? "前年同季または前月の給与明細の基本給が無く、現行の方法で推計できない" : "総支給で比べる（会社負担の社会保険料は過去の納付額を取得していないため含めない）。要因は現行の方法の推計に対するもの",
    });
  }
  // 前々期の納付(バックテスト用に別に取得したもの)を足して、前期の中間納付の推計に使う
  const older = inp.reserve.backtestTax;
  const tax = consumptionTaxHistory(
    older
      ? {
          ...inp,
          reserve: {
            ...inp.reserve,
            provisionalTaxDeals: [...older.provisionalTaxDeals, ...inp.reserve.provisionalTaxDeals],
            consumptionTaxPayableDeals: [...older.consumptionTaxPayableDeals, ...inp.reserve.consumptionTaxPayableDeals],
            consumptionTaxPayableJournals: [...older.consumptionTaxPayableJournals, ...inp.reserve.consumptionTaxPayableJournals],
          },
        }
      : inp
  );
  const since = older?.since ?? inp.reserve.taxSince ?? "9999-12-31";
  for (const x of tax.interim) {
    const t = Number(x.date.slice(5, 7)) >= 9 ? Number(x.date.slice(0, 4)) : Number(x.date.slice(0, 4)) - 1;
    const prevInterims = tax.interim.filter((y) => y.date >= `${t - 1}-09-01` && y.date <= `${t}-08-31`);
    const prevFinal = tax.final.filter((y) => y.date >= `${t}-09-01` && y.date <= `${t}-12-31`);
    const complete = prevInterims.length >= 3 && prevFinal.length > 0 && since <= `${t - 1}-09-01`;
    let est: number | null = null;
    if (complete) {
      const annual = prevInterims.reduce((s, y) => s + y.amount, 0) + prevFinal.reduce((s, y) => s + y.amount, 0);
      const nat = Math.floor((Math.round((annual * 78) / 100) * 3) / 12 / 100) * 100;
      est = nat + Math.floor((nat * 22) / 78 / 100) * 100;
    }
    rows.push({
      kind: "消費税の中間納付",
      target: x.date,
      actual: x.amount,
      estimates: [{ method: "現行：前期の納付実績（中間＋確定）×3/12", amount: est, errorRate: est === null ? null : rate(x.amount - est, x.amount) }],
      factors: est === null || x.amount === est ? [] : [{ label: "中間納付額の差", amount: x.amount - est, cause: "推計ロジック" }],
      note: est === null ? `前期（${t - 1}年9月に始まる期）の納付実績がそろわず推計できない` : `前期（${t - 1}年9月に始まる期）の納付実績から推計`,
    });
  }
  return rows;
}
