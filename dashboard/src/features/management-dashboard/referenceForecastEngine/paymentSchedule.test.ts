import { describe, expect, it } from "vitest";
import { computePaymentSchedule, type ScheduleItem } from "./paymentSchedule";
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
      "2026-11": pay({ bonusBase: 2_000_000, socialEmployee: 1_000_000, employerShare: 1_050_000, payDate: "2026-11-25" }),
      "2026-12": pay({ fixed: 0, bonusBase: 2_100_000, socialEmployee: 1_000_000, employerShare: 1_050_000, payDate: "2026-12-25" }),
    },
    bonus: { "2026-07": bonusSt({ payDate: "2026-07-10" }), "2026-12": bonusSt({}) },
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
      payableDeals: [deal({ issueDate: "2026-11-02", amount: 70_000, payments: [{ date: "2026-11-02", amount: 70_000, walletableType: "bank_account", walletableId: 1 }] })],
    },
  };
}

const byId = (items: ScheduleItem[], id: string) => {
  const it = items.find((i) => i.id === id);
  if (!it) throw new Error(`${id} がない: ${items.map((i) => i.id).join(",")}`);
  return it;
};

describe("人件費・納税の支払予定(12月の基準日。12月賞与は支給済み、7月賞与は予測期間外)", () => {
  const inp = inputs("2026-12-08");
  // 12/7 に賞与の手取りを振込済み。12/7発生の賞与の社会保険料(本人＋会社)が期日なしで登録済み
  inp.walletTxns = [out("2026-12-07", 1_490_000)];
  inp.expenseDeals.push(
    deal({ amount: 615_000, dueAmount: 615_000, details: [{ accountName: "[製]法定福利費", amount: 315_000, description: "健康保険料（事業主負担分）" }, { accountName: "預り金", amount: 300_000, description: "健康保険料（預り分）" }] })
  );
  const ctx = { base: "2026-12-08", windowEnd: "2027-01-31", payrollOffset: 3, bankOut: inp.walletTxns };
  const s = computePaymentSchedule(inp, ctx);

  it("12月賞与：振込は支払済み、源泉所得税は1月(10日が休日のため1/8)に明細の額、社会保険料は登録済みの額で2/1(期間外)", () => {
    expect(byId(s.items, "bonusNet-2026-12")).toMatchObject({ amountStatus: "支払済み", payDate: "2026-12-07", amount: 1_490_000, inForecastMonth: null });
    expect(byId(s.items, "bonusWithholding-2026-12")).toMatchObject({ amount: 200_000, amountStatus: "確定", payDate: "2027-01-08", dueDate: "2027-01-12", inForecastMonth: "2027-01" });
    const si = byId(s.items, "bonusSocialInsurance-2026-12");
    expect(si).toMatchObject({ amount: 615_000, amountStatus: "登録済み", payDate: "2027-02-01", inForecastMonth: null, cautiousPayDate: "2027-01-29" });
    expect(si.forecastNote).toContain("予測期間外");
    // 総支給と控除を二重に数えない: 振込(手取り)＋源泉＋本人の社会保険料＋雇用保険料＝総支給
    expect(1_490_000 + 200_000 + 300_000 + 10_000).toBe(2_000_000);
    expect(s.checks.some((t) => t.includes("登録済みの取引1件 615,000円") && t.includes("明細からの推計 615,000円"))).toBe(true);
  });

  it("7月賞与：明細が無いため最新の給与(基本給＋役員報酬)×1か月で推計し、控除率・会社負担は直近の確定明細・給与から。予測期間外", () => {
    const net = byId(s.items, "bonusNet-2027-07");
    // 2,100,000 −源泉10% −社保15% −雇用0.5%
    expect(net).toMatchObject({ amount: 1_564_500, amountStatus: "推計", payDate: "2027-07-06", inForecastMonth: null, cautiousAmount: 1_720_950 });
    expect(net.source).toContain("基本給＋役員報酬");
    expect(byId(s.items, "bonusWithholding-2027-07")).toMatchObject({ amount: 210_000, payDate: "2027-08-10" });
    // 本人 315,000 ＋ 会社負担 315,000×1.05
    expect(byId(s.items, "bonusSocialInsurance-2027-07")).toMatchObject({ amount: 645_750, payDate: "2027-08-31", amountStatus: "推計" });
  });

  it("消費税：中間は前期の年税額から国税・地方を100円未満切捨てで算定し、1月分(前年と同じ1/29)は予測に入る。確定は金額未確定", () => {
    const jan = byId(s.items, "consumptionTaxInterim-2027-01");
    expect(jan).toMatchObject({ amount: 5_500_000, amountStatus: "推計", payDate: "2027-01-29", dueDate: "2027-02-01", inForecastMonth: "2027-01" });
    expect(byId(s.items, "consumptionTaxInterim-2027-04")).toMatchObject({ amount: 5_500_000, inForecastMonth: null });
    expect(byId(s.items, "consumptionTaxInterim-2027-07")).toMatchObject({ payDate: "2027-08-02" }) // 前年は期限当日(7/31)に納付→今年の期限(7/31土→8/2);
    expect(byId(s.items, "consumptionTaxFinal-50")).toMatchObject({ amount: null, amountStatus: "金額未確定", payDate: "2027-10-29" });
  });

  it("経理報告の額があればその額を使い、通知書と未照合なら推計のまま出所を書く", () => {
    const s2 = computePaymentSchedule({ ...inp, knownPayments: [{ id: "consumptionTaxInterim-2027-01", amount: 5_499_700, source: "経理報告（テスト）", noticeChecked: false }] }, ctx);
    const jan = byId(s2.items, "consumptionTaxInterim-2027-01");
    expect(jan).toMatchObject({ amount: 5_499_700, amountStatus: "推計" });
    expect(jan.source).toContain("税務署の通知書とは未照合");
    expect(jan.basis).toContain("差 -300円");
  });

  it("法人税等：前期が税引前損失なら中間は納付なしの見込み、確定は均等割などを前期実績で推計し、所得にかかる分は金額未確定(0円にしない)", () => {
    expect(byId(s.items, "corporateTaxInterim-50")).toMatchObject({ amount: 0, forecastNote: "納付なしの見込み" });
    expect(byId(s.items, "corporateTaxPerCapita-50")).toMatchObject({ amount: 70_000, amountStatus: "推計", payDate: "2027-11-01" });
    expect(byId(s.items, "corporateTaxIncome-50")).toMatchObject({ amount: null, amountStatus: "金額未確定" });
    const s3 = computePaymentSchedule({ ...inp, corporateTax: { priorPreTaxIncome: 5_000_000, payableDeals: [] } }, ctx);
    expect(byId(s3.items, "corporateTaxInterim-50")).toMatchObject({ amount: null, amountStatus: "金額未確定" });
  });

  it("労働保険：第2期の次は第3期(2/14が休日なら翌営業日)を同額で推計", () => {
    expect(byId(s.items, "laborInsurance-2027-02")).toMatchObject({ amount: 300_000, payDate: "2027-02-15", inForecastMonth: null });
  });
});

describe("7月賞与が予測期間内(6月の基準日)", () => {
  const inp = inputs("2027-06-10");
  inp.payroll = { "2027-05": pay({ bonusBase: 2_200_000, socialEmployee: 1_000_000, employerShare: 1_100_000, payDate: "2027-05-25" }), "2027-06": pay({ fixed: 0, bonusBase: 2_200_000, payDate: "2027-06-25" }) };
  inp.reserve.provisionalTaxDeals = [];
  inp.corporateTax = undefined;
  const s = computePaymentSchedule(inp, { base: "2027-06-10", windowEnd: "2027-07-31", payrollOffset: 3, bankOut: [] });

  it("7月賞与の振込は予測に入り、源泉(8月)・社会保険料(8月末)は期間外。12月賞与も推計で出す", () => {
    expect(byId(s.items, "bonusNet-2027-07")).toMatchObject({ inForecastMonth: "2027-07", amountStatus: "推計", amount: 2_200_000 - 220_000 - 330_000 - 11_000 });
    expect(byId(s.items, "bonusWithholding-2027-07").inForecastMonth).toBeNull();
    expect(byId(s.items, "bonusSocialInsurance-2027-07")).toMatchObject({ amount: 330_000 + 363_000, inForecastMonth: null });
    expect(byId(s.items, "bonusNet-2027-12")).toMatchObject({ amountStatus: "推計", inForecastMonth: null });
    expect(s.unknowns.some((t) => t.includes("法人税等"))).toBe(true);
  });

  it("7月の賞与明細が確定していれば、その額(慎重の＋10%なし)を使う", () => {
    const fixed = computePaymentSchedule(
      { ...inp, bonus: { ...inp.bonus, "2027-07": bonusSt({ payDate: "2027-07-09", gross: 2_300_000, net: 1_700_000, incomeTax: 250_000, socialEmployee: 340_000, employmentInsurance: 10_000 }) } },
      { base: "2027-06-10", windowEnd: "2027-07-31", payrollOffset: 3, bankOut: [] }
    );
    const net = byId(fixed.items, "bonusNet-2027-07");
    expect(net).toMatchObject({ amount: 1_700_000, amountStatus: "確定", payDate: "2027-07-06" });
    expect(net.cautiousAmount).toBeUndefined();
  });
});
