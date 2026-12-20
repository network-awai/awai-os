// End-to-end stdio check for a prepared host. No elicitation capability, no user data.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {catalog} from "../../apps/itonami/operations/owner/mcp.mts";
import registry from "./apps.json" with {type:"json"};

const home=mkdtempSync(join(tmpdir(),"itonami-screen-"));
const server=spawn(process.execPath,[join(import.meta.dirname,"server.mts")],{
  cwd:home,env:{HOME:home,YOTEI_STATE:join(home,"yotei.json")},stdio:["pipe","pipe","inherit"],timeout:90000,
});
const replies=createInterface({input:server.stdout})[Symbol.asyncIterator]();
let next=0;
async function rpc(method:string,params:unknown={}){
  const id=++next;
  server.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
  const response=await replies.next();
  assert.ok(!response.done,"MCP child exited");
  const message=JSON.parse(response.value);
  assert.equal(message.id,id);
  assert.ok(!message.error,message.error?.message);
  return message.result;
}
try{
  await rpc("initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"screen-check",version:"1"}});
  const {tools}=await rpc("tools/list");
  const {resources}=await rpc("resources/list");
  const call=(name:string)=>rpc("tools/call",{name,arguments:{}});
  const library=await call("itonami_list_applications");
  assert.equal(library.structuredContent.applications.length,catalog.length);
  let count=0,failures=0,denied=0,reads=0;
  for(const entry of [...registry.apps,...catalog.filter(r=>r.binding==="workspace").map(r=>({appId:r.id,prefix:r.prefix!}))]){
    const row=catalog.find(r=>r.id===entry.appId)!;
    for(const op of [...row.actions,...row.functions]){
      const tool=tools.find((t:any)=>t.name===op);
      assert.equal(tool.annotations.readOnlyHint,row.functions.includes(op),op);
      if(row.actions.includes(op)||op==="itonami_export_sync"){
        const result=await call(op);
        assert.equal(result.structuredContent?.code,"consent-declined",op);
        denied++;
      }
    }
    const state=entry.prefix+"_get_state";
    if(row.functions.includes(state)){
      const result=await call(state);
      assert.ok(!result.isError && result.structuredContent,state);
      reads++;
    }
    for(const uri of row.screens){
      assert.ok(resources.some((r:any)=>r.uri===uri));
      try{
        const {contents}=await rpc("resources/read",{uri});
        assert.equal(contents[0].mimeType,"text/html;profile=mcp-app");
        assert.match(contents[0].text,/<script/i);
        console.log("PASS",uri);
        count++;
      }catch(error){
        failures++;
        console.error("FAIL",uri,(error as Error).message.slice(0,140));
      }
    }
  }
  console.log({count,failures,denied,reads,tools:tools.length});
  assert.equal(failures,0);
  assert.equal(count,resources.length);
}finally{server.kill()}
