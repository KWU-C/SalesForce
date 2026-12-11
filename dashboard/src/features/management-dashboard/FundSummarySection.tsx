import { formatDateTime } from "@/utils/format";
import { SectionBanner } from "./SectionBanner";
import { DetailsBox, formatIsoMinute, NoteList, recordTimes, SubHeading, td, tdLeft, th, thLeft } from "./ReferenceForecastSections";
import {
  buildComparisonRows,
  isReflectedBy,
  forecastComputedAt,
  reserveDeductions,
  type FundActualRow,
  type FundComparisonRow,
  type FundForecastState,
  type ReserveDeduction,
} from "./fundSummary";
import { formatYenInt, formatMonthDay, unprocessedTimeDepositNote, type ReferenceForecastRecord, type ReferenceScheduledPayment } from "./referenceForecast";

function monthEndLabel(month: number): string {
  return `${month}月末`;
}

function ymLabel(ym: string): string {
  return `${Number(ym.slice(0, 4))}年${Number(ym.slice(5, 7))}月`;
}

/** 資金サマリーの主表の数値セル・見出し(中央揃え、2026-11-18 ユーザー指定)。共通の td/th は右揃えのため置き換える */
const tdCenter = td.replace("text-right", "text-center");
const thCenter = th.replace("text-right", "text-center");

/** 財務・資金繰りタブの金額(円・3桁区切り、マイナスは▲。2026-11-18) */
function yen(amount: number): string {
  const v = Math.round(amount);
  return `${v < 0 ? `▲${Math.abs(v).toLocaleString("ja-JP")}` : v.toLocaleString("ja-JP")}円`;
}

/** 資金サマリーの金額(円、経理資料の資金繰り表と同じ表記)。key=控除後の預金総合計(強調・大)、highlight=当座・普通の月末残高 */
function yenCell(v: number | null, emphasis: "key" | "highlight" | "strong" | null = null) {
  const cls =
    emphasis === "key"
      ? "bg-[var(--surface-highlight)] text-base font-bold"
      : emphasis === "highlight"
        ? "bg-[var(--surface-highlight)] font-semibold"
        : emphasis === "strong"
          ? "font-semibold"
          : "";
  return (
    <td className={`${tdCenter} ${cls}`}>
      {v === null ? <span className="text-[var(--text-muted)]">—</span> : v.toLocaleString("ja-JP")}
    </td>
  );
}

/**
 * 概要「資金サマリー」(2026-11-17)。経理資料(資金繰り表)と比べられる計算構成の主表と短い注記だけを置く。
 * 表の形は経理資料の資金繰り表に倣う(ユーザー指定 data/sample.png、2026-11-17)。単位は円。
 * 月(締まった直近2か月＝実績、当月＝予測・標準ケース)ごとに 月末残高 / 納税・賞与の準備額 / 準備額控除後 の3行。
 * 準備額は預金総合計と当座・普通預金の2列にまたがる1セルで1つだけ出す(2026-11-18 ユーザー指定)。
 * 列: 預金総合計(差引。2026-11-18 見出しを「短期借入控除後」から変更) / 当座・普通預金 / 短期借入控除 / 定期預金
 * 計算式・根拠・未算入の支払・ケース比較は財務・資金繰りタブ(FundSummaryDetailSection)へ。
 */
export function FundSummarySection({
  actualRows,
  forecast,
  record,
}: {
  actualRows: FundActualRow[];
  forecast: FundForecastState;
  record: ReferenceForecastRecord | null;
}) {
  const fetchedActuals = actualRows.filter((r): r is Extract<FundActualRow, { status: "fetched" }> => r.status === "fetched");
  const rows = buildComparisonRows(actualRows, forecast, record);
  const reserve = record?.monthEndReserve ?? null;
  const times = record ? recordTimes(record) : null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="fund-summary">
      <SectionBanner>
        <span id="fund-summary">資金サマリー</span>
      </SectionBanner>
      <div className="flex flex-col gap-0.5 text-xs text-[var(--text-secondary)]">
        <p>
          {"実績：freeeの月末残高"}
          {fetchedActuals.length > 0 &&
            `（freee取得 ${fetchedActuals.map((r) => `${monthEndLabel(r.target.month)} ${formatDateTime(r.fetchedAt)}`).join("／")}）`}
        </p>
        <p>
          {forecast.status === "available"
            ? `予測：資金の参考予測の標準ケース（予測の基準日 ${forecast.baseDate}／銀行明細の最終同期日 ${times?.bankSyncedThrough ?? forecast.baseDate}／予測の計算 ${formatIsoMinute(forecast.computedAt)}）`
            : `予測：${forecast.reason}`}
        </p>
        <p>
          {reserve
            ? `準備額（推計）・予測の月の控除額：計算 ${formatIsoMinute(times?.reserveComputedAt ?? reserve.fetchedAt)}（freeeの値から算出し記録に保存）。自動更新はせず、財務・資金繰りタブの再計算で更新`
            : "準備額（推計）・予測の月の控除額：保存済みの記録に無いため表示していません"}
          {"。実績の月の短期借入控除は、freeeの同じ月末の短期借入金（月末後に取得した借入状況）です"}
        </p>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)]">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft} colSpan={2}>
                <span className="sr-only">月・項目</span>
              </th>
              <th className={thCenter}>預金総合計（差引）</th>
              <th className={thCenter}>当座・普通預金</th>
              <th className={thCenter}>短期借入控除</th>
              <th className={thCenter}>定期預金</th>
            </tr>
          </thead>
          {rows.map((r) => (
            <tbody key={`${r.kind}-${r.target.key}`} className="border-b border-[var(--border-hairline)] last:border-b-0">
              <tr className="border-b border-[var(--gridline)]">
                <th
                  scope="rowgroup"
                  rowSpan={r.missingReason !== null ? 1 : 3}
                  className="border-r border-[var(--gridline)] px-3 py-1.5 text-center align-middle font-semibold whitespace-nowrap text-[var(--text-primary)]"
                >
                  {`${r.target.month}月`}
                </th>
                <td className={`${tdLeft} border-r border-[var(--gridline)]`}>
                  {r.kind === "actual" ? (
                    "月末残高（実績）"
                  ) : (
                    // 予測であることを目立たせる(2026-11-19、ユーザー指定)。赤は既存の要注意色
                    <>
                      月末残高<span className="text-[var(--status-critical)]">（予測）</span>
                    </>
                  )}
                </td>
                {r.missingReason !== null ? (
                  <td colSpan={4} className={`${td} text-[var(--text-muted)]`}>
                    {r.missingReason}
                  </td>
                ) : (
                  <>
                    {yenCell(r.afterDeduction, "key")}
                    {yenCell(r.checkingSavings, "highlight")}
                    {yenCell(r.deduction === null ? null : -r.deduction, "strong")}
                    {yenCell(r.timeDeposit, "strong")}
                  </>
                )}
              </tr>
              {r.missingReason === null && (
                <>
                  <tr className="border-b border-dashed border-[var(--baseline)]">
                    <td className={`${tdLeft} border-r border-[var(--gridline)]`}>納税・賞与の準備額（推計）</td>
                    {/* 準備額は両列に共通の1つの額なので、預金総合計と当座・普通預金の2列にまたがって1つだけ出す */}
                    <td colSpan={2} className={tdCenter}>
                      {r.reserve === null ? <span className="text-[var(--text-muted)]">—</span> : r.reserve.toLocaleString("ja-JP")}
                    </td>
                    <td className={td} />
                    <td className={td} />
                  </tr>
                  <tr>
                    <td className={`${tdLeft} border-r border-[var(--gridline)]`}>準備額控除後</td>
                    {yenCell(r.afterReserve)}
                    {yenCell(r.checkingAfterReserve)}
                    <td className={td} />
                    <td className={td} />
                  </tr>
                </>
              )}
            </tbody>
          ))}
        </table>
      </div>
      {/* 表の下の備考は経営サマリーと同じ書式(箇条書きにせず、text-sm・一段濃いグレー。2026-11-18 ユーザー指定) */}
      <div className="flex flex-col gap-0.5">
        <p className="text-sm text-[var(--text-secondary)]">
          単位：円。預金総合計は現金を含みません。短期借入控除はfreeeの短期借入金（当座貸越）の月末残高で、経理資料の「担保」と同じ意味かは確認していません。
        </p>
        <p className="text-sm text-[var(--text-secondary)]">
          準備額は推計です。発生済みで未納付の消費税と、次回賞与の見込額の積立分です（支払見込額とは別の計算）。計算式・根拠・算入していない支払・ケース比較は財務・資金繰りタブにあります。
        </p>
        {record && unprocessedTimeDepositNote(record) && (
          <p className="text-sm text-[var(--status-serious)]">{`予測の注記：${unprocessedTimeDepositNote(record)}`}</p>
        )}
      </div>
    </section>
  );
}

function yenOrNone(v: number): string {
  return v === 0 ? "0円" : yen(v);
}

/** 賞与の源泉所得税と年末調整の還付の相殺の説明(2026-12-11b〜。それより前の記録には無い) */
function refundOffsetNote(i: { grossAmount?: number; refundOffset?: { refund: number; salaryWithholding: number; offset: number; fixed: boolean } }): string {
  const r = i.refundOffset;
  if (!r || i.grossAmount === undefined) return "";
  if (!r.fixed)
    return `［源泉所得税 ${yen(i.grossAmount)}。年末調整の還付 ${yen(r.refund)} は給与明細が未確定のため差し引かない（慎重ケースと同じ。標準ケースの予測は差し引く）］`;
  return `［源泉所得税 ${yen(i.grossAmount)} − 年末調整の還付の相殺 ${yen(r.offset)}（還付 ${yen(r.refund)} のうち、同じ月に納める給与分の源泉 ${yen(r.salaryWithholding)} を上回る分。確定の給与明細）］`;
}

function ReserveMonthFormula({ row }: { row: FundComparisonRow }) {
  const m = row.target.month;
  const rm = row.reserveMonth;
  if (row.missingReason !== null || row.depositTotal === null) {
    return <li>{`${m}月末：${row.missingReason ?? "預金残高が無いため算出していません"}`}</li>;
  }
  const depositLines = (
    <>
      <span>{`預金合計（控除前） ${yen(row.depositTotal)} ＝ 当座・普通預金 ${yen(row.checkingSavings ?? 0)} ＋ 定期預金 ${yen(row.timeDeposit ?? 0)}`}</span>
      {row.afterDeduction !== null && row.deduction !== null ? (
        <span>{`預金総合計（差引） ${yen(row.afterDeduction)} ＝ 預金合計（控除前） ${yen(row.depositTotal)} − 短期借入金 ${yen(row.deduction)}${row.kind === "actual" ? "（freeeの同じ月末の残高）" : ""}`}</span>
      ) : (
        <span>{`預金総合計（差引）：${row.kind === "actual" ? "同じ月末の短期借入金（freee）を月末後に取得していない" : "控除額が記録に無い"}ため算出していません`}</span>
      )}
    </>
  );
  if (!rm || row.afterDeduction === null || row.afterReserve === null) {
    return (
      <li className="flex flex-col gap-0.5">
        <span className="font-medium text-[var(--text-primary)]">{`${m}月末（${row.kind === "actual" ? "実績" : "予測"}）`}</span>
        {depositLines}
        <span>納税・賞与の準備額（推計）：記録に無いため算出していません</span>
      </li>
    );
  }
  const t = rm.consumptionTax;
  const b = rm.bonus;
  const taxTerms = [
    t.payable > 0 ? `未払消費税等 ${yen(t.payable)}` : null,
    `${t.payable > 0 ? "＋ " : ""}仮受消費税 ${yen(t.received)}`,
    `− 仮払消費税 ${yen(t.paid)}`,
    t.interimPaid > 0 ? `− 当期の中間納付済み ${yen(t.interimPaid)}` : null,
    t.assumedMonths > 0 ? `＋ 仮定の発生額 ${yen(t.assumedMonthly)} × ${t.assumedMonths}か月` : null,
  ].filter(Boolean);
  return (
    <li className="flex flex-col gap-0.5">
      <span className="font-medium text-[var(--text-primary)]">{`${m}月末（${rm.kind}）`}</span>
      {depositLines}
      <span>{`消費税の準備額 ${yenOrNone(t.amount)} ＝ ${taxTerms.join(" ")}`}</span>
      <span>{`賞与の準備額 ${yenOrNone(b.amount)} ＝ 見込額 ${yen(b.estimate)} × ${b.elapsedMonths}/${b.spanMonths}か月${b.unpaidAfterPayment ? ` ＋ 支給後の未納付分 ${yen(b.unpaidAfterPayment.amount)}` : ""}`}</span>
      {b.unpaidAfterPayment && (
        <span className="text-xs text-[var(--text-muted)]">{`支給後の未納付分（月末より後に払う。月末の残高には未控除）：${b.unpaidAfterPayment.items.map((i) => `${i.label} ${yen(i.amount)}（${i.payDate}）${refundOffsetNote(i)}`).join("・")}`}</span>
      )}
      {b.parts && <span className="text-xs text-[var(--text-muted)]">{`見込額（${b.parts.status}）：${b.parts.basis}`}</span>}
      {rm.corporateTax && <span>{`法人税等の準備額 ${yenOrNone(rm.corporateTax.amount)}（${rm.corporateTax.status}）`}</span>}
      {rm.corporateTax && <span className="text-xs text-[var(--text-muted)]">{rm.corporateTax.basis}</span>}
      <span>{`準備額控除後 ${yen(row.afterReserve)} ＝ 預金総合計（差引） ${yen(row.afterDeduction)} − 納税・賞与の準備額（推計） ${yen(rm.reserveTotal)}`}</span>
    </li>
  );
}

/**
 * 財務・資金繰りタブ「資金サマリーの計算」(2026-11-17)。概要の主表の計算式・控除額の確認・準備額の仮定・ケース比較・限界。
 */
export function FundSummaryDetailSection({
  actualRows,
  forecast,
  record,
}: {
  actualRows: FundActualRow[];
  forecast: FundForecastState;
  record: ReferenceForecastRecord | null;
}) {
  const rows = buildComparisonRows(actualRows, forecast, record);
  const reserve = record?.monthEndReserve ?? null;
  const row = forecast.status === "available" ? forecast.row : null;
  const forecastRm = rows.find((r) => r.kind === "forecast")?.reserveMonth ?? null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="fund-summary-detail">
      <SectionBanner>
        <span id="fund-summary-detail">資金サマリーの計算（控除額・準備額）</span>
      </SectionBanner>
      <p className="text-sm text-[var(--text-secondary)]">
        概要の資金サマリーの計算式と根拠です。預金合計（控除前）→ 預金総合計（差引）→ 準備額控除後の順に並べています。経理資料の数値は計算に使っていません。
      </p>
      <div className="flex flex-col gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] p-4 text-sm text-[var(--text-secondary)]">
        <SubHeading>月末ごとの計算式</SubHeading>
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <ReserveMonthFormula key={`${r.kind}-${r.target.key}`} row={r} />
          ))}
        </ul>
      </div>

      <DetailsBox summary="控除額（短期借入）の確認">
        <NoteList
          items={[
            ...(reserve?.deductionCheck ?? ["控除額が記録に無いため表示していません"]),
            ...(forecastRm
              ? [`銀行別（${forecastRm.month}、freee）：${forecastRm.shortTermBorrowingByBank.map((x) => `${x.bank} ${formatYenInt(x.amount)}`).join("／")}`]
              : []),
          ]}
        />
      </DetailsBox>
      <DetailsBox summary="納税・賞与の準備額（推計）の計算方法と仮定">
        <NoteList items={reserve?.assumptions ?? ["準備額が記録に無いため表示していません"]} />
      </DetailsBox>
      <DetailsBox summary="予測のケース比較・月中の最低残高">
        <NoteList
          items={
            row
              ? [
                  `標準ケースの${monthEndLabel(row.target.month)}：当座・普通 ${formatYenInt(row.checkingSavings)}／預金合計（控除前） ${formatYenInt(row.depositTotal)}（定期 ${formatYenInt(row.timeDeposit)}＝起点の定期＋予測期間中の定期積立）`,
                  ...(row.cautious
                    ? [`慎重ケースの${monthEndLabel(row.target.month)}：当座・普通 ${formatYenInt(row.cautious.checkingSavings)}／預金合計（控除前） ${formatYenInt(row.cautious.depositTotal)}`]
                    : []),
                  `${row.target.month}月中の最低残高（日末・当座・普通）：標準 ${formatYenInt(row.standardMin.amount)}（${formatMonthDay(row.standardMin.date)}）` +
                    (row.cautiousMin ? `／慎重 ${formatYenInt(row.cautiousMin.amount)}（${formatMonthDay(row.cautiousMin.date)}）` : ""),
                  "ケースは確認した条件を置き換えた比較で、予測の上限・下限ではありません",
                  ...(record && unprocessedTimeDepositNote(record) ? [unprocessedTimeDepositNote(record)!] : []),
                ]
              : ["予測が無いため表示していません"]
          }
        />
      </DetailsBox>
      <DetailsBox summary="根拠・限界（資金サマリー）">
        <NoteList
          items={[
            "実績：freeeの月次資金収支（月末後に取得したもの）の口座種類別の月末残高。当座・普通預金合計＝当座預金・普通預金、預金合計（控除前）＝当座・普通＋定期預金（小口現金・保険積立金を含まない）、預金総合計（差引）＝預金合計（控除前）−短期借入金",
            "予測：保存済みの資金の参考予測（このタブの「資金の参考予測」と同じ記録）の標準ケースの月末残高",
            "予測・控除額・準備額は手動で計算・保存したもので、自動更新しません。実績（freeeの定時更新）とは取得日時が違います",
            "準備額控除後は、自由に使える額（資金余力）ではありません。算入していない支払は「納税・賞与の支払見込額」と将来支払控除後を参照",
          ]}
        />
      </DetailsBox>
    </section>
  );
}

function DeductionFormula({ d }: { d: ReserveDeduction }) {
  const m = Number(d.month.slice(5, 7));
  const minus = d.deducted.map((i) => `${i.label} ${yen(i.amount)}`).join(" ＋ ");
  return (
    <li>
      <span className="font-medium text-[var(--text-primary)]">{`${m}月末の将来支払控除後：${yen(d.balanceAfter)}`}</span>
      {`（＝ ${m}月末予測（当座・普通） ${yen(d.forecastBalance)} − （${minus}））`}
      {d.included.length > 0 && (
        <span className="text-[var(--text-muted)]">{`。${d.included.map((i) => i.label).join("・")}は${m}月末予測に出金として含まれるため差し引かない`}</span>
      )}
    </li>
  );
}

/** 金額: 支払済み・確定(明細・通知)・登録済み以外は「暫定」。月が替わっても確定扱いにせず、翌月以降に実績と照合する(2026-12-10) */
export function isAmountProvisional(i: ReferenceScheduledPayment): boolean {
  return !(i.amountStatus === "支払済み" || i.amountStatus === "確定" || i.amountStatus === "登録済み");
}

/**
 * 支払日: 実績・登録済みの期日以外(推計)は「暫定」。金額が明細から分かっても、予定日が分かるまで確定とは扱わない(2026-12-11 ユーザー指示)
 */
export function isDateProvisional(i: ReferenceScheduledPayment): boolean {
  return i.dateStatus === "推計";
}

/** 金額・支払日のどちらかが暫定なら、その支払は暫定 */
export function isProvisional(i: ReferenceScheduledPayment): boolean {
  return isAmountProvisional(i) || isDateProvisional(i);
}

const AMOUNT_STATUS_TEXT: Record<ReferenceScheduledPayment["amountStatus"], string> = {
  支払済み: "支払済み",
  登録済み: "登録済み（freeeの取引）",
  確定: "確定（明細・通知）",
  推計: "推計",
  金額未確定: "金額未確定",
};
const DATE_STATUS_TEXT: Record<ReferenceScheduledPayment["dateStatus"], string> = {
  実績: "実績（銀行明細・決済日）",
  登録済み: "登録済みの期日",
  推計: "推計（予定日は未確定）",
};

function ScheduleTable({ items, caption }: { items: ReferenceScheduledPayment[]; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)]">
      <table className="min-w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-[var(--border-hairline)]">
            <th className={thLeft}>項目・対象期間</th>
            <th className={thLeft}>支払日（見込み）</th>
            <th className={th}>金額</th>
            <th className={thLeft}>金額の確認状況</th>
            <th className={thLeft}>支払日の確認状況</th>
            <th className={thLeft}>予測への反映</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} className="border-b border-[var(--gridline)] align-top last:border-b-0">
              <td className={`${tdLeft} whitespace-normal`}>
                <span className="font-medium text-[var(--text-primary)]">{i.label}</span>
                <span className="block text-xs text-[var(--text-secondary)]">{i.targetPeriod}</span>
                <span className="mt-0.5 block max-w-xl text-xs leading-relaxed text-[var(--text-muted)]">{`出所：${i.source}。${i.basis}`}</span>
              </td>
              <td className={`${tdLeft} whitespace-normal`}>
                {`${i.payDate}（${ymLabel(i.payDate.slice(0, 7))}支払）`}
                {i.cautiousPayDate && i.cautiousPayDate !== i.payDate && <span className="block text-xs text-[var(--text-secondary)]">{`慎重 ${i.cautiousPayDate}`}</span>}
                {i.dueDate && i.dueDate !== i.payDate && <span className="block text-xs text-[var(--text-muted)]">{`期限・支給日 ${i.dueDate}`}</span>}
                {i.dateBasis && <span className="mt-0.5 block max-w-xs text-xs leading-relaxed text-[var(--text-muted)]">{`日付の根拠：${i.dateBasis}`}</span>}
              </td>
              <td className={`${td} font-semibold`}>{i.amount === null ? "金額未確定" : yen(i.amount).replace(/円$/, "")}</td>
              <td className={`${tdLeft} whitespace-normal`}>{`${AMOUNT_STATUS_TEXT[i.amountStatus]}${isAmountProvisional(i) ? "（暫定）" : ""}`}</td>
              <td className={`${tdLeft} whitespace-normal`}>{`${DATE_STATUS_TEXT[i.dateStatus]}${isDateProvisional(i) ? "（暫定）" : ""}`}</td>
              <td className={`${tdLeft} whitespace-normal`}>{i.forecastNote}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 人件費・納税の支払予定(2026-12-10)。予測期間内のもの(日別予測に計上・支払済み)と、期間外・金額未確定のもの
 * (「今後の主な支払予定」)を分けて出す。金額未確定は0円にしない。推計・金額未確定は「暫定」
 */
export function PaymentScheduleSection({ record }: { record: ReferenceForecastRecord }) {
  const sched = record.paymentSchedule;
  if (!sched) {
    return <p className="text-sm text-[var(--text-secondary)]">この記録には人件費・納税の支払予定がありません（2026-12-10より前の計算方法の記録）。</p>;
  }
  const months = record.cash.cases.find((c) => c.id === "standard")?.months.map((m) => m.month) ?? [];
  const lastMonth = months.at(-1) ?? record.baseDate.slice(0, 7);
  const inWindow = sched.items.filter((i) => i.amount !== null && (i.inForecastMonth !== null || (i.amountStatus === "支払済み" && i.payDate.slice(0, 7) <= lastMonth)));
  const later = sched.items.filter((i) => !inWindow.includes(i));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5 text-sm">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">人件費・納税の支払予定</h3>
        <p className="text-[var(--text-secondary)]">
          賞与（振込・源泉所得税・社会保険料）・消費税・法人税等・労働保険。予測期間（{months.map(ymLabel).join("・")}）内のものは日別予測に出金として含め、期間外のものは「今後の主な支払予定」に出します。金額と支払日の確認状況は別々に示します。金額が推計・未確定のもの、支払日が推計のもの（明細から金額が分かっていても予定日が未確定のもの）は暫定で、月が替わっても確定扱いにせず、翌月にfreeeの実績と照合します。単位：円。
        </p>
      </div>
      <SubHeading>{`予測期間内（${months.map(ymLabel).join("・")}）`}</SubHeading>
      {inWindow.length > 0 ? <ScheduleTable items={inWindow} caption="予測期間内の人件費・納税" /> : <p className="text-sm text-[var(--text-secondary)]">ありません。</p>}
      <SubHeading>今後の主な支払予定（予測期間外・金額未確定）</SubHeading>
      {later.length > 0 ? <ScheduleTable items={later} caption="今後の主な支払予定" /> : <p className="text-sm text-[var(--text-secondary)]">ありません。</p>}
      <DetailsBox summary="支払予定の前提・確認・分からないこと">
        <div className="flex flex-col gap-1">
          <SubHeading>前提</SubHeading>
          <NoteList items={sched.assumptions} />
        </div>
        {sched.checks.length > 0 && (
          <div className="flex flex-col gap-1">
            <SubHeading>確認</SubHeading>
            <NoteList items={sched.checks} />
          </div>
        )}
        <div className="flex flex-col gap-1">
          <SubHeading>分からないこと・未確認</SubHeading>
          <NoteList items={sched.unknowns} />
        </div>
        {record.methodComparison && (
          <div className="flex flex-col gap-1">
            <SubHeading>計算方法の修正による差（同じ入力に旧方式を当てた月末残高との差）</SubHeading>
            <NoteList
              items={record.methodComparison.cases
                .filter((c) => c.id === "standard" || c.id === "cautious")
                .flatMap((c) =>
                  c.months.map(
                    (m) =>
                      `${c.id === "standard" ? "標準" : "慎重"} ${ymLabel(m.month)}末：${yen(m.end)}（旧方式 ${yen(m.legacyEnd)}、差 ${yen(m.diff)}）${
                        Object.keys(m.byCategoryDiff).length > 0
                          ? `：${Object.entries(m.byCategoryDiff)
                              .map(([k, v]) => `${k.replace(/^出金:/, "")} ${yen(v)}`)
                              .join("、")}`
                          : ""
                      }`
                  )
                )}
            />
            <p className="text-xs text-[var(--text-muted)]">{`旧方式：${record.methodComparison.legacyMethod}`}</p>
            {record.methodComparison.previous && (
              <NoteList
                items={[
                  `前の記録 ${record.methodComparison.previous.id} と、今の入力に旧方式を当てた結果との差（データの更新と、旧方式で前の記録を再現できない部分が混ざる「未分解の差」。前の記録の入力は保存していないため分けられない）：`,
                  ...record.methodComparison.previous.cases
                    .filter((c) => c.id === "standard" || c.id === "cautious")
                    .flatMap((c) =>
                      c.months.map(
                        (m) =>
                          `${c.id === "standard" ? "標準" : "慎重"} ${ymLabel(m.month)}末：前の記録 ${yen(m.previousEnd)} → 旧方式（今の入力） ${yen(m.legacyEnd)}（未分解の差 ${yen(m.diff)}）`
                      )
                    ),
                ]}
              />
            )}
          </div>
        )}
      </DetailsBox>
    </div>
  );
}

/**
 * 「納税・賞与の支払見込額（参考）」(2026-11-17)。財務・資金繰りタブの資金サマリーの計算の下に置く。
 * - 将来の支払見込額(対象月・金額・根拠): freeeの実績・予定から。不足は仮定を明示した推計
 * - 予測への反映は予測の月末ごと(11月末予測・12月末予測)に示す。含まれる支払は控除しない
 * - 控除後の残高は「把握済みの将来支払を控除した参考残高」で、資金余力ではない。未算入の項目をすぐ下に出す
 * - 会計上の残高(賞与引当金など)は支払見込額・準備額ではないので、別枠で参考として出す。PDFの準備額は転記しない
 * - 予測は再計算していない。予測の基準日・計算日時と、支払準備の追加日時を分けて出す
 */
export function PaymentReserveSection({ record }: { record: ReferenceForecastRecord }) {
  const reserve = record.paymentReserve;
  if (!reserve) {
    return (
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">納税・賞与の支払見込額（参考）</h3>
        <p className="text-sm text-[var(--text-secondary)]">保存済みの参考予測に支払準備の集計がありません。</p>
      </div>
    );
  }
  const deductions = reserveDeductions(record);
  const forecastMonths = deductions.map((d) => d.month);
  const a = reserve.accounting;
  const taxNet = a.consumptionTaxReceived - a.consumptionTaxPaid;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5 text-sm">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">納税・賞与の支払見込額（推計）と将来支払控除後</h3>
        <p className="text-[var(--text-secondary)]">
          次に支払う額と時期（freeeの実績・予定から集計）。概要の「納税・賞与の準備額」（月末までに発生した分の積立の目安）とは別の計算で、会計上の引当金残高でもありません。
        </p>
        <ul className="text-[var(--text-secondary)]">
          <li>{`対象：予測の基準日 ${record.baseDate}（銀行明細の最終同期日 ${record.bankSyncedThrough ?? record.baseDate}）`}</li>
          <li>{`支払見込額の計算日時：${formatIsoMinute(record.reserveComputedAt ?? record.createdAt)}／データ取得日時（freee）：${formatIsoMinute(reserve.fetchedAt)}`}</li>
          <li>{`将来支払控除後に使う月末予測の計算日時：${formatIsoMinute(forecastComputedAt(record))}${record.computeMode === "devRecompute" ? "（DEVの再計算。自動更新なし）" : record.computeMode === "prodRecompute" ? "（本番の再計算。自動更新なし）" : record.derivedFrom ? "（支払見込額の追加時に予測は再計算していない）" : "（手動計算。自動更新なし）"}`}</li>
        </ul>
        <p className="text-[var(--text-secondary)]">単位：円。</p>
      </div>
      <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)]">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft}>項目</th>
              <th className={thLeft}>対象月</th>
              <th className={th}>支払見込額</th>
              <th className={thLeft}>区分</th>
              {forecastMonths.map((m) => (
                <th key={m} className={thLeft}>{`${Number(m.slice(5, 7))}月末予測`}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {reserve.items.map((item) => (
              <tr key={item.id} className="border-b border-[var(--gridline)] align-top last:border-b-0">
                <td className={`${tdLeft} whitespace-normal`}>
                  <span className="font-medium text-[var(--text-primary)]">{item.label}</span>
                  <span className="mt-0.5 block max-w-xl text-xs leading-relaxed text-[var(--text-muted)]">{`根拠：${item.basis}`}</span>
                </td>
                <td className={tdLeft}>{ymLabel(item.targetMonth)}</td>
                <td className={`${td} font-semibold`}>{yen(item.amount).replace(/円$/, "")}</td>
                <td className={tdLeft}>{item.kind}</td>
                {forecastMonths.map((m) =>
                  isReflectedBy(item, m) ? (
                    <td key={m} className={tdLeft}>
                      含む（控除しない）
                    </td>
                  ) : (
                    <td key={m} className={`${tdLeft} font-medium text-[var(--text-primary)]`}>
                      含まない → 控除
                    </td>
                  )
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {deductions.length > 0 && (
        <div className="flex flex-col gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] p-4 text-sm text-[var(--text-secondary)]">
          <p className="font-medium text-[var(--text-primary)]">将来支払控除後（当座・普通預金、標準ケース）</p>
          <p>
            将来支払控除後 ＝ 月末予測（当座・普通） − その予測に含まれない上表の支払見込額（全額）。資金余力（自由に使える額）ではありません。
          </p>
          <p>
            概要の「準備額控除後」とは別の計算です。準備額控除後 ＝ 預金総合計（差引）または当座・普通預金 − 納税・賞与の準備額（推計：月末までに発生した分の積立）。将来支払控除後は、次に支払う額の全額を差し引きます。
          </p>
          <ul className="list-disc space-y-0.5 pl-5">
            {deductions.map((d) => (
              <DeductionFormula key={d.month} d={d} />
            ))}
          </ul>
          <div className="mt-2 border-t border-[var(--gridline)] pt-2">
            <p className="font-medium text-[var(--text-primary)]">将来支払控除後に算入していない支払</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {(reserve.notIncluded ?? ["冬季賞与の会社負担の社会保険料", "法人税・住民税等の納付", "予測期間より後の通常の入出金"]).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <DetailsBox summary="会計上の残高・支払実績・集計の確認・限界（支払準備）">
        <div className="flex flex-col gap-1">
          <SubHeading>{`会計上の残高（freee試算表、${a.asOf}時点）— 支払見込額・準備額ではありません`}</SubHeading>
          <NoteList
            items={[
              `賞与引当金 ${yen(a.bonusProvision)}：期間按分の費用計上の残高。支払見込額（冬季賞与の総支給は前年実績で${yen(
                reserve.history.bonus[0]?.gross ?? 0
              )}）とは一致しないため、準備額としては使っていません`,
              `未払消費税等 ${yen(a.consumptionTaxPayable)}（前期分の確定納付は済み）`,
              `仮受消費税 ${yen(a.consumptionTaxReceived)} − 仮払消費税 ${yen(a.consumptionTaxPaid)} ＝ ${yen(taxNet)}：当期の期首からの差額。期末の確定納付は中間納付を差し引いた額になるため、この額も準備額ではありません`,
            ]}
          />
        </div>
        {reserve.verification && (
          <div className="flex flex-col gap-1">
            <SubHeading>消費税の集計の確認（年度・税目・範囲）</SubHeading>
            <NoteList items={reserve.verification.consumptionTax} />
          </div>
        )}
        <div className="flex flex-col gap-1">
          <SubHeading>支払実績（freee）</SubHeading>
          <NoteList
            items={[
              ...reserve.history.consumptionTax.map((h) => `消費税 ${h.kind}：${h.date} ${yen(h.amount)}`),
              ...reserve.history.bonus.map(
                (b) => `賞与（${b.label}）：${b.payDate ?? "—"} 総支給 ${yen(b.gross)}／預り ${yen(b.deductions)}／振込 ${yen(b.net)}`
              ),
            ]}
          />
        </div>
        <div className="flex flex-col gap-1">
          <SubHeading>限界</SubHeading>
          <NoteList items={reserve.limits} />
        </div>
      </DetailsBox>
    </div>
  );
}
