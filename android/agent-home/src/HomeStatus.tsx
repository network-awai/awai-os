import {msg} from "./messages.ts";
import {useOsdkObjects} from "@osdk/react";
import {HomeAgent,HomeApp,HomeDevice} from "./ontology.ts";
import {ThreatListConsent} from "./ThreatListConsent.tsx";
import {NearbyApps} from "./NearbyApps.tsx";

type Row=Record<string,string>;
const rows=(q:{data?:unknown})=>q.data as Row[]|undefined;

/** This device, its apps and its bots, from the on-device ontology. What nobody measured says so (AWAI-4357). */
export function HomeStatus({openStore}:{openStore?:()=>void}){
  const devices=useOsdkObjects(HomeDevice), apps=useOsdkObjects(HomeApp,{pageSize:1024}), agents=useOsdkObjects(HomeAgent);
  const device=rows(devices)?.[0], installed=rows(apps), bots=rows(agents);
  const none=msg("unit.unmeasured");
  const kind=device?.isPC==="true" ? msg("unit.pc") : device?.isPC==="false" ? msg("unit.mobile") : none;
  // Android always has at least one app to open, so an empty list means the host gave none.
  const count=installed?.length && !apps.error ? msg("count.items",{count:installed.length}) : none;
  return <details className="ms-route">
    <summary>{msg("unit.title")}{msg("gap")}{kind}</summary>
    <dl>
      <dt>{msg("unit.storage")}</dt>
      <dd>{device?.storageKind==="persistent" ? msg("unit.kept") : device?.storageKind==="temporary" ? msg("unit.temporary") : none}</dd>
      <dt>{msg("nav.apps")}</dt><dd>{count}</dd>
      {(bots ?? []).map(bot=>[
        <dt key={bot.agentId}>{bot.displayName}</dt>,
        <dd key={bot.agentId+"-state"}>{msg(bot.availability==="ready" ? "unit.installed" : "status.missing")}</dd>,
        <dt key={bot.agentId+"-run"}>{msg("unit.lastRun",{bot:bot.displayName})}</dt>,
        <dd key={bot.agentId+"-ran"}>{bot.activity==="unknown" ? none : bot.activity}</dd>,
      ])}
      <dt>{msg("unit.otherBots")}</dt><dd>{none}</dd>
    </dl>
    <p>{msg("unit.note")}</p>
    <ThreatListConsent />
    <NearbyApps installed={(installed ?? []).map(a=>({id:a.appId,label:a.label}))} openStore={openStore} />
  </details>;
}
