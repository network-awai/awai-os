import {linkTarget} from "./web.ts";
import type {Asset,Session} from "./session.ts";

// Keep link visits with the live session. IDs, matching URLs and restored
// documents alone cannot establish which copy was opened from which parent.
type Visit={from:Asset;to:Asset;source:string;destination:string};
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
  const visit={from,to,source:from.source,destination:to.source};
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
  const previousBrowserId=visitFor(s,a,-1)?.from.resourceId;
  const nextBrowserId=visitFor(s,a,1)?.to.resourceId;
  return {...(previousBrowserId?{previousBrowserId}:{}),...(nextBrowserId?{nextBrowserId}:{})};
}
export function revisit(s:Session,a:Asset,offset:-1|1){
  const visit=visitFor(s,a,offset);
  if(!visit) return;
  // Returning from an older branch makes that branch the forward destination.
  if(offset===-1) trails.get(s)!.forward.set(visit.from,visit);
  return offset===-1?visit.from:visit.to;
}
