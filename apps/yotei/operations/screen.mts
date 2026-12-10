// Builds Yotei's own UI as one self-contained HTML file (AWAI-4390, owner 2026-12-10: "mcp apps と yotei app 本体の
// uiux を同一にしたい"). The files are the ones scripts/build.mjs puts in dist/ (src/*, the shared core, Awai Shell
// host, the pinned Kotoba client runtime, Awai UI), inlined so an MCP Apps host can show them from one ui://
// resource. The app code is not forked: app.js runs unchanged and only its host's storage and locks are replaced.
//
// mode "mcp": storage and locks go through the Itonami MCP app (tools yotei_get_state / yotei_put_state, which ask
//   the user before a write). mode "web": the app's normal localStorage host, for comparing the two.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
const repo = resolve(app, "../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const b64 = (p: string) => readFileSync(join(repo, p)).toString("base64");

function pinnedRuntime(name: string): string {
  const pins = JSON.parse(read("otehon/shell/vendor/PINS.json"));
  const bytes = readFileSync(join(repo, "otehon/shell/vendor", name));
  if (createHash("sha256").update(bytes).digest("hex") !== pins.files[name]) throw new Error("canonical runtime pin drift");
  return bytes.toString("utf8");
}
function awaiUi(): { css: string; js: string } {
  const dir = "packages/awai-ui";
  if (!existsSync(join(repo, dir, "dist/integrity.json"))) throw new Error("Awai UI is not built: run the build in packages/awai-ui first (same as Yotei's own build)");
  const pins = JSON.parse(read(`${dir}/dist/integrity.json`));
  for (const [name, expected] of Object.entries(pins.files))
    if (createHash("sha256").update(readFileSync(join(repo, dir, name))).digest("hex") !== expected) throw new Error("Awai UI artifact/source drift: " + name);
  const css = read(`${dir}/dist/awai-ui.css`).replaceAll('url("./ui-assets/noto-jp.woff2")', `url("data:font/woff2;base64,${b64(`${dir}/dist/ui-assets/noto-jp.woff2`)}")`);
  return { css, js: read(`${dir}/dist/index.js`) };
}

/** Runs in the view before app.js: storage and locks backed by the Itonami MCP app, through the MCP Apps host. */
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
await rpc('ui/initialize', { appInfo: { name: 'network.itonami.yotei', version: '1' }, appCapabilities: {} });
const first = await tool('yotei_get_state', {});
let raw = first.revision === 0 ? null : JSON.stringify(first);
const storage = { getItem: () => raw, setItem: (_k, v) => { raw = v; } };
let chain = Promise.resolve();
const locks = { request: (_name, cb) => { const run = chain.then(async () => {
  const before = raw; const out = await cb();
  if (raw !== before) {
    const next = JSON.parse(raw);
    try { await tool('yotei_put_state', { expectedRevision: next.revision - 1, data: next.data }); }
    catch (e) { raw = before; throw e; }
  }
  return out;
}); chain = run.catch(() => {}); return run; } };
globalThis.awaiHostOptions = { storage, locks, runtime: 'mcp-apps' };
`;

export function buildScreen(mode: "mcp" | "web" = "mcp"): string {
  const ui = awaiUi();
  const modules: Record<string, string> = {
    "./awai-ui/index.js": ui.js,
    "./domain.js": read("android/client/generated/domain.js"),
    "./host.js": read("packages/awai-shell/host.js"),
    "./model.js": read("apps/yotei/src/model.js"),
    "./runtime.js": pinnedRuntime("kotoba-client-runtime.js"),
  };
  const appJs = read("apps/yotei/src/app.js");
  const html = read("apps/yotei/src/index.html");
  const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"))
    .replace('src="calendar.svg"', `src="data:image/svg+xml;base64,${b64("android/client/assets/android-v2-icon-calendar.svg")}"`);
  const css = [pinnedRuntime("kotoba-client-consent.css"), read("apps/yotei/src/style.css"), ui.css].join("\n");
  const payload = JSON.stringify({ modules, app: appJs, shim: mode === "mcp" ? MCP_HOST : "" }).replaceAll("</", "<\\/");
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>Yotei</title><style>${css}</style>
<script type="application/json" id="yotei-modules">${payload}</script>
<script type="module">
// Loads Yotei's own modules from this file: each module becomes a blob: URL and app.js imports them by those URLs.
const p = JSON.parse(document.getElementById('yotei-modules').textContent);
const url = (src) => URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
const urls = {}; for (const [k, v] of Object.entries(p.modules)) urls[k] = url(v);
let app = p.app; for (const [k, u] of Object.entries(urls)) app = app.replaceAll("'" + k + "'", "'" + u + "'");
if (p.shim) await import(url(p.shim));
await import(url(app));
</script></head><body>${body}</body></html>`;
}

if (import.meta.url === `file://${process.argv[1]}`) process.stdout.write(buildScreen((process.argv[2] as any) ?? "mcp"));
