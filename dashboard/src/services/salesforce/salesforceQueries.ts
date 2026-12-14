/**
 * Process__cに対するSOQL組み立て。
 *
 * 「受注」の定義は受注日＋受注確度A＋受注確定フェーズ（受注・納品・請求・入金）、
 * 「完了」の定義は請求日＋受注確度A＋受注確定フェーズ。
 * 2026-08-17にユーザーが「受注確定分＝受注・納品・請求・入金を全て含む、
 * 確度A（80〜100%）のみ」として確定していたが、実装が失注除外のみだったため
 * 受注日/請求日が入力済みの「提案」「見積」が混入し、パイプライン一覧(提案・見積)と
 * 二重計上になっていた（ユーザー指摘、2026-10-01に修正。完了・推定負荷率も同じ条件に統一）。
 * ここでは組み立てのみ行い、実行はsalesforceClient.query()に委ねる。
 */

/** 受注確定フェーズ。「提案」「見積」(パイプライン一覧側)と「失注」を含めない */
export const CONFIRMED_PHASE_CLAUSE = "phase__c IN ('受注','納品','請求','入金')";

/**
 * 対象CR一覧は事業期によって変わる（48・49期はCR1〜3、50期以降はCR1〜4、
 * ユーザー確定2026-09-01。domain/types.tsのgetConcreteCrIdsForTerm参照）。
 * ここではハードコードせず、呼び出し側(salesforceSalesProgressDataSource.ts)から
 * 事業期に応じたCR一覧を受け取る。
 */
export function crInClause(crIds: readonly string[]): string {
  return crIds.map((id) => `'${id}'`).join(",");
}

/** 受注進捗（月別・CRごとの集計） */
export function buildOrderProgressQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c crId, CALENDAR_MONTH(juchuubi__c) mo,
    SUM(uriagegoukei__c) sales, SUM(arari__c) grossProfit
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchuubi__c != null
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND juchuubi__c >= ${dateRange.start} AND juchuubi__c <= ${dateRange.end}
    GROUP BY bumonna__c, CALENDAR_MONTH(juchuubi__c)`;
}

/** 完了進捗（月別・CRごとの集計） */
export function buildCompletedProgressQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c crId, CALENDAR_MONTH(seikyuubi__c) mo,
    SUM(uriagegoukei__c) sales, SUM(arari__c) grossProfit
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND seikyuubi__c >= ${dateRange.start} AND seikyuubi__c <= ${dateRange.end}
    GROUP BY bumonna__c, CALENDAR_MONTH(seikyuubi__c)`;
}

/**
 * CR別の完了粗利の通年合計(注力クライアントタブのCRタブで、CRの年間目標と並べる。ユーザー指示2026-12-14)。
 * 条件は完了進捗(buildCompletedProgressQuery)と同じで、請求日が当期内なら当月より後(請求予定)も含める
 * (注力クライアントの完了粗利と同じ「通年」の基準)。
 */
export function buildCompletedGrossProfitByCrQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c crId, SUM(arari__c) grossProfit
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND seikyuubi__c >= ${dateRange.start} AND seikyuubi__c <= ${dateRange.end}
    GROUP BY bumonna__c`;
}

/** 年間目標（SalesTarget__c、事業期ごとに1レコード） */
/**
 * CR1〜4TargetGrossProfit__cはCR別の目標粗利内訳（任意項目、ユーザー確定2026-09-01）。
 * 未設定(null)のCRは呼び出し側で会社目標の均等按分にフォールバックする。
 */
export function buildSalesTargetQuery(term: number): string {
  return `SELECT TargetSales__c, TargetGrossProfit__c,
    CR1TargetGrossProfit__c, CR2TargetGrossProfit__c, CR3TargetGrossProfit__c, CR4TargetGrossProfit__c
    FROM SalesTarget__c WHERE Term__c = ${term} LIMIT 1`;
}

/**
 * 受注/完了 クライアント別粗利ランキング用の明細取得（CR×クライアント別に
 * アプリ側で集計する。SOQL側ではGROUP BYしない）。
 *
 * 重要な制約: ダッシュボード連携ユーザーのユーザーライセンスは
 * 「Salesforce Integration」で、Account等の標準オブジェクトへは
 * プラットフォーム制約で一切アクセスできない（2026-08-24確認、権限セットの
 * 追加設定では回避不可）。そのためAccountへの参照(kuraiantomei__c)は使わず、
 * 同じ値をProcess__c上に実体化した数式フィールドclientName__c
 * （kuraiantomei__r.Name、帳票用）を使う。ただしclientName__cはSOQLの
 * GROUP BY対象にできない仕様のため、明細行のまま取得しアプリ側
 * （repositories/clientRanking.ts）で合算する。
 *
 * 現状クライアント名(文字列)でしか名寄せできず、Account Idのような安定した
 * 識別子は使えない（同名クライアントがあれば合算されてしまう）。
 *
 * 「今期新規」判定用にclientGroupName__c（kuraiantomei__r.kuraiantogurupumei__c、
 * clientName__cと同じ発想の橋渡し用数式フィールド、2026-08-24追加）も取得する。
 * Process__c側のobjectPermissions.viewAllFields=trueが既存フィールド同様に
 * 適用されるため、追加の権限設定は不要だった（実機確認済み）。
 *
 * 列エイリアスは付けない: SOQLではGROUP BYを伴わない非集計クエリで
 * フィールドエイリアシングを使うと"only aggregate expressions use field
 * aliasing"エラーになる（2026-08-24、本番で実際に踏んだ）。レスポンスの
 * キーはフィールドAPI名(bumonna__c/clientName__c/clientGroupName__c/arari__c)
 * そのものになるため、呼び出し側でその名前のまま受け取る。
 */
export function buildOrderClientRankingQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c, clientName__c, clientGroupName__c, arari__c
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchuubi__c != null
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND juchuubi__c >= ${dateRange.start} AND juchuubi__c <= ${dateRange.end}`;
}

export function buildCompletedClientRankingQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c, clientName__c, clientGroupName__c, arari__c
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND seikyuubi__c >= ${dateRange.start} AND seikyuubi__c <= ${dateRange.end}`;
}

/**
 * 受注/完了 リーダー別粗利ランキング用の集計（CR×リーダーごと）。
 * rida__c(リーダー=Userへの参照)はkuraiantomei__c(Account)と違いライセンス
 * 制約を受けず、GROUP BYでの通常のフィールドエイリアシングも問題なく使える
 * （2026-08-24確認、集計クエリなのでaliasingは合法）。そのためクライアント
 * ランキングのような明細取得+アプリ側集計は不要で、通常の集計クエリで済む。
 */
export function buildOrderLeaderRankingQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c crId, rida__c leaderId, rida__r.Name leaderName, SUM(arari__c) grossProfit
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchuubi__c != null
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND juchuubi__c >= ${dateRange.start} AND juchuubi__c <= ${dateRange.end}
    GROUP BY bumonna__c, rida__c, rida__r.Name`;
}

export function buildCompletedLeaderRankingQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c crId, rida__c leaderId, rida__r.Name leaderName, SUM(arari__c) grossProfit
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND seikyuubi__c >= ${dateRange.start} AND seikyuubi__c <= ${dateRange.end}
    GROUP BY bumonna__c, rida__c, rida__r.Name`;
}

/**
 * 受注 商品区分別粗利集計（CR×商品区分ごと）。shohinkubun__c(商品区分)は通常の
 * picklistでrida__cと同様ライセンス制約もエイリアス制約も受けないため、
 * 通常の集計クエリで済む（クライアントランキングのような明細取得は不要）。
 */
export function buildOrderCategoryBreakdownQuery(
  dateRange: { start: string; end: string },
  crIds: readonly string[]
): string {
  return `SELECT bumonna__c crId, shohinkubun__c category, SUM(arari__c) grossProfit
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchuubi__c != null
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND juchuubi__c >= ${dateRange.start} AND juchuubi__c <= ${dateRange.end}
    GROUP BY bumonna__c, shohinkubun__c`;
}

/**
 * パイプライン案件一覧（Salesforceの実レポート WOM_CR1〜4 の内容を再現する、
 * 2026-09-11にsf CLIでreportDescribeを実際に取得し確認済み）。
 *
 * 4レポートとも共通: フェーズ「提案」「見積」（＝まだ受注確定していない案件）を
 * bumonna__c(CR)ごとに抽出。日付フィルタは持たない（レポート側もstandardDateFilterが
 * CUSTOM×start/end未設定＝常に全期間）ため、事業期・対象月の引数は取らない。
 *
 * LastModifiedDate(レポート上の列名「案件: 最終更新日」に相当、ユーザー確定、2026-09-16)
 * はレコード全体の最終更新日であり、memo__c欄の更新日限定ではないが、レポート原本の
 * 列もこのフィールドをそのまま指しているため同じ値を採用する。
 *
 * juchuubi__c(受注日)は未受注案件では受注予定日として入力されており、月別受注サマリー横の
 * 「受注確度A」(その月の受注予測のうち未確定分)の集計に使う(ユーザー確定、2026-10-01)。
 *
 * 除外フィルタのみCRごとに異なる（レポート原本の設定通り）:
 * - CR1/CR2/CR4: 案件名(Name)に'●'を含む行を除外（テスト・ダミー行の除外と推測）
 * - CR3: メモ(memo__c)が'失注予定'の行を除外。ただし`memo__c`はtextarea型で
 *   `filterable: false`（`sf sobject describe`で確認済み。レポート原本はレポート
 *   エンジン独自のフィルタ機構で実現しているが、生のSOQLのWHERE句には使えない
 *   ＝実際に本番相当データで試して`INVALID_FIELD: field 'memo__c' can not be
 *   filtered in a query call`エラーを確認した、2026-09-11）。そのためCR3だけ
 *   SOQL側では絞り込まず、取得後にアプリ側(`pipelineDeals.ts`の
 *   `excludeLostExpectedDeals`)で除外する
 */
export function buildPipelineDealsQuery(crId: string): string {
  const exclusionFilter = crId === "CR3" ? null : `AND (NOT Name LIKE '%●%')`;

  return `SELECT Id, Name, clientName__c, juchukakudo__c, arari__c, uriagegoukei__c, memo__c, juchuubi__c, LastModifiedDate
    FROM Process__c
    WHERE bumonna__c = '${crId}'
      AND phase__c IN ('提案','見積')
      ${exclusionFilter ?? ""}
    ORDER BY juchukakudo__c ASC, clientName__c ASC`;
}

/**
 * 推定負荷率（リソース、/resource）用の明細取得。
 *
 * 「受注」「完了」の集計クエリ(buildOrderProgressQuery/buildCompletedProgressQuery)とは
 * 別の独立したクエリで、既存の受注・完了・達成率・累計の集計ロジックには一切影響しない
 * （ユーザー確定、2026-09-18）。
 *
 * 対象: 受注確度A・受注確定フェーズ(受注・納品・請求・入金)・受注済み(juchuubi__c あり)・完了月(seikyuubi__c)が
 * currentMonthStart以降の案件。完了が現在月より前(＝既に完了済みで現在は稼働していない
 * とみなせる)案件は対象外にする(ユーザー確定)。上限日付は設けない(長期案件も
 * 対象に含めるため)。集計はせず明細のまま返す(案件ごとに受注月〜完了月の月数で
 * 按分するのはアプリ側、features/resource-load/resourceLoad.ts)。
 *
 * 明細取得(非集計)クエリのため、クライアントランキング用クエリ
 * (buildOrderClientRankingQuery等)と同様にフィールドエイリアスは使わず
 * 生のAPI名のまま返す(呼び出し側でマッピングする)。
 */
export function buildResourceLoadDealsQuery(crIds: readonly string[], currentMonthStart: string): string {
  return `SELECT bumonna__c, arari__c, juchuubi__c, seikyuubi__c
    FROM Process__c
    WHERE bumonna__c IN (${crInClause(crIds)})
      AND juchukakudo__c = 'A (80～100%)'
      AND ${CONFIRMED_PHASE_CLAUSE}
      AND juchuubi__c != null
      AND seikyuubi__c != null
      AND seikyuubi__c >= ${currentMonthStart}`;
}
