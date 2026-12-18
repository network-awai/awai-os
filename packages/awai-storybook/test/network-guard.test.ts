import { installStoryNetworkGuard } from "../src/config.ts";

it("blocks cross-origin fetch, XHR, WebSocket and beacons, and restores on uninstall", async () => {
  const blocked: string[] = [];
  const original = globalThis.fetch;
  const inner = vi.fn(async () => new Response("ok"));
  globalThis.fetch = inner as typeof fetch;
  const uninstall = installStoryNetworkGuard({ onBlocked: ({ api }) => blocked.push(api) });

  await expect(fetch("https://api.example.com/data")).rejects.toThrow("network guard blocked fetch");
  await expect(fetch(new Request("https://osdk.example.com/x"))).rejects.toThrow("blocked fetch");
  await fetch("/index.json");
  await fetch(`${location.origin}/iframe.html`);
  expect(inner).toHaveBeenCalledTimes(2);

  const xhr = new XMLHttpRequest();
  expect(() => xhr.open("GET", "https://api.example.com/")).toThrow("blocked XMLHttpRequest");
  expect(() => new WebSocket("wss://socket.example.com/")).toThrow("blocked WebSocket");
  expect(blocked).toEqual(["fetch", "fetch", "XMLHttpRequest", "WebSocket"]);

  uninstall();
  expect(globalThis.fetch).toBe(inner);
  globalThis.fetch = original;
});

it("permits explicitly allowed origins", async () => {
  const original = globalThis.fetch;
  const inner = vi.fn(async () => new Response("ok"));
  globalThis.fetch = inner as typeof fetch;
  const uninstall = installStoryNetworkGuard({ allow: ["http://127.0.0.1:6106"] });
  await fetch("http://127.0.0.1:6106/x");
  expect(inner).toHaveBeenCalledOnce();
  uninstall();
  globalThis.fetch = original;
});
