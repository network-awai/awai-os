// Existing awai.link.v1 verifier and device-key custody, not a new identity protocol.
import {deviceDid,loadSession,saveSession} from '../../otehon/shell/src/identity/device.js';
import {createLinkRequest,linkUrl,confirmationCode,openResponse,verifyLink,REQUEST_MS,LINK_ORIGIN} from '../../otehon/shell/src/identity/link.js';
import qrcode from 'qrcode-generator';
import {createClientOperationBroker,createClientConsentHost} from './runtime.js';
export const RELAY='https://relay.awai.network';
// AWAI-3883: finding-9 disclosures (Legal decision via Organizer, 2026-11-23, groups C and E;
// country nullable validator 2026-11-23; merge with main AWAI-3884 2026-11-23). Recipient is
// limited to the entity that operates the endpoint processing logic AND decides the purpose of
// data use (データの利用目的を決める主体); hosting/line/CDN (Cloudflare Worker for the relay) =
// processor, not recipient. Country is UNCONFIRMED: no code is written (country null,
// countryStatus pending); the user-visible note carries the provisional wording and
// confirmCondition what would confirm it. Frequency is validator 'one-time' for
// each-operation consent (all precedents). Relay routes follow main's /v1/ protocol.
const RELAY_DISCLOSURE={recipient:'Awai Network LLC',country:null,countryStatus:'pending',
 data:['承認要求の内容','端末記録'],'special-care':false,
 purpose:'端末承認の受け渡し',frequency:'one-time',
 withdrawal:'relay 側で要求を破棄／端末で拒否',
 note:'登記国: 米国（デラウェア州）。外国にある送り先の説明ページは準備中',confirmCondition:'外国にある送り先の説明ページの公開（法務）'};
const LINK_DISCLOSURE={recipient:'Awai Network LLC',country:null,countryStatus:'pending',
 data:['リンク開始の要求'],'special-care':false,
 purpose:'端末とアカウントのリンク開始',frequency:'one-time',
 withdrawal:'リンクを端末で取り消す',
 note:'登記国: 米国（デラウェア州）。外国にある送り先の説明ページは準備中',confirmCondition:'外国にある送り先の説明ページの公開（法務）'};
const operation={capability:'awai-link',service:'awai-relay',operation:'await-phone-approval',consent:'each-operation','data-categories':['link-topic'],endpoint:{origin:RELAY,routes:[{method:'GET',path:'/v1/:topic/json','query-params':[]}]},disclosure:{...RELAY_DISCLOSURE}};
const openBrowser={capability:'awai-link',service:'awai-identity',operation:'open-link-on-this-device',consent:'each-operation',
  'data-categories':['link-request'],endpoint:{origin:LINK_ORIGIN,'browser-action':'open-account-link'},disclosure:{...LINK_DISCLOSURE}};

export function relayRequestAllowed(input,method='GET') {
  try{const u=new URL(input);return method==='GET'&&u.origin!== 'null'&&u.origin===RELAY&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/v1\/[0-9a-f]{32}\/json$/.test(u.pathname);}catch{return false;}
}
export function createIdentity(changed) {
  let did=null,account=null,state={status:'loading'},abort=null,sequence=0;
  const update=value=>{state=value;changed();};
  const ready=deviceDid().then(async value=>{did=value;account=await loadSession(did);update({status:account?'linked':'ready'});}).catch(()=>update({status:'storage-error'}));
  const operations=[operation,openBrowser];
  const broker=createClientOperationBroker({
    runtime:{schema:'kotoba.app.client-runtime.v1',target:'browser',profile:'trusted-page-v1',entry:'index.html',
      'local-state':{adapter:'localstorage',schema:'awai.account',version:1},operations},
    requestedCapabilities:['awai-link'],approvedOperations:operations,
    hostSupportedOperations:operations.map(op=>[op.capability,op.service,op.operation]),
    browserAdapters:{'awai-identity':{'open-link-on-this-device':({payload})=>{
      if(state.status!=='waiting'||payload.url!==state.url||!window.AwaiHost?.openAccountLink(payload.url))
        throw Error('account-link-browser-unavailable');
    }}},consentHost:createClientConsentHost(),
  });
  async function continueHere(){
    const {status,url}=state;
    if(status!=='waiting'||!abort)return;
    try{
      await broker.invoke(openBrowser,{url},{signal:abort.signal});
    }catch{
      if(state.status==='waiting')update({...state,browserFailed:true});
    }
  }
  async function begin(){
    await ready;if(!did||state.status==='storage-error')return;
    abort?.abort();const run=++sequence;const controller=new AbortController();abort=controller;
    let timer=setTimeout(()=>controller.abort(),REQUEST_MS);
    try{
      update({status:'asking'});
      const {request,privateKey}=await createLinkRequest(did);
      const input=RELAY+'/v1/'+request.topic+'/json';if(!relayRequestAllowed(input))throw Error('scope');
      const response=await broker.invoke({capability:'awai-link',service:'awai-relay',operation:'await-phone-approval'},{input,init:{method:'GET'}},{signal:controller.signal});
      if(!response.ok||!response.body)throw Error('relay');
      const url=linkUrl(request),qr=qrcode(0,'M');qr.addData(url);qr.make();
      if(run!==sequence)return;
      update({status:'waiting',url,code:confirmationCode(request),qr:'data:image/svg+xml;base64,'+btoa(qr.createSvgTag(4,2))});
      const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer='',received=0;
      try{for(;;){
        const {value,done}=await reader.read();if(done)throw Error('relay-closed');
        received+=value.length;if(received>1024*1024)throw Error('relay-budget');buffer+=value;
        const lines=buffer.split('\n');buffer=lines.pop();if(buffer.length>131072)throw Error('relay-budget');
        for(const line of lines){
          if(!line.trim())continue;
          let event;try{event=JSON.parse(line);}catch{continue;}
          if(event.event!=='message'||typeof event.message!=='string'||event.message.length>65536)continue;
          let response;try{response=await openResponse(request,privateKey,event.message);verifyLink({request,response,deviceDid:did});}catch{continue;}
          if(run!==sequence||controller.signal.aborted)return;
          await saveSession(request,response);const restored=await loadSession(did);if(!restored)throw Error('restore');
          account=restored;if(run===sequence)update({status:'linked'});return;
        }
      }}finally{await reader.cancel().catch(()=>{});}
    }catch(error){if(run===sequence)update({status:controller.signal.aborted?'expired':state.status==='asking'?'denied-or-unavailable':'unavailable'});}
    finally{clearTimeout(timer);}
  }
  return {get state(){return state;},get account(){if(account&&Date.parse(account.expiresAt)<=Date.now())account=null;return account;},begin,continueHere,cancel(){sequence++;abort?.abort();if(!account)state={status:'ready'};}};
}
