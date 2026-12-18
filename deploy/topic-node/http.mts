// Serves a fetch-style handler from one Node process on a loopback port, for relay.awai.network and
// mailbox.awai.network on an Awai node (ADR 0031 decision 1: no Durable Objects; the relay runs as a
// stateless Worker or on the user's node). A Cloudflare Tunnel or a tailnet carries the public name to
// this port (ADR 0031 D1, ADR 0037). Nothing here logs a request, a topic or an address.
import { createServer } from "node:http";
import { Readable } from "node:stream";

// Reads at most `limit` bytes of the request body. Returns null when the body is longer, so a body
// without a content-length cannot grow the process without bound.
async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function serve(handler, { port, host = "127.0.0.1", maxBody }) {
  const server = createServer(async (req, res) => {
    try {
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const body = hasBody ? await readBody(req, maxBody) : undefined;
      if (body === null) {
        res.writeHead(413, { "cache-control": "no-store" }).end();
        req.destroy();
        return;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      const request = new Request(`http://${host}${req.url}`, { method: req.method, headers, body });
      const response = await handler.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) return res.end();
      const stream = Readable.fromWeb(response.body);
      // A closed client cancels the stream, which ends the subscription on the handler side.
      res.on("close", () => stream.destroy());
      stream.on("error", () => res.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(500, { "cache-control": "no-store" });
      res.end();
    }
  });
  server.listen(port, host);
  return server;
}
