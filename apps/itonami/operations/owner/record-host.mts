// The host owns persistence. Per-app CAS covers independent stdio processes and the
// optional, explicitly paired file transport. No listener or credentials in the WebView.
import {existsSync,openSync,closeSync,readFileSync,writeFileSync,renameSync,mkdirSync,lstatSync,unlinkSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {domains} from "./domains.mts";
import {recordEngine,emptyRecords,type RecordPort,type Snapshot} from "./records.mts";

export function domain(id:string){
 return Object.hasOwn(domains,id)?domains[id as keyof typeof domains]:undefined;
}
export function hostRecords(id:string,root=join(homedir(),".local","state","itonami","records")){
 const owner=domain(id);if(!owner)throw Error("UNBOUND");
 const engine=recordEngine(id,owner);
 const dir=join(root,id);
 const verify=(path:string,directory=false)=>{
   const stat=lstatSync(path);
   if(stat.uid!==process.getuid?.()||(stat.mode&0o077)||(directory?!stat.isDirectory():!stat.isFile()||stat.nlink!==1||stat.size>6000000))
     throw Error("UNSAFE_RECORD_PATH");
 };
 const ensure=(path:string)=>{mkdirSync(path,{mode:0o700,recursive:true});verify(path,true)};
 const atomic=(file:string,data:string)=>{
   const tmp=file+"."+randomUUID();
   writeFileSync(tmp,data,{mode:0o600,flag:"wx"});
   renameSync(tmp,file);
 };
 const file=join(dir,"state.json");
 function read():Snapshot{
   if(!existsSync(root))return emptyRecords();
   verify(root,true);
   if(!existsSync(dir))return emptyRecords();
   verify(dir,true);
   if(!existsSync(file))return emptyRecords();
   verify(file);
   const snapshot=JSON.parse(readFileSync(file,"utf8"));
   if(!Number.isSafeInteger(snapshot.revision)||snapshot.revision<0)throw Error("CORRUPT_REVISION");
   return {revision:snapshot.revision,cells:engine.merge({},snapshot.cells)};
 }
 const port:RecordPort={
   read:async()=>read(),
   commit:async(before,cells)=>{
     ensure(root);ensure(dir);
     const lock=join(dir,"write.lock"),fd=openSync(lock,"wx",0o600);
     try{
       if(read().revision!==before)throw Error("STALE");
       atomic(file,JSON.stringify({revision:before+1,cells:engine.merge({},cells)}));
     }finally{closeSync(fd);unlinkSync(lock)}
   },
   exchange:async(channel,envelope)=>{
     if(!/^[0-9a-f]{64}$/.test(channel))throw Error("CHANNEL");
     ensure(root);ensure(dir);
     const mailbox=join(dir,channel);ensure(mailbox);
     if(envelope)atomic(join(mailbox,"out"),envelope);
     const input=join(mailbox,"in");
     if(!existsSync(input))return null;
     verify(input);return readFileSync(input,"utf8");
   },
 };
 return {engine,port,read,async execute(name:string,args:any){
   const state=read();
   if(!args||Object.keys(args).sort().join()!=="expectedRevision,input"||state.revision!==args.expectedRevision)throw Error("STALE");
   const plan=await engine.run(state,name,args.input);
   if(plan.changed)await port.commit(state.revision,plan.cells);
   return {text:"Local result",structured:{output:plan.output??null}};
 }};
}

export function recordTools(id:string){
 const owner=domain(id);if(!owner)return [];
 const {app}=owner();
 const scoped={visibility:["app"],openWorld:false,destructive:false,requiresConsent:true};
 return [{...scoped,name:"read_records",readOnly:true,title:"Read app records",input:{type:"object",properties:{},additionalProperties:false}},
 ...app.actions.map((action:any)=>({
   ...scoped,name:"run_"+action.name,title:action.label,readOnly:false,destructive:true,
   consent:()=>(app.title+" · "+action.label+" — このアプリの端末内記録を読み取り、変更する場合があります。"),
   input:{type:"object",required:["expectedRevision","input"],additionalProperties:false,properties:{
     expectedRevision:{type:"integer",minimum:0},input:{type:"object",additionalProperties:false,
       required:action.fields.filter((f:any)=>f.required).map((f:any)=>f.name),
       properties:Object.fromEntries(action.fields.map((f:any)=>[f.name,
          f.type==="number"?{type:"number"}:f.type==="list"?{type:"array",items:{type:"string"}}:
          f.type==="checkbox"?{type:"boolean"}:f.type==="json"?{}:f.options?{type:"string",enum:f.options}:{type:"string"}]))
     }
   }}
 }))];
}
