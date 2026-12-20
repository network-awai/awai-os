// Opt-in host session. Receives one ephemeral key from the host via a private
// pipe. A paired local transport mirrors each out to the other device's in.
// Transport cannot decrypt, mint approval for an action or run an action.
import {pathToFileURL} from "node:url";
import {setTimeout as wait} from "node:timers/promises";
import {hostRecords} from "./record-host.mts";

export async function pairHost(id:string,key:string,signal:AbortSignal,notify:(s:string)=>void,root?:string){
 const host=hostRecords(id,root);
 const session=await host.engine.pair(key,host.port);
 const stop=()=>session.stop();
 signal.addEventListener("abort",stop,{once:true});
 try{
   while(!signal.aborted){
     try{
       if(await session.tick())notify("applied");
     }catch(e){
       if((e as Error).message!=="STALE"&&(e as NodeJS.ErrnoException).code!=="EEXIST")throw e;
       notify("retry");
     }
     await wait(2500,undefined,{signal}).catch(e=>{if(!signal.aborted)throw e});
   }
 }finally{stop();signal.removeEventListener("abort",stop)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [, ,id,mode]=process.argv;
 if(process.stdin.isTTY||mode!=="--allow-local-record-sync"||process.argv.length!==4)
   throw Error("Pass one app id, --allow-local-record-sync and a private pairing pipe");
 const control=new AbortController();
 process.once("SIGINT",()=>control.abort());
 process.once("SIGTERM",()=>control.abort());
 const timer=setTimeout(()=>control.abort(),30*60*1000);
 try{
   let key="";
   for await(const chunk of process.stdin){key+=chunk;if(key.length>46)throw Error("PAIRING_CODE")}
   await pairHost(id,key.trim(),control.signal,status=>console.log(id,status));
 }finally{clearTimeout(timer)}
}
