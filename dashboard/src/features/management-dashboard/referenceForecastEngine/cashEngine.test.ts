import { describe, expect, it } from "vitest";
import { computeCash } from "./cashEngine";
import type { SfReceiptEvent } from "./salesMatching";
import type { RfDeal, RfInputs, RfWalletTxn } from "./types";

const CHECKING = 1;
const NOTES = 9;
let seq = 1000;
const txn = (date: string, amount: number, description: string, entrySide: "income" | "expense" = "expense", walletableId = CHECKING): RfWalletTxn => ({
  id: seq++,
  date,
  amount,
  description,
  entrySide,
  walletableType: "bank_account",
  walletableId,
  status: 2,
});
const deal = (p: Partial<RfDeal> & { type: RfDeal["type"]; amount: number }): RfDeal => ({
  id: seq++,
  issueDate: "2026-10-31",
  dueDate: null,
  dueAmount: 0,
  partnerId: null,
  details: [],
  payments: [],
  ...p,
});
const payroll = (transfer: number, expense = 100_000, payDate = "2026-11-25", fixed = 0) => ({
  count: 10,
  fixed,
  transfer,
  expense,
  calculatedAt: "2026-11-17",
  workedZero: 0,
  payDate,
});

function inputs(): RfInputs {
  const walletTxns: RfWalletTxn[] = [];
  for (const [m, payDay, monthEnd] of [
    ["2026-08", "2026-08-20", "2026-08-31"],
    ["2026-09", "2026-09-17", "2026-09-30"],
    ["2026-10", "2026-10-20", "2026-10-30"],
  ] as const) {
    walletTxns.push(txn(payDay, 10_100_000, "ﾌﾘｺﾐ")); // 給与振込(明細 10,000,000 との差 100,000)
    walletTxns.push(txn(monthEnd, 3_000_000, "ﾌﾘｺﾐ")); // 月末一括振込(すべて一般経費)
    walletTxns.push(txn(`${m}-10`, 1_000_000, "ｼﾖｳｶﾞｼ")); // 借入返済
  }
  // 社会保険料(月末の口座振替。10/31(土)分は11/2に引落)
  walletTxns.push(txn("2026-08-31", 2_000_000, "64608053"), txn("2026-09-30", 2_000_000, "64608053"), txn("2026-11-02", 2_000_000, "64608053"));
  return {
    computedAt: "2026-11-18T12:00:00+09:00",
    bankSyncedThrough: "2026-11-16",
    walletableUpdateRange: { min: null, max: null },
    baseBalances: { checking: 50_000_000, timeDeposit: 10_000_000, cash: 100_000 },
    partners: new Map([[1, "電子債権の会社"], [2, "普通の会社"]]),
    walletables: [
      { id: CHECKING, name: "当座預金_テスト", type: "bank_account", updateDate: "2026-11-16" },
      { id: NOTES, name: "受取手形・電子債権", type: "wallet", updateDate: null },
    ],
    walletTxns,
    transfers: [],
    incomeDeals: [
      // 電子債権で決済する取引先(過去3回とも電子債権)
      ...["2026-07-27", "2026-08-27", "2026-09-28"].map((d) =>
        deal({ type: "income", amount: 100_000, partnerId: 1, issueDate: "2026-06-30", dueDate: d, payments: [{ date: d, amount: 100_000, walletableType: "wallet", walletableId: NOTES }] })
      ),
      deal({ type: "income", amount: 300_000, dueAmount: 300_000, partnerId: 1, dueDate: "2026-11-30" }),
      deal({ type: "income", amount: 5_000_000, dueAmount: 5_000_000, partnerId: 2, dueDate: "2026-11-30" }),
    ],
    expenseDeals: [
      // 経費精算(支給日期日。給与明細の経費精算と同額)
      deal({ type: "expense", amount: 100_000, dueAmount: 100_000, dueDate: "2026-11-25", details: [{ accountName: "旅費交通費", amount: 100_000, description: "" }] }),
      // 借入返済の予定(発生日は基準日より後)
      ...[600_000, 400_000].map((a) =>
        deal({ type: "expense", amount: a, dueAmount: a, issueDate: "2026-12-10", dueDate: "2026-12-10", details: [{ accountName: "長期借入金", amount: a, description: "" }] })
      ),
    ],
    payroll: { "2026-08": payroll(10_000_000, 100_000, "2026-08-25", 10), "2026-09": payroll(10_000_000, 100_000, "2026-09-25", 10), "2026-10": payroll(10_000_000, 100_000, "2026-10-25", 10), "2026-11": payroll(10_000_000), "2026-12": payroll(9_000_000, 0, "2026-12-25"), "2025-12": null },
    bonus: {},
    bonusHistory: {},
    sfProcesses: [],
    sfCosts: [],
    reserve: { trialBsByMonth: {}, provisionalTaxDeals: [], consumptionTaxPayableDeals: [], consumptionTaxPayableJournals: [], closingJournals: [] },
  };
}

const sfSameDay: SfReceiptEvent = { date: "2026-11-30", amount: 700_000, kind: "SF予定", billed: "2026-11-30", sfId: "SF-x", freeeSameAmountLater: false };

describe("資金の参考予測(DEVの再計算)", () => {
  const out = computeCash(inputs(), [sfSameDay]);
  const std = out.cases.find((c) => c.id === "standard")!;
  const adj = out.checks.adjustments as { byCase: Record<string, Record<string, unknown>>; generalBulk: unknown; skippedRecurring: unknown[]; unregisteredGaichu: unknown };
  const daily = (cat: string, month: string) => out.dailyStandard.filter((e) => e.cat === cat && e.date.startsWith(month));

  it("内訳の合計が残高の増減と一致し、主なケースがそろう", () => {
    expect(out.cases.map((c) => c.id)).toEqual(["standard", "cautious", "yearEndSlip", "cautiousYearEndSlip"]);
    for (const c of out.cases) for (const m of c.months) expect(Object.values(m.byBasis).reduce((a, b) => a + b, 0)).toBe(m.end - m.start);
  });

  it("経費精算は給与明細の振込額に含まれるため、支給日期日の登録済み支払と重ねない", () => {
    expect(adj.byCase.standard["reimbursement_2026-11"]).toMatchObject({ registered: 100_000, statementExpense: 100_000, excluded: true });
    expect(daily("出金:一般経費", "2026-11").reduce((s, e) => s + e.amount, 0)).toBe(0);
    expect(daily("出金:給与", "2026-11")).toEqual([expect.objectContaining({ date: "2026-11-19", amount: -10_000_000 })]);
    expect(daily("出金:給与(明細との差)", "2026-11")[0].amount).toBe(-100_000);
  });

  it("請求日と入金予定日が同じSalesforce追加分は翌月末へ動かし、仮定として記録する", () => {
    expect(adj.byCase.standard.sfMoved).toEqual([{ sfId: "SF-x", amount: 700_000, from: "2026-11-30", to: "2026-12-31" }]);
    expect(std.months[0].byCategory["入金:売掛(SF追加・入金月は仮定)"]).toBeUndefined();
    expect(std.months[1].byCategory["入金:売掛(SF追加・入金月は仮定)"]).toBe(700_000);
    expect(out.notes.estimates.some((t) => t.startsWith("仮定（確定情報ではない）：Salesforce"))).toBe(true);
  });

  it("電子債権で決済する取引先の売上は予測期間の現金に入れない", () => {
    expect(adj.byCase.standard.notes).toEqual([{ due: "2026-11-30", amount: 300_000, assumedCashMonth: "2027-01" }]);
    expect(std.months[0].byCategory["入金:売掛"]).toBe(5_000_000);
  });

  it("月末の口座振替は翌月にずれる(12/31→1/4)。慎重は予測の最終月の分を月内に置く", () => {
    expect(daily("出金:定例(過去の銀行明細)", "2026-11").some((e) => e.date === "2026-11-30" && e.amount === -2_000_000)).toBe(true);
    expect(daily("出金:定例(過去の銀行明細)", "2026-12").some((e) => e.amount === -2_000_000)).toBe(false);
    const cau = out.cases.find((c) => c.id === "cautious")!;
    expect(cau.months[1].byCategory["出金:定例(過去の銀行明細)"]).toBeLessThanOrEqual(-2_000_000);
  });

  it("借入返済は登録済みの予定を数え、同じ分類の合計と同額の定例は重ねない", () => {
    expect(std.months[1].byCategory["出金:借入返済"]).toBe(-1_000_000);
    expect(adj.skippedRecurring).toEqual([expect.objectContaining({ month: "2026-12", reason: "同じ分類の登録済みの支払の合計が同額に近いため" })]);
  });

  it("月末一括振込の一般経費分は直近3か月の平均、下書きの給与明細には経費精算の見込を加える", () => {
    expect(adj.generalBulk).toEqual({ mean: 3_000_000, max: 3_000_000 });
    expect(daily("出金:給与(経費精算の見込)", "2026-12")[0].amount).toBe(-100_000);
  });

  it("原価を取得できたときは、未登録外注を件数・金額とともに記録する(0件なら0円)", () => {
    expect(adj.unregisteredGaichu).toMatchObject({ status: "取得", amount: 0, vendors: 0, lines: 0 });
    expect(out.cases.every((c) => c.missingOutflows === undefined)).toBe(true);
  });

  it("支払条件から支払月を推定できた未登録外注は標準にも置き、同じ支払枠の過去平均の推計から引く(翌月末払いは10日前後の推計で済ませない)", () => {
    const terms = (pattern: string) => ({ closing: "末日", pattern, holiday: "翌営業日" });
    const o = computeCash(
      {
        ...inputs(),
        sfCosts: [
          { purchaseDate: "2026-10-20", amountTaxIncluded: 200_000, vendorName: "翌々月払いの外注", vendorTerms: terms("一）翌々月10日振込") },
          { purchaseDate: "2026-10-21", amountTaxIncluded: 300_000, vendorName: "翌月末払いの外注", vendorTerms: terms("下）翌月末振込") },
          { purchaseDate: "2026-10-22", amountTaxIncluded: 50_000, vendorName: "条件なしの外注" },
        ],
        sfCostTermsReadable: true,
      },
      [sfSameDay]
    );
    const a = o.checks.adjustments as { byCase: Record<string, Record<string, Record<string, unknown>>> };
    const std = o.cases.find((c) => c.id === "standard")!;
    const cau = o.cases.find((c) => c.id === "cautious")!;
    const cat = "出金:外注(未登録・支払日は推定)";
    expect(std.months[0].byCategory[cat]).toBe(-300_000); // 11/30
    expect(std.months[1].byCategory[cat]).toBe(-200_000); // 12/10
    expect(cau.months[0].byCategory[cat]).toBe(-350_000); // 条件なしは慎重だけ(既定の翌月末)
    expect(a.byCase.standard["mid_2026-12"]).toMatchObject({ lessUnregisteredPlacedSamePeriod: 200_000 });
    expect(a.byCase.cautious["mid_2026-12"]).toMatchObject({ lessUnregisteredPlacedSamePeriod: 200_000 });
  });

  it("原価を取得できないときは0円ではなく未取得とし、慎重ケースに含められていない支出として示す", () => {
    const o = computeCash({ ...inputs(), sfCosts: null }, [sfSameDay]);
    const a = o.checks.adjustments as { unregisteredGaichu: Record<string, unknown> };
    expect(a.unregisteredGaichu).toMatchObject({ status: "未取得", amount: null, vendors: null });
    const missing = Object.fromEntries(o.cases.map((c) => [c.id, c.missingOutflows?.length ?? 0]));
    expect(missing).toEqual({ standard: 0, cautious: 1, yearEndSlip: 0, cautiousYearEndSlip: 1 });
    expect(o.notes.estimates.some((t) => t.includes("未取得"))).toBe(true);
  });
});

describe("人件費・納税の支払予定の日別予測への反映(2026-12-10)", () => {
  it("12月賞与(確定明細)は振込日に手取りだけを置き、源泉・社会保険料は期間外(1月・1月末)なので置かない", () => {
    const inp = inputs();
    inp.bonus = { "2026-12": { count: 10, fixed: 10, gross: 2_000_000, deductions: 510_000, net: 1_490_000, payDate: "2026-12-10", incomeTax: 200_000, socialEmployee: 300_000, employmentInsurance: 10_000 } };
    const o = computeCash(inp, []);
    const std = o.cases.find((c) => c.id === "standard")!;
    const cau = o.cases.find((c) => c.id === "cautious")!;
    expect(std.months[1].byCategory["出金:賞与"]).toBe(-1_490_000);
    expect(cau.months[1].byCategory["出金:賞与"]).toBe(-1_490_000); // 確定明細は慎重でも＋10%しない
    expect(std.months[1].byCategory["出金:賞与の源泉所得税"]).toBeUndefined();
    const net = o.paymentSchedule.items.find((i) => i.id === "bonusNet-2026-12")!;
    expect(net.inForecastMonth).toBe("2026-12");
    expect(o.dailyStandard.filter((e) => e.cat === "出金:賞与").map((e) => e.date)).toEqual([net.payDate]);
  });

  it("外注の登録済み支払が近い日に同額近くあっても、定例の口座振替(社会保険料)を落とさない", () => {
    const inp = inputs();
    inp.expenseDeals.push(deal({ type: "expense", amount: 2_010_000, dueAmount: 2_010_000, dueDate: "2026-11-30", details: [{ accountName: "[製]外注加工費", amount: 2_010_000, description: "" }] }));
    const o = computeCash(inp, []);
    expect(o.dailyStandard.some((e) => e.cat === "出金:定例(過去の銀行明細)" && e.date === "2026-11-30" && e.amount === -2_000_000)).toBe(true);
  });

  it("旧方式(比較用)は支払予定を置かず、賞与は前年同月の実績だけを見る(同じ入力で新旧の差を出す)", () => {
    const inp = inputs();
    inp.bonus = { "2026-12": { count: 10, fixed: 10, gross: 2_000_000, deductions: 510_000, net: 1_490_000, payDate: "2026-12-10", incomeTax: 200_000, socialEmployee: 300_000, employmentInsurance: 10_000 } };
    const legacy = computeCash(inp, [], { legacyMethod: true });
    const now = computeCash(inp, []);
    const l = legacy.cases.find((c) => c.id === "standard")!.months[1];
    const n = now.cases.find((c) => c.id === "standard")!.months[1];
    expect(l.byCategory["出金:賞与"]).toBeUndefined(); // 前年12月の実績が無い
    expect(n.end - l.end).toBe(-1_490_000);
  });

  it("毎月の社会保険料(定例)と賞与の社会保険料(支払予定)は、慎重で同じ日(1/29)に置いても両方1回ずつ数える。標準は2/1で期間外", () => {
    const inp = { ...inputs(), bankSyncedThrough: "2026-12-20" };
    // 12月賞与の社会保険料(登録済み・期日なし)。毎月の分(2,000,000)と金額が近い
    inp.bonus = { "2026-12": { count: 10, fixed: 10, gross: 2_000_000, deductions: 510_000, net: 1_490_000, payDate: "2026-12-10", incomeTax: 200_000, socialEmployee: 300_000, employmentInsurance: 10_000 } };
    inp.expenseDeals.push(deal({ type: "expense", issueDate: "2026-12-07", amount: 1_990_000, dueAmount: 1_990_000, details: [{ accountName: "法定福利費", amount: 990_000, description: "健康保険料（事業主負担分）" }, { accountName: "預り金", amount: 1_000_000, description: "健康保険料（預り分）" }] }));
    // 過去の社会保険料の取引(月末の口座振替で決済)。定例の出金を社会保険料と見分ける元
    for (const d of ["2026-09-30", "2026-11-02"]) {
      inp.expenseDeals.push(deal({ type: "expense", issueDate: d, amount: 2_000_000, details: [{ accountName: "法定福利費", amount: 2_000_000, description: "厚生年金保険料（事業主負担分）" }], payments: [{ date: d, amount: 2_000_000, walletableType: "bank_account", walletableId: CHECKING }] }));
    }
    // 同じ月末に引き落とされる別の口座振替(社会保険料ではない)
    inp.walletTxns.push(txn("2026-09-30", 5_000, "ｺｳｻﾞﾌﾘｶｴﾍﾞﾂ"), txn("2026-11-02", 5_000, "ｺｳｻﾞﾌﾘｶｴﾍﾞﾂ"));
    const o = computeCash(inp, []);
    const cau = o.cases.find((c) => c.id === "cautious")!.months[1];
    const std = o.cases.find((c) => c.id === "standard")!.months[1];
    expect(o.paymentSchedule.items.filter((i) => i.id.startsWith("monthlySocialInsurance-")).map((i) => i.amount)).toEqual([2_000_000, 2_000_000]);
    // 毎月の分: 12月末納付(11月分)は月末(12/31)の引落しで、標準・慎重とも翌営業日の1/4(2026-12-11 Phase 2。以前は30日に置いていた)。
    // 1月末納付(12月分)は標準が2/1で期間外、慎重は1/29
    const dec = o.paymentSchedule.items.find((i) => i.id === "monthlySocialInsurance-2026-12")!;
    expect(dec).toMatchObject({ targetPeriod: "11月分の保険料（12月末納付）", payDate: "2027-01-04", cautiousPayDate: "2027-01-04", inForecastMonth: "2027-01" });
    const jan = o.paymentSchedule.items.find((i) => i.id === "monthlySocialInsurance-2027-01")!;
    expect(jan).toMatchObject({ targetPeriod: "12月分の保険料（1月末納付）", payDate: "2027-02-01", cautiousPayDate: "2027-01-29", inForecastMonth: null });
    expect(jan.dateBasis).toContain("慎重は予測の最終月の月末の引落を月内の前の営業日2027-01-29に置く");
    expect(cau.byCategory["出金:賞与の社会保険料"]).toBe(-1_990_000);
    expect(cau.byCategory["出金:定例(過去の銀行明細)"]).toBeLessThanOrEqual(-2_000_000);
    expect(std.byCategory["出金:賞与の社会保険料"]).toBeUndefined();
    const si = o.paymentSchedule.items.find((i) => i.id === "bonusSocialInsurance-2026-12")!;
    expect(si).toMatchObject({ amountStatus: "登録済み", amount: 1_990_000, payDate: "2027-02-01", cautiousPayDate: "2027-01-29", inForecastMonth: null });
    // 登録済みの取引(期日なし)は登録済みの出金としては置かれない(支払予定の1回だけ)
    expect(o.dailyStandard.filter((e) => e.amount === -1_990_000)).toEqual([]);
    // 2026-12-11 Phase 6: 標準で予測期間の外(2/1)になる支払は、残高に入れず「予測期間の後の支払(補足)」に残す
    const aw = o.cases.find((c) => c.id === "standard")!.afterWindow!;
    expect(aw).toMatchObject({ from: "2027-02-01", through: "2027-02-01" });
    expect(aw.items.filter((x) => x.cat === "出金:賞与の社会保険料").map((x) => x.amount)).toEqual([-1_990_000]);
    expect(aw.items.some((x) => x.cat.startsWith("出金:定例") && x.amount <= -2_000_000)).toBe(true);
    expect(aw.balanceAfter).toBe(std.end + aw.total);
    // 慎重は月内(1/29)に置いているので補足には出ない
    expect(o.cases.find((c) => c.id === "cautious")!.afterWindow!.items.filter((x) => x.amount <= -1_990_000)).toEqual([]);
  });

  it("基準日より後に決済済みの取引は、期日ではなく決済日に置く(起点残高に入っていないため落とさない)", () => {
    const inp = inputs();
    inp.expenseDeals.push(deal({ type: "expense", amount: 500_000, issueDate: "2026-11-10", dueDate: "2026-11-30", payments: [{ date: "2026-11-20", amount: 500_000, walletableType: "bank_account", walletableId: CHECKING }], details: [{ accountName: "通信費", amount: 500_000, description: "" }] }));
    inp.incomeDeals.push(deal({ type: "income", amount: 800_000, issueDate: "2026-10-31", dueDate: "2026-11-30", payments: [{ date: "2026-11-18", amount: 800_000, walletableType: "bank_account", walletableId: CHECKING }] }));
    const o = computeCash(inp, []);
    expect(o.dailyStandard.filter((e) => e.amount === -500_000).map((e) => [e.date, e.cat])).toEqual([["2026-11-20", "出金:一般経費"]]);
    expect(o.dailyStandard.filter((e) => e.amount === 800_000).map((e) => e.date)).toEqual(["2026-11-18"]);
    // 基準日の翌日〜最終同期日の照合用の記録(この入力は最終同期日を持たないため基準日まで=空)
    expect((o.checks.postBase as { placed: unknown[] }).placed).toEqual([]);
  });

  it("登録済みの賞与・給与の取引は、支払予定・給与明細の推計と重ねない(人件費として一般経費の推計からも引かない)", () => {
    const inp = inputs();
    inp.bonus = { "2026-12": { count: 10, fixed: 10, gross: 2_000_000, deductions: 510_000, net: 1_490_000, payDate: "2026-12-10", incomeTax: 200_000, socialEmployee: 300_000, employmentInsurance: 10_000 } };
    inp.expenseDeals.push(
      deal({ type: "expense", amount: 1_490_000, dueAmount: 1_490_000, issueDate: "2026-12-07", dueDate: "2026-12-10", details: [{ accountName: "[製]賞与", amount: 2_000_000, description: "" }, { accountName: "預り金", amount: -510_000, description: "" }] }),
      deal({ type: "expense", amount: 10_000_000, issueDate: "2026-11-19", dueDate: "2026-11-25", payments: [{ date: "2026-11-19", amount: 10_000_000, walletableType: "bank_account", walletableId: CHECKING }], details: [{ accountName: "[製]給料手当", amount: 10_000_000, description: "" }] })
    );
    const o = computeCash(inp, []);
    const std = o.cases.find((c) => c.id === "standard")!;
    expect(std.months[1].byCategory["出金:賞与"]).toBeUndefined();
    expect(std.months[1].byCategory["出金:給与・賞与(登録済み)"]).toBe(-1_490_000);
    expect(o.paymentSchedule.items.find((i) => i.id === "bonusNet-2026-12")).toMatchObject({ amountStatus: "登録済み", forecastNote: "登録済みの未決済の支払として予測に計上" });
    expect(std.months[0].byCategory["出金:給与"]).toBeUndefined();
    expect(std.months[0].byCategory["出金:給与・賞与(登録済み)"]).toBe(-10_000_000);
    const adj = o.checks.adjustments as { byCase: Record<string, Record<string, unknown>> };
    expect(adj.byCase.standard["mid_2026-12"]).toMatchObject({ registered: 0 });
  });

  it("基準日より後に決済済みの登録済みの賞与は「登録済み・決済済み」とし、未決済の支払とは表示しない", () => {
    const inp = inputs();
    inp.bonus = { "2026-12": { count: 10, fixed: 10, gross: 2_000_000, deductions: 510_000, net: 1_490_000, payDate: "2026-12-10", incomeTax: 200_000, socialEmployee: 300_000, employmentInsurance: 10_000 } };
    inp.expenseDeals.push(
      deal({ type: "expense", amount: 1_490_000, issueDate: "2026-12-07", dueDate: "2026-12-10", payments: [{ date: "2026-12-07", amount: 1_490_000, walletableType: "bank_account", walletableId: CHECKING }], details: [{ accountName: "[製]賞与", amount: 2_000_000, description: "" }, { accountName: "預り金", amount: -510_000, description: "" }] })
    );
    const o = computeCash(inp, []);
    expect(o.paymentSchedule.items.find((i) => i.id === "bonusNet-2026-12")).toMatchObject({
      amountStatus: "登録済み",
      dateStatus: "実績",
      payDate: "2026-12-07",
      forecastNote: "登録済み・決済済みの支払。予測基準日より後の実績として反映",
    });
  });

  it("カード引落し(カードへの振替)は定例の推計に含め、基準日より後に処理済みの振替は振替日に置いて推計と重ねない", () => {
    const CARD = 20;
    const withCard = () => {
      const inp = inputs();
      inp.walletables.push({ id: CARD, name: "カード_テスト", type: "credit_card", updateDate: null });
      for (const d of ["2026-08-27", "2026-09-28", "2026-10-27"]) {
        inp.walletTxns.push(txn(d, 100_000, "ｸﾚｼﾞﾂﾄ"));
        inp.transfers.push({ date: d, amount: 100_000, fromWalletableId: CHECKING, toWalletableId: CARD });
      }
      return inp;
    };
    // 最終同期日が基準日と同じ: 11/27の引落しは定例の推計で置く(振替で処理した過去の引落しも履歴に入る)
    const o1 = computeCash(withCard(), []);
    expect(o1.dailyStandard.filter((e) => e.cat === "出金:定例(過去の銀行明細)" && e.amount === -100_000).map((e) => e.date)).toEqual(["2026-11-27", "2026-12-28"]);
    // 11/27まで同期済みで、引落し(120,000)が振替として処理済み: 振替日に実額を置き、推計は置かない
    const inp = withCard();
    inp.bankStatementsThrough = "2026-11-27";
    inp.walletTxns.push(txn("2026-11-27", 120_000, "ｸﾚｼﾞﾂﾄ"));
    inp.transfers.push({ date: "2026-11-27", amount: 120_000, fromWalletableId: CHECKING, toWalletableId: CARD });
    const o2 = computeCash(inp, []);
    expect(o2.dailyStandard.filter((e) => e.date === "2026-11-27" && /定例|カード/.test(e.cat)).map((e) => [e.cat, e.amount])).toEqual([["出金:カード等への振替(登録済み)", -120_000]]);
  });

  it("同期済みの日に同じ摘要の出金が処理済みなら、金額が少し違っても定例の推計を重ねない(未処理なら推計を残す)", () => {
    const make = (status: number) => {
      const inp = inputs();
      for (const d of ["2026-08-27", "2026-09-28", "2026-10-27"]) inp.walletTxns.push(txn(d, 1_000_000, "ｼﾁﾖｳｿﾝﾐﾝｾﾞｲ"));
      inp.bankStatementsThrough = "2026-11-27";
      inp.walletTxns.push({ ...txn("2026-11-27", 980_000, "ｼﾁﾖｳｿﾝﾐﾝｾﾞｲ"), status });
      if (status !== 1) {
        inp.expenseDeals.push(deal({ type: "expense", amount: 980_000, issueDate: "2026-11-27", payments: [{ date: "2026-11-27", amount: 980_000, walletableType: "bank_account", walletableId: CHECKING }], details: [{ accountName: "預り金", amount: 980_000, description: "住民税" }] }));
      }
      return computeCash(inp, []).dailyStandard.filter((e) => e.date === "2026-11-27" && e.amount <= -900_000).map((e) => [e.cat, e.amount]);
    };
    expect(make(2)).toEqual([["出金:税社保", -980_000]]);
    expect(make(1)).toEqual([["出金:定例(過去の銀行明細)", -1_000_000]]);
  });
});

describe("休業日の期日の補正・慎重の外注(2026-12-11 Phase 2、金額は架空)", () => {
  it("休業日が期日の登録済みの外注・入金は次の営業日に置き、補正を記録する", () => {
    const inp = inputs();
    inp.expenseDeals = [...inp.expenseDeals, deal({ type: "expense", amount: 77_777, dueAmount: 77_777, dueDate: "2026-11-23", details: [{ accountName: "外注費", amount: 77_777, description: "" }] })];
    inp.incomeDeals = [...inp.incomeDeals, deal({ type: "income", amount: 66_666, dueAmount: 66_666, partnerId: 2, dueDate: "2026-12-20" })];
    const o = computeCash(inp, []);
    expect(o.dailyStandard.some((e) => e.amount === -77_777 && e.date === "2026-11-24")).toBe(true);
    expect(o.dailyStandard.some((e) => e.amount === 66_666 && e.date === "2026-12-21")).toBe(true);
    const shifts = (o.checks as { businessDayShifts: { case: string; due: string; date: string }[] }).businessDayShifts;
    expect(shifts.some((x) => x.case === "standard" && x.due === "2026-11-23" && x.date === "2026-11-24")).toBe(true);
  });

  it("慎重の翌月の外注(月末の未登録分)は標準より少なくならない", () => {
    const o = computeCash(inputs(), []);
    const cat = "出金:外注(月末の未登録分)";
    const std = o.cases.find((c) => c.id === "standard")!.months[1].byCategory[cat] ?? 0;
    const cau = o.cases.find((c) => c.id === "cautious")!.months[1].byCategory[cat] ?? 0;
    expect(cau).toBeLessThanOrEqual(std);
  });
});

describe("Salesforce・給与明細からの算出(2026-12-11 Phase 3、金額は架空)", () => {
  it("源泉所得税(給与分)は前月の給与明細の所得税＋一定額で置き、未確定の年末調整の還付は標準だけに反映する", () => {
    const inp = inputs();
    // 毎月9日の納付 = 前月の明細の所得税 + 50,000(別口)
    inp.walletTxns.push(txn("2026-08-07", 340_000, "PE ｾﾞｲﾑｼﾖ"), txn("2026-09-09", 350_000, "PE ｾﾞｲﾑｼﾖ"), txn("2026-10-09", 360_000, "PE ｾﾞｲﾑｼﾖ"));
    inp.payroll["2026-08"] = { ...inp.payroll["2026-08"]!, incomeTax: 300_000 };
    inp.payroll["2026-09"] = { ...inp.payroll["2026-09"]!, incomeTax: 310_000 };
    inp.payroll["2026-11"] = { ...inp.payroll["2026-11"]!, incomeTax: 320_000, yearEndAdjustment: -500_000 };
    const o = computeCash(inp, []);
    const wh = (id: string) => o.dailyByCase.find((c) => c.id === id)!.events.filter((e) => e.cat === "出金:源泉所得税(給与分)" && e.date.startsWith("2026-12"));
    // 標準: 320,000 − 500,000 + 50,000 < 0 → 納付0(賞与の源泉が無いため相殺もしない)
    expect(wh("standard")).toEqual([]);
    // 慎重: 明細が未確定のため還付を見込まず 320,000 + 50,000、納期限前の営業日(12/9)
    expect(wh("cautious").map((e) => [e.date, e.amount, e.confidence])).toEqual([["2026-12-09", -370_000, "最新情報からの算出"]]);
    // 元の定例の出金としては置かない(二重にしない)
    expect(o.dailyByCase.find((c) => c.id === "cautious")!.events.some((e) => e.cat === "出金:定例(過去の銀行明細)" && e.date === "2026-12-09")).toBe(false);
  });

  it("手形・電子債権の取引先へのSalesforceの入金予定は預金の入金に置かない", () => {
    const ev: SfReceiptEvent = { date: "2026-12-31", amount: 444_000, kind: "SF補完(空欄)", billed: "2026-11-20", sfId: "SF-n", freeeSameAmountLater: false, billToKey: "電子債権の会社" };
    const o = computeCash(inputs(), [ev]);
    expect(o.dailyStandard.some((e) => e.amount === 444_000)).toBe(false);
    const sk = (o.checks as { dedupe: { skipped: { case: string; label: string; amount: number }[] } }).dedupe.skipped;
    expect(sk.some((x) => x.case === "standard" && x.label.includes("手形") && x.amount === 444_000)).toBe(true);
  });
});

describe("給与明細・カードの利用明細からの算出(2026-12-11 Phase 4、金額は架空)", () => {
  const si = (total: number) => ({ socialEmployee: total / 2, employerShare: total / 2 + 10_000, employerShareByName: { "雇用保険料(会社負担分)": 10_000 } });
  it("過去の引落しと給与明細の算出額が一致する社会保険料の行は、その月の給与明細から算出する", () => {
    const inp = inputs();
    for (const m of ["2026-08", "2026-09", "2026-10"]) inp.payroll[m] = { ...inp.payroll[m]!, ...si(2_000_000) };
    inp.payroll["2026-11"] = { ...inp.payroll["2026-11"]!, ...si(1_900_000) };
    const o = computeCash(inp, []);
    const ev = o.dailyStandard.filter((e) => e.cat === "出金:社会保険料(給与明細から算出)" && e.date === "2026-11-30");
    expect(ev.map((e) => e.amount)).toEqual([-1_900_000]);
  });

  it("算出額と過去の引落しが合わない行は過去明細のまま置く", () => {
    const inp = inputs();
    for (const m of ["2026-08", "2026-09", "2026-10", "2026-11"]) inp.payroll[m] = { ...inp.payroll[m]!, ...si(1_500_000) };
    const o = computeCash(inp, []);
    expect(o.dailyStandard.some((e) => e.cat === "出金:社会保険料(給与明細から算出)")).toBe(false);
  });
});

describe("経理資料との比較用残高(2026-12-11 Phase 5、金額は架空)", () => {
  it("入金が自社の振替だけで出金が税金だけの口座を納税用とみなし、基準日の残高を返す", () => {
    const inp = inputs();
    const TAX = 7;
    inp.walletables = [...inp.walletables.map((w) => ({ ...w, lastBalance: 50_000_000 })), { id: TAX, name: "納税用_テスト", type: "bank_account", updateDate: "2026-11-16", lastBalance: 1_200_000 }];
    for (const d of ["2026-06-05", "2026-07-06", "2026-08-05"]) {
      inp.walletTxns.push(txn(d, 400_000, "ｶ)ﾃｽﾄ", "income", TAX));
      inp.transfers.push({ date: d, amount: 400_000, fromWalletableId: CHECKING, toWalletableId: TAX });
    }
    inp.walletTxns.push(txn("2026-07-31", 1_000_000, "ﾌﾘｶｴ", "expense", TAX), txn("2026-11-20", 200_000, "ｶ)ﾃｽﾄ", "income", TAX));
    inp.transfers.push({ date: "2026-11-20", amount: 200_000, fromWalletableId: CHECKING, toWalletableId: TAX });
    inp.expenseDeals.push(deal({ type: "expense", amount: 1_000_000, details: [{ accountName: "仮払税金", amount: 1_000_000, description: "" }], payments: [{ date: "2026-07-31", amount: 1_000_000, walletableType: "bank_account", walletableId: TAX }] }));
    const c = computeCash(inp, []).comparison;
    // 基準日(11/16)より後の入金 200,000 を戻す
    expect(c.excludedAccounts).toEqual([{ name: "納税用_テスト", balanceAtBase: 1_000_000 }]);
    expect(c.total).toBe(1_000_000);
  });

  it("税金以外の出金がある口座は除かない", () => {
    const inp = inputs();
    inp.walletables = inp.walletables.map((w) => ({ ...w, lastBalance: 50_000_000 }));
    expect(computeCash(inp, []).comparison.excludedAccounts).toEqual([]);
  });
});
