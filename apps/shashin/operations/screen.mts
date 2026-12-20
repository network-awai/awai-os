// Shashin's MCP Apps screen is Shashin's own built app body (AWAI-4390).
// The Vite output in dist/ is inlined into one ui:// resource; nothing is
// forked. The only substitution is the Awai Shell host's storage/lock adapter,
// which talks to the app-only MCP tools get_state / put_state. Every save asks
// the MCP host for consent first because the Itonami MCP app sees them as writes.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const dist = resolve(repo, "dist");

function read(path: string): string {
  return readFileSync(join(repo, path), "utf8");
}

/** Runs before the app's main module and replaces only its Awai Shell host storage. */
const MCP_HOST = String.raw`
const pending = new Map(); let nextId = 1;
addEventListener('message', (ev) => {
  if (ev.source !== parent) return; const m = ev.data;
  if (m?.jsonrpc === '2.0' && pending.has(m.id) && !m.method) { pending.get(m.id)(m); pending.delete(m.id); }
});
const rpc = (method, params) => new Promise((res) => {
  const id = 'view-' + nextId++; pending.set(id, res);
  parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
});
async function tool(name, args) {
  const m = await rpc('tools/call', { name, arguments: args });
  const r = m.result;
  if (m.error || !r || r.isError) {
    const error = new Error(r?.structuredContent?.code || 'storage-unavailable');
    error.code = error.message; throw error;
  }
  return r.structuredContent;
}
await rpc('ui/initialize', { appInfo: { name: 'network.awai.shashin', version: '1' }, appCapabilities: {} });
const first = await tool('shashin_get_state', {});
let raw = first.revision === 0 ? null : JSON.stringify(first);
const storage = { getItem: () => raw, setItem: (_key, value) => { raw = value; } };
let chain = Promise.resolve();
const locks = { request: (_name, callback) => {
  const run = chain.then(async () => {
    const before = raw; const result = await callback();
    if (raw !== before) {
      const next = JSON.parse(raw);
      try { await tool('shashin_put_state', { expectedRevision: next.revision - 1, data: next.data }); }
      catch (error) { raw = before; throw error; }
    }
    return result;
  });
  chain = run.catch(() => {}); return run;
} };
globalThis.awaiHostOptions = { storage, locks, runtime: 'mcp-apps' };
`;

/** Returns one self-contained HTML document made from the app's own dist/ bundle. */
export function buildScreen(): string {
  const index = join(dist, "index.html");
  if (!existsSync(index)) throw new Error("Shashin is not built: run pnpm run build before loading the MCP screen");
  const html = readFileSync(index, "utf8");
  const cssPath = join(dist, "style.css");
  const appPath = join(dist, "app.js");
  if (!existsSync(cssPath) || !existsSync(appPath)) throw new Error("Shashin dist is missing style.css or app.js");
  const css = readFileSync(cssPath, "utf8").replaceAll("</style", "<\\/style");
  const app = readFileSync(appPath, "utf8").replaceAll("</script", "<\\/script");
  const body = html.slice(html.indexOf("<body") + 5, html.indexOf("</body>"));
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>写真</title><style>${css}</style></head>${body}<script type="module">${MCP_HOST}\n${app}</script></body></html>`;
}

if (import.meta.url === `file://${process.argv[1]}`) process.stdout.write(buildScreen());
