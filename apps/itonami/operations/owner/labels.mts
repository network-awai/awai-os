export const libraryText={
  title:["アプリと接続先","Apps and connections"],
  search:["アプリ名・パッケージ・操作を検索","Search apps, packages or operations"],
  all:["すべて","All"],pin:["固定する","Pin"],unpin:["固定解除","Unpin"],
  pinned:["固定済み","Pinned"],declared:["Tauri と MCP","Tauri and MCP"],
  conflict:["正本の確認が必要","Multiple sources"],
  "screen-only":["MCP のみ","MCP only"],"no-screen":["MCP 未登録","No MCP screen"],
  actions:["変更操作","Actions"],functions:["読み取り","Functions"],
  source:["ソース","Source"],empty:["該当するアプリはありません","No matching apps"],
  unavailable:["保存できませんでした。最新の状態を確認してください。","Could not save. Check the current state."],
  error:["アプリの情報を読み込めません。","Could not load applications."],
  note:["登録情報を表示しています。インストールや端末間の同期は個別に確認が必要です。","Catalog only. Installation and cross-device sync require separate verification."],
  state:["状態の読み書き","State tools"],unknown:["未確認","Unverified"],
  local:["このホスト内","On this host"],more:["さらに表示","Show more"],
  reload:["再読み込み","Refresh"],catalog:["配布カタログ","Distribution catalog"]
} as const;
export type Labels=Record<keyof typeof libraryText,string>;
export function language(en:boolean){
  return Object.fromEntries(Object.entries(libraryText).map(([k,v])=>[k,v[en?1:0]])) as Labels;
}
