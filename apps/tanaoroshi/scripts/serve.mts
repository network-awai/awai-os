// Show Tanaoroshi in a browser on this machine only (pilot, until the Tauri host carries the operations).
//   node scripts/serve.mts [--port 8792]
// Binds 127.0.0.1. Each start makes a new token, which the page carries; the Host and token checks keep other sites out.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { buildScreen } from "../operations/screen.mts";
import { call, operations } from "../operations/tanaoroshi.mts";

export function serve(port: number) {
  const token = randomBytes(24).toString("hex");
  const server = createServer(async (req, res) => {
    const send = (status: number, body: string, type = "application/json") => { res.writeHead(status, { "content-type": type + "; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY" }); res.end(body); };
    const here = (server.address() as any).port;
    if (![`127.0.0.1:${here}`, `localhost:${here}`].includes(req.headers.host ?? "")) return send(403, '{"error":"host"}');
    if (req.method === "GET" && req.url === "/") return send(200, buildScreen("local", token), "text/html");
    if (req.method !== "POST" || req.url !== "/call") return send(404, '{"error":"not found"}');
    if (req.headers["x-tanaoroshi"] !== token) return send(403, '{"error":"token"}');
    let body = "";
    for await (const c of req) { body += c; if (body.length > 20_000) return send(413, '{"error":"too large"}'); }
    try {
      const { name, arguments: args } = JSON.parse(body);
      if (!operations.some((o) => o.name === name)) return send(404, '{"error":"unknown operation"}');
      send(200, JSON.stringify(call(name, args ?? {}).structured));
    } catch (e: any) { send(400, JSON.stringify({ error: e.message })); }
  });
  return new Promise<{ url: string; close: () => void }>((ok) => server.listen(port, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as any).port}/`, close: () => server.close() })));
}
if (import.meta.main) { const i = process.argv.indexOf("--port"); console.log(`Tanaoroshi: ${(await serve(i > 0 ? Number(process.argv[i + 1]) : 8792)).url}`); }
