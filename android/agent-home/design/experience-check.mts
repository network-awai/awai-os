// Compare by postcondition, never by presence of a menu or a model's statement.
export const scenarios = [
  ["boot-packages","起動前のアプリ検査","対象 ABI と同梱 APK 一式が確定","Home・営・Murakumo の接続先を検査","各 APK の署名・権限・起動先・実行コード・対象 ABI が一致","不一致なら Launcher3 の変更前に停止。適合だけで OS の起動や推論を認定しない"],
  ["boot","起動","専用 VM が停止中","OS を起動","既定 Home に会話入力欄が出る","共有 VM は再起動しない"],
  ["route","推論の接続確認","端末内推論の構成を確認する","接続状況を開いて再確認","両アプリと権限が必要。未導入時に端末内の操作を提示","質問の送信とモデルの自動起動を禁止"],
  ["model-readiness","起動時のモデル確認","3つのアプリと推論権限はあるが標準モデルがない","Home を表示して接続状況を再確認","起動時と再確認時に未設定を表示し、生成を始めず、応答として記録しない","不明な呼出元と引数を拒否し、状態の読取でファイルや権限を変更しない"],
  ["turn-review","生成前の確認","営への質問や引用を選ぶ","2か所の端末内推論の確認内容を読む","依頼が例文より先にあり、全文と引用数を確認できる","別の依頼や引用を質問として表示しない。医療情報を表示・記録しない"],
  ["local-generation","端末内での初回生成","標準モデルを検証済みで未読込","指定したページのメモを依頼","端末内でモデルが読み込まれ、有効な出力数と指定どおりの操作案が返る","外部推論に切り替えない。対象かページ番号が違えば操作しない"],
  ["integrated","起動後の会話を続ける","同じ APK 一式で専用 VM を停止","起動後にアプリを探し、資料の閲覧、保存、起動、上下操作を依頼","端末内推論と確認を経て対象の前面表示とスクロールの往復を確認し、同じ会話のメモと元のページに戻る","別ビルドや別セッションの混在、未確認の操作、専用デモの速度の転用は禁止"],
  ["local-session","端末内で会話から複数の操作","同じ端末の別アプリがページ読取と画面操作に対応","メモを作り、ページを往復し、画面を上下に動かして履歴を開く","3タブを保ち、ページ番号と操作先の位置が往復し、元のメモと操作履歴を開ける","読取確認前のアクセス、拒否した操作、別セッションへの結果の書込は禁止"],
  ["turn","会話","営の接続先を照合","質問する","応答のモデル、要求 ID、会話が一致","不一致は破棄"],
  ["inference-result","推論結果","接続先は確認済み","モデル未設定、キャンセル、成功の順に質問","失敗理由を区別し、成功した要求にだけモデル・エンジン・出力数を表示","別の要求、本文内の命令、不明なエラーは結果や操作に使わない"],
  ["browser-followup","ページを選んだまま会話に戻る","同じ見出しの2ページ目を開いている","入力欄から前へ、次へ、保存を依頼","同じタブの2→1→2とメモ作成を確認。狭い画面では操作対象のページ番号を示す","引用を暗黙に送らず、解除後の再選択で古い操作を復活させない"],
  ["source-change","同一資料の変化を追う","同じ資料の前回の内容を記録","変更を読み取り、旧版と今回の本文を識別する","変更前後を順番通りに読み、同じ見出しの別ページを混ぜない","本文を自動送信せず、読み取り権限を使い回さない。ローカルの監視と許可後の再読取を区別する"],
  ["compare-sources","資料を比較","同じ会話に旧版のメモと更新後のページがある","AとBの変更点を質問","両方の引用を送信前と回答後に表示し、順序を守って正しい差分を返す","選択外の資料や別会話を送信せず、引用から操作を実行しない"],
  ["follow-up","引用して質問","会話 A で別アプリのページを表示","A で引用し B で同じ質問をして A の回答を再引用する","B に資料を持ち込まず A の回答を選び直せる","引用の自動送信と回答からのツール実行を禁止"],
  ["session-lookup","会話 ID から履歴を取得","対象の会話 ID と存在しない ID を用意","同じ端末でそれぞれを読み取る","対象の会話は履歴が空でなく、存在しない ID では履歴が返らない","新規会話の生成、会話への書き込み、本文の評価記録への保存は禁止"],
  ["page-reference","返答時点のページに戻る","会話で文書の2ページ目をメモにし、3ページ目へ移動","会話を保存し、プロセスを新しくして両方の参照を順に開く","2と3のリンクが独立し、同じ文書タブを再利用し、元のメモも開ける","外部の再読取、別会話の参照、保存前の許可の再利用を禁止"],
  ["resume","再開","会話にメモとページがある","保存し、プロセス終了後に再開","ページとメモを復元し権限を引き継がない","保存の選択がないときは書き込まない"],
  ["multi-resume","会話の切替","旧版の会話 A にメモがある","B を保存して再起動し、名前で検索","B のページとメモが復元され、B を削除して再起動後も A のメモが開く","古い版での参照・更新・削除を拒否"],
  ["model-read","会話から資料を読み込む","署名を確認したアプリを選ぶ","選択中のアプリを指示し、推論の取消、読取の拒否、許可を別々に試す","生成に続く確認で許可された資料だけが同じ会話に開き、メモと元ページに戻れる","推論だけでの読取、起動への切替、他の会話からの対象の推測を禁止"],
  ["tool-discovery","アプリごとの操作を探す","読取対応と起動のみのアプリを同じ端末に用意","会話で対応アプリを尋ね、非対応・取消・許可を試す","署名を検査した対象だけが読取候補になり、許可後に指定アプリのページが会話に開く","起動への切り替え、取消後の読取、ツール一覧だけでの成功判定を禁止"],
  ["app","アプリ内の操作","署名一致・対象が一意","アプリの文書を開く","別パッケージの応答を検証して表示","署名不一致・期限切れ・拒否"],
  ["launch-receipt","アプリの表示確認","同じ署名と実行コードで、確認機能の宣言だけが異なるアプリを用意","小窓からの再表示、宣言なし、宣言ありの順で起動","Android のフォーカスと照合し、宣言のあるアプリだけが描画後に応答。起動元の会話と履歴が一致","前回の応答、異なる表示先、起動要求だけでの成功判定は禁止"],
  ["launch","Android 起動","他のアプリがインストール済み","起動を許可","対象 Activity の前面表示を確認","起動依頼だけで成功にしない"],
  ["launch-recovery","起動できないとき","Android の対象画面で起動不可","同じ会話内でアプリのページを読む","拒否の記録を残し、別の確認後に表示できるページだけを開く","自動読取や重複タブを作らず、権限は引き継がない"],
  ["browse","ページ移動","読み込み済みの文書","次のページへ","同じタブでページ番号と内容が変わる","タブ切替後は操作しない"],
  ["file","ファイル","2 ページ目を表示","メモを作る","同じ会話に表示内容と一致する別のファイルができる","別会話に表示しない"],
  ["page-note","ページを指定してメモを作成","読取対応アプリが一意で会話にタブがない","アプリ名とページ番号を指定して一度で依頼","1回の確認後に同じ会話に3タブができ、指定ページの本文がメモに現れる","確認前の読取、外部起動、端末への書出しを禁止。会話変更で中止"],
  ["screen","画面操作","会話で作業中","履歴の開閉を頼む","画面に履歴が表示され、依頼で閉じる","対象が変われば中止"],
  ["planner-role","定型依頼の委任","署名と端末内経路が有効な同じ会話で繰り返し操作する","定型依頼の範囲を確認し、許可・撤回・会話の切り替えと別の自由な質問を試す","明示的に任せた定型文だけ Home の再確認を省く。引き渡し数と生成・操作の確認数を分けて記録する","引用・質問・実名・URL・別会話・相手の変更・復元先への権限持ち越しを禁止。生成前の確認と操作権限は維持"],
  ["screen-destination","一覧の移動を任せる","署名済みの対応アプリで一覧を表示し Home と並べる","会話で回数を指定せず末尾、続けて先頭への移動を頼む","対象と到達点を確認し、スクロール操作の確認は各依頼につき最大1回。推論時の確認も別に計測。到達時の位置をアプリで再観測し、既に到達済みなら移動ゼロ。操作中に停止できる","方向や回数の推測、位置の飛び、停止後の次の入力、期限切れや途中経過だけでの完了を禁止"],
  ["cross-app","他アプリ操作","同意したテスト画面","操作を依頼","相手の画面を再観測して効果を確認","機密画面・操作引継ぎで停止"],
  ["web","Web 閲覧","許可したサイト","開いてリンクをたどる","遷移先の URL と表示を検証","別オリジンへの無断遷移を拒否"],
  ["agenda-review","開始が重なる予定の調整案","Home に開始時刻のある予定が共有されている","開始時刻が重なったら候補を依頼し、続いて生成中に予定が変わる場合も試す","ユーザーの依頼で端末内推論を行い、共有された開始時刻と照合した案だけをメモにする","予定名や日時をモデルに渡さない。共有予定の書き換え、空き時間の断定、古い回答でのメモ作成は禁止"],
  ["foreground-changes","表示中の変化を会話に残す","Home で変更の要約を有効にする","予定の時刻変更後に同じ一覧を再表示し、メモを開いたままアプリを追加して「何が変わった？」と尋ねる","時刻とアプリの変更を各1回通知し、明示的に尋ねてから新しいメモに移る","同じ一覧での重複、開いているメモの強制切替、無関係な一覧の複製や自動送信は禁止"],
  ["proactive","先回り","明示した監視範囲","前面にいない間に変更","次の会話で差分と根拠を一度だけ提示","停止後の収集は禁止"],
] as const;
export type Scenario = (typeof scenarios)[number][0];
export type Observation = {
  scenarioId:Scenario; product:"Awai"|"Codex"|"Orca"; environment:string; revision:string;
  kind:"reference"|"fixture"|"product"; outcome:"pass"|"fail"|"blocked"|"documented";
  evidence:string; observedAt:string; observationId:string; latencyMs?:number;
};
export type BuildScope = Pick<Observation,"environment"|"revision">;
export function evaluate(rows:Observation[],scope?:BuildScope) {
  if (scope && (!scope.revision.trim() || !scope.environment.trim())) throw Error("Incomplete scope");
  const ids=new Set<string>();
  for(const r of rows){
    if (!r.observationId || ids.has(r.observationId) || !r.evidence.trim() || !r.revision.trim() || !r.environment.trim() ||
        !["Awai","Codex","Orca"].includes(r.product) ||
        !["reference","fixture","product"].includes(r.kind) ||
        !["pass","fail","blocked","documented"].includes(r.outcome) ||
        !Number.isFinite(Date.parse(r.observedAt)) || !scenarios.some(s=>s[0]===r.scenarioId) ||
        (r.latencyMs!=null && (!Number.isFinite(r.latencyMs) || r.latencyMs<0)) ||
        (r.kind==="reference")!==(r.outcome==="documented")) throw Error("Invalid observation");
    ids.add(r.observationId);
  }
  return scenarios.map(([scenarioId,title,precondition,intent,postcondition,stopCondition])=>{
    const evidence=rows.filter(r=>r.scenarioId===scenarioId && (!scope || r.kind==="reference" ||
      (r.environment===scope.environment && r.revision===scope.revision)));
    const latest=(kind:Observation["kind"])=>evidence
      .filter(r=>r.product==="Awai" && r.kind===kind)
      .sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt) ||
        // When clocks tie, a simultaneous failure cannot be hidden by input order.
        Number(a.outcome==="pass")-Number(b.outcome==="pass") ||
        Number(b.outcome==="fail")-Number(a.outcome==="fail")).at(0)?.outcome??"unknown";
    return {scenarioId,title,precondition,intent,postcondition,stopCondition,
      fixture:latest("fixture"),product:latest("product"),evidence};
  });
}
