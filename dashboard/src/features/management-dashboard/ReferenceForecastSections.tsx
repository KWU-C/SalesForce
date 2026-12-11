import { isDevDeployment } from "@/config/deployEnvironment";
import { ReferenceForecastRecomputeButton } from "./ReferenceForecastRecomputeButton";
import { SectionBanner } from "./SectionBanner";
import { forecastComputedAt } from "./fundSummary";
import {
  formatYenDelta,
  formatYenInt,
  formatMonthDay,
  MAIN_CASH_CASE_IDS,
  unprocessedTimeDepositNote,
  type ReferenceCashCase,
  type ReferenceForecastRecord,
} from "./referenceForecast";

/** 開閉欄(初期は閉じる)。業績・採算の範囲の説明と同じ見た目 */
export function DetailsBox({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="group rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] text-xs text-[var(--text-secondary)]">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg p-4 font-medium text-[var(--text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--series-1)] focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <span>{summary}</span>
        <span aria-hidden="true" className="shrink-0 text-base leading-none text-[var(--text-muted)] transition-transform group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="flex flex-col gap-4 border-t border-[var(--gridline)] px-4 pt-3 pb-4">{children}</div>
    </details>
  );
}

export function SubHeading({ children }: { children: React.ReactNode }) {
  return <p className="font-medium text-[var(--text-primary)]">{children}</p>;
}

export function NoteList({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 leading-relaxed">
      {items.map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
}

export const th = "px-2 py-1.5 text-right font-medium whitespace-nowrap text-[var(--text-muted)]";
export const thLeft = "px-2 py-1.5 text-left font-medium whitespace-nowrap text-[var(--text-muted)]";
export const td = "px-2 py-1.5 text-right whitespace-nowrap tabular-nums text-[var(--text-primary)]";
export const tdLeft = "px-2 py-1.5 text-left whitespace-nowrap text-[var(--text-secondary)]";

function monthLabel(month: string): string {
  return `${Number(month.slice(5, 7))}月`;
}

export function Badge() {
  return (
    <span className="rounded bg-white/20 px-2 py-0.5 text-xs font-medium text-white">{isDevDeployment() ? "DEV・参考" : "参考"}</span>
  );
}

/** 予測の記録の日時(2026-11-18、ユーザー指定で3つを分けて出す): 銀行明細の最終同期日・予測の計算日時・準備額(推計)の計算日時 */
export function recordTimes(record: ReferenceForecastRecord) {
  return {
    bankSyncedThrough: record.bankSyncedThrough ?? record.baseDate,
    cashComputedAt: forecastComputedAt(record),
    reserveComputedAt: record.reserveComputedAt ?? record.monthEndReserve?.fetchedAt ?? null,
    mode: computeModeLabel(record),
  };
}

function RecordCaption({ record }: { record: ReferenceForecastRecord }) {
  const t = recordTimes(record);
  return (
    <div className="flex flex-col gap-1 text-sm text-[var(--text-secondary)]">
      <ul className="flex flex-col gap-0.5">
        <li>{`予測の基準日：${record.baseDate}（起点残高の日。翌日から入出金を予測）`}</li>
        <li>{`銀行明細の最終同期日：${t.bankSyncedThrough}${
          record.unprocessedBank ? `（未処理の銀行明細 ${record.unprocessedBank.count}件、最も古いもの ${record.unprocessedBank.firstDate}。その前日を基準日とした）` : ""
        }`}</li>
        {unprocessedTimeDepositNote(record) && <li className="text-[var(--status-serious)]">{`注記：${unprocessedTimeDepositNote(record)}`}</li>}
        <li>{`予測の計算日時：${formatIsoMinute(t.cashComputedAt)}（${t.mode}、記録 ${record.derivedFrom ?? record.id}）`}</li>
        <li>{`準備額（推計）の計算日時：${t.reserveComputedAt ? formatIsoMinute(t.reserveComputedAt) : "—"}`}</li>
      </ul>
      <p>自動更新はしません。再計算すると新しい記録を追加し、過去の記録は残します（月末後に予測と実績を照合するため）。</p>
      <ReferenceForecastRecomputeButton />
    </div>
  );
}

/** 予測を計算した方法の表示名(2026-11-19、本番の再計算を追加) */
export function computeModeLabel(record: ReferenceForecastRecord): string {
  if (record.computeMode === "prodRecompute") return "本番の再計算";
  if (record.computeMode === "devRecompute") return "DEVの再計算";
  return "手動計算（ローカル）";
}

/**
 * 参考予測の記録がまだ無いとき(本番の最初など)の表示。再計算ボタンだけを出す(2026-11-19)。
 * 他の環境の記録は移さず、このデータベースのfreee・Salesforceのデータから新しく計算する
 */
export function ReferenceForecastEmptySection() {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="reference-cash-empty">
      <SectionBanner right={<Badge />}>
        <span id="reference-cash-empty">資金の参考予測</span>
      </SectionBanner>
      <p className="text-sm text-[var(--text-secondary)]">
        まだ計算した記録がありません。再計算すると、freee・Salesforceの最新データで資金予測・準備額・支払見込額を計算し、記録として保存します（自動更新はしません）。
      </p>
      <ReferenceForecastRecomputeButton />
    </section>
  );
}

/** "2026-11-17T09:14:06+09:00" → "2026-11-17 09:14" */
export function formatIsoMinute(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

/** データを取得できず含められていない支出(慎重ケースの未登録外注など)。0円と区別して表示する */
function MissingOutflows({ c }: { c: ReferenceCashCase }) {
  if (!c.missingOutflows?.length) return null;
  return (
    <span className="block text-xs font-normal text-[var(--status-serious)]">
      {`必要な支出を含められていません（金額は実際より多い可能性）：${c.missingOutflows.join("／")}`}
    </span>
  );
}

/** 経理資料との比較用残高(2026-12-11 Phase 5)。予測残高から納税用とみられる口座の基準日の残高を一律に引いた参考値 */
/**
 * 予測期間の後〜翌営業日の支払(補足。2026-12-11 Phase 6)。予測の最終日が休業日で翌月初へずれる支払を、
 * 予測期間の境界で見えなくしないよう表に添える。月末の残高・最低残高には入れていない
 */
export function AfterWindowNote({ cases }: { cases: ReferenceCashCase[] }) {
  const rows = cases.filter((c) => c.afterWindow);
  if (rows.length === 0 || rows.every((c) => c.afterWindow!.items.length === 0)) return null;
  const a0 = rows[0].afterWindow!;
  const range = a0.from === a0.through ? formatMonthDay(a0.through) : `${formatMonthDay(a0.from)}〜${formatMonthDay(a0.through)}`;
  const std = rows.find((c) => c.id === "standard")?.afterWindow;
  return (
    <div className="flex flex-col gap-1">
      <SubHeading>{`予測期間の後の支払（補足：${range}、翌営業日まで）`}</SubHeading>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft}>ケース</th>
              <th className={th}>{`${range}の支払`}</th>
              <th className={th}>支払後の参考残高</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={`aw-${c.id}`} className="border-b border-[var(--gridline)]">
                <td className={tdLeft}>{c.label}</td>
                <td className={td}>{formatYenInt(c.afterWindow!.total).replace(/円$/, "")}</td>
                <td className={td}>{formatYenInt(c.afterWindow!.balanceAfter).replace(/円$/, "")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        予測期間の最終日が休業日などで、翌月初に引き落とされる・振り込む支払です。上の月末の残高・日末最低には入れていません（予測期間の境界で支払が見えなくならないよう補足として表示）。慎重ケースは、翌月にずれる支払を月内の最終営業日に置くため、ここには通常出ません。
      </p>
      {std && std.items.length > 0 && (
        <DetailsBox summary="内訳（標準ケース）">
          <NoteList items={std.items.map((x) => `${formatMonthDay(x.date)} ${x.cat.replace(/^出金:/, "")} ${formatYenInt(-x.amount)}${x.shiftedFrom ? `（期日${formatMonthDay(x.shiftedFrom)}）` : ""}：${x.basis}`)} />
        </DetailsBox>
      )}
    </div>
  );
}

function ComparisonBalances({ record, cases, months }: { record: ReferenceForecastRecord; cases: ReferenceCashCase[]; months: string[] }) {
  const cmp = record.cash.comparison;
  if (!cmp || cmp.excludedAccounts.length === 0) return null;
  const v = (n: number) => formatYenInt(n - cmp.total).replace(/円$/, "");
  return (
    <div className="flex flex-col gap-1">
      <SubHeading>経理資料との比較用残高（参考）</SubHeading>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft}>ケース</th>
              {months.map((m) => (
                <th key={`ce-${m}`} className={th}>{`${monthLabel(m)}末`}</th>
              ))}
              {months.map((m) => (
                <th key={`cl-${m}`} className={th}>{`${monthLabel(m)}の日末最低`}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cases.map((c) => (
              <tr key={`c-${c.id}`} className="border-b border-[var(--gridline)]">
                <td className={tdLeft}>{c.label}</td>
                {c.months.map((m) => (
                  <td key={`ce-${m.month}`} className={td}>
                    {v(m.end)}
                  </td>
                ))}
                {c.months.map((m) => (
                  <td key={`cl-${m.month}`} className={td}>
                    {`${v(m.minEndOfDay.amount)}（${formatMonthDay(m.minEndOfDay.date)}）`}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        {`上の予測から ${cmp.excludedAccounts.map((a) => `${a.name}（基準日の残高 ${formatYenInt(a.balanceAtBase)}）`).join("・")} を差し引いた値。${cmp.rule}。経理資料と比べるための参考で、経理資料に合わせる補正ではありません。`}
      </p>
    </div>
  );
}

/** 照合保留(予測に加えていない入金予定)の入金予定月別・理由別(2026-12-11 Phase 5) */
function HoldByMonth({ record }: { record: ReferenceForecastRecord }) {
  const m = record.matching;
  if (!m.holdByMonth || m.holdByMonth.length === 0) return null;
  const total = m.holdByMonth.reduce((a, x) => a + x.amount, 0);
  return (
    <DetailsBox summary={`照合保留（予測に加えていない入金予定）：${m.holdByMonth.reduce((a, x) => a + x.count, 0)}件・${formatYenInt(total)}（入金予定月別・理由別）`}>
      <div className="overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft}>入金予定月</th>
              <th className={th}>件数</th>
              <th className={th}>税込</th>
            </tr>
          </thead>
          <tbody>
            {m.holdByMonth.map((x) => (
              <tr key={`hm-${x.month}`} className="border-t border-[var(--gridline)]">
                <td className={tdLeft}>{monthLabel(x.month)}</td>
                <td className={td}>{x.count}</td>
                <td className={td}>{formatYenInt(x.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <SubHeading>理由別（1件が複数の理由に入ることがあります）</SubHeading>
      <div className="overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft}>入金予定月</th>
              <th className={thLeft}>判定</th>
              <th className={thLeft}>理由</th>
              <th className={th}>件数</th>
              <th className={th}>税込</th>
            </tr>
          </thead>
          <tbody>
            {(m.holdByMonthReason ?? []).map((x) => (
              <tr key={`hr-${x.month}-${x.class}-${x.reason}`} className="border-t border-[var(--gridline)]">
                <td className={tdLeft}>{monthLabel(x.month)}</td>
                <td className={tdLeft}>{x.class}</td>
                <td className={tdLeft}>{x.reason}</td>
                <td className={td}>{x.count}</td>
                <td className={td}>{formatYenInt(x.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[var(--text-muted)]">照合保留はfreeeとSalesforceの対応を確定できないため、どのケースの予測残高にも入れていません（入金されれば残高は増える側）。</p>
    </DetailsBox>
  );
}

/** 確度の表示順(採用順位。2026-12-11) */
const CONFIDENCE_ROWS = ["確定実績", "確定予定", "最新情報からの算出", "SF予定情報", "過去実績による推計"] as const;

/** 重複として置かなかった予定(標準・慎重)。同じ取引を2つのデータから数えないために除いたもの */
function DedupeSkips({ record }: { record: ReferenceForecastRecord }) {
  const d = record.cash.checks.dedupe;
  if (!d) return null;
  const rows = d.skipped.filter((x) => (MAIN_CASH_CASE_IDS as readonly string[]).includes(x.case));
  const caseLabel = (id: string) => record.cash.cases.find((c) => c.id === id)?.label ?? id;
  return (
    <div className="flex flex-col gap-1">
      <SubHeading>確度の順位と、重複として除いた予定</SubHeading>
      <p className="text-xs text-[var(--text-muted)]">
        {`採用順位：${d.confidenceOrder.join(" ＞ ")}。同じ取引を2つのデータから数えないよう、上位のデータがあるものは下位から置かない（ID、または種類・対象期間・取引先・金額で判定）。`}
        {d.collisions.length > 0 ? `同じ取引を2回置いた可能性：${d.collisions.length}件（要確認）` : "同じ取引を2回置いたもの：なし"}
      </p>
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr>
                <th className={tdLeft}>ケース・月</th>
                <th className={tdLeft}>除いた予定</th>
                <th className={tdLeft}>理由</th>
                <th className={td}>件数</th>
                <th className={td}>金額</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x, i) => (
                <tr key={`d-${i}`} className="border-t border-[var(--gridline)]">
                  <td className={tdLeft}>{`${caseLabel(x.case)} ${monthLabel(x.month)}`}</td>
                  <td className={tdLeft}>{x.label}</td>
                  <td className={tdLeft}>{x.reason}</td>
                  <td className={td}>{x.count}</td>
                  <td className={td}>{formatYenDelta(x.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const missingMark = (c: ReferenceCashCase) => (c.missingOutflows?.length ? "（未取得の支出あり）" : "");

function CaseBreakdown({ c }: { c: ReferenceCashCase }) {
  return (
    <div className="flex flex-col gap-1">
      <SubHeading>{c.label}</SubHeading>
      <MissingOutflows c={c} />
      {c.months.map((m) => (
        <div key={m.month} className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <caption className="py-1 text-left text-[var(--text-muted)]">
              {`${monthLabel(m.month)}：${formatYenInt(m.start)} → ${formatYenInt(m.end)}（増減 ${formatYenDelta(m.end - m.start)}）`}
            </caption>
            <tbody>
              {CONFIDENCE_ROWS.filter((k) => m.byConfidence?.[k] !== undefined).map((k) => (
                <tr key={`q-${k}`} className="border-t border-[var(--gridline)]">
                  <td className={tdLeft}>{`確度：${k}`}</td>
                  <td className={td}>{formatYenDelta(m.byConfidence?.[k] ?? 0)}</td>
                </tr>
              ))}
              {Object.entries(m.byBasis).map(([k, v]) => (
                <tr key={`b-${k}`} className="border-t border-[var(--gridline)]">
                  <td className={tdLeft}>{`根拠：${k}`}</td>
                  <td className={td}>{formatYenDelta(v)}</td>
                </tr>
              ))}
              {Object.entries(m.byCategory).map(([k, v]) => (
                <tr key={`c-${k}`} className="border-t border-[var(--gridline)]">
                  <td className={`${tdLeft} text-[var(--text-muted)]`}>{`分類：${k}`}</td>
                  <td className={td}>{formatYenDelta(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

/** 財務・資金繰りタブ: 資金の参考予測(当座・普通預金、基準日の月と翌月) */
export function ReferenceCashForecastSection({ record }: { record: ReferenceForecastRecord }) {
  const mainCases = MAIN_CASH_CASE_IDS.map((id) => record.cash.cases.find((c) => c.id === id)).filter(
    (c): c is ReferenceCashCase => c !== undefined
  );
  const otherCases = record.cash.cases.filter((c) => !(MAIN_CASH_CASE_IDS as readonly string[]).includes(c.id));
  const months = mainCases[0]?.months.map((m) => m.month) ?? [];
  const chk = record.cash.checks;
  const pay = chk.payrollDecember;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="reference-cash-forecast">
      <SectionBanner right={<Badge />}>
        <span id="reference-cash-forecast">資金の参考予測（当座・普通預金）</span>
      </SectionBanner>
      <RecordCaption record={record} />
      <p className="text-sm text-[var(--text-secondary)]">単位：円。▲はマイナス。</p>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft}>ケース</th>
              {months.map((m) => (
                <th key={`e-${m}`} className={th}>{`${monthLabel(m)}末`}</th>
              ))}
              {months.map((m) => (
                <th key={`l-${m}`} className={th}>{`${monthLabel(m)}の日末最低`}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {mainCases.map((c) => (
              <tr key={c.id} className="border-b border-[var(--gridline)]">
                <td className={`${tdLeft.replace("whitespace-nowrap", "whitespace-normal")} font-medium text-[var(--text-primary)]`}>
                  {c.label}
                  <MissingOutflows c={c} />
                </td>
                {c.months.map((m) => (
                  <td key={`e-${m.month}`} className={`${td} font-semibold`}>
                    {formatYenInt(m.end).replace(/円$/, "")}
                    {c.missingOutflows?.length ? <span className="text-[var(--status-serious)]">※</span> : null}
                  </td>
                ))}
                {c.months.map((m) => (
                  <td key={`l-${m.month}`} className={td}>
                    {`${formatYenInt(m.minEndOfDay.amount).replace(/円$/, "")}（${formatMonthDay(m.minEndOfDay.date)}）`}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm text-[var(--text-secondary)]">
        {`起点 ${formatYenInt(record.cash.startBalance)}（${record.baseDate}）。ケースの違いは条件を置き換えた比較で、予測の幅（上限・下限）ではありません。定期預金・現金は含みません。`}
      </p>
      <AfterWindowNote cases={record.cash.cases} />
      <ComparisonBalances record={record} cases={mainCases} months={months} />
      <HoldByMonth record={record} />

      <DetailsBox summary="根拠・推計・限界">
        <SubHeading>根拠</SubHeading>
        <NoteList items={record.notes.basis} />
        <SubHeading>推計・仮定</SubHeading>
        <NoteList items={record.notes.estimates} />
        <SubHeading>限界</SubHeading>
        <NoteList items={record.notes.limits} />
      </DetailsBox>

      <DetailsBox summary="確認した数値（自社振替・一括振込・給与明細・年末・支払先行を仮定した参考最低残高）">
        <NoteList
          items={[
            `自社振替（基準日の月の1日〜基準日の出金）：振替記録で確認 ${chk.ownTransfers.confirmed ?? 0}件／保留 ${chk.ownTransfers.pending ?? 0}件`,
            ...chk.bulkReference.map(
              (r) =>
                `${formatMonthDay(r.date)}の月末一括振込 ${formatYenInt(r.bulk)}：同日の外注・一般経費の支払 ${formatYenInt(r.bulkClassesTotal)}`
            ),
            chk.excludedFromBulk.length === 0
              ? "一括振込の推計で、分類が違うため差し引かなかった登録済み支払：なし"
              : `一括振込の推計で、分類が違うため差し引かなかった登録済み支払：${chk.excludedFromBulk
                  .map((x) => `${x.case} ${x.month} ${x.class} ${formatYenInt(x.amount)}`)
                  .join("、")}`,
            pay
              ? `${months[1] ? monthLabel(months[1]) : "翌月"}の給与明細：${pay.count}件（確定 ${pay.fixed}件、勤怠0日 ${pay.workedZero}件、${pay.calculatedAt}計算）、振込額 ${formatYenInt(pay.transfer)}、経費精算 ${formatYenInt(pay.expense)}`
              : `${months[1] ? monthLabel(months[1]) : "翌月"}の給与明細：未作成`,
            `12/31予定の入金：Salesforce追加 ${formatYenInt(record.cash.dec31Receipts.sfAdded)}（標準で採用する種類 ${formatYenInt(record.cash.dec31Receipts.sfAddedStandardKinds)}）／freee未決済 ${formatYenInt(record.cash.dec31Receipts.freeeUnsettled)}`,
            ...otherCases.map(
              (c) =>
                `${c.label}${missingMark(c)}：${c.months.map((m) => `${monthLabel(m.month)}末 ${formatYenInt(m.end)}・日末最低 ${formatYenInt(m.minEndOfDay.amount)}（${formatMonthDay(m.minEndOfDay.date)}）`).join("／")}`
            ),
            ...mainCases.map(
              (c) => `${c.label}：支払先行を仮定した参考最低残高（同じ日の出金がすべて入金より先に起きたと仮定、当座・普通） ${c.months.map((m) => `${monthLabel(m.month)} ${formatYenInt(m.minIntraday)}`).join("／")}`
            ),
          ]}
        />
      </DetailsBox>

      <DetailsBox summary="入金照合（Salesforce案件とfreee売上取引）">
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)]">
                <th className={thLeft}>判定</th>
                <th className={th}>件数</th>
                <th className={th}>税込</th>
              </tr>
            </thead>
            <tbody>
              {record.matching.byClass.map((x) => (
                <tr key={x.label} className="border-t border-[var(--gridline)]">
                  <td className={tdLeft}>{x.label}</td>
                  <td className={td}>{x.count}</td>
                  <td className={td}>{formatYenInt(x.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <SubHeading>曖昧なもの（理由別、1件が複数の理由に入ることがあります）</SubHeading>
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)]">
                <th className={thLeft}>判定</th>
                <th className={thLeft}>理由</th>
                <th className={th}>件数</th>
                <th className={th}>税込</th>
              </tr>
            </thead>
            <tbody>
              {record.matching.ambiguous.map((x) => (
                <tr key={`${x.class}-${x.reason}`} className="border-t border-[var(--gridline)]">
                  <td className={tdLeft}>{x.class}</td>
                  <td className={tdLeft}>{x.reason}</td>
                  <td className={td}>{x.count}</td>
                  <td className={td}>{formatYenInt(x.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          {`「freee採用」の曖昧なものは、freeeの未決済額をそのまま使うため予測額には影響しません。「判定保留（曖昧）」は予測に加えていません。freeeの未決済でSalesforceと照合されなかったもの ${record.matching.freeeUnmatchedUnsettled.count}件・${formatYenInt(record.matching.freeeUnmatchedUnsettled.amount)} はfreeeの値を使っています。`}
        </p>
      </DetailsBox>

      <DetailsBox summary="ケース・月ごとの内訳（確度別・根拠別・分類別）">
        <DedupeSkips record={record} />
        {record.cash.cases.map((c) => (
          <CaseBreakdown key={c.id} c={c} />
        ))}
      </DetailsBox>
    </section>
  );
}

/** 業績・採算タブ: 損益の仮定別の参考試算(A〜C)。予測の上限・下限ではない */
/**
 * 損益の参考試算の計算日時・対象(2026-11-18)。DEVの再計算(資金)では損益を再計算せず、元の記録の値を引き継ぐため、
 * 資金の計算日時ではなく、損益を計算した記録の日時・基準日を出す。記録IDは「基準日_計算日時(YYYYMMDDTHHMMSS)」
 */
export function plTimes(record: ReferenceForecastRecord): { recordId: string; baseDate: string; computedAt: string; carried: boolean } {
  const id = record.plCarriedFrom ?? record.id;
  const m = id.match(/^(\d{4}-\d{2}-\d{2})_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  const carried = !!record.plCarriedFrom && record.plCarriedFrom !== record.id;
  if (!carried || !m) return { recordId: record.id, baseDate: record.baseDate, computedAt: formatIsoMinute(record.createdAt), carried: false };
  return { recordId: id, baseDate: m[1], computedAt: `${m[2]}-${m[3]}-${m[4]} ${m[5]}:${m[6]}`, carried: true };
}

const yenPl = (v: number) => (v < 0 ? `▲${Math.abs(Math.round(v)).toLocaleString("ja-JP")}` : Math.round(v).toLocaleString("ja-JP"));

export function ReferencePlSection({ record }: { record: ReferenceForecastRecord }) {
  const scenarios = record.pl.scenarios;
  const t = plTimes(record);
  const months = scenarios[0]?.months.map((m) => m.month) ?? [];
  const plLimits = record.notes.limits.filter((t) => t.includes("損益") || t.includes("PDF"));
  if (scenarios.length === 0) {
    // 損益の参考試算はローカルの手動計算で作る。画面の再計算では作らないため、引き継ぐ記録が無ければ未計算(2026-11-19)
    return (
      <section className="flex flex-col gap-3" aria-labelledby="reference-pl">
        <SectionBanner right={<Badge />}>
          <span id="reference-pl">損益の参考試算（仮定別、9〜12月の経常利益）</span>
        </SectionBanner>
        <p className="text-sm text-[var(--text-secondary)]">
          {`未計算です（記録 ${record.id}）。損益の参考試算はローカルの手動計算で作り、資金の参考予測の再計算では作りません。`}
        </p>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-3" aria-labelledby="reference-pl">
      <SectionBanner right={<Badge />}>
        <span id="reference-pl">損益の参考試算（仮定別、9〜12月の経常利益）</span>
      </SectionBanner>
      <ul className="flex flex-col gap-0.5 text-sm text-[var(--text-secondary)]">
        <li>{`損益の参考試算の計算日時：${t.computedAt}（記録 ${t.recordId}、freeeの基準日 ${t.baseDate}）`}</li>
        <li>資金の参考予測の再計算では更新されません（損益は再計算せず、上の記録の値を表示しています）。</li>
        {t.carried && (
          <li className="text-[var(--status-serious)]">古い参考試算です。計算後の実績を反映していないため、最新の損益予測ではありません（経営サマリーの予測にも使いません）。</li>
        )}
      </ul>
      <p className="text-sm text-[var(--text-secondary)]">単位：円。▲はマイナス。</p>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)]">
              <th className={thLeft}>仮定</th>
              {months.map((m) => (
                <th key={m} className={th}>
                  {monthLabel(m)}
                </th>
              ))}
              <th className={th}>累計</th>
            </tr>
          </thead>
          <tbody>
            {scenarios.map((s) => (
              <tr key={s.id} className="border-b border-[var(--gridline)]">
                <td className={`${tdLeft} font-medium text-[var(--text-primary)]`}>{`${s.id}：${s.label}`}</td>
                {s.months.map((m) => (
                  <td key={m.month} className={td}>
                    {yenPl(m.ordinaryProfit)}
                  </td>
                ))}
                <td className={`${td} font-semibold`}>{yenPl(s.cumulative.ordinaryProfit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm text-[var(--text-secondary)]">
        {`仮定を変えた参考試算で、予測の上限・下限ではありません（推計）。基準日 ${t.baseDate} 時点のfreeeの帳簿から計算しています。月ごとの根拠は下の詳細欄にあります。`}
      </p>
      <DetailsBox summary="根拠・推計・限界（損益）">
        <SubHeading>限界</SubHeading>
        <NoteList items={plLimits} />
        <SubHeading>月ごとの根拠</SubHeading>
        {scenarios.map((s) => (
          <div key={s.id} className="flex flex-col gap-1">
            <p className="text-[var(--text-primary)]">{`${s.id}：${s.label}（9〜12月の売上高 ${formatYenInt(s.cumulative.revenue)}）`}</p>
            <ul className="list-disc space-y-1 pl-5 leading-relaxed">
              {s.months.map((m) => (
                <li key={m.month}>
                  {`${monthLabel(m.month)}：売上高 ${formatYenInt(m.revenue)}・粗利 ${formatYenInt(m.grossProfit)}${
                    m.wipChange !== null ? `・仕掛品増減 ${formatYenDelta(m.wipChange)}` : ""
                  }。${m.basis}`}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </DetailsBox>
    </section>
  );
}
