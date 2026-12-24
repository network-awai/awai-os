import {memoSource,revision} from "./revisions.ts";
import {changeSource} from "./changes.ts";
import {siteFor,linkTarget} from "./web.ts";
import {savedVisits,restoreVisits} from "./web-history.ts";
import { turnResource, create, keepTitle, type Session, type Asset, type Turn } from "./session.ts";

// This module only accepts the native vault's authenticated output. It never takes
// imported file content. References are rebound. No request, capability or grant survives.
export function snapshot(s: Session,title=s.title) {
  const assets = s.assets.filter(a => a.kind !== "app" && a.source !== "Android Documents");
  const index = (ref?: string) => assets.findIndex(a => a.resourceId === ref);
  return JSON.stringify({
    version: 1, title, selected: index(s.selected), webVisits:savedVisits(s,assets),
    turns: s.turns.map(({by, text, ref, page, priorMemo}) => ({ by, text, index: index(ref), page,
      priorMemo:priorMemo ? index(priorMemo) : undefined })),
    assets: assets.map(({kind, title, source, body, document, web, origin}) => ({kind, title, source, body, document, web,
      origin:origin ? {index:index(origin.browserId),page:origin.page} : undefined })),
  });
}

export function restore(raw: string | null, id: string): Session | null {
  if (!raw || raw.length > 262144) return null;
  try {
    const data = JSON.parse(raw);
    if (data.version !== 1 || typeof data.title !== "string" || !Array.isArray(data.assets)
        || !Array.isArray(data.turns)) return null;
    const s = create(id);
    s.title = data.title;
    keepTitle(s);
    s.watching = false;
    for (const a of data.assets as (Omit<Asset,"origin"> & {origin?:{index:number;page?:number}})[]) {
      const changeNote = a.kind === "file" && (a.source === changeSource || a.source === "awai://home/agenda-draft");
      if (!["browser", "file"].includes(a.kind) || typeof a.title !== "string" || typeof a.body !== "string"
          || typeof a.source !== "string" || (!changeNote && !siteFor(a.source) && !/^(awai:\/\/apps(?:\/[\w.]+)?|ui:\/\/[\w.]+\/pages)$/.test(a.source))) return null;
      const web=a.web;
      if (web && (a.kind!=="browser" || !siteFor(a.source) || a.document || typeof web.truncated!=="boolean" ||
          !Array.isArray(web.links) || web.links.length>32 || !web.links.every(l=>l && typeof l.title==="string" &&
            l.title.length<=100 && typeof l.url==="string" && linkTarget(a.source,l.url)===l.url))) return null;
      if (siteFor(a.source) && a.kind==="browser" && !web) return null;
      const doc = a.document;
      if (doc && (a.kind !== "browser" || !Array.isArray(doc.pages) || !doc.pages.length || doc.pages.length > 12 ||
          !Number.isInteger(doc.index) || !doc.pages[doc.index] ||
          !doc.pages.every(p => typeof p.title === "string" && typeof p.body === "string"))) return null;
      s.assets.push({sessionId:id,resourceId:id+"-r"+s.assets.length,kind:a.kind,title:a.title,
        source:a.source,body:a.body,document:doc,web});
      if (a.origin!==undefined) {
        const file=s.assets.at(-1)!;
        if (!a.origin || !Number.isInteger(a.origin.index) || !s.assets[a.origin.index]) return null;
        file.origin={browserId:s.assets[a.origin.index].resourceId,page:a.origin.page};
        if (!memoSource(s,file)) return null;
      }
    }
    const ref = (i:number) => Number.isInteger(i) ? s.assets[i]?.resourceId : undefined;
    for (const t of data.turns as (Omit<Turn,"priorMemo"> & {index:number;priorMemo?:number})[]) {
      if (!["me","assistant"].includes(t.by) || typeof t.text !== "string") return null;
      s.turns.push({by:t.by,text:t.text,ref:ref(t.index),...(t.page===undefined?{}:{page:t.page})});
      if (t.priorMemo!==undefined) {
        const turn=s.turns.at(-1)!;
        turn.priorMemo=ref(t.priorMemo);
        if (!revision(s,turn)) return null;
      }
      if (t.page!==undefined && !turnResource(s,s.turns.length-1)) return null;
    }
    s.selected = ref(data.selected);
    return restoreVisits(s,data.webVisits)?s:null;
  } catch { return null; }
}

export type SavedRef = { savedId:string; revision:string };
export type SavedEntry = SavedRef & {title:string; savedAt:string; tabCount:number; updateState:"new"|"clear"};
export type Vault = Partial<import("./watch.ts").WatchPort> & {
  summaries(): string | null;
  open(id:string, revision:string): string | null;
  put(id:string, revision:string, data:string): string | null;
  remove(id:string, revision:string): boolean;
};

function isRef(value: any): value is SavedRef & {hasUpdate?:unknown} {
  return typeof value?.savedId === "string" && value.savedId.length > 0 &&
    typeof value.revision === "string" && value.revision.length > 0;
}

// Keep protected content out of the SDK. Timestamp and count come from the vault,
// never from a conversation title or an inferred number of assets.
export function catalog(raw: string | null): SavedEntry[] | null {
  if (!raw) return null;
  try {
    const values = JSON.parse(raw);
    if (!Array.isArray(values)) return null;
    const entries: SavedEntry[] = [];
    const seen = new Set<string>();
    for (const value of values) {
      const {title, savedAt, tabCount} = value;
      if (!isRef(value) || seen.has(value.savedId) || typeof title !== "string" ||
          !Number.isSafeInteger(savedAt) || !Number.isSafeInteger(tabCount) || tabCount < 0) return null;
      seen.add(value.savedId);
      entries.push({savedId:value.savedId,revision:value.revision,title,tabCount,updateState:value.hasUpdate===true?"new":"clear",
        savedAt:new Date(savedAt).toISOString()});
    }
    return entries.sort((a,b)=>b.savedAt.localeCompare(a.savedAt));
  } catch { return null; }
}
export function storeSession(vault:Vault, session:Session, title:string, expected?:SavedRef) {
  const name = title.trim();
  if (!name || name.length>80) return false;
  try {
    const raw = vault.put(expected?.savedId ?? "", expected?.revision ?? "", snapshot(session,name));
    if (!raw) return false;
    const ref = JSON.parse(raw);
    if (!isRef(ref) || (expected && (ref.savedId!==expected.savedId || ref.revision===expected.revision))) return false;
    session.saved = {savedId:ref.savedId,revision:ref.revision};
    session.title = name;
    return true;
  } catch { return false; }
}
export const matchesTitle = (title:string, query:string) =>
  title.normalize("NFKC").toLowerCase().includes(query.normalize("NFKC").trim().toLowerCase());
