import {msg} from "./messages.ts";
import {memoSource, resourceTitle} from "./revisions.ts";
import type {Asset, Session} from "./session.ts";
import type {Topic} from "./topic.ts";

// Address the local object, never its title, an app package, or a live URL.
// Keeping the selected snapshot in the composer does not grant a provider read.
const sectionSize=540;
export function chooseMaterial(s:Session,topic:Topic,tab:Asset,section=0) {
  if (topic.owner!==s || tab.sessionId!==s.sessionId || tab.kind==="app" ||
      s.assets.filter(a=>a.resourceId===tab.resourceId).length!==1 || !s.assets.includes(tab) ||
      !Number.isSafeInteger(section) || section<0 || !tab.body.trim()) return;
  if (tab.origin && !memoSource(s,tab)) return;
  if (tab.document) {
    const page=tab.document.pages[tab.document.index];
    if (!page || page.title!==tab.title || page.body!==tab.body) return;
  }
  const page=tab.document ? tab.document.index+1 : tab.origin?.page;
  const kind=msg(tab.kind==="file"?"kind.file":"kind.page"),title=resourceTitle(s,tab);
  const label=page ? msg("quote.labelPage",{kind,title,page}) : msg("quote.label",{kind,title});
  const chars=Array.from(tab.body), start=section*sectionSize;
  if (start>=chars.length) return;
  const end=Math.min(start+sectionSize,chars.length);
  return {topic,tab,section,kind:tab.kind,id:tab.resourceId,source:tab.source,origin:tab.origin?.browserId,
    label,page,body:tab.body,start,end,sections:Math.ceil(chars.length/sectionSize),
    text:chars.slice(start,end).join(""),excerpt:start>0 || end<chars.length || !!tab.web?.truncated};
}
export type Material=NonNullable<ReturnType<typeof chooseMaterial>>;
export function currentMaterial(s:Session,topic:Topic,choice:Material) {
  if (choice.topic!==topic) return;
  const now=chooseMaterial(s,topic,choice.tab,choice.section);
  if (now && now.id===choice.id && now.source===choice.source && now.kind===choice.kind &&
      now.page===choice.page && now.origin===choice.origin && now.label===choice.label &&
      now.body===choice.body && now.excerpt===choice.excerpt && now.start===choice.start &&
      now.end===choice.end && now.text===choice.text) return now;
}
