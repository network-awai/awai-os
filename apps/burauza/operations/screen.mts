// The MCP Apps screen is Burauza's app body UI: src/index.html, src/App.tsx, generated OSDK
// client and on-device engine are bundled by Vite into dist. The MCP host shim in src/main.tsx
// only supplies the Itonami screen's transport boundary; it does not fork UI.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");
const read = (name: string) => readFileSync(resolve(dist, name), "utf8");

export function buildScreen(mode: "mcp" | "web" = "mcp"): string {
  if (!existsSync(resolve(dist, "app.js")) || !existsSync(resolve(dist, "style.css"))) {
    throw new Error("Burauza UI is not built: run pnpm run build before loading the MCP screen");
  }
  const app = read("app.js").replaceAll("</", "<\\/");
  const css = read("style.css").replaceAll("</", "<\\/");
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const mcp = mode === "mcp" ? "<script>globalThis.__BURAUZA_MCP__=true;</script>" : "";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>ブラウザ</title><style>${css}</style></head><body><div id="root"></div>${mcp}<script type="module">const app = ${JSON.stringify(app)};\nawait import(URL.createObjectURL(new Blob([app], { type: 'text/javascript' })));</script></body></html>`;
}

if (import.meta.url === `file://${process.argv[1]}`) process.stdout.write(buildScreen((process.argv[2] as any) ?? "mcp"));
