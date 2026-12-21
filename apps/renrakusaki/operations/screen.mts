// The MCP Apps screen is the app's own body UI: src/index.html, src/App.tsx,
// the generated OSDK client and on-device engine are bundled by Vite into dist.
// The MCP host shim only supplies the app-only state transport; it does not fork UI.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");

export function buildScreen(): string {
  const indexPath = resolve(dist, "index.html");
  if (!existsSync(indexPath)) throw new Error("Renrakusaki UI is not built: run pnpm run build before serving the MCP screen");
  readFileSync(indexPath, "utf8");
  const app = readFileSync(resolve(dist, "app.js"), "utf8");
  const css = readFileSync(resolve(dist, "style.css"), "utf8");
  const payload = JSON.stringify({ app, css }).replaceAll("</", "<\\/");
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>Renrakusaki</title><style>${css}</style></head><body><div id="root"></div><script>globalThis.__RENRAKUSAKI_MCP__=true;</script><script type="application/json" id="renrakusaki-ui">${payload}</script><script type="module">const p=JSON.parse(document.getElementById('renrakusaki-ui').textContent);const url=URL.createObjectURL(new Blob([p.app],{type:'text/javascript'}));await import(url);</script></body></html>`;
}
