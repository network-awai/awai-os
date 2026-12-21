import {linkTarget} from "./web.ts";
import type {Asset,Session} from "./session.ts";

// Keep link visits with the live session. IDs, matching URLs and restored
// documents alone cannot establish which copy was opened from which parent.
type Visit={from:Asset;to:Asset;source:string;destination:string;restored:boolean};
type Trail={back:Map<Asset,Visit>;forward:Map<Asset,Visit>};
const trails=new WeakMap<Session,Trail>();

function owned(s:Session,a:Asset){
  return a.sessionId===s.sessionId && a.kind==="browser" && !!a.web && !a.document &&
    s.assets.includes(a) && s.assets.filter(b=>b.resourceId===a.resourceId).length===1;
}
export function isCurrentLink(s:Session,from:Asset,url:string){
  return from.resourceId===s.selected && owned(s,from) && linkTarget(from.source,url)===url &&
    from.web!.links.some(link=>link.url===url);
}
export function recordVisit(s:Session,from:Asset,to:Asset){
  if(!owned(s,from) || !owned(s,to) || to.resourceId!==s.selected ||
     linkTarget(from.source,to.source)!==to.source || !from.web!.links.some(l=>l.url===to.source)) return;
  let trail=trails.get(s);
  if(!trail) {
    trail={back:new Map(),forward:new Map()};
    trails.set(s,trail);
  }
  const visit={from,to,source:from.source,destination:to.source,restored:false};
  trail.back.set(to,visit);
  trail.forward.set(from,visit);
}
function visitFor(s:Session,a:Asset,offset:-1|1){
  if(a.resourceId!==s.selected) return;
  const trail=trails.get(s);
  const visit=offset===-1?trail?.back.get(a):trail?.forward.get(a);
  if(!visit) return;
  const {from,to,source,destination}=visit;
  if(owned(s,from) && owned(s,to) && from.source===source && to.source===destination &&
     from.web!.links.some(l=>l.url===destination)) return visit;
}
export function webNeighbors(s:Session,a:Asset){
  const previous=visitFor(s,a,-1),next=visitFor(s,a,1);
  return {
    ...(previous?{previousBrowserId:previous.from.resourceId,previousRestored:previous.restored}:{}),
    ...(next?{nextBrowserId:next.to.resourceId,nextRestored:next.restored}:{}),
  };
}
export function revisit(s:Session,a:Asset,offset:-1|1){
  const visit=visitFor(s,a,offset);
  if(!visit) return;
  // Returning from an older branch makes that branch the forward destination.
  if(offset===-1) trails.get(s)!.forward.set(visit.from,visit);
  return offset===-1?visit.from:visit.to;
}

// Indices refer to the filtered vault payload, never the original asset list.
// A child is always appended after its parent. One sibling per parent is the
// current forward target, which may differ from the most recently opened one.
type SavedVisit=[parent:number,child:number,forward:boolean];
export function savedVisits(s:Session,assets:Asset[]):SavedVisit[]|undefined {
  const trail=trails.get(s);
  if(!trail?.back.size) return;
  const index=new Map(assets.map((a,i)=>[a,i]));
  const rows:SavedVisit[]=[];
  for(const v of trail.back.values()){
    const parent=index.get(v.from),child=index.get(v.to);
    if(parent===undefined || child===undefined || parent>=child ||
       v.from.sessionId!==s.sessionId || v.to.sessionId!==s.sessionId ||
       v.from.source!==v.source || v.to.source!==v.destination ||
       !v.to.web || !v.from.web?.links.some(l=>l.url===v.destination))
      throw Error("Inconsistent web history");
    rows.push([parent,child,trail.forward.get(v.from)===v]);
  }
  return rows;
}

// Only called after validating all assets from the authenticated vault.
// Build the entire trail before installing it. Legacy snapshots have no edges.
export function restoreVisits(s:Session,rows:unknown):boolean {
  if(rows===undefined) return true;
  if(!Array.isArray(rows) || !rows.length || rows.length>=s.assets.length) return false;
  const trail:Trail={back:new Map(),forward:new Map()};
  for(const row of rows){
    if(!Array.isArray(row) || row.length!==3) return false;
    const [parent,child,forward]=row;
    if(!Number.isSafeInteger(parent) || !Number.isSafeInteger(child) || parent<0 ||
       parent>=child || child>=s.assets.length || typeof forward!=="boolean") return false;
    const from=s.assets[parent],to=s.assets[child];
    if(!from.web || !to.web || trail.back.has(to) || (forward && trail.forward.has(from)) ||
       !from.web.links.some(l=>l.url===to.source) || linkTarget(from.source,to.source)!==to.source) return false;
    const visit={from,to,source:from.source,destination:to.source,restored:true};
    trail.back.set(to,visit);
    if(forward) trail.forward.set(from,visit);
  }
  for(const visit of trail.back.values()) if(!trail.forward.has(visit.from)) return false;
  trails.set(s,trail);
  return true;
}
