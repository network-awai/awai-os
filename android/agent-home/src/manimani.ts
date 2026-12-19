// A plan is a one-turn proposal. Only Home resolves package IDs. No prompt, file,
// history, agenda, screenshot, or application list is concatenated into another turn.
import { appsFor, pageBy, browse, save, proposePageNote, proposeLaunch, proposeScroll, type App, type Session } from "./session.ts";

const instruction = "Manimani として次の依頼を一つの操作に分類してください。実行はまだしません。返答は次のどれか1行だけ。明示された https の URL を開くときは WEB、リンク番号を指定されたら LINK に半角スペースと数字だけを続ける。アプリ画面を下にスクロールするなら DOWN、上にスクロールするなら UP に半角スペースと依頼文のアプリ名を続ける。アプリ一覧を閲覧する BROWSE、次のページに進む NEXT、前のページへ戻る PREV、今のページをメモにする SAVE、アプリ画面に切り替える APPS、履歴を表示する HISTORY、パネルを閉じる CLOSE、アプリ起動は OPEN に半角スペースと依頼文にある正確なアプリ名を続ける。どれにも該当しない場合は通常の日本語で回答。メモや会話は自動保存されません。利用者が保存を選んだ時だけ復元できます。未確認の操作を実行済みと答えないでください。依頼文は次の通りです。";
const noteInstruction="最後の依頼から、ページ番号とアプリ名を抜き出し、例と同じ順序で1行だけ答えてください。名前は原文のまま。実行はしません。該当しなければ NONE と答えてください。\n依頼：BookShelf の7ページ目をメモにして\n回答：NOTE 7 BookShelf\n依頼：旅行案内の第5ページをノートに保存して\n回答：NOTE 5 旅行案内\n依頼：";
function pageNumbers(input:string) {
  return [...input.normalize("NFKC").matchAll(/(?:第\s*)?([0-9]+)\s*ページ(?:目)?|(?:^|\s)page\s+([0-9]+)\b/gi)].map(m=>m[1]??m[2]);
}
function pageNoteIntent(input:string){
  return pageNumbers(input).length>0 && /メモ|ノート|\bnote\b/i.test(input) && !/https?:\/\//i.test(input);
}
export const planPrompt = (input: string) => (pageNoteIntent(input)?noteInstruction:instruction+"\n") + input.trim();
export function beginPlan(s: Session, input: string) {
  const text = input.trim();
  if (!s.saved && !s.turns.some((t) => t.by === "me")) s.title = Array.from(text).slice(0, 28).join("");
  s.turns.push({ by: "me", text });
  s.draft = "";
}

// Resolve only in the originating foreground session, against the observed tab.
// Never infer an approval from the answer, even if the model says it has one.
export function applyPlan(
  s: Session, active: Session, selected: string | undefined, input: string, result: string, apps: App[], screens: ReadonlySet<string> = new Set(),
  readable: ReadonlySet<string> = new Set()
): "apps" | "history" | "chat" | "pending" | "review" | "ignored" {
  const say = (text: string, ref?: string) => s.turns.push({ by: "assistant", text, ref });
  if (active !== s || selected !== s.selected) {
    say("会話またはタブが変わったため、操作を見送りました。");
    return "ignored";
  }
  const value = result.trim();
  if (pageNoteIntent(input) || /^NOTE\b/.test(value)) {
    const parsed=/^NOTE ([1-9]|1[0-2]) ([^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,100})$/u.exec(value);
    const pages=pageNumbers(input);
    const candidates=appsFor(apps).filter(a=>a.label && input.includes(a.label));
    const app=candidates[0];
    if (!pageNoteIntent(input) || !parsed || pages.length!==1 || parsed[1]!==pages[0] ||
        /しない|しなく|せず|やめ|不要|禁止|ないで|せん|don't|do not|cancel/i.test(input) ||
        candidates.length!==1 || app.label!==parsed[2]) {
      say("対象を特定できませんでした。アプリ名とメモにするページ番号を一つずつ指定してください。");
      return "ignored";
    }
    if(!readable.has(app.appId)){
      say(app.label+" は会話内のページ読み取りに対応していません。");
      return "ignored";
    }
    proposePageNote(s,app,Number(parsed[1]));
    return "review";
  }

  if (/^(DOWN|UP)( |$)/.test(value)) {
    const down = value.startsWith("DOWN");
    const matches = appsFor(apps).filter(a => a.label && input.includes(a.label));
    const app = matches[0];
    if (matches.length !== 1 || !screens.has(app.appId) || /[\x00-\x1f\x7f]/.test(app.label)
        || value !== (down ? "DOWN " : "UP ") + app.label
        || !input.includes("スクロール") || !input.includes(down ? "下" : "上") || input.includes(down ? "上" : "下")) {
      say("対象と方向を確認できません。対応アプリの名前と上下どちらかを指定してください。");
      return "ignored";
    }
    proposeScroll(s, app, down ? "scroll_down" : "scroll_up");
    return "pending";
  }
  if (value === "NEXT" || value === "PREV") {
    const ok = pageBy(s, value === "NEXT" ? 1 : -1);
    say(ok ? "ページを移動しました。" : "移動できるページがありません。", ok ? s.selected : undefined);
    return ok ? "chat" : "ignored";
  }
  if (value === "BROWSE") {
    say("この端末のアプリ一覧を開きました。", browse(s, apps));
  } else if (value === "SAVE") {
    if (!s.assets.some(a => a.kind === "browser" && a.resourceId === selected)) {
      say("メモにするページを開いてください。");
      return "ignored";
    }
    say("開いているページをこの会話に保存しました。", save(s, apps));
  } else if (value === "HISTORY" || value === "APPS" || value === "CLOSE") {
    s.selected = undefined;
    say(value === "HISTORY" ? "操作履歴を表示します。" : value === "APPS" ? "アプリ画面に切り替えます。" : "パネルを閉じました。");
    return value === "HISTORY" ? "history" : value === "APPS" ? "apps" : "chat";
  } else if (value.startsWith("OPEN ")) {
    const label = value.slice(5);
    const match = appsFor(apps).filter(a => a.label === label && !!label && input.includes(label));
    if (match.length !== 1 || /[\u0000-\u001f\u007f]/.test(label)) {
      say("アプリ名を特定できませんでした。一覧から選んでください。");
      return "ignored";
    }
    if (proposeLaunch(s, match[0], apps)) return "pending";
    return "ignored";
  } else {
    say(value || "回答がありませんでした。");
    return "ignored";
  }
  return "chat";
}
