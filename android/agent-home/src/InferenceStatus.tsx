import {msg} from "./messages.ts";
import {useOsdkObjects} from "@osdk/react";
import {HomeInferenceRoute,HomePlannerMandate} from "./ontology.ts";
import {guidance,networkedPeers,modelStateName,statusName,updates,type Route} from "./inference.ts";

export function InferenceStatus({sessionId,recheck,store,settings,model,busy,changePlanner}:{
  sessionId:string; recheck:()=>void; store:()=>void; settings:()=>void;
  model?:()=>void; busy:boolean; changePlanner:(revoke:boolean)=>void;
}){
  const query=useOsdkObjects(HomeInferenceRoute);
  const roles=useOsdkObjects(HomePlannerMandate);
  const role=roles.data?.find(r=>r.sessionId===sessionId) as unknown as
    {state:string; delegatedHandoffs:number; fixedHandoffReview:string; setupApproved?:number; setupDeclined?:number}|undefined;
  const active=role?.state==="active" && role.fixedHandoffReview==="delegated";
  const route=query.data?.find(r=>r.sessionId===sessionId) as unknown as
    (Route & {lastReply:string; lastResult:string; request:string}) | undefined;
  // Preserve the native details node and its open state while the SDK rebinds.
  if (!route) return <details className="ms-route">
    <summary>{msg("route.title")}{msg("gap")}{msg(query.error ? "route.failed" : "route.checking")}</summary>
    {query.error && <button type="button" onClick={recheck}>{msg("action.recheck")}</button>}
  </details>;
  const available=route.request==="available";
  const modelState=route.modelState ?? "unknown";
  const status=msg(available ? modelState==="missing" ? "model.missing" : route.lastReply==="received" ? "route.replied" :
    route.lastReply==="waiting" ? "route.waiting" : route.lastReply==="unavailable" ?
    "route.noReply" : modelState==="loaded" ? "route.isLoaded" :
    modelState==="stored" ? "route.loadsFirst" : "route.modelUnknown" : "route.guide");
  const older=updates(route);
  const label=(name:string,code?:string)=>code ? name+" · v"+code : name;
  const disabled=route.itonami==="disabled" || route.murakumo==="disabled";
  return <details className="ms-route">
    <summary>{msg("route.title")}{msg("gap")}{networkedPeers(route) ? msg("route.needsOffline") : older.length>0 && !available ? msg("route.updates") : status}{active ? " · "+msg("route.delegating") : role && available ? " · "+msg("route.delegation") : ""}</summary>
    {role && available && <section aria-label={msg("route.section")}>
      <strong>{msg("route.sectionTitle")}</strong>
      <p role="status">{msg(active?"route.active":role.state==="revoked"?"route.revoked":"route.each")}
        {role.delegatedHandoffs>0 && " "+msg("route.sent",{count:role.delegatedHandoffs})}</p>
      {role.setupApproved!=null && role.setupDeclined!=null ?
        <p>{msg("route.setup",{approved:role.setupApproved,declined:role.setupDeclined})}</p> :
        <p>{msg("route.setupUnknown")}</p>}
      <p>{msg("route.scope")}</p>
      <button type="button" disabled={busy && !active} onClick={()=>changePlanner(active)}>
        {msg(active?"composer.delegateStop":"route.review")}</button>
    </section>}
    <dl>
      {route.lastResult && <><dt>{msg("route.lastResult")}</dt><dd>{route.lastResult}</dd></>}
      {route.homeCode && <><dt>Home</dt><dd>v{route.homeCode}</dd></>}
      <dt>{label(msg("brand.itonami"),route.agentCode)}</dt><dd>{statusName[route.itonami]}</dd>
      <dt>{label("Murakumo",route.modelCode)}</dt><dd>{statusName[route.murakumo]}</dd>
      {available && <><dt>{msg("route.languageModel")}</dt><dd>{modelStateName[modelState]}</dd></>}
      <dt>{msg("route.permission")}</dt><dd>{msg(route.grant==="granted"?"route.granted":route.grant==="denied"?"route.denied":route.grant==="untrusted"?"route.issuer":"state.unknown")}</dd>
      <dt>{label("Awai Store",route.storeCode)}</dt><dd>{statusName[route.store]}</dd>
    </dl>
    <p aria-live="polite">{!available && route.itonami==="unavailable" && route.murakumo==="available" &&
      older.some(r=>r.role==="agent") ? msg("route.updateAgent") : guidance(route)}</p>
    {disabled ? <button type="button" disabled={busy} onClick={settings}>{msg("route.openSettings")}</button> :
      !available && route.store==="available" ?
        <button type="button" disabled={busy} onClick={store}>{msg("route.openStore")}</button> :
      available && model && <button type="button" disabled={busy} onClick={model}>{msg("route.openModel")}</button>}
    <button type="button" className="ms-recheck" disabled={busy} onClick={recheck}>{msg("action.recheck")}</button>
    {older.length>0 && <>
      <p><strong>{msg("route.required")}</strong></p>
      <ul>{older.map(({role,name,feature,minimum})=>
        <li key={role}>{msg("route.requiredItem",{feature,app:name,version:String(minimum)})}</li>)}</ul>
    </>}
  </details>;
}
