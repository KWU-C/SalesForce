/**
 * 法人税等(所得にかかる分)の準備額の概算(2026-12-11 Phase 6)。
 *
 * 法令の標準税率による概算で、申告書の計算ではない。次のものは含めない(含められない):
 *   別表の加算・減算(交際費・寄附金・引当金など)、税額控除、超過課税、事業税の損金算入の時期、外形標準課税、繰越欠損金の使用制限
 * 係数(税率)は法令の値で、経理資料の数値に合わせる調整はしない。答え合わせ(納付の実績)で差を確認してから見直す。
 *
 * 税率(中小法人: 資本金1億円以下。2026年度の標準税率):
 *   法人税       年800万円以下の部分 15%、超える部分 23.2%
 *   地方法人税   法人税額の 10.3%
 *   法人住民税   法人税割 法人税額の 7.0%(道府県民税 1.0%＋市町村民税 6.0%)
 *   事業税       所得割 年400万円以下 3.5%、400万〜800万円 5.3%、800万円超 7.0%
 *   特別法人事業税 事業税(所得割)の 37%
 *   年の区分(800万円・400万円)は期の月数で按分する(期首から月末までの経過月数)
 */

export const CORPORATE_TAX_RATES = {
  corporate: { low: 0.15, high: 0.232, threshold: 8_000_000 },
  localCorporate: 0.103,
  inhabitantOnCorporate: 0.07,
  enterprise: [
    { upTo: 4_000_000, rate: 0.035 },
    { upTo: 8_000_000, rate: 0.053 },
    { upTo: Infinity, rate: 0.07 },
  ],
  specialEnterprise: 0.37,
} as const;

export interface IncomeTaxEstimate {
  taxable: number;
  corporate: number;
  localCorporate: number;
  inhabitant: number;
  enterprise: number;
  specialEnterprise: number;
  total: number;
}

/** 課税所得(概算)と経過月数から、所得にかかる税の合計を概算する(円未満切り捨て) */
export function estimateIncomeTax(taxable: number, months: number): IncomeTaxEstimate {
  const r = CORPORATE_TAX_RATES;
  const t = Math.max(0, Math.floor(taxable));
  const scale = Math.max(1, Math.min(12, months)) / 12;
  const th = r.corporate.threshold * scale;
  const corporate = Math.floor(Math.min(t, th) * r.corporate.low + Math.max(0, t - th) * r.corporate.high);
  let enterprise = 0;
  let lower = 0;
  for (const b of r.enterprise) {
    const upper = b.upTo === Infinity ? Infinity : b.upTo * scale;
    if (t > lower) enterprise += (Math.min(t, upper) - lower) * b.rate;
    lower = upper;
  }
  enterprise = Math.floor(enterprise);
  const localCorporate = Math.floor(corporate * r.localCorporate);
  const inhabitant = Math.floor(corporate * r.inhabitantOnCorporate);
  const specialEnterprise = Math.floor(enterprise * r.specialEnterprise);
  return { taxable: t, corporate, localCorporate, inhabitant, enterprise, specialEnterprise, total: corporate + localCorporate + inhabitant + enterprise + specialEnterprise };
}

/**
 * 繰越欠損金の目安: 過去の期の税引前損益(会計の値)を古い順に積み上げ、利益で使った残り。
 * 会計の損益と税務の所得は一致しないため目安。取得できない期(0円ちょうども含む)があれば、その前の分は分からない(unknownBefore に記録)
 */
export function lossCarryforward(priorPreTaxIncomes: Record<string, number | null>): { amount: number; fromYears: string[]; unknownBefore: string | null } {
  const years = Object.keys(priorPreTaxIncomes).sort();
  let cf = 0;
  const from: string[] = [];
  let unknownBefore: string | null = null;
  for (const y of years) {
    const v = priorPreTaxIncomes[y];
    // 0円ちょうどは、freeeにその期の仕訳が無い(freee導入前)ことが多いため不明として扱う
    if (v === null || v === undefined || v === 0) {
      unknownBefore = y;
      cf = 0;
      from.length = 0;
      continue;
    }
    if (v < 0) {
      cf += -v;
      from.push(y);
    } else cf = Math.max(0, cf - v);
  }
  return { amount: cf, fromYears: cf > 0 ? from : [], unknownBefore };
}
