// platform-state.mts: the read-only device Function `platform-state`.
//
// One run on a reachable device answers what four issues still need from real hardware:
//   AWAI-4090  which GPU driver draws the screen (radeonsi, or llvmpipe on the CPU)
//   AWAI-3065  whether user data is encrypted, and how
//   AWAI-3678  the ADB settings that the debug-route design left unknown
//   AWAI-3496  whether Vulkan is declared, and the last result of the WebGPU probe app
// It reads properties, settings, feature flags, SurfaceFlinger and one log tag. It starts no app and changes no
// setting. A value that cannot be read is { value: "unknown", reason }, never a guess.

export type Reading = { value: string } | { value: "unknown"; reason: string };
export type DeviceShell = (...args: string[]) => string;

/** The commands of docs/otehon/android-debug-routes-design-20261121.md, plus the encryption properties. */
export const PLATFORM_PROPERTIES = [
  "ro.build.type", "ro.debuggable", "ro.adb.secure", "persist.sys.usb.config", "service.adb.tcp.port", "persist.adb.tcp.port",
  "persist.adb.tls_server.enable", "ro.boot.insecure_adb", "ro.boot.verifiedbootstate", "ro.crypto.state", "ro.crypto.type",
  "ro.crypto.volume.filenames_mode", "ro.crypto.metadata.enabled", "ro.hardware.egl", "ro.hardware.vulkan",
] as const;
export const PLATFORM_SETTINGS = ["adb_enabled", "adb_wifi_enabled", "development_settings_enabled"] as const;
export const WEBGPU_TAG = "WEBGPU_PROBE_RESULT";

const unknown = (reason: string): Reading => ({ value: "unknown", reason });

/** Runs one read. adb prints a refusal instead of failing, so refusals are recognised by their text. */
function read(shell: DeviceShell, ...args: string[]): { text: string } | { reason: string } {
  try {
    const text = shell(...args).trim();
    const refused = /permission denial|permission denied|can't find service|inaccessible or not found|securityexception/i.exec(text.slice(0, 400));
    return refused ? { reason: refused[0].toLowerCase() } : { text };
  } catch (e) {
    return { reason: `command failed: ${String((e as Error).message).split("\n")[0].slice(0, 120)}` };
  }
}

/** `GLES: vendor, renderer, version` of `dumpsys SurfaceFlinger`. */
export function parseRenderer(dump: string): { renderer: Reading; drawsOn: "gpu" | "cpu" | "unknown" } {
  const line = /^\s*GLES:\s*(.+)$/m.exec(dump)?.[1].trim();
  if (!line) return { renderer: unknown("no GLES line in dumpsys SurfaceFlinger"), drawsOn: "unknown" };
  return { renderer: { value: line.slice(0, 200) }, drawsOn: /llvmpipe|softpipe|swiftshader|software rasterizer/i.test(line) ? "cpu" : "gpu" };
}

/** `feature:android.hardware.vulkan.level=1` and its siblings of `pm list features`. */
export function parseVulkan(features: string): { declared: boolean; features: string[] } {
  const found = [...features.matchAll(/^feature:(android\.(?:hardware|software)\.vulkan\.[a-z.]+(?:=\d+)?)\s*$/gm)].map((m) => m[1]).sort();
  return { declared: found.some((f) => f.startsWith("android.hardware.vulkan.")), features: found };
}

/** The newest result line of tests/android-webgpu-probe. Only the verdict and the adapter are kept. */
export function parseWebgpu(log: string): { result: "ok" | "unavailable" | "failed" | "unknown"; reason?: string; loggedAt?: string; adapter?: string } {
  const line = log.split("\n").filter((l) => l.includes(`${WEBGPU_TAG} {`)).at(-1);
  if (!line) return { result: "unknown", reason: `no ${WEBGPU_TAG} line in the log: install and open tests/android-webgpu-probe first` };
  const body = line.slice(line.indexOf(`${WEBGPU_TAG} {`) + WEBGPU_TAG.length + 1);
  const loggedAt = /^\s*(\d{10})\.\d+/.exec(line)?.[1];
  const at = loggedAt ? { loggedAt: new Date(Number(loggedAt) * 1000).toISOString() } : {};
  try {
    const json = JSON.parse(body.slice(0, body.lastIndexOf("}") + 1)) as Record<string, unknown>;
    const result = String(json.status ?? json.result ?? "");
    if (result !== "ok" && result !== "unavailable" && result !== "failed") return { result: "unknown", reason: "the probe line has no known result", ...at };
    return { result, ...at, ...(json.adapter ? { adapter: JSON.stringify(json.adapter).slice(0, 200) } : {}) };
  } catch {
    return { result: "unknown", reason: "the probe line is not complete JSON", ...at };
  }
}

export function platformState(shell: DeviceShell, now: string) {
  const properties: Record<string, Reading> = {};
  for (const name of PLATFORM_PROPERTIES) {
    const r = read(shell, "getprop", name);
    properties[name] = "reason" in r ? unknown(r.reason) : r.text ? { value: r.text.slice(0, 200) } : unknown("property is not set");
  }
  const settings: Record<string, Reading> = {};
  for (const name of PLATFORM_SETTINGS) {
    const r = read(shell, "settings", "get", "global", name);
    settings[name] = "reason" in r ? unknown(r.reason) : /^\d+$/.test(r.text) ? { value: r.text } : unknown("setting is not set");
  }
  const fingerprint = read(shell, "getprop", "ro.build.fingerprint");
  const surface = read(shell, "dumpsys", "SurfaceFlinger");
  const features = read(shell, "pm", "list", "features");
  const log = read(shell, "logcat", "-d", "-v", "epoch", "-e", WEBGPU_TAG);
  const keys = read(shell, "ls", "/data/misc/adb");
  const state = properties["ro.crypto.state"].value, type = properties["ro.crypto.type"].value;
  return {
    schema: "awai.platform-state.v1",
    ok: "text" in fingerprint && fingerprint.text !== "",
    readAt: now,
    build: "text" in fingerprint && fingerprint.text ? { value: fingerprint.text } : unknown("reason" in fingerprint ? fingerprint.reason : "no fingerprint"),
    gpu: "text" in surface ? parseRenderer(surface.text) : { renderer: unknown(surface.reason), drawsOn: "unknown" as const },
    encryption: { state, type, encrypted: state === "unknown" ? "unknown" as const : state === "encrypted" },
    adb: {
      settings,
      // The number of enrolled keys only: a key names the computer it came from.
      enrolledKeyFiles: "text" in keys ? { value: String(keys.text.split("\n").filter(Boolean).length) } : unknown(keys.reason),
    },
    vulkan: "text" in features ? parseVulkan(features.text) : { declared: "unknown" as const, reason: features.reason },
    webgpu: "text" in log ? parseWebgpu(log.text) : { result: "unknown" as const, reason: log.reason },
    properties,
  };
}
export type PlatformState = ReturnType<typeof platformState>;
