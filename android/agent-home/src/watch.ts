import type {SavedRef} from "./snapshot.ts";

export type WatchAction = "start"|"start-events"|"stop"|"ack";
export type WatchPort = {
  hasUpdates():boolean;
  watchState(savedId:string,revision:string):string|null;
  changeWatch(savedId:string,revision:string,operation:WatchAction,expected:string):boolean;
};
type Changes = {trigger?:"periodic"|"package-event"; reportId:string; observedAt:number; added:string[]; removed:string[]; changed:string[]};
export type Watch = {id:string; events?:boolean; listening?:boolean; scheduled:boolean; checkedAt:number; report?:Changes};
const uuid = (s:unknown) => typeof s==="string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const time = (n:unknown) => typeof n==="number" && Number.isSafeInteger(n) && n>0 && n<8640000000000000;

// null means locked/stale. false is an explicitly inactive subscription.
export function readWatch(raw:string|null):Watch|false|null {
  if (!raw || raw.length>600000) return null;
  try {
    const value=JSON.parse(raw);
    if (!value || typeof value!=="object" || Array.isArray(value)) return null;
    if (!Object.keys(value).length) return false;
    const {id,checkedAt,scheduled,report}=value;
    if (!uuid(id) || !time(checkedAt) || typeof scheduled!=="boolean") return null;
    const {events,listening}=value;
    if (events!==undefined || listening!==undefined) {
      if (typeof events!=="boolean" || typeof listening!=="boolean" || (listening && !events)) return null;
    }
    if (report!==undefined) {
      if (report.trigger!==undefined && report.trigger!=="periodic" &&
          !(report.trigger==="package-event" && events===true)) return null;
      if (!uuid(report.reportId) || !time(report.observedAt)) return null;
      const groups=[report.added,report.removed,report.changed];
      if (!groups.every(g=>Array.isArray(g) && g.length<=1024 &&
          g.every(v=>typeof v==="string" && /^[A-Za-z][A-Za-z0-9_.]{0,254}$/.test(v)))) return null;
      const all=groups.flat();
      if (!all.length || new Set(all).size!==all.length) return null;
    }
    return {id,checkedAt,scheduled,report,...(events===undefined?{}:{events,listening})};
  } catch { return null; }
}

export function watchRow(ref:SavedRef, w:Watch) {
  const r=w.report;
  return {watchId:w.id,savedId:ref.savedId,status:w.scheduled?"scheduled":"interrupted",
    checkedAt:new Date(w.checkedAt).toISOString(),scope:"launcher-package-versions",
    eventMode:w.events?(w.listening?"listening":"unavailable"):"off",
    reportSource:r?r.trigger??"periodic":"none",
    pendingChanges:r?r.added.length+r.removed.length+r.changed.length:0};
}
export function change(port:WatchPort, ref:SavedRef, w:Watch|false|null, op:WatchAction){
  if (w===null) return false;
  const expected=op==="start" || op==="start-events" ? (w===false?"":undefined) :
    w===false?undefined:op==="stop"?w.id:w.report?.reportId;
  return expected!==undefined && port.changeWatch(ref.savedId,ref.revision,op,expected);
}
