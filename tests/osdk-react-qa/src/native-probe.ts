// The hidden macOS Tauri harness receives a fixed-format result through the
// document title. The fixture needs no IPC, plugins, or native permissions.
export function startNativeProbe() {
  if (location.protocol !== "tauri:" || location.hostname !== "localhost") return;

  const violations: string[] = [];
  window.addEventListener("securitypolicyviolation", (event) => violations.push(event.effectiveDirective));
  const deadline = performance.now() + 8_000;

  function readRenderedPage() {
    const main = document.querySelector("main");
    const renderReady = main?.querySelector("h1")?.textContent === "OSDK React QA"
      && getComputedStyle(document.querySelector("#root")!).isolation === "isolate"
      && (main?.getBoundingClientRect().width ?? 0) > 0;
    if (!renderReady && performance.now() < deadline) {
      setTimeout(readRenderedPage, 100);
      return;
    }

    const resources = performance.getEntriesByType("resource").map((entry) => new URL(entry.name));
    const localAssets = resources.filter((asset) => asset.protocol === "tauri:" && asset.hostname === "localhost").length;
    const externalRequests = resources.filter((asset) => /^(https?|wss?):$/.test(asset.protocol)).length;
    const pass = renderReady && localAssets >= 2 && externalRequests === 0 && violations.length === 0;
    document.title = "OSDK_QA_RESULT " + JSON.stringify({
      pass, renderReady, localAssets, externalRequests, violations,
      viewport: [innerWidth, innerHeight],
    });
  }

  window.addEventListener("load", () => setTimeout(readRenderedPage, 250), { once: true });
}
