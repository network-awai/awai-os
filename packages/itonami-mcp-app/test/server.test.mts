// Itonami MCP app over stdio (AWAI-4389): tools and ui:// screens from Yotei, consent before writes, fail closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const root = resolve(import.meta.dirname, "..");
function start(opts: { elicit?: "accept" | "decline" | "silent" | null } = {}) {
  const state = join(mkdtempSync(join(tmpdir(), "itonami-mcp-")), "yotei.json");
  const p = spawn(process.execPath, [join(root, "server.mts")], { env: { ...process.env, HOME: resolve(state, '..'), YOTEI_STATE: state, ITONAMI_ASK_TIMEOUT_MS: "300" }, stdio: ["pipe", "pipe", "inherit"] });
  const waiters = new Map<number, { resolve: (m: any) => void; reject: (e: Error) => void }>(); const asked: any[] = [];
  let exited: Error | null = null;
  const failWaiters = (err: Error) => {
    if (exited) return;
    exited = err;
    for (const [k, w] of waiters) { waiters.delete(k); w.reject(err); }
  };
  p.once("error", (err) => failWaiters(err instanceof Error ? err : new Error(String(err))));
  p.once("exit", (code, signal) => failWaiters(new Error(`server.mts exited prematurely (code=${code}, signal=${signal})`)));
  createInterface({ input: p.stdout! }).on("line", (l) => {
    const m = JSON.parse(l);
    if (m.method === "elicitation/create") {
      asked.push(m.params);
      if (opts.elicit === "silent") return;
      const result = opts.elicit === "accept" ? { action: "accept", content: { approve: true } } : { action: "decline" };
      p.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\n"); return;
    }
    const w = waiters.get(m.id);
    if (w) { waiters.delete(m.id); w.resolve(m); }
  });
  let id = 0;
  const rpc = (method: string, params: any = {}) => new Promise<any>((res, rej) => {
    if (exited) { rej(exited); return; }
    const k = ++id; waiters.set(k, { resolve: res, reject: rej }); p.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: k, method, params }) + "\n");
  });
  const init = () => rpc("initialize", { protocolVersion: "2025-11-25", capabilities: opts.elicit === null ? {} : { elicitation: {} }, clientInfo: { name: "test", version: "1" } });
  return { rpc, init, asked, state, stop: () => p.kill() };
}

test("lists Yotei's operations as tools with hints and a ui:// screen", async () => {
  const s = start(); await s.init();
  try {
  const { result } = await s.rpc("tools/list");
  const names = result.tools.map((t: any) => t.name).filter((n: string) => n.startsWith("yotei_")).sort();
  assert.ok(names.includes("yotei_add_event"));
  assert.ok(names.includes("yotei_delete_event"));
  assert.ok(names.includes("yotei_get_state"));
  assert.ok(names.includes("yotei_list_events"));
  assert.ok(names.includes("yotei_put_state"));
  assert.ok(names.includes("yotei_run_events_in_range"));
  assert.ok(names.includes("yotei_calendar_list"));
  assert.equal(names.length, 43);
  for (const n of ["yotei_get_state", "yotei_put_state"])
    assert.deepEqual(result.tools.find((t: any) => t.name === n)._meta.ui.visibility, ["app"]);
  const del = result.tools.find((t: any) => t.name === "yotei_delete_event");
  assert.equal(del.annotations.destructiveHint, true);
  assert.equal(del._meta.ui.resourceUri, "ui://network.awai.yotei/app");
  const r = await s.rpc("resources/read", { uri: "ui://network.awai.yotei/app" });
  assert.equal(r.result.contents[0].mimeType, "text/html;profile=mcp-app");
  const html = r.result.contents[0].text;
  assert.match(html, /default-src 'none'/);
  assert.match(html, /予定を追加/); // Yotei's own index.html body
  assert.match(html, /yotei_put_state/); // storage goes through the Itonami MCP app
  } finally { s.stop(); }
});

test("Yotei's own screen saves through put_state: revision check and consent", async () => {
  const s = start({ elicit: "accept" }); await s.init();
  try {
  const g = await s.rpc("tools/call", { name: "yotei_get_state", arguments: {} });
  assert.equal(g.result.structuredContent.revision, 0); assert.equal(s.asked.length, 0);
  const data = { schema: "itonami.yotei.state.v1", events: [{ id: "e1", title: "設計レビュー", at: Date.parse("2026-12-11T10:00:00+09:00") }] };
  const p = await s.rpc("tools/call", { name: "yotei_put_state", arguments: { expectedRevision: 0, data } });
  assert.equal(p.result.isError, undefined); assert.equal(p.result.structuredContent.revision, 1);
  assert.match(s.asked[0].message, /足す: 設計レビュー/);
  const stale = await s.rpc("tools/call", { name: "yotei_put_state", arguments: { expectedRevision: 0, data } });
  assert.equal(stale.result.isError, true); assert.equal(stale.result.structuredContent.code, "state-conflict");
  const l = await s.rpc("tools/call", { name: "yotei_list_events", arguments: {} });
  assert.equal(l.result.structuredContent.events[0].title, "設計レビュー");
  } finally { s.stop(); }
});

test("a write asks first; accept writes, the screen data comes back", async () => {
  const s = start({ elicit: "accept" }); await s.init();
  try {
  const r = await s.rpc("tools/call", { name: "yotei_add_event", arguments: { title: "打ち合わせ", at: "2026-12-11T10:00:00+09:00" } });
  assert.equal(r.result.isError, undefined);
  assert.equal(s.asked.length, 1);
  assert.match(s.asked[0].message, /打ち合わせ/); assert.match(s.asked[0].message, /network\.awai\.yotei/);
  assert.equal(r.result.structuredContent.events[0].title, "打ち合わせ");
  const id = r.result.structuredContent.events[0].id;
  const d = await s.rpc("tools/call", { name: "yotei_delete_event", arguments: { id } });
  assert.equal(d.result.structuredContent.events.length, 0);
  assert.equal(s.asked.length, 2); assert.match(s.asked[1].message, /元に戻せません/);
  } finally { s.stop(); }
});

test("decline or a host without elicitation changes nothing; reads need no question", async () => {
  for (const elicit of ["decline", null, "silent"] as const) {
    const s = start({ elicit }); await s.init();
    try {
    const r = await s.rpc("tools/call", { name: "yotei_add_event", arguments: { title: "x", at: "2026-12-11T10:00:00+09:00" } });
    assert.equal(r.result.isError, true);
    assert.equal(existsSync(s.state), false, "no state written");
    const l = await s.rpc("tools/call", { name: "yotei_list_events", arguments: {} });
    assert.deepEqual(l.result.structuredContent.events, []);
    } finally { s.stop(); }
  }
});

test("bad input is rejected by Yotei's own model", async () => {
  const s = start({ elicit: "accept" }); await s.init();
  try {
  const r = await s.rpc("tools/call", { name: "yotei_add_event", arguments: { title: "x", at: "2026-12-11 10:00" } });
  assert.equal(r.result.isError, true);
  } finally { s.stop(); }
});

test("plugin manifests agree and point at the server", () => {
  const p = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"));
  const c = JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8"));
  const m = JSON.parse(readFileSync(join(root, "mcp.json"), "utf8"));
  assert.equal(p.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.equal(c.name, p.name); assert.equal(c.version, p.version);
  assert.ok(m.mcpServers.itonami.args[0].endsWith("/server.mts"));
});

test("a second app is offered beside Yotei: Tanaoroshi's tools and screen (AWAI-4392)", async () => {
  const s = start(); await s.init();
  try {
    const { result } = await s.rpc("tools/list");
    const names = result.tools.map((t: any) => t.name).filter((n: string) => n.startsWith("tanaoroshi_")).sort();
    assert.equal(names.length, 19);
    for (const expected of ["tanaoroshi_shipPlan", "tanaoroshi_shipState", "tanaoroshi_cleanupPlan", "tanaoroshi_record"]) {
      assert.ok(names.includes(expected), expected);
    }
    const why = result.tools.find((t: any) => t.name === "tanaoroshi_why");
    assert.equal(why.annotations.readOnlyHint, true);
    assert.equal(why._meta.ui.resourceUri, "ui://network.itonami.tanaoroshi/app");
    const r = await s.rpc("resources/read", { uri: "ui://network.itonami.tanaoroshi/app" });
    assert.match(r.result.contents[0].text, /tanaoroshi_/);
  } finally { s.stop(); }
});

test("Itonami library binds the shared screen, consent and revision to this host", async () => {
  for (const elicit of ["decline", "accept"] as const) {
    const s = start({ elicit });
    try {
      await s.init();
      const id = "network.itonami.app";
      const call = async (name:string, args={}) => (await s.rpc("tools/call", {name:"itonami_"+name, arguments:args})).result;
      const html = (await s.rpc("resources/read", {uri:"ui://"+id+"/app"})).result.contents[0].text;
      assert.match(html, /ui\/initialize/);
      assert.match(html, /itonami_set_pin/);
      const {applications, state} = (await call("list_applications")).structuredContent;
      assert.ok(applications.some((a:any)=>a.id===id && a.ownerRepo==="cloud-itonami/itonami"));
      assert.equal(state.revision,0);
      const input = {id,pinned:true,expectedRevision:0};
      const action = await call("set_pin",input);
      assert.equal(s.asked.length,1);
      if(elicit==="accept"){
        assert.equal(action.structuredContent.revision,1);
        assert.equal((await call("set_pin",input)).isError,true);
      }else assert.equal(action.structuredContent.code,"consent-declined");
      const after = (await call("get_state")).structuredContent;
      assert.deepEqual(after.pins,elicit==="accept"?[id]:[]);
      assert.equal(after.revision,elicit==="accept"?1:0);
    } finally {s.stop()}
  }
});

test("merge sync round-trip across two isolated hosts", async () => {
  const s1 = start({ elicit: "accept" });
  const s2 = start({ elicit: "accept" });
  try {
    await s1.init();
    await s2.init();

    const list = await s1.rpc("tools/call", { name: "itonami_list_applications", arguments: {} });
    const apps = list.result.structuredContent.applications;
    const ws = apps.find((a: any) => a.binding === "workspace");
    assert.ok(ws, "workspace application exists");
    const { prefix, kinds } = ws;
    const kind = kinds[0];

    // Write initial state on host 1
    const put1 = await s1.rpc("tools/call", { name: `${prefix}_put_state`, arguments: { kind, note: "initial", pinned: false, expectedRevision: 0 } });
    assert.equal(put1.result.structuredContent.revision, 1);

    // Read back on host 1
    const get1 = await s1.rpc("tools/call", { name: `${prefix}_get_state`, arguments: {} });
    assert.equal(get1.result.structuredContent.note, "initial");
    assert.equal(get1.result.structuredContent.revision, 1);

    // Export from host 1
    const exp = await s1.rpc("tools/call", { name: "itonami_export_sync", arguments: {} });
    assert.equal(typeof exp.result.structuredContent.code, "string");

    // Import on host 2
    const imp = await s2.rpc("tools/call", { name: "itonami_merge_sync", arguments: { code: exp.result.structuredContent.code, expectedRevision: 0 } });
    assert.equal(imp.result.structuredContent.revision, 1);

    // Verify host 2 has the state
    const get2 = await s2.rpc("tools/call", { name: `${prefix}_get_state`, arguments: {} });
    assert.equal(get2.result.structuredContent.note, "initial");
    assert.equal(get2.result.structuredContent.revision, 1);

    // Update note on host 2 with revision=1
    const put2 = await s2.rpc("tools/call", { name: `${prefix}_put_state`, arguments: { kind, note: "updated", pinned: true, expectedRevision: 1 } });
    assert.equal(put2.result.structuredContent.revision, 2);

    // Export from host 2 and merge into host 1
    const exp2 = await s2.rpc("tools/call", { name: "itonami_export_sync", arguments: {} });
    const imp2 = await s1.rpc("tools/call", { name: "itonami_merge_sync", arguments: { code: exp2.result.structuredContent.code, expectedRevision: 1 } });
    assert.equal(imp2.result.structuredContent.revision, 2);

    // Verify host 1 now has updated state
    const get1b = await s1.rpc("tools/call", { name: `${prefix}_get_state`, arguments: {} });
    assert.equal(get1b.result.structuredContent.note, "updated");
    assert.equal(get1b.result.structuredContent.pinned, true);
    assert.equal(get1b.result.structuredContent.revision, 2);

    // Invalid id injection to scoped put_state is rejected
    const bad = await s1.rpc("tools/call", { name: `${prefix}_put_state`, arguments: { id:"network.itonami.app", kind, note: "invalid", pinned: false, expectedRevision: 2 } });
    assert.equal(bad.result.isError, true);
    const inject = await s1.rpc("tools/call", { name: `${prefix}_put_state`, arguments: { kind: "MissingKind", note: "x", pinned: false, expectedRevision: 2 } });
    assert.equal(inject.result.isError, true);
  } finally {
    s1.stop();
    s2.stop();
  }
});

test("Pinned owner actions require consent, reject stale writes and isolate records",async()=>{
 for(const elicit of ["accept","decline"] as const){
  const s=start({elicit});
  try{
   await s.init();
   const {result}=await s.rpc("tools/list");
   const tool=result.tools.find((t:any)=>t.name.endsWith("_run_createShrine"));
   assert.deepEqual(tool._meta.ui.visibility,["app"]);
   const call=async(name:string,args:any={})=>(await s.rpc("tools/call",{name,arguments:args})).result;
   const args={expectedRevision:0,input:{shrineId:"test",name:"Test"}};
   const saved=await call(tool.name,args);
   if(elicit==="decline"){
    assert.equal(saved.structuredContent.code,"consent-declined");
    assert.equal(s.asked.length,1);continue;
   }
   assert.equal(saved.structuredContent.output.status,"created");
   assert.equal((await call(tool.name,args)).isError,true);
   const state=(await call(tool.name.replace("run_createShrine","read_records"))).structuredContent;
   assert.equal(state.revision,1);
   assert.equal(Object.keys(state.cells).length,1);
   const other=result.tools.find((t:any)=>t.name.endsWith("_run_absorb"));
   assert.equal((await call(other.name.replace("run_absorb","read_records"))).structuredContent.revision,0);
   assert.ok(!Buffer.from((await call("itonami_export_sync")).structuredContent.code, "base64url").toString().includes("shrine"));
  }finally{s.stop()}
 }
});
