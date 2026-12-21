// Ongaku's MCP Apps screen is the app's own production React build (ui/dist/app.js and
// ui/dist/style.css). The same App/OngakuScreen source, generated OSDK client and on-device
// runtime are used; only the host storage is bridged through the MCP Apps protocol. No second
// screen implementation is maintained here.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "ui/dist");

const MCP_HOST = String.raw`
const pending = new Map(); let nextId = 1;
window.addEventListener('message', (ev) => {
  if (ev.source !== window.parent) return; const m = ev.data;
  if (m && m.jsonrpc === '2.0' && m.id !== undefined && pending.has(m.id) && !m.method) { pending.get(m.id)(m); pending.delete(m.id); }
});
const rpc = (method, params) => new Promise((res) => { const id = 'view-' + nextId++; pending.set(id, res); window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*'); });
const first = await rpc('ui/initialize', { appInfo: { name: 'network.awai.ongaku', version: '1' }, appCapabilities: {} });
if (first?.error) throw new Error(first.error.message || 'mcp-ui-initialize-failed');
const tool = async (name, args) => {
  const response = await rpc('tools/call', { name, arguments: args });
  const result = response.result;
  if (response.error || !result || result.isError) throw new Error(result?.structuredContent?.code || 'mcp-tool-failed');
  return result.structuredContent;
};
const firstState = await tool('ongaku_get_state', {});
let revision = firstState.revision;
let journal = JSON.stringify(firstState.data);
const storage = {
  getItem: (key) => key === 'network.awai.ongaku:ontology-journal' ? journal : null,
  setItem: (key, value) => { if (key === 'network.awai.ongaku:ontology-journal') journal = value; },
};
let chain = Promise.resolve();
const persist = () => {
  const run = chain.then(async () => {
    const data = JSON.parse(journal);
    const saved = await tool('ongaku_put_state', { expectedRevision: revision, data });
    revision = saved.revision;
  });
  chain = run.catch(() => {});
  return run;
};
const originalSetItem = storage.setItem;
storage.setItem = (key, value) => { originalSetItem(key, value); if (key === 'network.awai.ongaku:ontology-journal') void persist(); };
globalThis.__ONGAKU_MCP_STORAGE__ = storage;
`;

export function buildScreen(mode: "mcp" | "web" = "mcp"): string {
  if (!existsSync(resolve(dist, "app.js")) || !existsSync(resolve(dist, "style.css"))) {
    throw new Error("Ongaku UI is not built: run pnpm --dir ui run build before loading the MCP screen");
  }
  const app = readFileSync(resolve(dist, "app.js"), "utf8").replaceAll("</", "<\\/");
  const css = readFileSync(resolve(dist, "style.css"), "utf8").replaceAll("</", "<\\/");
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const shim = mode === "mcp" ? MCP_HOST : "";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>音楽</title><style>${css}</style></head><body><div id="root"></div><script type="module">${shim}\nconst app = ${JSON.stringify(app)};\nawait import(URL.createObjectURL(new Blob([app], { type: 'text/javascript' })));</script></body></html>`;
}

if (import.meta.url === `file://${process.argv[1]}`) process.stdout.write(buildScreen((process.argv[2] as any) ?? "mcp"));
