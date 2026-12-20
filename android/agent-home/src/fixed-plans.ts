// Shared advisory vocabulary and input to the native exact-match generator.
import {destinationPrompt,planPrompt,readPrompt} from "./manimani.ts";

export const scope="home.local-planner.v1";
const navigation=[
  "次のページへ","次のページに進んで","次のページを開いて","次ページに進んで","前のページに戻って","前のページへ",
  "前ページに戻って","今のページを保存して","今のページをメモにして","表示中のページをメモにして","メモにして",
  "操作履歴を表示して","履歴を見せて","履歴を閉じて","アプリ一覧を開いて","アプリ画面に切り替えて",
];
const readRequests=["資料","ページ"].flatMap(noun=>["読んで","読み込んで"].flatMap(verb=>
  ["","会話で","この会話で"].map(where=>readPrompt("対象アプリの"+noun+"を"+where+verb))));
const screen=["下","上"].flatMap(direction=>[" の画面を","の画面を"," を","を"].map(prefix=>
  planPrompt("TargetApp"+prefix+direction+"にスクロールして")));
const edges=["先頭","末尾","最後","一番上","一番下"].flatMap(edge=>
  [" の一覧を","の一覧を"," を","を"].flatMap(prefix=>["移動して","スクロールして"].map(verb=>
    destinationPrompt("TargetApp"+prefix+edge+"まで"+verb))));
export const fixedPlans=[...navigation.map(planPrompt),...readRequests,...screen,...edges];
