import { create, type Session, type Asset, type Turn } from "./session.ts";

// This module only accepts the native vault's authenticated output. It never takes
// imported file content. References are rebound. No request, capability or grant survives.
export function snapshot(s: Session) {
  const assets = s.assets.filter(a => a.kind !== "app" && a.source !== "Android Documents");
  const index = (ref?: string) => assets.findIndex(a => a.resourceId === ref);
  return JSON.stringify({
    version: 1, title: s.title, selected: index(s.selected),
    turns: s.turns.map(({by, text, ref}) => ({ by, text, index: index(ref) })),
    assets: assets.map(({kind, title, source, body, document}) => ({kind, title, source, body, document})),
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
    s.watching = false;
    for (const a of data.assets as Asset[]) {
      if (!["browser", "file"].includes(a.kind) || typeof a.title !== "string" || typeof a.body !== "string"
          || typeof a.source !== "string" || !/^(awai:\/\/apps(?:\/[\w.]+)?|ui:\/\/[\w.]+\/pages)$/.test(a.source)) return null;
      const doc = a.document;
      if (doc && (a.kind !== "browser" || !Array.isArray(doc.pages) || !doc.pages.length || doc.pages.length > 12 ||
          !Number.isInteger(doc.index) || !doc.pages[doc.index] ||
          !doc.pages.every(p => typeof p.title === "string" && typeof p.body === "string"))) return null;
      s.assets.push({sessionId:id,resourceId:id+"-r"+s.assets.length,kind:a.kind,title:a.title,
        source:a.source,body:a.body,document:doc});
    }
    const ref = (i:number) => Number.isInteger(i) ? s.assets[i]?.resourceId : undefined;
    for (const t of data.turns as (Turn & {index:number})[]) {
      if (!["me","assistant"].includes(t.by) || typeof t.text !== "string") return null;
      s.turns.push({by:t.by,text:t.text,ref:ref(t.index)});
    }
    s.selected = ref(data.selected);
    return s;
  } catch { return null; }
}
