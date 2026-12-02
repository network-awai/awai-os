// Native IPC keys are quoted where Closure would rename them.
const actions = new Set([
  "status", "record-start", "record-stop", "home", "recents", "settings", "accessibility-settings",
]);
const states = new Set(["idle", "starting", "recording", "saving", "saved", "failed", "stopped-sensitive-surface"]);

export function screenToolsAvailable() {
  return typeof globalThis.__TAURI_INTERNALS__?.invoke === "function"
    && /Android/i.test(globalThis.navigator?.userAgent ?? "");
}

async function invokeScreenTool(args) {
  const result = await globalThis.__TAURI_INTERNALS__.invoke("awai_screen_tools", args);
  if (result?.schema !== "awai.screen-tools.result.v1" || !states.has(result.state)) {
    throw new Error("invalid-screen-tool-result");
  }
  return result;
}

export async function screenTool(action) {
  if (!actions.has(action) || !screenToolsAvailable()) throw new Error("screen-tools-unavailable");
  return invokeScreenTool({ action });
}

let documentRegistration;

// The replacement document retires any old guards after its first safe frame.
export function registerCaptureDocument() {
  if (!documentRegistration) {
    const documentId = crypto.randomUUID();
    documentRegistration = invokeScreenTool({ action: "sensitive-document", "documentId": documentId })
      .then(() => documentId)
      .catch((error) => {
        documentRegistration = undefined;
        throw error;
      });
  }
  return documentRegistration;
}

// Keep each view or in-flight signing action independently protected until it exits.
export function beginSensitiveSurface() {
  const token = crypto.randomUUID();
  const document = registerCaptureDocument();
  const transition = (action) => document.then((documentId) => invokeScreenTool({ action, token, "documentId": documentId }));
  const ready = transition("sensitive-enter");
  let released;
  return {
    ready,
    release() {
      const leave = () => transition("sensitive-leave");
      return released ??= ready.then(leave, leave);
    },
  };
}

export function gakaHandoffAvailable() {
  return typeof globalThis.__TAURI_INTERNALS__?.invoke === "function"
    && /Android|Macintosh/i.test(globalThis.navigator?.userAgent ?? "");
}

export async function openGaka() {
  if (!gakaHandoffAvailable()) throw new Error("gaka-unavailable");
  const result = await globalThis.__TAURI_INTERNALS__.invoke("awai_screen_tools", { action: "open-gaka" });
  if (result?.["schema"] !== "awai.local-app-launch.v1"
      || result["packageId"] !== "network.awai.gaka" || result["opened"] !== true) {
    throw new Error("invalid-gaka-launch-result");
  }
}
