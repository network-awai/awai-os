// Compare by postcondition, never by presence of a menu or a model's statement.
export const scenarios = [
  ["boot","起動","専用 VM が停止中","OS を起動","既定 Home に会話入力欄が出る","共有 VM は再起動しない"],
  ["turn","会話","営の接続先を照合","質問する","応答のモデル、要求 ID、会話が一致","不一致は破棄"],
  ["resume","再開","会話にメモとページがある","保存し、プロセス終了後に再開","ページとメモを復元し権限を引き継がない","保存の選択がないときは書き込まない"],
  ["app","アプリ内の操作","署名一致・対象が一意","アプリの文書を開く","別パッケージの応答を検証して表示","署名不一致・期限切れ・拒否"],
  ["launch","Android 起動","他のアプリがインストール済み","起動を許可","対象 Activity の前面表示を確認","起動依頼だけで成功にしない"],
  ["browse","ページ移動","読み込み済みの文書","次のページへ","同じタブでページ番号と内容が変わる","タブ切替後は操作しない"],
  ["file","ファイル","2 ページ目を表示","メモを作る","同じ会話に表示内容と一致する別のファイルができる","別会話に表示しない"],
  ["screen","画面操作","会話で作業中","履歴の開閉を頼む","画面に履歴が表示され、依頼で閉じる","対象が変われば中止"],
  ["cross-app","他アプリ操作","同意したテスト画面","操作を依頼","相手の画面を再観測して効果を確認","機密画面・操作引継ぎで停止"],
  ["web","Web 閲覧","許可したサイト","開いてリンクをたどる","遷移先の URL と表示を検証","別オリジンへの無断遷移を拒否"],
  ["proactive","先回り","明示した監視範囲","前面にいない間に変更","次の会話で差分と根拠を一度だけ提示","停止後の収集は禁止"],
] as const;
export type Scenario = (typeof scenarios)[number][0];
export type Observation = {
  scenarioId:Scenario; product:"Awai"|"Codex"|"Orca"; environment:string; revision:string;
  kind:"reference"|"fixture"|"product"; outcome:"pass"|"fail"|"blocked"|"documented";
  evidence:string; observedAt:string; observationId:string; latencyMs?:number;
};
export function evaluate(rows:Observation[]) {
  const ids=new Set<string>();
  for(const r of rows){
    if (!r.observationId || ids.has(r.observationId) || !r.evidence.trim() || !r.revision ||
        !Number.isFinite(Date.parse(r.observedAt)) || !scenarios.some(s=>s[0]===r.scenarioId) ||
        (r.latencyMs!=null && (!Number.isFinite(r.latencyMs) || r.latencyMs<0)) ||
        (r.kind==="reference")!==(r.outcome==="documented")) throw Error("Invalid observation");
    ids.add(r.observationId);
  }
  return scenarios.map(([scenarioId,title,precondition,intent,postcondition,stopCondition])=>{
    const evidence=rows.filter(r=>r.scenarioId===scenarioId);
    const latest=(kind:Observation["kind"])=>evidence
      .filter(r=>r.product==="Awai" && r.kind===kind)
      .sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt))[0]?.outcome??"unknown";
    return {scenarioId,title,precondition,intent,postcondition,stopCondition,
      fixture:latest("fixture"),product:latest("product"),evidence};
  });
}
