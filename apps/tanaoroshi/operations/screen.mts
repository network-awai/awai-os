// Tanaoroshi's screen as one self-contained HTML file. The same index.html, app.js and style.css are used everywhere; only the way
// a call reaches the operations differs: "mcp" through the MCP Apps host, "local" through scripts/serve.mts on this machine.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, ".."), ui = resolve(here, "../../packages/awai-ui");
const src = (n: string) => readFileSync(join(here, "src", n), "utf8");

function awaiUi(): string {
  if (!existsSync(join(ui, "dist/integrity.json"))) throw new Error("Awai UI is not built: run the build in packages/awai-ui first");
  for (const [name, expected] of Object.entries(JSON.parse(readFileSync(join(ui, "dist/integrity.json"), "utf8")).files))
    if (createHash("sha256").update(readFileSync(join(ui, name))).digest("hex") !== expected) throw new Error("Awai UI artifact/source drift: " + name);
  const font = readFileSync(join(ui, "dist/ui-assets/noto-jp.woff2")).toString("base64");
  return readFileSync(join(ui, "dist/awai-ui.css"), "utf8").replaceAll('url("./ui-assets/noto-jp.woff2")', `url("data:font/woff2;base64,${font}")`);
}

const MCP = String.raw`
const pending = new Map(); let nextId = 1;
addEventListener('message', (ev) => { if (ev.source !== parent) return; const m = ev.data;
  if (m?.jsonrpc === '2.0' && pending.has(m.id) && !m.method) { pending.get(m.id)(m); pending.delete(m.id); } });
const rpc = (method, params) => new Promise((res) => { const id = 'view-' + nextId++; pending.set(id, res); parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*'); });
const ready = rpc('ui/initialize', { appInfo: { name: 'network.itonami.tanaoroshi', version: '1' }, appCapabilities: {} });
globalThis.tanaoroshiCall = async (name, args) => { await ready; const m = await rpc('tools/call', { name: 'tanaoroshi_' + name, arguments: args });
  if (m.error || !m.result || m.result.isError) throw new Error(m.result?.content?.[0]?.text || m.error?.message || 'failed'); return m.result.structuredContent; };
`;
const LOCAL = String.raw`
globalThis.tanaoroshiCall = async (name, args) => { const r = await fetch('/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-tanaoroshi': document.querySelector('meta[name=tanaoroshi-token]').content }, body: JSON.stringify({ name, arguments: args }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
`;

export function buildScreen(mode: "mcp" | "local", token = ""): string {
  const html = src("index.html"), body = html.slice(html.indexOf("<body"), html.indexOf("</body>") + 7);
  const domain = src("domain.js").replaceAll("</", "<\\/"), appJs = src("app.js").replaceAll("</", "<\\/");
  const csp = `default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; font-src data:; connect-src ${mode === "local" ? "'self'" : "'none'"}; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}">${mode === "local" ? `<meta name="tanaoroshi-token" content="${token}">` : ""}<title>Tanaoroshi</title><style>${awaiUi()}\n${src("style.css")}</style></head>${body.replace("</body>", "")}
<script type="module">${mode === "mcp" ? MCP : LOCAL}
const domainUrl = URL.createObjectURL(new Blob([document.getElementById('domain').textContent], { type: 'text/javascript' }));
const app = document.getElementById('app-js').textContent.replace("'./domain.js'", "'" + domainUrl + "'");
await import(URL.createObjectURL(new Blob([app], { type: 'text/javascript' })));
</script><script type="text/plain" id="domain">${domain}</script><script type="text/plain" id="app-js">${appJs}</script></body></html>`;
}
