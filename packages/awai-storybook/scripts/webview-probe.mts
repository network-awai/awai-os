// Drive a WebView (or Chrome) page over the DevTools protocol and record what
// each story rendered. Usage:
//   node scripts/webview-probe.mts <ws-debugger-url> <base-url> <out-dir> [story-id ...]
// It only navigates to <base-url> (must be loopback) and reads the DOM; it
// clicks nothing. Output: <out-dir>/report.json and one PNG per story.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [ws, base, out, ...ids] = process.argv.slice(2);
if (!ws || !base || !out) throw new Error("usage: webview-probe.mts <ws> <base> <out> [story ...]");
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error("base must be http://127.0.0.1:<port>");
const stories = ids.length ? ids : ["osdk-note-list--ready", "osdk-note-list--denied", "osdk-note-list--ready-dark", "components-statenotice--japanese", "foundations-tokens--colors"];
mkdirSync(out, { recursive: true });

const socket = new WebSocket(ws);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let next = 1;
const waiting = new Map<number, (value: { result?: Record<string, unknown>; error?: unknown }) => void>();
socket.onmessage = (event) => {
  const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown };
  if (message.id !== undefined) waiting.get(message.id)?.(message);
};
function send(method: string, params: Record<string, unknown> = {}, timeoutMs = 10_000) {
  const id = next++;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise<{ result?: Record<string, unknown>; error?: unknown }>((resolve) => {
    // A hidden WebView may never answer Page.captureScreenshot; record that instead of hanging.
    const timer = setTimeout(() => { waiting.delete(id); resolve({ error: `timeout after ${timeoutMs}ms` }); }, timeoutMs);
    waiting.set(id, (value) => { clearTimeout(timer); waiting.delete(id); resolve(value); });
  });
}
async function evaluate<T>(expression: string): Promise<T> {
  const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  return (reply.result?.result as { value: T }).value;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

await send("Page.enable");
await send("Runtime.enable");
const report: Record<string, unknown> = { observedAt: new Date().toISOString(), userAgent: await evaluate<string>("navigator.userAgent"), stories: {} };

for (const id of stories) {
  await send("Page.navigate", { url: `${base}/iframe.html?id=${id}&viewMode=story` });
  let snapshot: Record<string, unknown> = {};
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    snapshot = await evaluate<Record<string, unknown>>(`(() => {
      const root = document.querySelector("[data-awai-theme]");
      const origins = [...new Set(performance.getEntriesByType("resource").map((e) => new URL(e.name).origin))];
      return {
        ready: !!root && !document.querySelector('[aria-busy="true"]') || ${JSON.stringify(id)}.endsWith("--loading"),
        theme: root?.getAttribute("data-awai-theme") ?? null,
        themeChoice: root?.getAttribute("data-awai-theme-choice") ?? null,
        bpScheme: document.documentElement.getAttribute("data-bp-color-scheme"),
        background: root ? getComputedStyle(root).backgroundColor : null,
        color: root ? getComputedStyle(root).color : null,
        headings: [...document.querySelectorAll("#storybook-root h1, #storybook-root h2")].map((h) => h.textContent),
        cells: [...document.querySelectorAll("#storybook-root td")].map((c) => c.textContent),
        alerts: [...document.querySelectorAll("#storybook-root [role=alert]")].map((a) => a.textContent),
        chips: [...document.querySelectorAll("#storybook-root .awai-sb-chip")].map((c) => c.textContent),
        resourceOrigins: origins,
      };
    })()`);
    if (snapshot.ready && (snapshot.headings as unknown[]).length) break;
  }
  const shot = await send("Page.captureScreenshot", { format: "png" }, 5_000);
  const data = shot.result?.data as string | undefined;
  if (data) writeFileSync(join(out, `${id}.png`), Buffer.from(data, "base64"));
  (report.stories as Record<string, unknown>)[id] = { ...snapshot, screenshot: data ? `${id}.png` : `failed: ${JSON.stringify(shot.error)}` };
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
socket.close();
