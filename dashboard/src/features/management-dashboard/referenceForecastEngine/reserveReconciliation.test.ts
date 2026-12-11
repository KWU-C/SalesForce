import { describe, expect, it } from "vitest";
import type { ReferenceForecastRecord, ReferenceScheduledPayment } from "../referenceForecast";
import { CORPORATE_TAX_RATES, estimateIncomeTax, lossCarryforward } from "./corporateTax";
import { computePaymentSchedule } from "./paymentSchedule";
import { computeReserves, RESERVE_METHOD_VERSION } from "./reserve";
import { actualReserveEvents, backtestReserves, bonusFactors, reconcileReserves } from "./reserveReconciliation";
import type { RfBonusMonth, RfDeal, RfInputs, RfPayrollMonth, RfWalletTxn } from "./types";

// 値はすべて架空(実データではない)
let seq = 1;
const pay = (p: Partial<RfPayrollMonth>): RfPayrollMonth => ({
  count: 10,
  fixed: 10,
  transfer: 1_500_000,
  expense: 0,
  calculatedAt: "",
  workedZero: 0,
  payDate: "",
  ...p,
});
const bonusSt = (p: Partial<RfBonusMonth>): RfBonusMonth => ({
  count: 10,
  fixed: 10,
  gross: 2_000_000,
  deductions: 510_000,
  net: 1_490_000,
  payDate: "2026-12-10",
  incomeTax: 200_000,
  socialEmployee: 300_000,
  employmentInsurance: 10_000,
  ...p,
});
const deal = (p: Partial<RfDeal>): RfDeal => ({
  id: seq++,
  type: "expense",
  issueDate: "2026-12-07",
  dueDate: null,
  amount: 0,
  dueAmount: 0,
  partnerId: null,
  details: [],
  payments: [],
  ...p,
});
const out = (date: string, amount: number): RfWalletTxn => ({
  id: seq++,
  date,
  amount,
  description: "ﾌﾘｺﾐ",
  entrySide: "expense",
  walletableType: "bank_account",
  walletableId: 1,
  status: 2,
});

function inputs(base: string): RfInputs {
  return {
    computedAt: `${base}T12:00:00+09:00`,
    bankSyncedThrough: base,
    walletableUpdateRange: { min: null, max: null },
    baseBalances: { checking: 0, timeDeposit: 0, cash: 0 },
    partners: new Map(),
    walletables: [],
    walletTxns: [],
    transfers: [],
    incomeDeals: [],
    expenseDeals: [
      // 前回の労働保険(第2期)
      deal({ issueDate: "2026-11-16", amount: 300_000, details: [{ accountName: "[製]法定福利費", amount: 300_000, description: "労働保険第2期" }], payments: [{ date: "2026-11-16", amount: 300_000, walletableType: "bank_account", walletableId: 1 }] }),
    ],
    payroll: {
      "2026-11": pay({ bonusBase: 2_000_000, employeeBase: 1_800_000, boardRemuneration: 200_000, socialEmployee: 1_000_000, employerShare: 1_050_000, payDate: "2026-11-25" }),
      "2026-12": pay({ fixed: 0, bonusBase: 2_100_000, employeeBase: 1_900_000, boardRemuneration: 200_000, socialEmployee: 1_000_000, employerShare: 1_050_000, payDate: "2026-12-25" }),
    },
    bonus: { "2026-07": bonusSt({ payDate: "2026-07-10", boardGross: 0, boardPaidCount: 0, boardCount: 1 }), "2026-12": bonusSt({ boardGross: 190_000, boardPaidCount: 1, boardCount: 1 }) },
    bonusHistory: {},
    sfProcesses: [],
    sfCosts: [],
    reserve: {
      trialBsByMonth: {},
      provisionalTaxDeals: ["2026-01-29", "2026-04-28", "2026-07-31"].map((d) =>
        deal({ issueDate: d, amount: 5_000_000, details: [{ accountName: "仮払税金", amount: 5_000_000, description: "消費税中間納付" }], payments: [{ date: d, amount: 5_000_000, walletableType: "bank_account", walletableId: 1 }] })
      ),
      consumptionTaxPayableDeals: [
        deal({ issueDate: "2026-10-30", amount: 7_000_000, details: [{ accountName: "未払消費税等", amount: 7_000_000, description: "確定申告 消費税" }], payments: [{ date: "2026-10-30", amount: 7_000_000, walletableType: "bank_account", walletableId: 1 }] }),
      ],
      consumptionTaxPayableJournals: [],
      closingJournals: [],
    },
    corporateTax: {
      priorPreTaxIncome: -100_000,
      payableDeals: [deal({ issueDate: "2026-11-02", amount: 70_000, details: [{ accountName: "未払法人税等", amount: 70_000, description: "法人道府県民税（A県）：20,000（均等割額）\n法人市民税（B市）：50,000（均等割額）" }], payments: [{ date: "2026-11-02", amount: 70_000, walletableType: "bank_account", walletableId: 1 }] })],
    },
  };
}

void out;

// 2026-12-11 Phase 6: 納税・賞与の準備額の精度向上と答え合わせ
describe("法人税等の概算(corporateTax)", () => {
  it("課税所得0以下は0円", () => {
    expect(estimateIncomeTax(0, 12).total).toBe(0);
    expect(estimateIncomeTax(-5_000_000, 12).total).toBe(0);
  });
  it("年1,000万円(12か月)を法定の標準税率で概算する", () => {
    const t = estimateIncomeTax(10_000_000, 12);
    expect(t.corporate).toBe(8_000_000 * 0.15 + 2_000_000 * 0.232);
    expect(t.localCorporate).toBe(Math.floor(t.corporate * CORPORATE_TAX_RATES.localCorporate));
    expect(t.inhabitant).toBe(Math.floor(t.corporate * 0.07));
    expect(t.enterprise).toBe(4_000_000 * 0.035 + 4_000_000 * 0.053 + 2_000_000 * 0.07);
    expect(t.specialEnterprise).toBe(Math.floor(t.enterprise * 0.37));
    expect(t.total).toBe(t.corporate + t.localCorporate + t.inhabitant + t.enterprise + t.specialEnterprise);
  });
  it("年の区分(800万円・400万円)は経過月数で按分する", () => {
    const t = estimateIncomeTax(10_000_000, 6);
    expect(t.corporate).toBe(4_000_000 * 0.15 + 6_000_000 * 0.232);
  });
  it("繰越欠損金の目安は古い期から損失を積み上げ、利益で使った残り。取得できない期があればそれより前は不明", () => {
    expect(lossCarryforward({ "2022": -300_000, "2023": 100_000, "2024": -50_000 })).toEqual({ amount: 250_000, fromYears: ["2022", "2024"], unknownBefore: null });
    expect(lossCarryforward({ "2021": -900_000, "2022": null, "2023": -10_000 })).toEqual({ amount: 10_000, fromYears: ["2023"], unknownBefore: "2022" });
    expect(lossCarryforward({ "2023": -10_000, "2024": 50_000 }).amount).toBe(0);
    expect(lossCarryforward({ "2024": 0, "2025": -80_000 })).toEqual({ amount: 80_000, fromYears: ["2025"], unknownBefore: "2024" }); // 仕訳の無い期
  });
});

/** 準備額の入力: 基準日 2026-11-20(次回の賞与は12月、前年同季は 2025-12) */
function reserveInputs(): RfInputs {
  const inp = inputs("2026-11-20");
  inp.payroll["2025-12"] = pay({ count: 9, bonusBase: 1_800_000 });
  inp.payroll["2026-10"] = pay({ bonusBase: 2_000_000, socialEmployee: 1_000_000, employerShare: 1_100_000, employerShareByName: { "雇用保険料(会社負担分)": 50_000 } });
  inp.bonusHistory = {
    "2025-12": { payDate: "2025-12-10", gross: 1_800_000, deductions: 400_000, net: 1_400_000 },
    "2026-07": { payDate: "2026-07-10", gross: 2_000_000, deductions: 510_000, net: 1_490_000 },
  };
  delete inp.bonus["2026-12"];
  inp.reserve.trialBsByMonth = { "2026-09": [], "2026-10": [{ accountName: "未払法人税等", categoryName: "流動負債", closing: 70_000, items: [] }], "2026-11": [] };
  inp.reserve.preTaxIncomeByMonth = { "2026-09": 1_000_000, "2026-10": 6_000_000 };
  inp.reserve.wipValuedByMonth = { "2026-09": true, "2026-10": true };
  inp.reserve.priorPreTaxIncomes = { "2024": -2_000_000, "2025": -100_000 };
  return inp;
}

describe("準備額(computeReserves) Phase 6", () => {
  it("賞与の見込額＝前年同季の支給月数×現在の基本給＋会社負担の社会保険料(雇用保険を除く)。旧方法の額も残す", () => {
    const inp = reserveInputs();
    const r = computeReserves(inp, computePaymentSchedule(inp, { base: "2026-11-20", windowEnd: "2026-12-31", payrollOffset: 0, bankOut: [] }));
    const m = r.monthEndReserve.months.at(-1)!;
    const p = m.bonus.parts!;
    expect(p.status).toBe("推計");
    expect(p.months).toBe(1); // 1,800,000 ÷ 1,800,000
    expect(p.baseNow).toBe(2_000_000); // 直近(2026-11)の給与明細
    expect(p.gross).toBe(2_000_000);
    expect(p.employeeSocial).toBe(300_000); // 前回(7月)の賞与の本人負担率 15%
    expect(p.employerRate).toBe(1.05); // 2026-11 の会社負担 1,050,000 ÷ 本人 1,000,000
    expect(p.employerSocial).toBe(315_000);
    expect(m.bonus.estimate).toBe(2_315_000);
    expect(p.estimateV1).toBe(1_800_000);
    expect(r.monthEndReserve.assumptions.join("\n")).toContain(`計算方法の版：${RESERVE_METHOD_VERSION}`);
  });

  it("法人税等の準備額＝未払法人税等＋均等割(経過月数分)＋所得にかかる税の概算−中間納付。合計に入る", () => {
    const inp = reserveInputs();
    const r = computeReserves(inp);
    const oct = r.monthEndReserve.months.find((x) => x.month === "2026-10")!;
    const c = oct.corporateTax!;
    expect(c.payable).toBe(70_000);
    expect(c.perCapitaAnnual).toBe(70_000); // 前期の確定納付の摘要の「均等割」
    expect(c.perCapitaAccrued).toBe(Math.floor((70_000 * 2) / 12));
    expect(c.lossCarryforward).toBe(2_100_000);
    expect(c.preTaxIncomeMonth).toBe("2026-10");
    expect(c.incomeTax).toBe(estimateIncomeTax(6_000_000 - 2_100_000, 2).total);
    expect(c.amount).toBe(c.payable + c.perCapitaAccrued + c.incomeTax);
    expect(oct.reserveTotal).toBe(oct.consumptionTax.amount + oct.bonus.amount + c.amount);
  });

  it("所得は経理の月末調整(仕掛品の月末評価)が済んだ最新の月までを使う。済んだ月が無ければ金額未確定", () => {
    const inp = reserveInputs();
    inp.reserve.wipValuedByMonth = { "2026-09": true, "2026-10": false };
    const fc = computeReserves(inp).monthEndReserve.months.at(-1)!.corporateTax!;
    expect(fc.preTaxIncomeMonth).toBe("2026-09");
    inp.reserve.wipValuedByMonth = { "2026-09": false, "2026-10": false };
    const none = computeReserves(inp).monthEndReserve.months.at(-1)!.corporateTax!;
    expect(none.status).toBe("金額未確定");
    expect(none.incomeTax).toBe(0);
  });

  it("予測に置いた(freee未登録の)納税の支払のうち予測の月に払う分は準備額から差し引く(二重に控除しない)", () => {
    const inp = reserveInputs();
    const base = computeReserves(inp).monthEndReserve.months.at(-1)!;
    const placed = {
      items: [
        { id: "x1", kind: "法人税等", amount: 50_000, amountStatus: "推計", payDate: "2026-11-30", inForecastMonth: "2026-11" },
        { id: "x2", kind: "消費税", amount: 100_000, amountStatus: "推計", payDate: "2026-11-30", inForecastMonth: "2026-11" },
        // 登録済み(freeeの取引)は仮払税金の側で数えるため、ここでは引かない
        { id: "x3", kind: "消費税", amount: 999_000, amountStatus: "登録済み", payDate: "2026-11-30", inForecastMonth: "2026-11" },
      ],
    } as unknown as Parameters<typeof computeReserves>[1];
    const after = computeReserves(inp, placed).monthEndReserve.months.at(-1)!;
    expect(after.corporateTax!.interimPaid - base.corporateTax!.interimPaid).toBe(50_000);
    expect(after.consumptionTax.interimPaid - base.consumptionTax.interimPaid).toBe(100_000);
  });
});

describe("準備額の二重計上・控除漏れの確認(2026-12-11 最終確認)", () => {
  it("期末月(8月)に未払法人税等があれば決算の当期分とみなし、概算・均等割を重ねて足さない", () => {
    const inp = reserveInputs();
    inp.bankSyncedThrough = "2026-09-15";
    inp.reserve.trialBsByMonth = { "2026-08": [{ accountName: "未払法人税等", categoryName: "流動負債", closing: 500_000, items: [] }], "2026-09": [] };
    inp.reserve.preTaxIncomeByMonth = { "2026-08": 10_000_000 };
    inp.reserve.wipValuedByMonth = { "2026-08": true };
    const aug = computeReserves(inp).monthEndReserve.months.find((m) => m.month === "2026-08")!.corporateTax!;
    expect(aug.closingBooked).toBe(true);
    expect(aug.amount).toBe(500_000);
  });

  it("法人税等の中間納付は、月末までに支払った分だけ引く(登録だけで未払いの分は引かない)", () => {
    const inp = reserveInputs();
    const interim = deal({ issueDate: "2026-10-20", dueDate: "2026-12-28", amount: 400_000, dueAmount: 400_000, details: [{ accountName: "仮払税金", amount: 400_000, description: "法人税中間納付" }], payments: [] });
    inp.reserve.provisionalTaxDeals.push(interim);
    const oct = () => computeReserves(inp).monthEndReserve.months.find((m) => m.month === "2026-10")!.corporateTax!;
    expect(oct().interimPaid).toBe(0);
    interim.payments = [{ date: "2026-10-30", amount: 400_000, walletableType: "bank_account", walletableId: 1 }];
    interim.dueAmount = 0;
    expect(oct().interimPaid).toBe(400_000);
  });

  it("予測の月: 前期分の未払法人税等・未払消費税等のうち、予測に置く登録済みの未決済の支払は準備額から除く", () => {
    const inp = reserveInputs();
    inp.reserve.trialBsByMonth["2026-11"] = [{ accountName: "未払法人税等", categoryName: "流動負債", closing: 70_000, items: [] }];
    const before = computeReserves(inp).monthEndReserve.months.at(-1)!.corporateTax!;
    inp.corporateTax!.payableDeals.push(deal({ issueDate: "2026-08-31", dueDate: "2026-11-30", amount: 70_000, dueAmount: 70_000, details: [{ accountName: "未払法人税等", amount: 70_000, description: "前期 確定" }] }));
    const after = computeReserves(inp).monthEndReserve.months.at(-1)!.corporateTax!;
    expect(after.payableSettledInForecast).toBe(70_000);
    expect(before.amount - after.amount).toBe(70_000);

    inp.reserve.trialBsByMonth["2026-10"] = [{ accountName: "未払消費税等", categoryName: "流動負債", closing: 300_000, items: [] }];
    const ctBefore = computeReserves(inp).monthEndReserve.months.at(-1)!.consumptionTax;
    inp.reserve.consumptionTaxPayableDeals.push(deal({ issueDate: "2026-08-31", dueDate: "2026-11-30", amount: 300_000, dueAmount: 300_000, details: [{ accountName: "未払消費税等", amount: 300_000, description: "確定" }] }));
    const ctAfter = computeReserves(inp).monthEndReserve.months.at(-1)!.consumptionTax;
    expect(ctAfter.interimPaid - ctBefore.interimPaid).toBe(300_000);
  });

  it("賞与の支給後: 月末に未納付の源泉所得税・社会保険料を準備額に残し、予測の月の中に払う分は残さない", () => {
    const inp = inputs("2026-12-20");
    inp.bonusHistory = { "2025-12": { payDate: "2025-12-10", gross: 1_800_000, deductions: 400_000, net: 1_400_000 }, "2026-07": { payDate: "2026-07-10", gross: 2_000_000, deductions: 510_000, net: 1_490_000 } };
    const sched = computePaymentSchedule(inp, { base: "2026-12-20", windowEnd: "2027-01-31", payrollOffset: 0, bankOut: [] });
    const dec = computeReserves(inp, sched).monthEndReserve.months.at(-1)!;
    const after = dec.bonus.unpaidAfterPayment!;
    const expected = sched.items.filter((i) => /^bonus(Withholding|SocialInsurance)-2026-12$/.test(i.id) && i.amount !== null && i.payDate > "2026-12-31");
    expect(expected.length).toBeGreaterThan(0);
    expect(after.items.map((i) => i.id).sort()).toEqual(expected.map((i) => i.id).sort());
    expect(after.amount).toBe(expected.reduce((s, i) => s + (i.amount as number), 0));
    expect(dec.bonus.elapsedMonths).toBe(0); // 積立は支給で0円
    expect(dec.bonus.amount).toBe(after.amount);
    expect(dec.reserveTotal).toBe(dec.consumptionTax.amount + dec.bonus.amount + (dec.corporateTax?.amount ?? 0));
  });
});

describe("準備額: 賞与の源泉所得税と年末調整の還付の相殺", () => {
  // 架空: 12月賞与の源泉 200,000(1月納付)。12月給与の所得税 100,000、毎月の一定額 20,000
  const setup = (p: Partial<RfPayrollMonth>) => {
    const inp = inputs("2026-12-20");
    inp.bonusHistory = { "2025-12": { payDate: "2025-12-10", gross: 1_800_000, deductions: 400_000, net: 1_400_000 }, "2026-07": { payDate: "2026-07-10", gross: 2_000_000, deductions: 510_000, net: 1_490_000 } };
    inp.payroll["2026-12"] = pay({ payDate: "2026-12-25", incomeTax: 100_000, ...p });
    const sched = computePaymentSchedule(inp, { base: "2026-12-20", windowEnd: "2027-01-31", payrollOffset: 0, bankOut: [] });
    const wh = sched.items.find((i) => i.id === "bonusWithholding-2026-12")!;
    return { inp, sched, wh };
  };
  const whItem = (r: ReturnType<typeof computeReserves>) => r.monthEndReserve.months.at(-1)!.bonus.unpaidAfterPayment!.items.find((i) => i.id === "bonusWithholding-2026-12")!;

  it("確定の明細: 還付が給与分の源泉(所得税＋一定額)を上回る分だけ、賞与の源泉から差し引く", () => {
    const { inp, sched, wh } = setup({ yearEndAdjustment: -250_000 });
    expect(wh.amount).toBe(200_000);
    const r = computeReserves(inp, sched, { withholdingOther: 20_000 });
    const it = whItem(r);
    expect(it.refundOffset).toEqual({ refund: 250_000, salaryWithholding: 120_000, offset: 130_000, fixed: true });
    expect(it.grossAmount).toBe(200_000);
    expect(it.amount).toBe(70_000); // 1月の納付全体 200,000＋120,000−250,000＝70,000 と一致
    const m = r.monthEndReserve.months.at(-1)!;
    expect(m.bonus.amount).toBe(m.bonus.unpaidAfterPayment!.amount);
    expect(m.reserveTotal).toBe(m.consumptionTax.amount + m.bonus.amount + (m.corporateTax?.amount ?? 0));
  });

  it("還付が納付の合計を上回るときは賞与の源泉が上限(0円)。残りは翌月以降で、準備額をマイナスにしない", () => {
    const { inp, sched } = setup({ yearEndAdjustment: -500_000 });
    const it = whItem(computeReserves(inp, sched, { withholdingOther: 20_000 }));
    expect(it.refundOffset!.offset).toBe(200_000);
    expect(it.amount).toBe(0);
  });

  it("還付が給与分の源泉より小さいときは差し引かない", () => {
    const { inp, sched } = setup({ yearEndAdjustment: -50_000 });
    expect(whItem(computeReserves(inp, sched, { withholdingOther: 20_000 })).amount).toBe(200_000);
  });

  it("未確定の明細は差し引かない(慎重ケースと同じ)。還付の額は記録する", () => {
    const { inp, sched } = setup({ yearEndAdjustment: -250_000, fixed: 3 });
    const it = whItem(computeReserves(inp, sched, { withholdingOther: 20_000 }));
    expect(it.refundOffset).toMatchObject({ refund: 250_000, offset: 0, fixed: false });
    expect(it.amount).toBe(200_000);
  });

  it("毎月の一定額が無い(資金予測も還付を置かない)・還付が無いときは相殺の情報を付けない", () => {
    const a = setup({ yearEndAdjustment: -250_000 });
    expect(whItem(computeReserves(a.inp, a.sched)).refundOffset).toBeUndefined();
    const b = setup({ yearEndAdjustment: 0 });
    expect(whItem(computeReserves(b.inp, b.sched, { withholdingOther: 20_000 })).refundOffset).toBeUndefined();
  });
});

describe("答え合わせ(reserveReconciliation)", () => {
  it("賞与の差を人数・1人あたり基本給・支給月数(経営判断)・会社負担・残りに分け、合計は差と一致する", () => {
    const f = bonusFactors({ gross: 2_000_000, employerSocial: 300_000, months: 1, base: 2_000_000, count: 10 }, { gross: 2_750_000, employerSocial: 330_000, base: 2_200_000, count: 11 });
    const sum = f.reduce((s, x) => s + x.amount, 0);
    expect(sum).toBe(2_750_000 + 330_000 - 2_300_000);
    expect(f.find((x) => x.label.startsWith("人数"))!.amount).toBe(200_000);
    expect(f.find((x) => x.label.startsWith("1人あたり"))!.amount).toBe(0);
    expect(f.find((x) => x.label.startsWith("支給月数"))).toMatchObject({ amount: 550_000, cause: "経営判断・制度変更" });
    expect(f.find((x) => x.label.startsWith("会社負担"))!.amount).toBe(30_000);
  });

  /** 架空の過去の記録: 基準日・賞与の見込額だけを持つ */
  const rec = (id: string, baseDate: string, estimate: number, parts?: Record<string, unknown>): ReferenceForecastRecord =>
    ({
      id,
      baseDate,
      createdAt: `${baseDate}T10:00:00+09:00`,
      monthEndReserve: { months: [{ month: baseDate.slice(0, 7), bonus: { estimate, elapsedMonths: 4, spanMonths: 5, amount: 0, ...(parts ? { parts } : {}) } }], assumptions: parts ? [`計算方法の版：${RESERVE_METHOD_VERSION}`] : [] },
      paymentSchedule: {
        items: [{ id: "consumptionTaxInterim-2027-01", kind: "消費税", label: "消費税 中間納付（51期 第1回）", payDate: "2027-01-29", amount: 5_000_000, amountStatus: "推計" }],
      },
    }) as unknown as ReferenceForecastRecord;

  function paidInputs(): { inp: RfInputs; schedule: ReferenceScheduledPayment[] } {
    const inp = reserveInputs();
    inp.bankSyncedThrough = "2027-02-05";
    inp.bonus["2026-12"] = bonusSt({ gross: 2_200_000, socialEmployee: 330_000 });
    inp.payroll["2026-12"] = pay({ count: 10, bonusBase: 2_000_000 });
    inp.reserve.provisionalTaxDeals.push(
      deal({ issueDate: "2027-01-29", amount: 5_100_000, details: [{ accountName: "仮払税金", amount: 5_100_000, description: "消費税中間納付" }], payments: [{ date: "2027-01-29", amount: 5_100_000, walletableType: "bank_account", walletableId: 1 }] })
    );
    const schedule = [
      { id: "bonusNet-2026-12", kind: "賞与", amountStatus: "支払済み", payDate: "2026-12-07", amount: 1_490_000 },
      { id: "bonusSocialInsurance-2026-12", kind: "社会保険料", amountStatus: "登録済み", payDate: "2027-02-01", amount: 680_000 },
    ] as unknown as ReferenceScheduledPayment[];
    return { inp, schedule };
  }

  it("実績(freee): 賞与は振込済みの日、会社負担＝登録済みの賞与の社会保険料−本人負担。納税は支払の日", () => {
    const { inp, schedule } = paidInputs();
    const ev = actualReserveEvents(inp, schedule, "2027-02-05");
    const b = ev.find((e) => e.eventId === "bonus:2026-12")!;
    expect(b.date).toBe("2026-12-07");
    expect(b.bonus).toMatchObject({ gross: 2_200_000, employerSocial: 350_000, base: 2_000_000, count: 10 });
    expect(b.amount).toBe(2_550_000);
    expect(ev.find((e) => e.eventId === "ctax:interim:2027-01-29")!.amount).toBe(5_100_000);
  });

  it("支払より前の基準日の記録だけを照合し、経営判断の差は推計ロジックの差から除く。IDは支払・記録・照合の版で一意", () => {
    const { inp, schedule } = paidInputs();
    const parts = { status: "推計", gross: 2_000_000, employerSocial: 315_000, employeeSocial: 300_000, prevGross: 1_800_000, prevBase: 1_800_000, prevCount: 9, baseNow: 2_000_000, countNow: 10, months: 1, employerRate: 1.05, estimateV1: 1_800_000, basis: "" };
    const records = [rec("old", "2026-11-16", 1_800_000), rec("new", "2026-12-03", 2_315_000, parts), rec("after", "2026-12-08", 2_315_000, parts)];
    const r = reconcileReserves(inp, schedule, "2027-02-05", records, "2027-02-05T12:00:00+09:00");
    const bonus = r.entries.filter((e) => e.eventId === "bonus:2026-12");
    expect(bonus.map((e) => e.recordId).sort()).toEqual(["new", "old"]); // 12/8 の記録は支払(12/7)より後
    const nw = bonus.find((e) => e.recordId === "new")!;
    expect(nw.estimate).toBe(2_315_000);
    expect(nw.diff).toBe(2_550_000 - 2_315_000);
    expect(nw.factors.find((f) => f.cause === "経営判断・制度変更")!.amount).toBe(200_000); // 1.0→1.1か月分
    expect(nw.logicDiff).toBe(nw.diff! - 200_000);
    expect(nw.recordReserveMethod).toBe(RESERVE_METHOD_VERSION);
    const old = bonus.find((e) => e.recordId === "old")!;
    expect(old.recordReserveMethod).toBe("reserve-v1");
    expect(old.estimate).toBe(1_800_000); // 旧方法は会社負担を含まない
    expect(Math.abs(nw.logicErrorRate!)).toBeLessThan(Math.abs(old.logicErrorRate!));
    const tax = r.entries.filter((e) => e.eventId === "ctax:interim:2027-01-29");
    expect(tax.map((e) => [e.recordId, e.estimate, e.diff])).toEqual([
      ["old", 5_000_000, 100_000],
      ["new", 5_000_000, 100_000],
      ["after", 5_000_000, 100_000],
    ]);
    expect(new Set(r.entries.map((e) => e.id)).size).toBe(r.entries.length);
  });

  it("バックテスト: 賞与は旧方法と現行の方法を、経営判断を除いた誤差率でも比べる。前期の納付がそろわない中間納付は推計しない", () => {
    const { inp } = paidInputs();
    inp.payroll["2026-11"] = pay({ count: 10, bonusBase: 2_000_000 });
    const bt = backtestReserves(inp);
    const b = bt.find((x) => x.kind === "賞与" && x.target === "2026-12")!;
    expect(b.estimates.map((x) => x.amount)).toEqual([1_800_000, 2_000_000]);
    expect(b.estimates[1].logicErrorRate).toBe(0); // 月数の差(経営判断)だけ
    expect(b.estimates[0].logicErrorRate).toBeCloseTo(200_000 / 2_200_000, 3); // 人数の増加(9→10人)を見込めていない
    const ct = bt.filter((x) => x.kind === "消費税の中間納付");
    expect(ct.every((x) => x.estimates[0].amount === null)).toBe(true);
  });
});
