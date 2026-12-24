import {useState} from "react";
import {msg} from "./messages.ts";

export interface ThreatListHost {
  getThreatListUpdates?():boolean;
  setThreatListUpdates?(on:boolean):boolean;
}

/**
 * Whether Home may fetch the list of dangerous sites from yataverse.com. It is off until the person turns it on here,
 * and the text names the service and what it receives (AWAI-4687). An older host without the setting shows nothing.
 */
export function ThreatListConsent(){
  const host=(globalThis as unknown as {AwaiHost?:ThreatListHost}).AwaiHost;
  const [on,setOn]=useState(()=>host?.getThreatListUpdates?.()===true);
  if(!host?.getThreatListUpdates || !host.setThreatListUpdates) return null;
  return <label className="ms-consent">
    <input type="checkbox" checked={on} onChange={event=>setOn(host.setThreatListUpdates!(event.currentTarget.checked)===true)} />
    <span>{msg("threats.updates")}<small>{msg("threats.note")}</small></span>
  </label>;
}
