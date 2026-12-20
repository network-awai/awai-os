// Fairu's MCP Apps screen is the app's own production React body (dist/app.js + style.css).
// The same App/FairuScreen and generated OSDK client are used; only WebView storage is
// bridged to Fairu's ontology tools when this page runs inside the MCP Apps host.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");
const read = (name: string) => readFileSync(resolve(dist, name), "utf8");

const MCP_HOST = String.raw`
const pending = new Map();
let nextId = 1;
window.addEventListener('message', (ev) => {
  if (ev.source !== window.parent) return;
  const m = ev.data;
  if (m && m.jsonrpc === '2.0' && m.id !== undefined && pending.has(m.id) && !m.method) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
const rpc = (method, params) => new Promise((resolve) => {
  const id = 'view-' + nextId++;
  pending.set(id, resolve);
  window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
});
const first = await rpc('ui/initialize', { appInfo: { name: 'network.awai.fairu', version: '1' }, appCapabilities: {} });
if (first?.error) throw new Error(first.error.message || 'mcp-ui-initialize-failed');
const tool = async (name, args) => {
  const m = await rpc('tools/call', { name, arguments: args });
  const r = m.result;
  if (m.error || !r || r.isError) throw new Error(r?.structuredContent?.code || m.error?.message || 'tool-failed');
  return r.structuredContent;
};
const firstState = await tool('fairu_get_state', {});
let raw = firstState.revision === 0 ? null : JSON.stringify(firstState);
let revision = firstState.revision;
const storage = {
  getItem: (_key) => raw,
  setItem: (_key, value) => { raw = String(value); },
};
const locks = {
  request: (_name, callback) => {
    const run = (async () => {
      const before = raw;
      const result = await callback();
      if (raw !== before) {
        const next = JSON.parse(raw);
        try {
          const saved = await tool('fairu_put_state', { expectedRevision: next.revision - 1, data: next.data });
          revision = saved.revision;
        } catch (error) {
          raw = before;
          throw error;
        }
      }
      return result;
    })();
    return run;
  },
};
globalThis.awaiHostOptions = { storage, locks, runtime: 'mcp-apps' };
`;

export function buildScreen(mode: "mcp" | "web" = "mcp"): string {
  if (!existsSync(resolve(dist, "app.js")) || !existsSync(resolve(dist, "style.css"))) {
    throw new Error("Fairu UI is not built: run pnpm run build before loading the MCP screen");
  }
  const app = read("app.js").replaceAll("</", "<\\/");
  const css = read("style.css").replaceAll("</", "<\\/");
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const shim = mode === "mcp" ? MCP_HOST : "";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>ファイル</title><style>${css}</style></head><body><div id="root"></div><script type="module">${shim}\nconst app = ${JSON.stringify(app)};\nawait import(URL.createObjectURL(new Blob([app], { type: 'text/javascript' })));</script></body></html>`;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.stdout.write(buildScreen((process.argv[2] as "mcp" | "web" | undefined) ?? "mcp"));
}
