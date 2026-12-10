import type { ReferenceScheduledPayment } from "../referenceForecast";
import {
  addDays,
  addMonths,
  businessDaysBefore,
  businessDaysBetween,
  dayInMonth,
  fiscalYearOf,
  lastDayOfMonth,
  nextBusinessDay,
  previousBusinessDay,
  ym,
} from "./calendar";
import { consumptionTaxHistory } from "./reserve";
import type { RfBonusMonth, RfDeal, RfInputs, RfPayrollMonth, RfWalletTxn } from "./types";

/**
 * 人件費・納税の支払予定(2026-12-10、ユーザー指示)。資金予測の期間内のものは日別予測に出金として置き、期間外のものは
 * 「今後の主な支払予定」に出す。1件ごとに対象期間・支払日・金額・出所・確定/推計を持つ。
 *
 * 賞与(7/10・12/10、各約1か月分):
 * - 金額の優先順: 支払済み(銀行明細) > 確定の賞与明細 > 未確定の賞与明細 > 現在の従業員の最新の給与(基本給＋役員報酬)×1か月
 * - 振込(手取り)・源泉所得税(翌月10日まで)・社会保険料(本人負担＋会社負担、翌月末の口座振替)を別の日に置く。
 *   総支給と控除を二重に数えない(振込は手取り、控除は納付時に1回だけ)
 * - 会社負担は賞与明細に無いため、最新の確定した給与明細の「会社負担÷本人負担」の比で推計する。登録済みの取引があればその額を使う
 * 消費税: 中間(1・4・7月末)は前期の年税額から算定(国税は前期の国税×3/12、地方は国税×22/78、各100円未満切捨て)。
 *   確定(10月末)は中間納付を差し引いた額になり、期の途中では「金額未確定」
 * 法人税等: 前期が税引前損失なら中間納付なしの見込み。確定は均等割(赤字でも納付)を前期の実績で推計し、所得にかかる分は「金額未確定」
 * 経理の税額(法人税等の費用)は納付額として使わない。
 */

export type ScheduleItem = ReferenceScheduledPayment & {
  /** 慎重ケースの金額(明細の無い賞与の推計は＋10%)。無ければ amount */
  cautiousAmount?: number;
  /** 登録済みの未決済の取引として、資金予測の「登録済み」の出金に既に入っている(重ねて置かない) */
  registeredInForecast?: boolean;
  /** 過去明細の定例の出金として予測に入っている(毎月の社会保険料。一覧に出すだけで置き直さない) */
  placedByRecurring?: boolean;
  /** 資金予測の分類(byCategory) */
  category: string;
};

export interface PaymentScheduleResult {
  items: ScheduleItem[];
  assumptions: string[];
  checks: string[];
  unknowns: string[];
}

const yen = (v: number) => `${v.toLocaleString("ja-JP")}円`;
const floor100 = (v: number) => Math.floor(v / 100) * 100;
const monthJa = (m: string) => `${Number(m.slice(0, 4))}年${Number(m.slice(5, 7))}月`;
const BONUS_MONTHS = ["07", "12"];
const SOCIAL_ACCOUNTS = ["法定福利費", "預り金"];

export interface ScheduleContext {
  base: string;
  /** 資金予測の最終日(翌月末) */
  windowEnd: string;
  /** 給与の振込日が支給日の何営業日前か(過去の給与振込から) */
  payrollOffset: number;
  bankOut: RfWalletTxn[];
}

/** 未決済の残額(基準日時点。基準日より後の決済は戻して数える) */
const asof = (d: RfDeal, base: string) => d.dueAmount + d.payments.filter((p) => p.date > base).reduce((s, p) => s + p.amount, 0);

/** 前年の同じ納付の日から今年の出金日を推定する。前年に期限当日に払っていれば期限、早めなら同じ日(営業日に寄せ、期限を超えない) */
function dateLikeLastYear(lastYearPaid: string | null, lastYearDeadline: string, deadline: string): { date: string; basis: string } {
  if (!lastYearPaid) return { date: deadline, basis: `納期限 ${deadline}（前年の納付実績なし）` };
  if (lastYearPaid >= lastYearDeadline) return { date: deadline, basis: `納期限 ${deadline}（前年は期限の${lastYearPaid}に納付）` };
  const same = previousBusinessDay(`${deadline.slice(0, 4)}-${lastYearPaid.slice(5)}`);
  const date = same < deadline ? same : deadline;
  return { date, basis: `前年の納付日（${lastYearPaid}）と同じ時期。納期限は${deadline}` };
}

/** 月末が納期限・口座振替日のもの(休業日なら翌営業日) */
const monthEndDue = (month: string) => nextBusinessDay(lastDayOfMonth(month));

export function computePaymentSchedule(inp: RfInputs, ctx: ScheduleContext): PaymentScheduleResult {
  const { base, windowEnd, bankOut } = ctx;
  const M = ym(base);
  const items: ScheduleItem[] = [];
  const assumptions: string[] = [];
  const checks: string[] = [];
  const unknowns: string[] = [];
  const known = new Map((inp.knownPayments ?? []).map((k) => [k.id, k]));
  const unsettled = inp.expenseDeals.filter((d) => asof(d, base) > 0);

  const note = (item: Omit<ScheduleItem, "inForecastMonth" | "forecastNote">): ScheduleItem => {
    let forecastNote: string;
    let inForecastMonth: string | null = null;
    if (item.amountStatus === "支払済み") forecastNote = "支払済み（予測に含めない）";
    else if (item.amount === null) forecastNote = "金額未確定のため予測に含めない";
    else if (item.amount === 0) forecastNote = "納付なしの見込み・要確認（予測に含めない）";
    else if (item.registeredInForecast) {
      forecastNote = "登録済みの未決済の支払として予測に計上";
      inForecastMonth = item.payDate > base && item.payDate <= windowEnd ? ym(item.payDate) : null;
    } else if (item.payDate <= base) forecastNote = "期日が基準日以前で、銀行明細では未照合（予測に含めない）";
    else if (item.payDate <= windowEnd) {
      forecastNote = "予測に計上";
      inForecastMonth = ym(item.payDate);
    } else forecastNote = "予測期間外（今後の主な支払予定）";
    return { ...item, inForecastMonth, forecastNote };
  };

  // ---------- 賞与 ----------
  const payrollMonths = Object.keys(inp.payroll).sort();
  /** 現在の従業員の最新の給与(明細のある最後の月、予測の翌月まで) */
  const latestPayroll = [...payrollMonths].reverse().map((m) => ({ m, p: inp.payroll[m] })).find((x) => x.m <= ym(windowEnd) && x.p && ((x.p.employeeBase ?? 0) > 0 || (x.p.bonusBase ?? 0) > 0));
  /** 会社負担÷本人負担(最新の確定した給与明細) */
  const employerRatioSrc = [...payrollMonths]
    .reverse()
    .map((m) => ({ m, p: inp.payroll[m] as RfPayrollMonth | null }))
    .find((x) => x.p && x.p.fixed === x.p.count && (x.p.socialEmployee ?? 0) > 0 && (x.p.employerShare ?? 0) > 0);
  const employerRatio = employerRatioSrc ? (employerRatioSrc.p as RfPayrollMonth).employerShare! / (employerRatioSrc.p as RfPayrollMonth).socialEmployee! : null;
  if (employerRatioSrc && employerRatio !== null) {
    assumptions.push(
      `社会保険料の会社負担（賞与明細には無い）は、${monthJa(employerRatioSrc.m)}の確定した給与明細の会社負担${yen(employerRatioSrc.p!.employerShare!)}÷本人負担${yen(employerRatioSrc.p!.socialEmployee!)}＝${employerRatio.toFixed(3)}倍として推計`
    );
  } else unknowns.push("社会保険料の会社負担の比率を求める確定した給与明細が無い（賞与の社会保険料は本人負担分のみ）");

  /** 比率の元にする直近の確定した賞与明細(対象の月より前) */
  const bonusMonthsKnown = Object.keys(inp.bonus).sort();
  const lastFixedBonusBefore = (m: string) =>
    [...bonusMonthsKnown].reverse().map((k) => ({ m: k, b: inp.bonus[k] })).find((x) => x.m < m && x.b && x.b.fixed === x.b.count && x.b.gross > 0) ?? null;

  /** 賞与の振込が支給日の何営業日前か(直近の支給済みの賞与から。無ければ給与と同じ) */
  let bonusOffset = ctx.payrollOffset;
  let bonusOffsetBasis = `給与と同じ${ctx.payrollOffset}営業日前`;
  for (const m of [...bonusMonthsKnown].reverse()) {
    const b = inp.bonus[m];
    if (!b || b.fixed !== b.count || !b.payDate) continue;
    const t = bankOut.find((x) => ym(x.date) === m && x.date <= base && Math.abs(x.amount - b.net) <= b.net * 0.02);
    if (t) {
      bonusOffset = Math.max(0, businessDaysBetween(t.date, previousBusinessDay(b.payDate)));
      bonusOffsetBasis = `${monthJa(m)}賞与の振込（${t.date}、支給日${b.payDate}の${bonusOffset}営業日前）`;
      break;
    }
  }

  const bonusCandidates: string[] = [];
  for (let i = -1; i <= 11; i++) {
    const m = addMonths(M, i);
    if (BONUS_MONTHS.includes(m.slice(5, 7))) bonusCandidates.push(m);
  }
  assumptions.push(
    "賞与は7/10・12/10の年2回。金額は 支払済み＞確定の賞与明細＞未確定の賞与明細＞推計 の順で使う。推計は社員と役員を分け、社員は最新の給与明細の社員の基本給×1か月（通勤手当・残業代・手当・経費精算は含めない）、役員は前年の同じ時期の役員賞与の実績（無ければ金額未確定）"
  );

  const boardUnknown: string[] = [];
  for (const bm of bonusCandidates) {
    const st: RfBonusMonth | null = inp.bonus[bm] ?? null;
    const ref = st && st.gross > 0 && (st.incomeTax !== undefined) ? st : lastFixedBonusBefore(bm)?.b ?? null;
    const refMonth = st && st.gross > 0 ? bm : lastFixedBonusBefore(bm)?.m ?? null;
    const fixed = !!st && st.count > 0 && st.fixed === st.count;
    const payDate = st?.payDate || dayInMonth(bm, 10);
    let gross: number | null;
    let grossSrc: string;
    let status: ScheduleItem["amountStatus"];
    if (st && st.gross > 0) {
      gross = st.gross;
      grossSrc = `${monthJa(bm)}の賞与明細（${fixed ? `確定${st.count}件` : `未確定${st.count - st.fixed}件を含む${st.count}件`}）`;
      status = fixed ? "確定" : "推計";
    } else if (latestPayroll) {
      // 社員と役員を分ける(2026-12-10): 社員は基本給×1か月。役員賞与は社員と同じ基準とせず、前年の同じ時期の役員賞与の実績を使い、
      // 実績が無ければ金額未確定(別の行)。役員賞与の支給の有無・額の根拠(事前確定届出など)は未確認
      const p = latestPayroll.p!;
      const employeePart = p.employeeBase ?? p.bonusBase!;
      const sameSeason = inp.bonus[addMonths(bm, -12)] ?? null;
      const boardPart = p.employeeBase === undefined ? 0 : sameSeason?.boardGross;
      gross = employeePart + (boardPart ?? 0);
      grossSrc =
        p.employeeBase === undefined
          ? `賞与明細が未作成のため、${monthJa(latestPayroll.m)}の給与明細の基本給＋役員報酬${yen(employeePart)}×1か月`
          : `賞与明細が未作成のため、社員分は${monthJa(latestPayroll.m)}の給与明細の社員の基本給${yen(employeePart)}×1か月、役員分は${
              boardPart === undefined
                ? "前年の同じ時期の実績が無く含めていない（金額未確定）"
                : `前年の同じ時期（${monthJa(addMonths(bm, -12))}）の役員賞与の実績${yen(boardPart)}（役員${sameSeason?.boardPaidCount ?? "?"}/${sameSeason?.boardCount ?? "?"}人に支給。根拠は要確認）`
            }`;
      status = "推計";
      if (p.employeeBase !== undefined && boardPart === undefined) {
        boardUnknown.push(bm);
      }
    } else {
      gross = null;
      grossSrc = "賞与明細も給与明細も無いため算定できない";
      status = "金額未確定";
    }
    // 控除の内訳: 当月の明細、無ければ直近の確定した賞与明細の率
    const rate = (v: number | undefined) => (ref && ref.gross > 0 && v !== undefined ? v / ref.gross : null);
    const useOwn = !!st && st.gross > 0 && st.incomeTax !== undefined;
    const incomeTax = gross === null ? null : useOwn ? st!.incomeTax! : rate(ref?.incomeTax) === null ? null : Math.round(gross * rate(ref?.incomeTax)!);
    const socialEmp = gross === null ? null : useOwn ? st!.socialEmployee! : rate(ref?.socialEmployee) === null ? null : Math.round(gross * rate(ref?.socialEmployee)!);
    const employment = gross === null ? null : useOwn ? st!.employmentInsurance ?? 0 : Math.round(gross * (rate(ref?.employmentInsurance) ?? 0));
    const net = gross === null ? null : useOwn ? st!.net : incomeTax === null || socialEmp === null ? null : gross - incomeTax - socialEmp - employment!;
    const rateSrc = useOwn ? `${monthJa(bm)}の賞与明細の控除` : refMonth ? `${monthJa(refMonth)}の確定した賞与明細の控除率` : "控除率の元になる賞与明細が無い";

    // 振込(手取り)
    // freeeに登録済みの賞与の取引(基準日より後に決済、または未決済)は資金予測の「登録済み」に入る。支払予定では置き直さない(2026-12-10)
    const regBonus = inp.expenseDeals.filter((d) => ym(d.issueDate) === bm && d.details.some((x) => /賞与/.test(x.accountName) && !/引当/.test(x.accountName)));
    const regAfter = regBonus.flatMap((d) => d.payments.filter((p) => p.date > base && p.walletableType === "bank_account").map((p) => ({ date: p.date, amount: p.amount })));
    const regDue = regBonus.filter((d) => d.dueAmount > 0);
    const regAmount = regAfter.reduce((s2, p) => s2 + p.amount, 0) + regDue.reduce((s2, d) => s2 + d.dueAmount, 0);
    const paidTxn = net === null ? null : bankOut.find((t) => ym(t.date) === bm && t.date <= base && Math.abs(t.amount - net) <= net * (useOwn ? 0.02 : 0.15));
    let bankDay = businessDaysBefore(previousBusinessDay(payDate), bonusOffset);
    if (bankDay <= base && !paidTxn && ym(bankDay) === M) bankDay = nextBusinessDay(addDays(base, 1));
    const season = bm.endsWith("-12") ? "冬季" : "夏季";
    if (!paidTxn && regAmount > 0) {
      const date = regAfter.map((p) => p.date).sort()[0] ?? regDue.map((d) => d.dueDate ?? payDate).sort()[0];
      items.push(
        note({
          id: `bonusNet-${bm}`,
          kind: "賞与",
          category: "出金:賞与",
          label: `${bm.endsWith("-12") ? "冬季" : "夏季"}賞与 振込（手取り）`,
          targetPeriod: `${monthJa(bm)}賞与（支給日 ${payDate}）`,
          payDate: date,
          dueDate: payDate,
          amount: regAmount,
          amountStatus: "登録済み",
          dateStatus: regAfter.length > 0 ? "実績" : "登録済み",
          source: `freeeに登録済みの賞与の取引（${regBonus.length}件${regAfter.length > 0 ? "、基準日より後に決済済み" : "、未決済"}）`,
          basis: `${net === null ? "" : `賞与明細の手取り${yen(net)}と照合。`}資金予測には登録済みの取引として${regAfter.length > 0 ? "決済日" : "期日"}に計上（支払予定では置き直さない）`,
          registeredInForecast: true,
        })
      );
    } else items.push(
      note({
        id: `bonusNet-${bm}`,
        kind: "賞与",
        category: "出金:賞与",
        label: `${season}賞与 振込（手取り）`,
        targetPeriod: `${monthJa(bm)}賞与（支給日 ${payDate}）`,
        payDate: paidTxn ? paidTxn.date : bankDay,
        dueDate: payDate,
        amount: paidTxn ? paidTxn.amount : net,
        amountStatus: paidTxn ? "支払済み" : net === null ? "金額未確定" : status,
        dateStatus: paidTxn ? "実績" : "推計",
        source: paidTxn ? "銀行明細（振込済み）" : grossSrc,
        basis: paidTxn
          ? `${paidTxn.date}の振込${yen(paidTxn.amount)}（賞与明細の手取り${net === null ? "" : yen(net)}と照合）`
          : net === null
            ? `${grossSrc}。${rateSrc}`
            : `総支給${yen(gross!)}−源泉所得税${yen(incomeTax!)}−社会保険料（本人）${yen(socialEmp!)}−雇用保険料${yen(employment!)}＝${yen(net)}（${rateSrc}）。振込日は${bonusOffsetBasis}から推定`,
        ...(status === "推計" && !(st && st.gross > 0) && net !== null && !paidTxn ? { cautiousAmount: Math.round(net * 1.1) } : {}),
      })
    );

    // 源泉所得税(翌月10日まで。休日なら翌営業日が期限、出金は前の営業日と置く)
    const next = addMonths(bm, 1);
    const whDue = nextBusinessDay(dayInMonth(next, 10));
    const whDay = previousBusinessDay(dayInMonth(next, 10));
    const whReg = unsettled.filter((d) => d.details.some((x) => x.accountName === "預り金" && x.description.includes("賞与") && /源泉|所得税/.test(x.description)));
    const whRegSum = whReg.reduce((s, d) => s + asof(d, base), 0);
    items.push(
      note({
        id: `bonusWithholding-${bm}`,
        kind: "源泉所得税",
        category: "出金:賞与の源泉所得税",
        label: `${season}賞与の源泉所得税の納付`,
        targetPeriod: `${monthJa(bm)}賞与分`,
        payDate: whReg.length > 0 && whReg[0].dueDate ? whReg[0].dueDate : whDay,
        dueDate: whDue,
        amount: whReg.length > 0 ? whRegSum : incomeTax,
        amountStatus: whReg.length > 0 ? "登録済み" : incomeTax === null ? "金額未確定" : useOwn && fixed ? "確定" : "推計",
        dateStatus: whReg.length > 0 && whReg[0].dueDate ? "登録済み" : "推計",
        source: whReg.length > 0 ? "freeeに登録済みの未決済の支払" : useOwn ? `${monthJa(bm)}の賞与明細の所得税` : rateSrc,
        basis: `翌月10日（納期限${whDue}）までに納付。出金日は10日（休業日なら前の営業日）と置く。毎月の給与の源泉所得税は過去明細の定例の出金に含まれ、これとは別`,
        registeredInForecast: whReg.length > 0 && !!whReg[0].dueDate && whReg[0].dueDate <= windowEnd,
      })
    );

    // 社会保険料(本人負担＋会社負担。翌月末の口座振替)
    const siDue = monthEndDue(next);
    const siReg = unsettled.filter(
      (d) =>
        ym(d.issueDate) === bm &&
        d.issueDate <= payDate &&
        d.details.length > 0 &&
        d.details.every((x) => SOCIAL_ACCOUNTS.some((a) => x.accountName.includes(a))) &&
        d.details.some((x) => x.description.includes("保険料"))
    );
    const siRegSum = siReg.reduce((s, d) => s + asof(d, base), 0);
    const employerEst = socialEmp === null || employerRatio === null ? null : Math.round(socialEmp * employerRatio);
    const siEst = socialEmp === null ? null : socialEmp + (employerEst ?? 0);
    if (siReg.length > 0 && siEst !== null) {
      checks.push(`${monthJa(bm)}賞与の社会保険料：登録済みの取引${siReg.length}件 ${yen(siRegSum)}、明細からの推計 ${yen(siEst)}（本人${yen(socialEmp!)}＋会社負担の推計${yen(employerEst ?? 0)}）、差 ${yen(siRegSum - siEst)}`);
    }
    const siDueSet = siReg.find((d) => d.dueDate)?.dueDate ?? null;
    items.push(
      note({
        id: `bonusSocialInsurance-${bm}`,
        kind: "社会保険料",
        category: "出金:賞与の社会保険料",
        label: `${season}賞与の社会保険料の納付（本人負担＋会社負担）`,
        targetPeriod: `${monthJa(bm)}賞与分の保険料（${monthJa(next)}末納付）`,
        payDate: siDueSet ?? siDue,
        dueDate: monthEndDue(next),
        amount: siReg.length > 0 ? siRegSum : siEst,
        amountStatus: siReg.length > 0 ? "登録済み" : siEst === null ? "金額未確定" : "推計",
        dateStatus: siDueSet ? "登録済み" : "推計",
        source: siReg.length > 0 ? `freeeに登録済みの未決済の支払（${siReg.length}件、発生日${siReg[0].issueDate}）` : `${rateSrc}（本人負担）＋会社負担の推計`,
        basis: `翌月末の口座振替（${monthJa(next)}末、休業日なら翌営業日）。${
          siReg.length > 0 ? "登録済みの額を使う" : employerEst === null ? "会社負担は比率が無く含めていない" : `本人負担${yen(socialEmp!)}＋会社負担の推計${yen(employerEst)}`
        }。毎月の給与の社会保険料は過去明細の定例の出金（中央値）に含まれ、これとは別。雇用保険料は労働保険の分割納付で払う`,
        cautiousPayDate: siDueSet ?? (ym(siDue) !== next ? previousBusinessDay(lastDayOfMonth(next)) : siDue),
        dateBasis: siDueSet
          ? `登録済み取引の期日${siDueSet}`
          : `${monthJa(next)}末の口座振替（毎月の社会保険料と同じ日。過去の銀行明細の引落は月末、休業日は翌営業日）${
              ym(siDue) !== next
                ? `。${lastDayOfMonth(next)}が休業日のため標準は翌営業日${siDue}、慎重は月末の引落が翌月にずれる分を月内の前の営業日${previousBusinessDay(lastDayOfMonth(next))}に置く`
                : "。標準・慎重とも同じ日"
            }`,
        registeredInForecast: !!siDueSet && siDueSet <= windowEnd,
      })
    );
  }
  for (const bm of boardUnknown) {
    items.push(
      note({
        id: `bonusBoard-${bm}`,
        kind: "賞与",
        category: "出金:賞与",
        label: "役員賞与（振込・源泉・社会保険料）",
        targetPeriod: `${monthJa(bm)}賞与`,
        payDate: previousBusinessDay(dayInMonth(bm, 10)),
        dueDate: dayInMonth(bm, 10),
        amount: null,
        amountStatus: "金額未確定",
        dateStatus: "推計",
        source: "前年の同じ時期の役員賞与の明細が無い",
        basis: "役員賞与は社員と同じ基準（1か月分）とせず、支給の有無・額の根拠（事前確定届出など）を確認してから計上する",
      })
    );
  }
  for (const m of bonusMonthsKnown) {
    const b = inp.bonus[m];
    if (!b || b.gross <= 0 || b.boardGross === undefined) continue;
    const prevPay = inp.payroll[addMonths(m, -1)];
    const emp = b.gross - b.boardGross;
    checks.push(
      `${monthJa(m)}賞与：社員${yen(emp)}${prevPay?.employeeBase ? `（前月の社員の基本給${yen(prevPay.employeeBase)}の${(emp / prevPay.employeeBase).toFixed(2)}か月）` : ""}、役員${yen(b.boardGross)}（${b.boardPaidCount}/${b.boardCount}人に支給${
        prevPay?.boardRemuneration ? `、前月の役員報酬${yen(prevPay.boardRemuneration)}の${(b.boardGross / prevPay.boardRemuneration).toFixed(2)}か月` : ""
      }）`
    );
  }
  unknowns.push("役員賞与の支給の有無・額の根拠（事前確定届出給与の届出内容・株主総会の決議など）は確認していない。推計では前年の同じ時期の役員賞与の実績を使い、社員と同じ「1か月分」にはしていない");
  assumptions.push(`賞与の振込日：${bonusOffsetBasis}。源泉所得税は翌月10日、社会保険料は翌月末に、振込とは別の日に置く`);

  // ---------- 消費税 ----------
  const fy = fiscalYearOf(M);
  const term = fy - 1976;
  const tax = consumptionTaxHistory(inp);
  const prevFrom = `${fy - 1}-09-01`;
  const prevTo = `${fy}-08-31`;
  const prevInterims = tax.interim.filter((x) => x.date >= prevFrom && x.date <= prevTo);
  const prevFinal = tax.final.filter((x) => x.date >= `${fy}-09-01` && x.date <= `${fy}-12-31`);
  const annual = prevInterims.reduce((s, x) => s + x.amount, 0) + prevFinal.reduce((s, x) => s + x.amount, 0);
  const nationalPrev = Math.round((annual * 78) / 100);
  const interimCount = nationalPrev > 48_000_000 ? 11 : nationalPrev > 4_000_000 ? 3 : nationalPrev > 480_000 ? 1 : 0;
  const natInterim = floor100((nationalPrev * 3) / 12);
  const localInterim = floor100((natInterim * 22) / 78);
  const interimEst = natInterim + localInterim;
  const thisTermPaid = tax.interim.filter((x) => x.date >= `${fy}-09-01`);
  if (annual > 0 && interimCount === 3) {
    ["01", "04", "07"].forEach((mm, i) => {
      const m = `${fy + 1}-${mm}`;
      const id = `consumptionTaxInterim-${m}`;
      const deadline = monthEndDue(m);
      const lastYear = prevInterims.find((x) => x.date.slice(5, 7) === mm) ?? null;
      const when = dateLikeLastYear(lastYear?.date ?? null, monthEndDue(`${fy}-${mm}`), deadline);
      const paid = thisTermPaid.find((x) => ym(x.date) === m || (ym(x.date) === addMonths(m, 1) && x.date <= deadline));
      const reg = inp.reserve.provisionalTaxDeals.find((d) => asof(d, base) > 0 && d.details.some((x) => x.description.includes("消費税")) && ym(d.dueDate ?? d.issueDate) === m);
      const k = known.get(id);
      const amount = paid ? paid.amount : reg ? asof(reg, base) : k ? k.amount : interimEst;
      const status: ScheduleItem["amountStatus"] = paid ? "支払済み" : reg ? "登録済み" : k?.noticeChecked ? "確定" : "推計";
      const estText = `${term - 1}期の消費税（国・地方の計）${yen(annual)}から国税分を78/100で${yen(nationalPrev)}と置き、国税${yen(natInterim)}（×3/12、100円未満切捨て）＋地方${yen(localInterim)}（国税×22/78、100円未満切捨て）＝${yen(interimEst)}`;
      items.push(
        note({
          id,
          kind: "消費税",
          category: "出金:消費税",
          label: `消費税 中間納付（${term}期 第${i + 1}回）`,
          targetPeriod: `${term}期 中間 第${i + 1}回`,
          payDate: paid ? paid.date : reg?.dueDate ?? when.date,
          dueDate: deadline,
          amount,
          amountStatus: status,
          dateStatus: paid ? "実績" : reg?.dueDate ? "登録済み" : "推計",
          source: paid ? "freeeの支払実績" : reg ? "freeeに登録済みの未決済の支払" : k ? `${k.source}（${k.noticeChecked ? "通知書と照合済み" : "税務署の通知書とは未照合"}）` : "前期の申告・納付からの推計（通知書は未照合）",
          basis: `${k && !paid && !reg ? `${k.source}の額${yen(k.amount)}。参考：` : ""}${estText}${k && !paid && !reg ? `（差 ${yen(k.amount - interimEst)}）` : ""}。支払日：${when.basis}`,
          registeredInForecast: !!reg?.dueDate && reg.dueDate <= windowEnd,
        })
      );
    });
  } else if (annual > 0) {
    unknowns.push(`消費税の中間納付の回数を判定できない（前期の国税分の推計${yen(nationalPrev)}。3回以外の場合は対応していない）`);
  } else unknowns.push("前期の消費税の納付実績が見つからず、中間納付を推計できない");
  {
    const deadline = monthEndDue(`${fy + 1}-10`);
    const when = dateLikeLastYear(prevFinal[0]?.date ?? null, monthEndDue(`${fy}-10`), deadline);
    items.push(
      note({
        id: `consumptionTaxFinal-${term}`,
        kind: "消費税",
        category: "出金:消費税",
        label: `消費税 確定納付（${term}期）`,
        targetPeriod: `${term}期（${fy}-09〜${fy + 1}-08）`,
        payDate: when.date,
        dueDate: deadline,
        amount: null,
        amountStatus: "金額未確定",
        dateStatus: "推計",
        source: "期末まで確定しない",
        basis: `年税額−中間納付額。期の途中のため金額未確定（参考：${term - 1}期の確定納付 ${prevFinal.map((x) => yen(x.amount)).join("＋") || "不明"}）。支払日：${when.basis}`,
      })
    );
  }

  // ---------- 法人税等 ----------
  const ct = inp.corporateTax;
  if (!ct) {
    unknowns.push("法人税等の入力が無い（法人税等は確認していない）");
  } else {
    const prevPaid = ct.payableDeals
      .flatMap((d) => d.payments.map((p) => ({ date: p.date, amount: p.amount })))
      .filter((p) => p.date >= `${fy}-09-01` && p.date <= `${fy}-12-31`);
    const prevPaidSum = prevPaid.reduce((s, p) => s + p.amount, 0);
    const loss = ct.priorPreTaxIncome !== null && ct.priorPreTaxIncome <= 0;
    // 前期の確定納付の内訳(未払法人税等の摘要)。すべて均等割なら、所得にかかる税(法人税・事業税・法人税割)は0円だったことの裏付け
    const prevLines = ct.payableDeals
      .filter((d) => d.payments.some((p) => p.date >= `${fy}-09-01` && p.date <= `${fy}-12-31`))
      .flatMap((d) => d.details.flatMap((x) => x.description.split(/\n|／|\//)))
      .map((t) => t.trim())
      .filter((t) => /[:：]\s*[\d,]+/.test(t));
    const perCapitaOnly = prevLines.length > 0 && prevLines.every((t) => t.includes("均等割"));
    const evidence =
      prevLines.length > 0
        ? `${term - 1}期の確定納付の内訳（freeeの摘要）：${prevLines.join("、")}${perCapitaOnly ? "（すべて均等割）" : ""}`
        : `${term - 1}期の確定納付の内訳はfreeeの摘要から読めない`;
    const interimDeadline = monthEndDue(`${fy + 1}-04`);
    items.push(
      note({
        id: `corporateTaxInterim-${term}`,
        kind: "法人税等",
        category: "出金:法人税等",
        label: `法人税・住民税・事業税 中間納付（${term}期）`,
        targetPeriod: `${term}期 中間`,
        payDate: interimDeadline,
        dueDate: interimDeadline,
        amount: loss && perCapitaOnly ? 0 : null,
        amountStatus: loss && perCapitaOnly ? "推計" : "金額未確定",
        dateStatus: "推計",
        source: ct.priorPreTaxIncome === null ? "前期の損益を取得できない" : `freeeの${term - 1}期の損益計算書（税引前 ${yen(ct.priorPreTaxIncome)}）と確定納付の内訳`,
        basis: loss && perCapitaOnly
          ? `中間納付なしの見込み・要確認。${term - 1}期は税引前損失で、確定納付${yen(prevPaidSum)}は均等割だけ（法人税額0円とみられる）。前期の法人税額が20万円以下なら中間申告は不要で、住民税・事業税の中間納付も無い。${evidence}。申告書（税額）では未照合`
          : `前期の法人税額から決まる（法人税額の半分の予定申告など）。前期の税額を申告書で確認できないため金額未確定。${evidence}`,
      })
    );
    const finalDeadline = monthEndDue(`${fy + 1}-10`);
    const when = dateLikeLastYear(prevPaid[0]?.date ?? null, monthEndDue(`${fy}-10`), finalDeadline);
    items.push(
      note({
        id: `corporateTaxPerCapita-${term}`,
        kind: "法人税等",
        category: "出金:法人税等",
        label: `法人住民税の均等割など（${term}期 確定、赤字でも納付）`,
        targetPeriod: `${term}期（${fy}-09〜${fy + 1}-08）`,
        payDate: when.date,
        dueDate: finalDeadline,
        amount: loss && perCapitaOnly && prevPaidSum > 0 ? prevPaidSum : null,
        amountStatus: loss && perCapitaOnly && prevPaidSum > 0 ? "推計" : "金額未確定",
        dateStatus: "推計",
        source: `${term - 1}期の確定納付（freeeの未払法人税等の支払）`,
        basis: loss && perCapitaOnly && prevPaidSum > 0
          ? `${term - 1}期の確定納付${yen(prevPaidSum)}（${prevPaid.map((p) => p.date).join("・")}）と同額と推計。${evidence}。事業所の数が変われば変わる。支払日：${when.basis}`
          : `前期は所得にかかる税があり、均等割だけの額を分けられないため金額未確定。支払日：${when.basis}`,
      })
    );
    items.push(
      note({
        id: `corporateTaxIncome-${term}`,
        kind: "法人税等",
        category: "出金:法人税等",
        label: `法人税・地方法人税・事業税・住民税（所得にかかる分、${term}期 確定）`,
        targetPeriod: `${term}期（${fy}-09〜${fy + 1}-08）`,
        payDate: when.date,
        dueDate: finalDeadline,
        amount: null,
        amountStatus: "金額未確定",
        dateStatus: "推計",
        source: "期末の所得で決まる",
        basis: `${term}期の所得（期末まで確定しない）にかかる税。会計上の税額（法人税等の費用）は納付額として使わない。中間納付があれば差し引く`,
      })
    );
  }

  // ---------- 労働保険(分割納付: 口座振替は9/6・11/14・2/14ごろ) ----------
  {
    const labor = inp.expenseDeals
      .filter((d) => d.details.some((x) => x.description.includes("労働保険")))
      .flatMap((d) => d.payments.map((p) => ({ date: p.date, amount: p.amount })))
      .filter((p) => p.date <= base)
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = labor.at(-1);
    if (last) {
      const lm = Number(last.date.slice(5, 7));
      const y = Number(last.date.slice(0, 4));
      const nextInst = lm >= 8 && lm <= 10 ? { m: `${y}-11`, day: 14, n: 2 } : lm >= 11 || lm <= 1 ? { m: `${lm >= 11 ? y + 1 : y}-02`, day: 14, n: 3 } : { m: `${y}-09`, day: 6, n: 1 };
      const due = nextBusinessDay(dayInMonth(nextInst.m, nextInst.day));
      const sameAmount = nextInst.n !== 1;
      items.push(
        note({
          id: `laborInsurance-${nextInst.m}`,
          kind: "労働保険",
          category: "出金:労働保険",
          label: `労働保険料 第${nextInst.n}期`,
          targetPeriod: `労働保険 第${nextInst.n}期`,
          payDate: due,
          dueDate: due,
          amount: sameAmount ? last.amount : null,
          amountStatus: sameAmount ? "推計" : "金額未確定",
          dateStatus: "推計",
          source: `freeeの支払実績（直近 ${last.date} ${yen(last.amount)}）`,
          basis: sameAmount ? "第2期・第3期は直近の分割納付と同額と置く（口座振替日は過去の納付から）" : "第1期は年度更新（確定・概算）で決まるため金額未確定",
        })
      );
    }
  }
  unknowns.push(
    "社員賞与の「1か月分」は明細の実績（前回の比率）から確かめたもので、規程では確認していない",
    "毎月の給与の源泉所得税・住民税・社会保険料は過去明細の定例の出金（中央値）で置いている。年末調整による1月の源泉所得税の増減は見込んでいない",
    "固定資産税・印紙税などの少額の税は含めていない"
  );
  items.sort((a, b) => (a.payDate === b.payDate ? 0 : a.payDate < b.payDate ? -1 : 1));
  return { items, assumptions, checks, unknowns };
}
