import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { measurePage, verifyReview } from "./browser-checks.mts";
import { chromium } from "playwright-core";
import { createServer, preview } from "vite";

const require = createRequire(import.meta.url);
const dev = process.argv.includes("--dev");
const serverOptions = { host: "127.0.0.1", port: 0, open: false };
const server = dev
  ? await createServer({ server: { ...serverOptions, hmr: false } }).then((vite) => vite.listen())
  : await preview({ preview: serverOptions });
if (!server.httpServer) throw new Error("Expected a local server");
const address = server.httpServer.address();
assert(address && typeof address !== "string");
const base = `http://127.0.0.1:${address.port}`;
try {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    console.log(`Chrome ${browser.version()}, ${dev ? "Vite dev" : "local production bundle"}`);
    for (const viewport of [{ width: 360, height: 640 }, { width: 320, height: 568 }]) {
      for (const colorScheme of ["light", "dark"] as const) {
        for (const enlarged of [false, true]) {
          const context = await browser.newContext({
            viewport, colorScheme, reducedMotion: enlarged ? "reduce" : "no-preference",
            isMobile: enlarged, hasTouch: enlarged, serviceWorkers: "block",
          });
          try {
            const outgoing: string[] = [];
            const scriptErrors: string[] = [];
            await context.route("**/*", async (route) => {
              if (new URL(route.request().url()).origin === base) await route.continue();
              else {
                const url = new URL(route.request().url());
                outgoing.push(`${url.origin}${url.pathname}`);
                await route.abort();
              }
            });
            await context.routeWebSocket("**/*", (socket) => {
              const url = new URL(socket.url());
              if (dev && url.host === new URL(base).host) socket.connectToServer();
              else {
                outgoing.push(`${url.origin}${url.pathname}`);
                void socket.close();
              }
            });
            const page = await context.newPage();
            page.on("pageerror", (error) => scriptErrors.push(error.message));
            await page.goto(base);
            await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
            const baselineTextSize = await page.locator("html").evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
            if (enlarged) {
              await page.addStyleTag({ content: `html { font-size: ${baselineTextSize * 2}px !important }` });
            }
            const result = await measurePage(page, viewport, colorScheme, enlarged, baselineTextSize);
            await verifyReview(page);
            assert.deepEqual(scriptErrors, []);
            assert.deepEqual(outgoing, []);
            console.log(JSON.stringify({ viewport, colorScheme, enlarged, ...result, outbound: outgoing.length }));
          } finally {
            await context.close();
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
