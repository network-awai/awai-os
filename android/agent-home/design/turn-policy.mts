// The same family selects the model's examples and bounds its proposals.
// Labels, page numbers, links and capabilities are checked against live state separately.
const families = {
  screen: {
    instruction:"スクロールの方向とアプリ名を抜き出してください。下なら DOWN、上なら UP に続けて原文の名前を書きます。",
    examples:[["BookShelf の画面を上にスクロールして","UP BookShelf"],["BookShelf の画面を下にスクロールして","DOWN BookShelf"]],
  },
  page: {
    instruction:"ページを進めるなら NEXT、戻るなら PREV と答えてください。",
    examples:[["前ページに戻って","PREV"],["次ページに進んで","NEXT"]],
  },
  memo: {
    instruction:"表示中のページをメモに残す依頼なら SAVE と答えてください。",
    examples:[["今のページを保存して","SAVE"],["ノートに残して","SAVE"]],
  },
  panel: {
    instruction:"操作の履歴は HISTORY、アプリ画面は APPS、パネルを閉じるなら CLOSE、アプリ一覧の閲覧は BROWSE と答えてください。",
    examples:[["アプリ画面に切り替えて","APPS"],["履歴を見せて","HISTORY"],["一覧を閉じて","CLOSE"],["アプリ一覧を開いて","BROWSE"]],
  },
  launch: {
    instruction:"アプリ起動の依頼なら OPEN に続けて原文のアプリ名を書いてください。",
    examples:[["BookShelf を起動","OPEN BookShelf"],["旅行案内を開いて","OPEN 旅行案内"]],
  },
  web: {
    instruction:"URL を開く依頼は WEB、リンク番号の指定は LINK と半角数字で答えてください。",
    examples:[["https://example.org/ を開く","WEB"],["リンク3を開いて","LINK 3"]],
  },
} as const;
type Family=keyof typeof families;
const rules:readonly [Family,string,RegExp][]=[
  ["screen","DOWN",/下.*スクロール|スクロール.*下/],
  ["screen","UP",/上.*スクロール|スクロール.*上/],
  ["web","WEB",/https?:\/\//i],
  ["web","LINK",/(?:リンク|link)\s*[0-9]/i],
  ["panel","CLOSE",/閉じ|\bclose\b/i],
  ["panel","HISTORY",/履歴|\bhistory\b/i],
  ["page","NEXT",/次(?:の?ページ|へ|に|を)|進んで|\bnext\b/i],
  ["page","PREV",/前(?:の?ページ|へ|に)|戻って|\bprev(?:ious)?\b/i],
  ["panel","BROWSE",/一覧|ブラウズ|\bbrowse\b/i],
  ["panel","APPS",/アプリ(?:の)?画面|^アプリ$|\bapps\b/i],
  ["launch","OPEN",/起動|開い|開く|立ち上げ|\b(?:open|launch)\b/i],
  ["memo","SAVE",/メモ|ノート|保存|まとめて|\b(?:save|note)\b/i],
];
export function refusesAction(input:string){
  return /しない|しなく|せず|やめ|不要|禁止|ないで|せん|キャンセル|するな|しちゃだめ|しちゃダメ|\b(?:don't|do not|never|cancel)\b/i.test(input);
}
function route(input:string) {
  const text=input.trim().normalize("NFKC");
  if(refusesAction(text)) return;
  if (/方法|とは|意味|教えて|説明して|できますか|どうやって|[?？]$/.test(text)) return;
  const page=rules.filter(([family,,pattern])=>family==="page" && pattern.test(text));
  if (page.length>1) return;
  return rules.find(([,,match])=>match.test(text));
}
export function scopedPrompt(input:string) {
  const selected=route(input);
  if(!selected)return "日本語で質問に答えてください。操作は行いません。操作や保存を実行したと答えないでください。\n"+input.trim();
  const {instruction,examples}=families[selected[0]];
  return "最後の依頼について、"+instruction+"例のように操作案を1行だけ答えてください。実行はしません。\n"+
    examples.map(([q,a])=>"依頼："+q+"\n回答："+a).join("\n")+"\n依頼："+input.trim()+"\n回答：";
}
export function agrees(input:string,value:string) {
  const verb=value.split(/\s/,1)[0];
  return route(input)?.[1]===verb;
}

// A late conversational answer may still be displayed in its original
// transcript. This path never feeds the response back into a tool router.
export function backgroundAnswer(input:string,value:string) {
  return !route(input) && !/^(?:NONE|READ|NOTE|START|END|WEB|LINK|OPEN|CLOSE|BROWSE|HISTORY|APPS|NEXT|PREV|SAVE|DOWN|UP)(?:\s|$)/.test(value.trim());
}
