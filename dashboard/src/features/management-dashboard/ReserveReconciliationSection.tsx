import { SectionBanner } from "./SectionBanner";
import { DetailsBox, NoteList, SubHeading, td, tdLeft, th, thLeft } from "./ReferenceForecastSections";
import { formatYenInt, type ReferenceForecastRecord } from "./referenceForecast";
import type { ReserveReconciliationEntry } from "./referenceForecastEngine/reserveReconciliation";

function yen(v: number | null): string {
  return v === null ? "—" : formatYenInt(v).replace(/円$/, "");
}

function pct(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  const p = Math.round(v * 1000) / 10;
  return `${p > 0 ? "+" : p < 0 ? "▲" : ""}${Math.abs(p).toFixed(1)}%`;
}

/** 同じ支払・同じ準備額の計算方法の版の照合は、最も新しい記録(支払に近い推計)を代表にする */
function latestByEventAndMethod(entries: ReserveReconciliationEntry[]): ReserveReconciliationEntry[] {
  const by = new Map<string, ReserveReconciliationEntry>();
  for (const e of entries) {
    const k = `${e.eventId}\u0000${e.recordReserveMethod}`;
    const cur = by.get(k);
    if (!cur || cur.recordCreatedAt < e.recordCreatedAt) by.set(k, e);
  }
  return [...by.values()].sort((a, b) => (a.actualDate < b.actualDate ? 1 : a.actualDate > b.actualDate ? -1 : a.recordReserveMethod < b.recordReserveMethod ? -1 : 1));
}

/**
 * 納税・賞与の準備額・支払予定の答え合わせ(2026-12-11 Phase 6)。推計の記録と freee の実績を比べ、差額・誤差率・要因を示す。
 * 経営判断(賞与の支給月数の変更)による差は、推計ロジックの誤差と分けて表示する
 */
export function ReserveReconciliationSection({ record }: { record: ReferenceForecastRecord | null }) {
  const r = record?.reserveReconciliation;
  if (!record || !r) return null;
  const rows = latestByEventAndMethod(r.entries);
  const methods = new Set(r.entries.map((e) => e.recordReserveMethod));
  return (
    <div className="flex flex-col gap-3">
      <SectionBanner>納税・賞与の準備額の答え合わせ（推計と実績）</SectionBanner>
      <p className="text-sm text-[var(--text-secondary)]">
        {`過去の予測記録の推計（賞与の見込額・納税の支払予定）を、その後にfreeeで確認できた支払の実績と比べます。照合した組 ${r.entries.length}件（記録の計算方法 ${[...methods].join("・") || "—"}）。照合の記録は追加だけで、過去の推計は書き換えません。係数は自動では変えません。`}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">照合できる組はまだありません（推計の記録より後に確定した支払がない）。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border-hairline)]">
                <th className={thLeft}>支払（実績）</th>
                <th className={thLeft}>推計の記録（計算方法）</th>
                <th className={th}>推計</th>
                <th className={th}>実績</th>
                <th className={th}>差（実績−推計）</th>
                <th className={th}>誤差率</th>
                <th className={th}>経営判断を除いた誤差率</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-b border-[var(--gridline)]">
                  <td className={tdLeft}>{`${e.label}（${e.actualDate}）`}</td>
                  <td className={tdLeft}>{`${e.recordBaseDate}基準（${e.recordReserveMethod}）`}</td>
                  <td className={td}>{yen(e.estimate)}</td>
                  <td className={td}>{yen(e.actualAmount)}</td>
                  <td className={td}>{yen(e.diff)}</td>
                  <td className={td}>{pct(e.errorRate)}</td>
                  <td className={td}>{pct(e.logicErrorRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 0 && (
        <DetailsBox summary="差の要因（推計ロジック／経営判断・制度変更／未判定）">
          {rows.map((e) => (
            <div key={`f-${e.id}`} className="flex flex-col gap-1">
              <SubHeading>{`${e.label} ← ${e.recordBaseDate}基準の記録（${e.recordReserveMethod}、${e.estimateStatus}）`}</SubHeading>
              <NoteList
                items={[
                  `実績：${e.actualSource}`,
                  ...e.factors.map((f) => `${f.label}：${yen(f.amount)}（${f.cause}）${f.note ? `　${f.note}` : ""}`),
                ]}
              />
            </div>
          ))}
        </DetailsBox>
      )}
      {r.backtest.length > 0 && (
        <DetailsBox summary="バックテスト（過去の支払を、その時点のfreeeの値から推計し直した比較）">
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border-hairline)]">
                  <th className={thLeft}>対象</th>
                  <th className={thLeft}>方法</th>
                  <th className={th}>推計</th>
                  <th className={th}>実績</th>
                  <th className={th}>誤差率</th>
                  <th className={th}>経営判断を除いた誤差率</th>
                </tr>
              </thead>
              <tbody>
                {r.backtest.flatMap((b) =>
                  b.estimates.map((x, i) => (
                    <tr key={`bt-${b.kind}-${b.target}-${i}`} className="border-b border-[var(--gridline)]">
                      <td className={tdLeft}>{i === 0 ? `${b.kind}（${b.target}）` : ""}</td>
                      <td className={tdLeft}>{x.method}</td>
                      <td className={td}>{yen(x.amount)}</td>
                      <td className={td}>{yen(b.actual)}</td>
                      <td className={td}>{pct(x.errorRate)}</td>
                      <td className={td}>{pct(x.logicErrorRate)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <NoteList
            items={r.backtest.flatMap((b) => [
              `${b.kind}（${b.target}）：${b.note}`,
              ...b.factors.map((f) => `　${f.label}：${yen(f.amount)}（${f.cause}）`),
            ])}
          />
        </DetailsBox>
      )}
      <DetailsBox summary="照合の方法と限界">
        <NoteList items={[`照合の方法の版：${r.method}／準備額の計算方法の版（今回）：${r.reserveMethod}`, ...r.limits]} />
      </DetailsBox>
    </div>
  );
}
