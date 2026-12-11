import type { ReferenceBonusEstimateParts, ReferenceCorporateTaxReserve, ReferenceMonthEndReserve, ReferenceMonthEndReserveMonth, ReferencePaymentReserve } from "../referenceForecast";
import { estimateIncomeTax, lossCarryforward } from "./corporateTax";
import { actualMonthsThrough, addMonths, fiscalYearOf, lastDayOfMonth, monthsBetween } from "./calendar";
import type { PaymentScheduleResult } from "./paymentSchedule";
import type { RfInputs, RfTrialBsRow } from "./types";

/**
 * 納税・賞与の準備額(資金サマリー)と支払見込額(財務・資金繰りタブ)。
 * scripts/reference-forecast/month_end_reserve.py・payment_reserve.py の移植(2026-11-18)。計算方法は変えない(ユーザー指定)。
 * 準備額は「推計」: 月末時点で手元に残しておく額の目安で、支払見込額(次に支払う額)・会計上の引当金残高とは別。
 *
 * 2026-12-11 Phase 6(ユーザー承認): 賞与の見込額に会社負担の社会保険料を含め、前年同季の支給月数×現在の基本給とする(支給月数の変更＝経営判断は予測しない)。
 * 法人税等の準備額を追加。予測に置いた納税の支払は、同じ月の準備額から差し引く(二重に控除しない)。版は RESERVE_METHOD_VERSION
 */
export const RESERVE_METHOD_VERSION = "reserve-2026-12-11b";

const yen = (v: number) => `${v.toLocaleString("ja-JP")}円`;

export interface BonusPlan {
  /** 次回の賞与支給月(YYYY-MM)。8〜12月の基準日は当年12月、1〜7月は当年7月 */
  nextMonth: string;
  /** 前年の同じ時期(見込額の元) */
  prevSameMonth: string;
  /** 前回の支給月 */
  lastMonth: string;
}

export function bonusPlan(baseMonth: string): BonusPlan {
  const y = Number(baseMonth.slice(0, 4));
  const m = Number(baseMonth.slice(5, 7));
  if (m >= 8) return { nextMonth: `${y}-12`, prevSameMonth: `${y - 1}-12`, lastMonth: `${y}-07` };
  return { nextMonth: `${y}-07`, prevSameMonth: `${y - 1}-07`, lastMonth: `${y - 1}-12` };
}

interface TaxHistory {
  interim: { date: string; amount: number }[];
  final: { date: string; amount: number; description: string }[];
}

export function consumptionTaxHistory(inp: RfInputs): TaxHistory {
  const r = inp.reserve;
  const interim = r.provisionalTaxDeals
    .flatMap((d) => d.details.filter((x) => x.accountName === "仮払税金" && x.description.includes("消費税")).map((x) => ({ date: d.issueDate, amount: x.amount })))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const final = [
    ...r.consumptionTaxPayableDeals.flatMap((d) =>
      d.details.filter((x) => x.accountName === "未払消費税等").map((x) => ({ date: d.issueDate, amount: x.amount, description: x.description }))
    ),
    ...r.consumptionTaxPayableJournals.flatMap((j) =>
      j.details
        .filter((x) => x.accountName === "未払消費税等" && x.entrySide === "debit" && j.details.some((y) => y !== x && y.accountName.includes("預金")))
        .map((x) => ({ date: j.issueDate, amount: x.amount, description: x.description }))
    ),
  ].sort((a, b) => (a.date < b.date ? -1 : 1));
  return { interim, final };
}

function bsValues(rows: RfTrialBsRow[] | undefined) {
  const v = (name: string) => rows?.find((b) => b.accountName === name)?.closing ?? 0;
  const stb = rows?.find((b) => b.accountName === "短期借入金");
  const stbItems = (stb?.items ?? []).filter((i) => i.closing).map((i) => ({ label: i.name, amount: i.closing }));
  const byBank = new Map<string, number>();
  for (const i of stbItems) {
    const bank = i.label.split("】").at(-1)?.split("/")[0] || "その他";
    byBank.set(bank, (byBank.get(bank) ?? 0) + i.amount);
  }
  return {
    payable: v("未払消費税等"),
    received: v("仮受消費税"),
    paid: v("仮払消費税"),
    bonusProvision: v("賞与引当金"),
    shortTermBorrowing: v("短期借入金"),
    byBank: [...byBank.entries()].map(([bank, amount]) => ({ bank, amount })),
    overdraftOnly: stbItems.length > 0 && stbItems.every((i) => i.label.includes("当座貸越") || i.label.includes("当貸")),
  };
}

export function computeReserves(
  inp: RfInputs,
  schedule?: PaymentScheduleResult,
  /** withholdingOther: 資金予測の源泉所得税(給与分)の毎月の一定額(cashEngine と同じ値。無ければ還付の相殺を準備額に反映しない) */
  opts: { withholdingOther?: number | null } = {}
): { monthEndReserve: ReferenceMonthEndReserve; paymentReserve: ReferencePaymentReserve; warnings: string[] } {
  const warnings: string[] = [];
  const M = inp.bankSyncedThrough.slice(0, 7);
  const actualMonths = actualMonthsThrough(addMonths(M, -1));
  const lastClosed = actualMonths[actualMonths.length - 1];
  const fy = fiscalYearOf(M);
  const fyTerm = fy - 1976;
  const since = `${fy - 1}-09-01`;
  const prevEnd = `${fy}-08-31`;
  const tax = consumptionTaxHistory(inp);
  const prevInterims = tax.interim.filter((x) => x.date >= since && x.date <= prevEnd);
  const prevFinal = tax.final.filter((x) => x.date >= `${fy}-09-01` && x.date <= `${fy}-12-31`);
  const sumInterim = prevInterims.reduce((s, x) => s + x.amount, 0);
  const sumFinal = prevFinal.reduce((s, x) => s + x.amount, 0);
  const closing = { interim: 0, final: 0 };
  for (const j of inp.reserve.closingJournals) {
    for (const x of j.details) {
      if (x.entrySide === "credit" && x.accountName === "仮払税金" && x.description.includes("消費税予定申告")) closing.interim += x.amount;
      if (x.entrySide === "credit" && x.accountName === "未払消費税等" && x.description.includes("消費税確定分")) closing.final += x.amount;
    }
  }
  const taxChecked = closing.interim === sumInterim && closing.final === sumFinal && prevInterims.length > 0 && prevFinal.length === 1;
  if (!taxChecked) warnings.push(`消費税の前期の納付額が決算振替と一致しません(中間 ${yen(sumInterim)}/${yen(closing.interim)}・確定 ${yen(sumFinal)}/${yen(closing.final)})。準備額・支払見込額の消費税は要確認`);
  const annualTax = sumInterim + sumFinal;
  const monthlyTax = Math.floor(annualTax / 12);
  const interimPaidThisTerm = tax.interim.filter((x) => x.date >= `${fy}-09-01`);

  const plan = bonusPlan(M);
  const prevBonus = inp.bonusHistory[plan.prevSameMonth] ?? { payDate: null, gross: 0, deductions: 0, net: 0 };
  const lastBonus = inp.bonusHistory[plan.lastMonth] ?? { payDate: null, gross: 0, deductions: 0, net: 0 };
  if (prevBonus.net === 0) warnings.push(`前年の賞与(${plan.prevSameMonth})の支給実績が見つかりません。賞与の準備額は0円`);
  const bonusEstimateV1 = prevBonus.net + prevBonus.deductions;
  const bonusParts = bonusEstimateParts(inp, plan, M, prevBonus, bonusEstimateV1);
  const bonusEstimate = bonusParts.gross + bonusParts.employerSocial;
  const accrualFrom = addMonths((lastBonus.payDate ?? `${plan.lastMonth}-01`).slice(0, 7), 1);
  const accrualTo = addMonths(plan.nextMonth, -1);
  const span = monthsBetween(accrualFrom, accrualTo);
  const bonusPart = (month: string) => {
    const elapsed = month >= plan.nextMonth || month < accrualFrom ? 0 : monthsBetween(accrualFrom, month);
    const accrued = span > 0 ? Math.floor((bonusEstimate * elapsed) / span) : 0;
    const unpaid = bonusUnpaidAfterPayment(inp, schedule, month, opts.withholdingOther ?? null);
    return {
      estimate: bonusEstimate,
      elapsedMonths: elapsed,
      spanMonths: span,
      amount: accrued + unpaid.amount,
      parts: bonusParts,
      ...(unpaid.items.length > 0 ? { unpaidAfterPayment: unpaid } : {}),
    };
  };

  const months: ReferenceMonthEndReserveMonth[] = actualMonths.map((month) => {
    const b = bsValues(inp.reserve.trialBsByMonth[month]);
    const end = lastDayOfMonth(month);
    const interimPaid = interimPaidThisTerm.filter((x) => x.date <= end).reduce((s, x) => s + x.amount, 0);
    const t = { payable: b.payable, received: b.received, paid: b.paid, interimPaid, assumedMonths: 0, assumedMonthly: 0, amount: 0 };
    t.amount = Math.max(0, t.payable + t.received - t.paid - t.interimPaid);
    const bonus = bonusPart(month);
    const corporateTax = corporateReserve(inp, month, month, 0, false);
    return { month, kind: "実績", shortTermBorrowing: b.shortTermBorrowing, shortTermBorrowingByBank: b.byBank, overdraftOnly: b.overdraftOnly, consumptionTax: t, bonus, corporateTax, reserveTotal: t.amount + bonus.amount + corporateTax.amount };
  });
  const cur = bsValues(inp.reserve.trialBsByMonth[M]);
  const lc = months[months.length - 1].consumptionTax;
  const nAhead = monthsBetween(lastClosed, M) - 1;
  const paidAhead = interimPaidThisTerm.filter((x) => x.date > lastDayOfMonth(lastClosed) && x.date <= lastDayOfMonth(M)).reduce((s, x) => s + x.amount, 0);
  if (lc.payable !== 0) warnings.push(`${Number(lastClosed.slice(5, 7))}月末に未払消費税等が残っています。予測月中の納付の有無を確認すること`);
  // 予測に置いた(freee未登録の)納税の支払のうち予測の月に払うものは、準備額から差し引く(残高と準備額の二重控除を防ぐ。2026-12-11 Phase 6)
  const placedInM = (kind: string) =>
    (schedule?.items ?? [])
      .filter((i) => i.kind === kind && i.inForecastMonth === M && i.amount !== null && i.amount > 0 && i.amountStatus !== "支払済み" && i.amountStatus !== "登録済み" && i.payDate.startsWith(M))
      .reduce((s2, i) => s2 + (i.amount as number), 0);
  // 直近の締まった月末の未払消費税等のうち、予測の月に払う(払った)分。予測の残高で控除されるため準備額から引く(2026-12-11 最終確認)
  const finalInM = Math.min(Math.max(0, lc.payable), settledOrPlacedIn(inp.reserve.consumptionTaxPayableDeals, "未払消費税等", lastDayOfMonth(lastClosed), lastDayOfMonth(M)));
  const ft = { payable: lc.payable, received: lc.received, paid: lc.paid, interimPaid: lc.interimPaid + paidAhead + placedInM("消費税") + finalInM, assumedMonths: nAhead, assumedMonthly: monthlyTax, amount: 0 };
  ft.amount = Math.max(0, lc.payable + lc.received - lc.paid - ft.interimPaid + monthlyTax * nAhead);
  const fbonus = bonusPart(M);
  const fcorp = corporateReserve(inp, M, lastClosed, placedInM("法人税等"), true);
  months.push({ month: M, kind: "予測", shortTermBorrowing: cur.shortTermBorrowing, shortTermBorrowingByBank: cur.byBank, overdraftOnly: cur.overdraftOnly, consumptionTax: ft, bonus: fbonus, corporateTax: fcorp, reserveTotal: ft.amount + fbonus.amount + fcorp.amount });

  const nextLabel = `${Number(plan.nextMonth.slice(5, 7))}月`;
  const monthEndReserve: ReferenceMonthEndReserve = {
    fetchedAt: inp.computedAt,
    months,
    assumptions: [
      "準備額は推計：月末時点で手元に残しておく額の目安。支払見込額（次に支払う額）・会計上の引当金残高とは別の計算",
      `消費税：月末までに発生し、まだ納付していない額（未払消費税等＋仮受消費税−仮払消費税−当期の中間納付済み額）を全額留保する。${Number(M.slice(5, 7))}月末（予測）は${Number(lastClosed.slice(5, 7))}月末の値に、${fyTerm - 1}期の年税額${yen(annualTax)}÷12＝${yen(monthlyTax)}を1か月分の発生額として加える（仮定）`,
      `賞与：次回（${nextLabel}）の支給見込額${yen(bonusEstimate)}（${bonusParts.basis}）を、前回支給（${lastBonus.payDate ?? "不明"}）の翌月から支給月の前月まで（${Number(accrualFrom.slice(5, 7))}〜${Number(accrualTo.slice(5, 7))}月の${span}か月）均等に積み立てる（仮定）。支給月数の変更（経営判断）は見込まない`,
      `法人税等：${months.at(-1)?.corporateTax?.basis ?? ""}`,
      "支給済み賞与の源泉所得税は、同じ月に納める給与分の源泉所得税を年末調整の還付が上回る分を差し引く（給与明細が確定したときだけ。未確定の間は差し引かない＝慎重ケースと同じ。標準ケースの資金予測は未確定でも差し引く）",
      "予測に置いた納税の支払（freee未登録の推計の支払）のうち、準備額の月に払うものは準備額から差し引く（残高と準備額で二重に控除しない）",
      `計算方法の版：${RESERVE_METHOD_VERSION}`,
      "賞与引当金（会計上の残高）は準備額に使わない。経理資料（PDF）の引当・準備の額は転記しない",
      ...warnings,
    ],
    deductionCheck: [
      "控除額はfreeeの短期借入金の月末残高（予測の月末は取得時点の残高。参考予測に当座貸越の借入・返済は含まない）",
      months.every((m) => m.overdraftOnly) ? "freeeの短期借入金の品目はすべて当座貸越" : "freeeの短期借入金に当座貸越以外の品目がある",
      "経理資料（資金繰り表）は、定期預金の欄の「担保」として同額・同じ銀行別内訳を差し引いている。当座貸越の利用残高・極度額・担保設定額のどれを指すかは確認できていないため、同じ意味とはしていない",
    ],
  };

  // ---------- 支払見込額 ----------
  const acct = bsValues(inp.reserve.trialBsByMonth[lastClosed]);
  const interimEst = Math.floor((annualTax * 3) / 12);
  const items: ReferencePaymentReserve["items"] = [];
  const registeredInterim = interimPaidThisTerm[0];
  if (registeredInterim) {
    items.push({ id: "consumptionTaxInterim", label: `消費税 中間納付（${fyTerm}期 第1回）`, targetMonth: registeredInterim.date.slice(0, 7), amount: registeredInterim.amount, kind: "予定", reflectedInForecastFrom: null, basis: `freeeに登録済みの仮払税金の支払（${registeredInterim.date}）` });
  } else {
    items.push({
      id: "consumptionTaxInterim",
      label: `消費税 中間納付（${fyTerm}期 第1回、9〜11月分）`,
      targetMonth: `${fy + 1}-01`,
      amount: interimEst,
      kind: "推計",
      reflectedInForecastFrom: null,
      basis: `${fyTerm - 1}期の消費税（国・地方の計）${yen(annualTax)}＝中間納付${prevInterims.length}回 ${prevInterims.map((x) => yen(x.amount)).join("＋")}＋確定納付 ${prevFinal.map((x) => yen(x.amount)).join("＋")}（${prevFinal.map((x) => x.date).join("・")}）。中間納付1回分＝年税額×3/12＝${yen(interimEst)}。freeeに当期の中間納付は未登録。過去の納付実績からの概算。通知額は未確認`,
    });
  }
  const thisBonus = inp.bonus[plan.nextMonth] ?? null;
  const bonusFixed = !!thisBonus && thisBonus.fixed === thisBonus.count;
  const net = bonusFixed ? (thisBonus as NonNullable<typeof thisBonus>).net : prevBonus.net;
  const ded = bonusFixed ? (thisBonus as NonNullable<typeof thisBonus>).deductions : prevBonus.deductions;
  const src = bonusFixed
    ? `freee人事労務の${plan.nextMonth}賞与明細（確定${thisBonus?.count}件）`
    : `${plan.nextMonth}の賞与明細は${thisBonus ? "未確定" : "未作成"}のため、前年${nextLabel}の支給実績（${prevBonus.payDate ?? "不明"}、総支給${yen(prevBonus.gross)}・預り${yen(prevBonus.deductions)}・振込${yen(prevBonus.net)}）を使う`;
  const inHorizon = plan.nextMonth === M || plan.nextMonth === addMonths(M, 1);
  const season = plan.nextMonth.endsWith("-12") ? "冬季" : "夏季";
  items.push({ id: "bonusNet", label: `${season}賞与 振込（手取り）`, targetMonth: plan.nextMonth, amount: net, kind: bonusFixed ? "予定" : "推計", reflectedInForecastFrom: inHorizon ? plan.nextMonth : null, basis: src + (inHorizon ? "。資金予測にも同額を出金として計上" : "") });
  items.push({ id: "bonusDeductions", label: `${season}賞与の預り分（源泉所得税・社会保険料の本人負担）の納付`, targetMonth: addMonths(plan.nextMonth, 1), amount: ded, kind: "推計", reflectedInForecastFrom: null, basis: src + "。預り分は翌月に納付。会社負担の社会保険料は金額を算定できないため含めない" });

  // 支払予定(2026-12-10)がある場合は、支払見込額をそこから作る: 予測の翌月末の次の月末までに払う、金額のある未払いのもの。
  // 予測に含まれるもの(reflectedInForecastFrom)は将来支払控除後で差し引かない(二重に引かない)
  const horizonEnd = lastDayOfMonth(addMonths(M, 2));
  const scheduled = schedule
    ? schedule.items.filter((i) => !i.placedByRecurring && i.amount !== null && i.amount > 0 && i.amountStatus !== "支払済み" && i.payDate > inp.bankSyncedThrough && i.payDate <= horizonEnd)
    : null;
  const finalItems: ReferencePaymentReserve["items"] = scheduled
    ? scheduled.map((i) => ({
        id: i.id,
        label: i.label,
        targetMonth: i.payDate.slice(0, 7),
        amount: i.amount as number,
        kind: i.amountStatus === "推計" ? "推計" : "予定",
        reflectedInForecastFrom: i.inForecastMonth,
        basis: `${i.targetPeriod}。${i.source}。${i.basis}`,
      }))
    : items;
  const later = schedule ? schedule.items.filter((i) => !i.placedByRecurring && i.amountStatus !== "支払済み" && (i.amount === null || i.payDate > horizonEnd)) : [];
  const notIncluded = schedule
    ? [
        ...later.map((i) => `${i.label}（${i.payDate}、${i.amount === null ? "金額未確定" : `${yen(i.amount)}・${i.amountStatus}`}）`),
        "資金予測の期間より後の通常の入出金（給与・毎月の社会保険料・借入返済・外注費・売掛金の入金など）",
        "当月末の参考残高は、翌月の通常の入出金（上表以外）を含まない",
      ]
    : null;

  const paymentReserve: ReferencePaymentReserve = {
    fetchedAt: inp.computedAt,
    accounting: { asOf: lastDayOfMonth(lastClosed), bonusProvision: acct.bonusProvision, consumptionTaxPayable: acct.payable, consumptionTaxReceived: acct.received, consumptionTaxPaid: acct.paid },
    items: finalItems,
    history: {
      consumptionTax: [...tax.interim.map((x) => ({ date: x.date, amount: x.amount, kind: "中間納付" })), ...tax.final.map((x) => ({ date: x.date, amount: x.amount, kind: "確定納付" }))],
      bonus: [
        { label: `前年${nextLabel}`, payDate: prevBonus.payDate, gross: prevBonus.gross, deductions: prevBonus.deductions, net: prevBonus.net },
        { label: `前回（${plan.lastMonth}）`, payDate: lastBonus.payDate, gross: lastBonus.gross, deductions: lastBonus.deductions, net: lastBonus.net },
      ],
    },
    verification: {
      consumptionTax: [
        `年度：${fyTerm - 1}期（${since}〜${prevEnd}）の中間納付と、その確定納付（${prevFinal.map((x) => x.date).join("・") || "見つからない"}）`,
        "税目：仮払税金のうち摘要に「消費税」を含む支払だけを集計（同じ科目の中国税・海外分所得税は除外）",
        "範囲：国税と地方消費税の計（未払消費税等・仮払税金の計上単位）",
        taxChecked
          ? `照合：${prevEnd}の決算振替の「消費税予定申告」${yen(sumInterim)}・「消費税確定分」${yen(sumFinal)}と一致`
          : `照合：${prevEnd}の決算振替と一致しない（中間 ${yen(sumInterim)}/${yen(closing.interim)}・確定 ${yen(sumFinal)}/${yen(closing.final)}）。要確認`,
      ],
    },
    notIncluded: notIncluded ?? [
      `${season}賞与の会社負担の社会保険料（金額を算定していない）`,
      `消費税の第2回・第3回の中間納付と${fyTerm}期の確定納付`,
      "法人税・住民税等の納付",
      "資金予測の期間より後の通常の入出金（給与・社会保険料・借入返済・外注費・売掛金の入金など）",
      "当月末の参考残高は、翌月の通常の入出金（賞与以外）を含まない",
    ],
    limits: [
      "会計上の残高（賞与引当金・未払消費税等・仮受／仮払消費税）は帳簿の残高で、支払見込額・準備額ではない",
      "管理上の準備額（経理報告PDFの引当・準備の額）は転記していない",
      "消費税の中間納付額は過去の納付実績からの概算。通知額は未確認",
    ],
  };
  return { monthEndReserve, paymentReserve, warnings };
}

/** 賞与の見込額の内訳(2026-12-11 Phase 6)。確定した賞与明細があればその値、無ければ前年同季の支給月数×現在の基本給 */
function bonusEstimateParts(
  inp: RfInputs,
  plan: BonusPlan,
  M: string,
  prevBonus: { gross: number; net: number; deductions: number },
  estimateV1: number
): ReferenceBonusEstimateParts {
  const recentPay = [M, addMonths(M, -1), addMonths(M, -2), addMonths(M, -3)].map((m) => inp.payroll[m]).find((p) => !!p && (p.bonusBase ?? 0) > 0) ?? null;
  const prevPay = inp.payroll[plan.prevSameMonth] ?? null;
  const prevBase = prevPay?.bonusBase && prevPay.bonusBase > 0 ? prevPay.bonusBase : null;
  const baseNow = recentPay?.bonusBase ?? null;
  const prevStmt = inp.bonus[plan.prevSameMonth] ?? null;
  const thisStmt = inp.bonus[plan.nextMonth] ?? null;
  const fixed = !!thisStmt && thisStmt.count > 0 && thisStmt.fixed === thisStmt.count && thisStmt.gross > 0;
  const prevGross = prevBonus.gross > 0 ? prevBonus.gross : estimateV1;
  const months = prevBase && prevGross > 0 ? prevGross / prevBase : null;
  // 会社負担の率: 直近の給与明細の会社負担(雇用保険を除く)÷本人負担
  const empPay = [M, addMonths(M, -1), addMonths(M, -2)].map((m) => inp.payroll[m]).find((p) => !!p && (p.socialEmployee ?? 0) > 0 && p.employerShare !== undefined) ?? null;
  const employerRate =
    empPay && empPay.socialEmployee && empPay.employerShare !== undefined
      ? (empPay.employerShare - (empPay.employerShareByName?.["雇用保険料(会社負担分)"] ?? 0)) / empPay.socialEmployee
      : null;
  // 本人負担の社会保険料の率(賞与の総支給に対する): 前年同季、無ければ直近の確定した賞与明細
  const refStmt = [prevStmt, inp.bonus[plan.lastMonth] ?? null].find((b) => !!b && b.gross > 0 && b.socialEmployee !== undefined) ?? null;
  const gross = fixed ? (thisStmt as NonNullable<typeof thisStmt>).gross : months !== null && baseNow ? Math.round(months * baseNow) : prevGross;
  const employeeSocial = fixed && thisStmt?.socialEmployee !== undefined ? thisStmt.socialEmployee : refStmt ? Math.round(((refStmt.socialEmployee as number) / refStmt.gross) * gross) : 0;
  const employerSocial = employerRate !== null ? Math.round(employeeSocial * employerRate) : 0;
  const basis = fixed
    ? `${plan.nextMonth}の賞与明細（確定）の総支給${yen(gross)}＋会社負担の社会保険料${yen(employerSocial)}（本人負担${yen(employeeSocial)}×会社負担の率${employerRate?.toFixed(3) ?? "不明"}）`
    : months !== null && baseNow
      ? `前年同季（${plan.prevSameMonth}）の総支給${yen(prevGross)}÷その月の基本給${yen(prevBase as number)}＝${months.toFixed(2)}か月分 × 現在の基本給${yen(baseNow)}＝${yen(gross)}、＋会社負担の社会保険料${yen(employerSocial)}（本人負担の見込み${yen(employeeSocial)}×会社負担の率${employerRate?.toFixed(3) ?? "不明"}）`
      : `前年同季（${plan.prevSameMonth}）の総支給${yen(prevGross)}（基本給が取れないため月数で調整しない）＋会社負担の社会保険料${yen(employerSocial)}`;
  return {
    status: fixed ? "確定" : "推計",
    gross,
    employerSocial,
    employeeSocial,
    prevGross,
    prevBase,
    prevCount: prevStmt?.count ?? prevPay?.count ?? null,
    baseNow,
    countNow: recentPay?.count ?? null,
    months: months === null ? null : Math.round(months * 10000) / 10000,
    employerRate: employerRate === null ? null : Math.round(employerRate * 10000) / 10000,
    estimateV1,
    basis,
  };
}

/** 法人税等の均等割の年額: 前期の確定納付(未払法人税等の支払)の摘要の「均等割」の金額。読めなければ、すべて均等割のときの納付額 */
function perCapitaAnnual(inp: RfInputs, fy: number): number {
  const deals = (inp.corporateTax?.payableDeals ?? []).filter((d) => d.payments.some((p) => p.date >= `${fy}-09-01` && p.date <= `${fy}-12-31`) || (d.issueDate >= `${fy}-09-01` && d.issueDate <= `${fy}-12-31`));
  const lines = deals.flatMap((d) => d.details.flatMap((x) => x.description.split(/\n|／|\//))).map((t) => t.trim());
  const num = (t: string) => Number((t.match(/[:：]\s*([\d,]+)/)?.[1] ?? "0").replace(/,/g, ""));
  const pc = lines.filter((t) => t.includes("均等割")).reduce((s, t) => s + num(t), 0);
  if (pc > 0) return pc;
  const amounts = lines.filter((t) => /[:：]\s*[\d,]+/.test(t));
  if (amounts.length > 0 && amounts.every((t) => t.includes("均等割"))) return deals.reduce((s, d) => s + d.amount, 0);
  return 0;
}

/**
 * 法人税等の準備額(2026-12-11 Phase 6): 前期分の未払(未払法人税等の月末残高)＋当期の均等割(経過月数分)＋所得にかかる税の概算−当期の中間納付。
 * 所得にかかる税は、期首〜締まった月末の税引前損益から繰越欠損金の目安を引き、法定の標準税率で概算する(corporateTax.ts)
 */
function corporateReserve(inp: RfInputs, month: string, incomeMonth: string, placedInForecast: number, forecast: boolean): ReferenceCorporateTaxReserve {
  const fy = fiscalYearOf(month);
  const fyStart = `${fy}-09`;
  const elapsed = Math.max(0, monthsBetween(fyStart, month));
  const rows = inp.reserve.trialBsByMonth[month];
  const payable = rows?.find((b) => b.accountName === "未払法人税等")?.closing ?? 0;
  const pcAnnual = perCapitaAnnual(inp, fy);
  const pcAccrued = Math.floor((pcAnnual * elapsed) / 12);
  const byMonth = inp.reserve.preTaxIncomeByMonth ?? {};
  // 所得の目安は、経理の月末調整(仕掛品の月末評価)が済んだ最新の月までの累計を使う。未調整の月は原価が先に計上され損益が大きく振れるため
  const wip = inp.reserve.wipValuedByMonth;
  const candidates = Object.keys(byMonth)
    .filter((m) => fiscalYearOf(m) === fy && m <= incomeMonth && byMonth[m] !== null && (!wip || wip[m] === true))
    .sort();
  const incM = candidates.at(-1) ?? null;
  const preTax = incM ? (byMonth[incM] ?? null) : null;
  const cf = lossCarryforward(inp.reserve.priorPreTaxIncomes ?? {});
  const incomeMonths = incM ? monthsBetween(fyStart, incM) : 0;
  const est = preTax !== null ? estimateIncomeTax(preTax - cf.amount, incomeMonths) : null;
  // 当期の中間納付: 月末までに支払った分(予測の月は、予測に置く登録済みの未決済の分も)。登録だけで未払いの分は引かない(控除漏れを防ぐ)
  const end = lastDayOfMonth(month);
  const fyStartDate = `${fy}-09-01`;
  let interimRegistered = 0;
  for (const d of inp.reserve.provisionalTaxDeals) {
    if (d.issueDate < fyStartDate || d.issueDate > end) continue;
    const tax = d.details.filter((x) => x.accountName === "仮払税金" && /法人|住民税|事業税/.test(x.description)).reduce((s, x) => s + x.amount, 0);
    if (tax <= 0) continue;
    const paid = d.payments.filter((p) => p.date <= end).reduce((s, p) => s + p.amount, 0);
    const placed = forecast && d.dueAmount > 0 && !!d.dueDate && d.dueDate <= end ? d.dueAmount : 0;
    interimRegistered += Math.min(tax, paid + placed);
  }
  // 前期分の未払法人税等のうち、予測に置く登録済みの未決済の分(期日が予測の月の中)は予測の残高で控除されるため引く。
  // 予測の月の残高(取得時点の試算表)は、もう払った分を反映済みなので、支払済みの分は引かない
  const payableSettled = forecast ? Math.min(Math.max(0, payable), settledOrPlacedIn(inp.corporateTax?.payableDeals ?? [], "未払法人税等", end, end)) : 0;
  const interimPaid = interimRegistered + placedInForecast;
  const incomeTax = est?.total ?? 0;
  // 期末月(8月)に未払法人税等があれば、決算で当期分の税額を計上済み(中間納付も差し引き済み)。概算・均等割を重ねて足さない
  const closingBooked = month.endsWith("-08") && payable > 0;
  const amount = closingBooked ? Math.max(0, payable - payableSettled) : Math.max(0, payable - payableSettled + pcAccrued + incomeTax - interimPaid);
  const status: ReferenceCorporateTaxReserve["status"] = preTax === null && elapsed > 0 ? "金額未確定" : "推計";
  const cfText = cf.amount > 0 ? `繰越欠損金の目安${yen(cf.amount)}（${cf.fromYears.join("・")}年に始まる期の税引前損失の累計。会計の値で税務の所得とは一致しない${cf.unknownBefore ? `。${cf.unknownBefore}年以前の期はfreeeに無く不明` : ""}）` : `繰越欠損金の目安なし${cf.unknownBefore ? `（${cf.unknownBefore}年以前の期はfreeeに無く不明）` : ""}`;
  const basis = closingBooked
    ? `期末（${month}）の未払法人税等${yen(payable)}は決算で計上した当期の税額（中間納付を差し引き済み）のため、その額を準備額とする（概算・均等割は重ねて足さない）`
    : (payableSettled > 0 ? `前期分の未払法人税等のうち予測の月に払う${yen(payableSettled)}は予測の残高で控除されるため除く。` : "") +
      (preTax === null
      ? `当期に経理の月末調整（仕掛品の月末評価）が済んだ月が無い、または税引前損益を取得できないため、所得にかかる税は含めていない（金額未確定）。均等割${yen(pcAnnual)}×${elapsed}/12か月＋未払法人税等${yen(payable)}`
      : `未払法人税等${yen(payable)}＋均等割${yen(pcAnnual)}×${elapsed}/12か月＋所得にかかる税の概算${yen(incomeTax)}（経理の月末調整が済んだ${incM}末までの税引前損益${yen(preTax)}−${cfText}＝課税所得の目安${yen(est?.taxable ?? 0)}に法定の標準税率（中小法人。法人税15%/23.2%・地方法人税・住民税法人税割7%・事業税・特別法人事業税）。別表の調整・税額控除・超過課税は含まない）−当期の中間納付${yen(interimPaid)}`);
  return { payable, ...(payableSettled > 0 ? { payableSettledInForecast: payableSettled } : {}), ...(closingBooked ? { closingBooked: true } : {}), perCapitaAnnual: pcAnnual, perCapitaAccrued: pcAccrued, preTaxIncome: preTax, preTaxIncomeMonth: incM, lossCarryforward: cf.amount, incomeTax, interimPaid, elapsedMonths: elapsed, amount, status, basis };
}

/**
 * 未払の税(未払消費税等・未払法人税等)の取引のうち、after より後〜end に支払った分と、予測に置く登録済みの未決済の分(期日が end 以前)。
 * 予測の残高で控除される額(準備額から引く)。2026-12-11 最終確認
 */
function settledOrPlacedIn(deals: RfInputs["expenseDeals"], account: string, after: string, end: string): number {
  let s = 0;
  for (const d of deals) {
    const tax = d.details.filter((x) => x.accountName === account).reduce((a, x) => a + x.amount, 0);
    if (tax <= 0) continue;
    const paid = d.payments.filter((p) => p.date > after && p.date <= end).reduce((a, p) => a + p.amount, 0);
    const placed = d.dueAmount > 0 && !!d.dueDate && d.dueDate <= end ? d.dueAmount : 0;
    s += Math.min(tax, paid + placed);
  }
  return s;
}

type UnpaidItem = {
  id: string;
  label: string;
  payDate: string;
  amount: number;
  status: string;
  grossAmount?: number;
  refundOffset?: WithholdingRefundOffset;
};

export type WithholdingRefundOffset = {
  /** 年末調整の還付(正の値) */
  refund: number;
  /** 同じ月に納める給与分の源泉所得税(明細の所得税＋毎月の一定額) */
  salaryWithholding: number;
  /** 賞与の源泉所得税から差し引く額(確定の明細のときだけ。未確定は0) */
  offset: number;
  fixed: boolean;
};

/**
 * 年末調整の還付と、支給済み賞与の源泉所得税の相殺(2026-12-11)。資金予測(cashEngine)と同じ式:
 * 給与分の納付額＝所得税＋年末調整の過不足＋一定額。負なら(還付が上回る)その分を同じ月に納める賞与の源泉所得税から差し引く
 * (賞与の源泉を上限。残りは翌月以降の納付から差し引き、準備額にも予測にも入れない)。
 * 準備額は1つの値なので、給与明細が確定したときだけ反映する(未確定は慎重ケースと同じく相殺しない。標準ケースの予測は未確定でも相殺)。
 * 還付は給与の支給(月末まで)で支払済みであること、賞与の源泉を給与分と同じ月に納めることが条件
 */
function withholdingRefundOffset(
  inp: RfInputs,
  bonusMonth: string,
  payDate: string,
  bonusWithholding: number,
  end: string,
  withholdingOther: number | null
): WithholdingRefundOffset | null {
  const p = inp.payroll[bonusMonth];
  const adj = p?.yearEndAdjustment ?? 0;
  if (!p || adj >= 0 || p.incomeTax === undefined || withholdingOther === null) return null;
  if (!p.payDate || p.payDate > end || payDate.slice(0, 7) !== addMonths(bonusMonth, 1)) return null;
  const fixed = p.count > 0 && p.fixed === p.count;
  const salaryWithholding = p.incomeTax + withholdingOther;
  const offset = fixed ? Math.min(bonusWithholding, Math.max(0, -(salaryWithholding + adj))) : 0;
  return { refund: -adj, salaryWithholding, offset, fixed };
}

/**
 * 賞与の支給後、月末に未納付の源泉所得税・社会保険料(本人負担＋会社負担)。2026-12-11 最終確認。
 * 支給後は積立(見込額)が0円になるが、預り分・会社負担はまだ払っていないため、支払日が月末より後のものを準備額に残す
 * (月末の残高にはまだ控除されていない)。予測の月の中に払うものは予測の残高で控除されるため含めない
 */
function bonusUnpaidAfterPayment(
  inp: RfInputs,
  schedule: PaymentScheduleResult | undefined,
  month: string,
  withholdingOther: number | null
): { amount: number; items: UnpaidItem[] } {
  const end = lastDayOfMonth(month);
  const items: UnpaidItem[] = [];
  for (const i of schedule?.items ?? []) {
    const m = i.id.match(/^bonus(Withholding|SocialInsurance)-(\d{4}-\d{2})$/);
    if (!m || i.amount === null || i.amount <= 0) continue;
    const bm = m[2];
    if (bm > month) continue;
    const netPaid = (schedule?.items ?? []).find((x) => x.id === `bonusNet-${bm}`)?.payDate ?? inp.bonusHistory[bm]?.payDate ?? null;
    if (!netPaid || netPaid > end) continue;
    if (i.payDate <= end) continue;
    const refundOffset = m[1] === "Withholding" ? withholdingRefundOffset(inp, bm, i.payDate, i.amount, end, withholdingOther) : null;
    items.push({
      id: i.id,
      label: i.label,
      payDate: i.payDate,
      amount: i.amount - (refundOffset?.offset ?? 0),
      status: i.amountStatus,
      ...(refundOffset ? { grossAmount: i.amount, refundOffset } : {}),
    });
  }
  return { amount: items.reduce((s, x) => s + x.amount, 0), items };
}
