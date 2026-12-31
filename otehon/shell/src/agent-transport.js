import {AGENT_ORIGIN,NO_AGENT_ORIGIN} from './agent-origin.js';
export const NO_ADDRESS='agent-address-missing';
// Native network adapter readiness only. No credentials, service approvals or broker replacement.
export async function ensureAgentTransport(invoke=globalThis.__TAURI_INTERNALS__?.invoke,origin=AGENT_ORIGIN){
 if(origin===NO_AGENT_ORIGIN)throw Error(NO_ADDRESS);
 if(typeof invoke!=='function')return;
 const state=await invoke('awai_agent_transport');
 if(state?.schema!=='awai.agent-transport-status.v1'||state.ready!==true||!['direct','managed-wired-tailnet'].includes(state.mode)||(state.mode==='managed-wired-tailnet'&&state.origin!==origin))throw Error('agent-transport-unavailable');
}
