// Evaluates one expression in the first page target of a forwarded WebView DevTools socket and prints the value.
// usage: node cdp-probe.mts <port> <expression>
const [port, expression] = process.argv.slice(2);
if (!port || !expression) throw new Error("usage: cdp-probe.mts <port> <expression>");
const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
const page = targets.find((t) => t.type === "page");
if (!page) throw new Error("no page target");
const ws = new WebSocket(page.webSocketDebuggerUrl.replace(/ws:\/\/[^/]+/, `ws://127.0.0.1:${port}`));
await new Promise<void>((ok, bad) => { ws.onopen = () => ok(); ws.onerror = () => bad(new Error("ws error")); });
const reply = await new Promise<any>((ok) => {
  ws.onmessage = (m) => { const d = JSON.parse(String(m.data)); if (d.id === 1) ok(d); };
  ws.send(JSON.stringify(expression === "@screenshot"
    ? { id: 1, method: "Page.captureScreenshot", params: { format: "png" } }
    : { id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
});
ws.close();
if (reply.result?.exceptionDetails) { console.error(JSON.stringify(reply.result.exceptionDetails)); process.exit(2); }
const v = expression === "@screenshot" ? reply.result?.data : reply.result?.result?.value;
console.log(typeof v === "string" ? v : JSON.stringify(v));
