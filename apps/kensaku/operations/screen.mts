// Kensaku's MCP Apps screen is its own production React build (dist/app.js and
// dist/style.css). The screen is the app body, not a separate MCP-only UI. The
// MCP host shim only supplies the bridge boundary and lets the same bundle run
// in an MCP Apps iframe with a fail-closed local storage adapter.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");

const MCP_HOST = String.raw`
const pending = new Map(); let nextId = 1;
window.addEventListener('message', (ev) => {
  if (ev.source !== window.parent) return; const m = ev.data;
  if (m && m.jsonrpc === '2.0' && m.id !== undefined && pending.has(m.id) && !m.method) { pending.get(m.id)(m); pending.delete(m.id); }
});
const rpc = (method, params) => new Promise((res) => { const id = 'view-' + nextId++; pending.set(id, res); window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*'); });
await rpc('ui/initialize', { appInfo: { name: 'network.awai.kensaku', version: '1' }, appCapabilities: {} });
const memory = new Map();
const storage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => { memory.set(key, String(value)); }, removeItem: (key) => { memory.delete(key); } };
try { Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true }); } catch {}
`;

export function buildScreen(mode: "mcp" | "web" = "mcp"): string {
  const appPath = resolve(dist, "app.js");
  const cssPath = resolve(dist, "style.css");
  if (!existsSync(appPath) || !existsSync(cssPath)) {
    throw new Error("Kensaku UI is not built: run pnpm run build before serving the MCP screen");
  }
  const app = readFileSync(appPath, "utf8").replaceAll("</", "<\\/");
  const css = readFileSync(cssPath, "utf8")
    .replace(/url\((\.\/assets\/[^)]+)\)/g, (_, relativePath: string) => {
      const asset = resolve(dist, relativePath.replace(/^\.\//, ""));
      if (!existsSync(asset)) return `url(${relativePath})`;
      const mime = asset.endsWith(".woff2") ? "font/woff2" : asset.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
      return `url(data:${mime};base64,${readFileSync(asset).toString("base64")})`;
    })
    .replaceAll("</", "<\\/");
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const shim = mode === "mcp" ? MCP_HOST : "";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>Kensaku</title><style>${css}</style></head><body><div id="root"></div><script type="module">${shim}\nconst app = ${JSON.stringify(app)};\nawait import(URL.createObjectURL(new Blob([app], { type: 'text/javascript' })));</script></body></html>`;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.stdout.write(buildScreen((process.argv[2] as any) ?? "mcp"));
