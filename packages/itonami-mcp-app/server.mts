// Itonami MCP app (AWAI-4389, owner decision 2026-12-10): connects Awai apps to agent hosts.
// One agent plugin, installed once, offers every connected Awai app's operations as MCP tools and its screens as
// MCP Apps ui:// resources. Awai apps themselves are Tauri APK / desktop apps installed from Itonami Store.
// stdio JSON-RPC, MCP protocol 2025-11-25, no dependencies.
//
// Consent: a write (readOnly false) runs only after the user accepts an elicitation that names the app, the
// operation and what changes. A host without elicitation gets no writes (fail closed). The host's own tool approval
// does not replace this. Pilot limit: the question is shown by the agent host; the Kotoba consent card in the
// Awai app's own window is the device-bridge unit.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { createProtocolAdapters } from "./protocol-bridge.mts";
import type { StandardApp } from "./protocol-bridge.mts";

const here = import.meta.dirname;
import { bindOperations, projectApplications } from "../../apps/itonami/operations/owner/core.mts";
import {call as libraryCall} from "../../apps/itonami/operations/itonami.mts";
import { catalog,workspaceModules } from "../../apps/itonami/operations/owner/mcp.mts";
import { classifyAppDataSource } from "./device-bridge.mts";
import { loadAppWasmFromEntry, summarizeWasmHandle, type LoadedWasmModule, type WasmRuntimeMeta } from "./wasm-host.mts";
projectApplications(catalog);
const reg = JSON.parse(readFileSync(resolve(here, "apps.json"), "utf8"));
const MIME = "text/html;profile=mcp-app";
type Mod = { app: any; operations: any[]; screens: any[]; call: (n: string, a: any) => { text: string; structured: any } | Promise<{ text: string; structured: any }> };
const apps: Array<{ prefix: string; mod: Mod; protocolAdapters: ReturnType<typeof createProtocolAdapters>; wasm?: LoadedWasmModule }> = [];
const wasmStatusByApp = new Map<string, WasmRuntimeMeta>();
for (const a of reg.apps) {
  const mod = await import(resolve(here, a.operations)) as Mod;
  if (mod.app.appId !== a.appId) throw new Error(`apps.json ${a.appId} does not match module ${mod.app.appId}`);
  const wasm = await loadAppWasmFromEntry(a, here);
  if (wasm) wasmStatusByApp.set(a.appId, summarizeWasmHandle(wasm));
  bindOperations(catalog,a.appId,a.prefix,mod.operations,mod.screens.map(s=>s.id));
  apps.push({ prefix: a.prefix, mod, protocolAdapters: createProtocolAdapters(a.appId as StandardApp, a.prefix, mod as any, a.operations), ...(wasm ? { wasm } : {}) });
}
for(const {prefix,mod} of workspaceModules(libraryCall)){
  bindOperations(catalog,mod.app.appId,prefix,mod.operations,mod.screens.map(s=>s.id));
  apps.push({prefix,mod,protocolAdapters:createProtocolAdapters(mod.app.appId as StandardApp,prefix,mod as any)});
}
const registered = new Set(apps.map(({mod})=>mod.app.appId));
if(registered.size!==apps.length || catalog.some(row=>["host","in-process","workspace"].includes(row.binding)&&!registered.has(row.id)))throw Error("APPLICATION_REGISTRY_DRIFT");
const uri = (m: Mod, s: string) => `ui://${m.app.appId}/${s}`;
const tools = apps.flatMap(({ prefix, mod }) => mod.operations.map((o) => ({
  name: `${prefix}_${o.name}`, title: `${mod.app.title}: ${o.title}`, inputSchema: o.input,
  annotations: { readOnlyHint: o.readOnly, destructiveHint: o.destructive, openWorldHint: o.openWorld },
  ...(o.screen || o.visibility ? { _meta: { ui: { ...(o.screen ? { resourceUri: uri(mod, o.screen) } : {}), ...(o.visibility ? { visibility: o.visibility } : {}) } } } : {}),
})));
const findTool = (name: string) => {
  for (const { prefix, mod } of apps) for (const o of mod.operations) if (`${prefix}_${o.name}` === name) return { mod, o };
  return null;
};

let clientElicits = false, nextId = 1;
const pending = new Map<number, (m: any) => void>();
const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
// A question the host never answers counts as declined after ASK_TIMEOUT_MS (fail closed).
const ASK_TIMEOUT_MS = Number(process.env.ITONAMI_ASK_TIMEOUT_MS ?? 120000);
const ask = (method: string, params: unknown) => new Promise<any>((res) => {
  const id = nextId++;
  const timer = setTimeout(() => { pending.delete(id); res(null); }, ASK_TIMEOUT_MS);
  pending.set(id, (m) => { clearTimeout(timer); res(m); });
  send({ jsonrpc: "2.0", id: `srv-${id}`, method, params });
});

async function consent(mod: Mod, o: any, args: any): Promise<boolean> {
  if (!clientElicits) return false;
  const r = await ask("elicitation/create", {
    message: `${o.consent ? o.consent(args) : `${mod.app.title}: ${o.title}`}\n（アプリ: ${mod.app.appId}、操作: ${o.name}、今回の 1 回だけ）`,
    requestedSchema: { type: "object", properties: { approve: { type: "boolean", title: "許可して実行" } }, required: ["approve"] },
  });
  return r?.result?.action === "accept" && r.result.content?.approve === true;
}

async function handle(m: any): Promise<any> {
  switch (m.method) {
    case "initialize":
      clientElicits = !!m.params?.capabilities?.elicitation;
      return { protocolVersion: "2025-11-25", capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "itonami", title: "Itonami", version: "0.1.0" },
        instructions: `Itonami connects these Awai apps on this device: ${apps.map((a) => a.mod.app.title).join(", ")}. Writes ask the user first.` };
    case "ping": return {};
    case "tools/list": return { tools };
    case "tools/call": {
      const t = findTool(m.params?.name);
      if (!t) throw Object.assign(new Error(`unknown tool ${m.params?.name}`), { code: -32602 });
      const args = m.params?.arguments ?? {};
      const wasmMeta = wasmStatusByApp.get(t.mod.app.appId);
      const bridgeMeta = { awai: { dataSource: classifyAppDataSource(t.mod.app.appId).dataSource, ...(wasmMeta ? { wasmRuntime: wasmMeta } : {}) } };
      if ((!t.o.readOnly || t.o.requiresConsent) && !(await consent(t.mod, t.o, args)))
        return { isError: true, structuredContent: { code: "consent-declined" }, _meta: bridgeMeta, content: [{ type: "text", text: clientElicits ? "ユーザーが許可しなかったので、何も変えていません。" : "この host は確認を出せないので、書き込みはしません。" }] };
      try { const r = await t.mod.call(t.o.name, args); return { content: [{ type: "text", text: r.text }], structuredContent: r.structured, _meta: bridgeMeta }; }
      catch (e: any) { return { isError: true, _meta: bridgeMeta, content: [{ type: "text", text: String(e.message) }], ...(e.code ? { structuredContent: { code: e.code } } : {}) }; }
    }
    case "resources/list":
      return { resources: apps.flatMap(({ mod }) => mod.screens.map((s) => ({ uri: uri(mod, s.id), name: `${mod.app.appId}/${s.id}`, title: s.title, mimeType: MIME }))) };
    case "resources/read": {
      for (const { mod } of apps) for (const s of mod.screens) if (uri(mod, s.id) === m.params?.uri) {
        const wasmMeta = wasmStatusByApp.get(mod.app.appId);
        return { contents: [{ uri: uri(mod, s.id), mimeType: MIME, text: s.html(), _meta: { ui: { csp: { connectDomains: s.connectDomains, resourceDomains: [] }, prefersBorder: true }, ...(wasmMeta ? { awai: { wasmRuntime: wasmMeta } } : {}) } }] };
      }
      throw Object.assign(new Error("unknown resource"), { code: -32002 });
    }
    default: throw Object.assign(new Error(`method not found: ${m.method}`), { code: -32601 });
  }
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  let m: any;
  try { m = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
  if (typeof m.id === "string" && m.id.startsWith("srv-") && !m.method) { const k = Number(m.id.slice(4)); pending.get(k)?.(m); pending.delete(k); return; }
  if (m.id === undefined) return;
  try { send({ jsonrpc: "2.0", id: m.id, result: await handle(m) }); }
  catch (e: any) { send({ jsonrpc: "2.0", id: m.id, error: { code: e.code ?? -32603, message: String(e.message) } }); }
});
