// Otegami's MCP Apps screen is the app's own production React bundle (dist/app.js + style.css).
// The same App.tsx, OtegamiScreen.tsx and generated OSDK client are used; the MCP host shim
// only supplies the transport boundary. No second MCP-only screen is maintained here.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");
const read = (name: string) => readFileSync(resolve(dist, name), "utf8");

const MCP_HOST = String.raw`
const pending = new Map(); let nextId = 1;
window.addEventListener('message', (ev) => {
  if (ev.source !== window.parent) return; const m = ev.data;
  if (m && m.jsonrpc === '2.0' && m.id !== undefined && pending.has(m.id) && !m.method) { pending.get(m.id)(m); pending.delete(m.id); }
});
const rpc = (method, params) => new Promise((res) => { const id = 'view-' + nextId++; pending.set(id, res); window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*'); });
async function tool(name, args) {
  const m = await rpc('tools/call', { name, arguments: args });
  const r = m.result;
  if (m.error || !r || r.isError) { const e = new Error(r?.structuredContent?.code || 'storage-unavailable'); e.code = e.message; throw e; }
  return r.structuredContent;
}
await rpc('ui/initialize', { appInfo: { name: 'network.awai.otegami', version: '1' }, appCapabilities: {} });
await rpc('ui/notifications/initialized', {});
const first = await tool('otegami_get_state', {});
let raw = first.revision === 0 ? null : JSON.stringify(first.data.objects ? { schema: "awai.ontology.snapshot.v1", objects: first.data.objects } : first.data);
let revision = first.revision;
let chain = Promise.resolve();
const storage = {
  getItem: (key) => key === 'network.awai.otegami.react.v1' ? raw : null,
  setItem: (_key, value) => {
    const before = raw;
    raw = value;
    const data = JSON.parse(value);
    chain = chain.then(async () => {
      try {
        const saved = await tool('otegami_put_state', { expectedRevision: revision, data });
        revision = saved.revision;
      } catch (error) {
        raw = before;
        throw error;
      }
    }).catch(() => {});
  },
};
globalThis.__OTEGAMI_MCP__ = true;
globalThis.awaiHostOptions = { storage, runtime: 'mcp-apps' };
`;

export function buildScreen(mode: "mcp" | "web" = "mcp"): string {
  if (!existsSync(resolve(dist, "app.js")) || !existsSync(resolve(dist, "style.css"))) {
    throw new Error("Otegami UI is not built: run pnpm run build before loading the MCP screen");
  }
  const app = read("app.js").replaceAll("</", "<\\/");
  const css = read("style.css").replaceAll("</", "<\\/");
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const shim = mode === "mcp" ? MCP_HOST : "";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>おてがみ</title><style>${css}</style></head><body><div id="root"></div><script type="module">${shim}\nconst app = ${JSON.stringify(app)};\nawait import(URL.createObjectURL(new Blob([app], { type: 'text/javascript' })));</script></body></html>`;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.stdout.write(buildScreen((process.argv[2] as any) ?? "mcp"));
