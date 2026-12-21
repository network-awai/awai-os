// Host-side persistence for the canonical Itonami library. No Android WebView path is assumed.
import {closeSync,existsSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {createLibraryOperations} from "./owner/mcp.mts";
export {app,operations,screens} from "./owner/mcp.mts";

const directory=join(homedir(),".local","state","itonami","library");
const file=join(directory,"pins.json");
const lock=join(directory,"write.lock");
function verify(path:string,isFile=false){
  const info=lstatSync(path);
  if(info.uid!==process.getuid?.()||(info.mode&0o077)||
      (isFile?(!info.isFile()||info.nlink!==1||info.size>3000000):!info.isDirectory()))throw Error("UNSAFE_LIBRARY_STORAGE");
}
const run=createLibraryOperations(()=>{
  if(!existsSync(directory))return null;
  verify(directory);
  if(!existsSync(file))return null;
  verify(file,true);
  return JSON.parse(readFileSync(file,"utf8"));
},state=>{
  const tmp=file+"."+randomUUID();
  writeFileSync(tmp,JSON.stringify(state),{mode:0o600,flag:"wx"});
  renameSync(tmp,file);
});
export function call(name:string,args:unknown={}){
  if(!["set_pin","put_workspace","merge_sync"].includes(name))return run(name,args);
  mkdirSync(directory,{recursive:true,mode:0o700});
  verify(directory);
  const handle=openSync(lock,"wx",0o600);
  try{return run(name,args)}
  finally{closeSync(handle);unlinkSync(lock)}
}
