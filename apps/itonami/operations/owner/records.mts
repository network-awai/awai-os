// One app per replica. Only the Tauri owner's LocalStore is projected, never
// library notes, credentials, other origins or arbitrary WebView storage.
export type Cell={stamp:number;author:string;payload:string|null};
export type Snapshot={revision:number;cells:Record<string,Cell>};
export type Owner=()=>{app:any;LocalStore:any};
export type RecordPort={
 read:()=>Promise<Snapshot>;
 commit:(before:number,cells:Snapshot["cells"])=>Promise<void>;
 exchange?:(channel:string,envelope:string|null)=>Promise<string|null>;
};
export const emptyRecords=():Snapshot=>({revision:0,cells:{}});

// This closure is shared by the WebView, Node and isolated MCP resource.
export function recordEngine(id:string,owner:Owner){
 const {app,LocalStore}=owner();
 const limit=1024*1024;
 const fail=(message:string):never=>{throw Error(message)};
 const safe=(s:string)=>typeof s==="string"&&s.length>0&&s.length<=512&&!(s in Object.prototype);
 const json=(value:string)=>JSON.parse(value,(k,v)=>k in Object.prototype?fail("BAD_KEY"):v);
 function merge(left:Snapshot["cells"],right:Snapshot["cells"]){
   const result:Snapshot["cells"]=Object.create(null);
   for(const source of [left,right]){
     if(!source||typeof source!=="object"||Array.isArray(source)||JSON.stringify(source).length>limit)fail("BAD_REPLICA");
     for(const [key,cell] of Object.entries(source)){
       const parts=json(key);
       if(!Array.isArray(parts)||parts.length!==2||!parts.every(safe)||JSON.stringify(parts)!==key||
          !cell||Object.keys(cell).sort().join()!=="author,payload,stamp"||
          !Number.isSafeInteger(cell.stamp)||cell.stamp<1||cell.stamp>=Number.MAX_SAFE_INTEGER-1||
          typeof cell.author!=="string"||!/^[a-f0-9]{32}$/.test(cell.author))fail("BAD_CELL");
       if(cell.payload!==null){
         if(typeof cell.payload!=="string")fail("BAD_RECORD");
         const record=json(cell.payload);
         if(!record||typeof record!=="object"||!("value" in record))fail("BAD_RECORD");
       }
       const prior=result[key];
       if(prior&&prior.stamp===cell.stamp&&prior.author===cell.author&&prior.payload!==cell.payload)fail("FORK");
       if(!prior||cell.stamp>prior.stamp||(cell.stamp===prior.stamp&&cell.author>prior.author))
         result[key]={stamp:cell.stamp,author:cell.author,payload:cell.payload};
     }
   }
   if(JSON.stringify(result).length>limit)fail("CAPACITY");
   return Object.fromEntries(Object.keys(result).sort().map(k=>[k,result[k]]));
 }
 function materialize(cells:Snapshot["cells"]){
   const collections:Record<string,Record<string,unknown>>=Object.create(null);
   for(const [k,c] of Object.entries(merge({},cells))){
     if(c.payload===null)continue;
     const [collection,key]=json(k);
     (collections[collection]??=Object.create(null))[key]=json(c.payload);
   }
   return {schema:"itonami.local-store.v1",collections};
 }
 async function run(before:Snapshot,name:string,args:Record<string,unknown>){
   const action=app.actions.find((a:any)=>a.name===name);
   if(!action||!args||Array.isArray(args)||typeof args!=="object"||
      Object.keys(args).some(k=>!action.fields.some((f:any)=>f.name===k)))fail("ACTION");
   for(const f of action.fields){
     const value=args[f.name];
     if(value===undefined&&!f.required)continue;
     if(value===undefined||value===""&&f.required||
       (f.type==="number"?!Number.isFinite(value):
        f.type==="checkbox"?typeof value!=="boolean":
        f.type==="list"?!Array.isArray(value)||value.some(x=>typeof x!=="string"):
        f.type==="select"?!f.options.includes(value):
        f.type!=="json"&&typeof value!=="string"))fail("FIELD "+f.name);
   }
   const cells=merge({},before.cells);
   let raw=JSON.stringify(materialize(cells));
   const storage={getItem:()=>raw,setItem:(k:string,v:string)=>{if(k!==app.storageKey)fail("APP_SCOPE");raw=v}};
   const store=new LocalStore({did:app.did,key:app.storageKey,storage});
   const output=await action.run(store,json(JSON.stringify(args)));
   if(store.lastSaveError)throw store.lastSaveError;
   const next:Record<string,string>=Object.create(null);
   for(const [collection,records] of Object.entries(json(raw).collections))
     for(const [key,record] of Object.entries(records as object))next[JSON.stringify([collection,key])]=JSON.stringify(record);
   const patch:Snapshot["cells"]={};
   const author=crypto.randomUUID().replaceAll("-","");
   for(const key of new Set([...Object.keys(cells),...Object.keys(next)])){
     const payload=next[key]??null;
     if(payload!==(cells[key]?.payload??null))patch[key]={stamp:(cells[key]?.stamp??0)+1,author,payload};
   }
   return {output,changed:Object.keys(patch).length>0,cells:merge(cells,patch)};
 }
 // Key is 32 random bytes, supplied at pairing. No passphrases, URLs, or persisted key.
 const encode=(data:Uint8Array)=>{
   let str="";for(let i=0;i<data.length;i+=8192)str+=String.fromCharCode(...data.subarray(i,i+8192));
   return btoa(str);
 };
 const decode=(s:string)=>Uint8Array.from(atob(s),ch=>ch.charCodeAt(0));
 const newKey=()=>encode(crypto.getRandomValues(new Uint8Array(32)));
 async function pair(code:string,port:RecordPort){
   if(!port.exchange||!(/^[A-Za-z0-9+/]{43}=$/.test(code))||encode(decode(code))!==code)fail("PAIRING_CODE");
   const bytes=decode(code),utf=new TextEncoder();
   const key=await crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
   const context=utf.encode("itonami.records.v1/"+id);
   const hash=await crypto.subtle.digest("SHA-256",new Uint8Array([...context,...bytes]));
   const channel=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
   let stopped=false,busy=false,last="",seen="";
   async function tick(){
     if(stopped||busy)return false;
     busy=true;
     try{
       const current=await port.read(), body=JSON.stringify(merge({},current.cells));
       if(stopped)return false;
       let envelope=null;
       if(last!==body&&body!=="{}"){
         const iv=crypto.getRandomValues(new Uint8Array(12));
         const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:context},key,utf.encode(body));
         const chunk=new Uint8Array(12+cipher.byteLength);chunk.set(iv);chunk.set(new Uint8Array(cipher),12);
         envelope=encode(chunk);
       }
       if(stopped)return false;
       const incoming=await port.exchange!(channel,envelope);
       if(stopped)return false;
       last=body;
       if(!incoming||incoming===seen)return false;
       if(incoming.length>6000000)fail("CAPACITY");
       const packet=decode(incoming);
       const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:packet.slice(0,12),additionalData:context},key,packet.slice(12));
       const merged=merge(current.cells,json(new TextDecoder("utf-8",{fatal:true}).decode(clear)));
       if(stopped)return false;
       if(JSON.stringify(merged)!==body){
         await port.commit(current.revision,merged);
         seen=incoming;
         return true;
       }
       seen=incoming;return false;
     }finally{busy=false}
   }
   return {tick,stop:()=>{stopped=true}};
 }
 return {app,materialize,merge,run,pair,newKey};
}
