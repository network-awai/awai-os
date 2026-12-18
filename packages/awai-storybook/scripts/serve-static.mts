// Loopback-only static server for the built Storybook, used for WebView checks
// (for example through `adb reverse` into the Awai OS VM). Logs every request
// path to stdout as JSON lines. Usage: node scripts/serve-static.mts [dir] [port]
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(process.argv[2] ?? "storybook-static");
const port = Number(process.argv[3] ?? 6106);
if (port === 8788) throw new Error("Port 8788 is reserved");
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".map": "application/json",
};

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const file = normalize(join(root, decodeURIComponent(url.pathname)));
  const path = file.startsWith(root) && existsSync(file) && statSync(file).isDirectory() ? join(file, "index.html") : file;
  const ok = path.startsWith(root) && existsSync(path);
  console.log(JSON.stringify({ at: new Date().toISOString(), method: req.method, path: url.pathname, status: ok ? 200 : 404 }));
  if (!ok) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
  createReadStream(path).pipe(res);
}).listen(port, "127.0.0.1", () => console.log(JSON.stringify({ listening: `http://127.0.0.1:${port}`, root })));
