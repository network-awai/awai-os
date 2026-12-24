import {msg} from "./messages.ts";
import type {Asset,Session,Turn} from "./session.ts";
import {siteFor} from "./web.ts";

export type Origin = {browserId:string; page?:number};
type Page = {title:string;body:string};

export function memoText(source:string, page:Page) {
  return "# "+page.title+"\n\n"+(siteFor(source)?source+"\n\n":"")+page.body;
}
function content(tab:Asset, page?:number):Page|undefined {
  if (tab.kind!=="browser") return;
  if (tab.web && siteFor(tab.source) && page===undefined) return tab;
  if (tab.document && page!==undefined && Number.isInteger(page) && /^ui:\/\/[\w.]+\/pages$/.test(tab.source))
    return tab.document.pages[page-1];
}

// A file URI or a title alone does not identify the page it came from.
export function memoSource(s:Session, file:Asset) {
  const origin=file.origin;
  if (!origin || file.kind!=="file" || file.sessionId!==s.sessionId) return;
  const tab=s.assets.find(a=>a.resourceId===origin.browserId && a.sessionId===s.sessionId);
  if (!tab || tab.source!==file.source || s.assets.indexOf(tab)>=s.assets.indexOf(file)) return;
  const page=content(tab,origin.page);
  if (!page || file.title!==page.title+".md" || file.body!==memoText(tab.source,page)) return;
  return {tab,page};
}

export function revision(s:Session,t:Turn) {
  if (t.by!=="assistant" || !t.priorMemo || !t.ref) return;
  const file=s.assets.find(a=>a.resourceId===t.priorMemo);
  const tab=s.assets.find(a=>a.resourceId===t.ref && a.sessionId===s.sessionId);
  if (!file || !tab || file.source!==tab.source || file.origin?.page!==t.page ||
      s.assets.indexOf(file)>=s.assets.indexOf(tab)) return;
  const old=memoSource(s,file), current=content(tab,t.page);
  if (!old || !current) return;
  const titleChanged=old.page.title!==current.title, bodyChanged=old.page.body!==current.body;
  if (!titleChanged && !bodyChanged) return;
  return {fileId:file.resourceId, browserId:tab.resourceId, page:t.page, titleChanged, bodyChanged,
    partial:!!(tab.web?.truncated || old.tab.web?.truncated), before:old.page, after:current};
}

// Run only after a successful new read. Following a tab, restoring a session
// and comparing snapshots never perform a second read or request inference.
export function checkedRead(s:Session,t:Turn):Turn {
  const i=s.assets.findIndex(a=>a.resourceId===t.ref && a.sessionId===s.sessionId);
  if (i<1) return t;
  const tab=s.assets[i];
  const file=s.assets.slice(0,i).findLast(a=>a.sessionId===s.sessionId && a.source===tab.source &&
    a.origin && a.origin.page===t.page);
  if (!file) return t;
  const next={...t,priorMemo:file.resourceId};
  const diff=revision(s,next);
  if (!diff) return t;
  next.text+=" "+msg(diff.titleChanged ? diff.bodyChanged?"compare.titleBody":"compare.titleOnly" : "compare.bodyOnly");
  return next;
}

// Equal prefixes can be longer than a model's citation limit. Anchor both
// excerpts at the first different code point instead of trimming from byte 0.
export function firstDifference(before:string,after:string) {
  const a=Array.from(before), b=Array.from(after);
  let i=0;
  while (i<a.length && a[i]===b[i]) i++;
  const start=Math.max(0,i-32),end=i+100;
  const excerpt=(text:string[])=>(start?"…":"")+text.slice(start,end).join("")+(end<text.length?"…":"");
  return {before:excerpt(a),after:excerpt(b),clipped:start>0 || end<a.length || end<b.length};
}

// A read number denotes retrieval order at this address, not a publisher
// version. Reuse it on its memo without renaming the underlying file.
export function resourceTitle(s:Session,asset:Asset,title=asset.title) {
  if (asset.sessionId!==s.sessionId || !(asset.origin || asset.web || asset.document)) return title;
  const browserId=asset.origin?.browserId ?? asset.resourceId;
  const tabs=s.assets.filter(a=>a.sessionId===s.sessionId && a.kind==="browser" &&
    a.source===asset.source && (a.web || a.document));
  const index=tabs.findIndex(a=>a.resourceId===browserId);
  return index>=0 && tabs.length>1 ? msg("page.revisit",{ordinal:index+1,title}) : title;
}
