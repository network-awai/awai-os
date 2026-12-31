// comet.mts: the Comet Q (GL.iNet GL-RMQ1, kvmd) control path of the awai-device-ops ontology (codex:device-ops-ontology).
//
// Owner directive 2026-12-19 ~17:00 JST: turn on Wireless debugging on the 7735HS through Comet Q, with every step an
// Ontology SDK Action or Function. Facts about this Comet Q (observed 2026-12-19):
//   - keyboard (kvmd HID keyboard): reliable;
//   - mouse: usb_touch with an offset, so pointer clicks land off target: never used here;
//   - ATX power / reset: not wired (atx.enabled=false).
// The backend is the existing launcher kvm-pilot-keychain.py (credentials from the macOS Keychain item
// awai-comet-kvm/admin, passed only through the child's environment; no 1Password, no MCP HID gate). Nothing here
// reads, prints or stores the password; launcher output is scanned and refused if it carries credential-shaped text.
//
// Functions: comet-info, comet-snapshot. Actions: comet-wake, comet-key, comet-type (validated in device-ops.mts:
// Comet reachable, HID online, the target is the device Comet Q is wired to, keys / text allowlisted for the named
// procedure), each with a snapshot before and after in its audit receipt.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const COMET_Q = {
  applianceId: "comet-q-gl-rmq1",
  host: "glkvm.local",
  /** The device this Comet Q is wired to (HDMI + USB HID). */
  targetDeviceId: "7735hs-609cbf",
  launcher: "/Users/junkawasaki/github/workspaces/claude/awai-comet-kvm-pilot/kvm-pilot-keychain.py",
  keyboard: "reliable",
  mouse: "usb_touch with an offset: avoid",
  atx: "not wired",
} as const;

/** Keys a procedure may send. Keyboard navigation only: no pointer, no power, no media, no ssh. */
export const NAV_KEYS = [
  "Tab", "ShiftLeft+Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Escape", "Space",
  "Backspace", "ShiftLeft", "MetaLeft", "PageDown", "PageUp", "Home", "End",
] as const;

export const COMET_CLICK_TARGETS: Record<string, { x: number; y: number; purpose: string }> = {
  "upper-left-console": {
    x: 0.25,
    y: 0.25,
    purpose: "focus the upper-left Administrator cmd.exe window spawned unfocused by Shift+F10 on Windows 11 24H2 OOBE",
  },
};

export type Procedure = { id: string; purpose: string; keys: readonly string[]; texts: readonly string[]; clickTargets?: readonly string[] };
/** Named procedures and what each may send. A key or text outside its procedure fails validation. */
export const COMET_PROCEDURES: Record<string, Procedure> = {
  "unlock-device": {
    id: "unlock-device",
    purpose: "wake the screen, show the PIN entry, type the owner-approved test PIN by credential reference, Enter; nothing else",
    keys: ["ShiftLeft", "Space", "Enter", "Escape", "Backspace"],
    // no free text: the PIN goes only through a TestCredential reference
    texts: [],
  },
  "enable-wireless-debugging": {
    id: "enable-wireless-debugging",
    purpose: "wake, unlock with the test PIN (credential reference), open Settings > System > Developer options > Wireless debugging, turn it on, read a pairing code if one is needed",
    keys: NAV_KEYS,
    // Search terms that reach the Settings app and its Wireless debugging page; the lock-screen test PIN.
    texts: ["settings", "Settings", "wireless debugging", "Wireless debugging", "developer options", "Developer options"],
  },
  "inspect-screen": {
    id: "inspect-screen",
    purpose: "wake a sleeping display and navigate read-only UI (Welcome, Lock screen, Settings > About / Network) to identify an attached PC without modifying credentials, network config, or wiping data",
    keys: NAV_KEYS,
    texts: ["settings", "Settings", "about", "About", "network", "Network", "wi-fi", "Wi-Fi", "ethernet", "Ethernet", "system", "System"],
  },
  "pxe-recovery-reboot": {
    id: "pxe-recovery-reboot",
    purpose: "wake an attached PC if asleep and send ControlLeft+AltLeft+Delete to enter an already-armed scoped PXE recovery boot (zero free text)",
    keys: ["ShiftLeft", "ControlLeft+AltLeft+Delete"],
    texts: [],
  },
  "bios-secure-boot-setup": {
    id: "bios-secure-boot-setup",
    purpose: "reboot a Windows OOBE PC into UEFI firmware setup and configure PXE / Secure Boot state via BIOS navigation keys (no password entry or free text)",
    keys: [
      "ShiftLeft", "Delete", "F2", "F4", "F5", "F6", "F7", "F10",
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "Enter", "Escape", "Tab", "Space", "PageUp", "PageDown", "Equal", "Minus",
      "ShiftLeft+F10", "AltLeft+F4", "AltLeft+Tab", "AltLeft+Escape", "ControlLeft+AltLeft+Delete",
    ],
    texts: ["shutdown /r /fw /t 0", "shutdown /r /t 0", "shutdown /r /t 6"],
    clickTargets: ["upper-left-console"],
  },
};

export function clickTargetAllowed(procedure: string, target: string): boolean {
  return Boolean(COMET_PROCEDURES[procedure]?.clickTargets?.includes(target) && COMET_CLICK_TARGETS[target]);
}

export function keyAllowed(procedure: string, key: string): boolean {
  return Boolean(COMET_PROCEDURES[procedure]?.keys.includes(key));
}
export function textAllowed(procedure: string, text: string): boolean {
  return Boolean(COMET_PROCEDURES[procedure]?.texts.includes(text));
}

export type CometConnectOptions = { host?: "127.0.0.1"; port?: number };
export type CometInfo = { reachable: boolean; hidOnline: boolean; keyboardOnline: boolean; atxEnabled: boolean | "unknown"; detail: string };
export type CometBackend = {
  info(): CometInfo;
  /** Saves a JPEG of the screen to `file`; returns its SHA-256. */
  snapshot(file: string): string;
  key(key: string): void;
  type(text: string): void;
  click?(x: number, y: number): void;
};

/** Sends a credential. An error of the transport may repeat its arguments, so none of its text goes on into a result or record. */
export function withheld<T>(send: () => T): T {
  try { return send(); } catch { throw new Error("input of the credential failed (details withheld)"); }
}

const CREDENTIAL_SHAPED = /passw(or)?d\s*[:=]|KVM_PILOT_PASSWD|X-KVMD-Passwd|Authorization:/i;

function validateConnectOptions(opts: CometConnectOptions): { host: "127.0.0.1"; port: number } | undefined {
  if (opts.host === undefined && opts.port === undefined) return undefined;
  if (opts.host === undefined || opts.port === undefined) throw new Error("comet tunnel requires both host and port");
  if (opts.host !== "127.0.0.1") throw new Error("comet tunnel host must be 127.0.0.1");
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) throw new Error("comet tunnel port out of range");
  return { host: "127.0.0.1", port: opts.port };
}

/** Runs the launcher with fixed argument lists; refuses output that looks like it carries a credential. */
function launch(
  args: string[],
  timeoutMs = 60_000,
  mode: "cli" | "warm-snapshot" | "h264-snapshot" = "cli",
  conn?: { host: "127.0.0.1"; port: number },
): string {
  if (!existsSync(COMET_Q.launcher)) throw new Error("comet launcher missing");
  let out: string;
  const connArgs = mode === "cli" && conn ? ["--host", conn.host, "--port", String(conn.port)] : [];
  const argv = mode === "cli"
    ? [COMET_Q.launcher, "--no-hints", "--timeout", "20", ...args, ...connArgs]
    : [COMET_Q.launcher, mode, ...args];
  const env = {
    ...process.env,
    KVM_PILOT_NO_HINTS: "1",
    ...(conn ? { KVM_PILOT_HOST: conn.host, KVM_PILOT_PORT: String(conn.port) } : {}),
  };
  try {
    out = execFileSync("/usr/bin/python3", argv, {
      encoding: "utf8", timeout: timeoutMs, env, stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; status?: number };
    // warm-snapshot exits 1 with its JSON report on stdout when no frame was taken
    if (mode !== "cli" && e.status === 1 && e.stdout?.includes('{"warm"') && !CREDENTIAL_SHAPED.test(e.stdout)) return e.stdout;
    const text = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    throw new Error(CREDENTIAL_SHAPED.test(text) ? `comet launcher failed (rc ${e.status}; output withheld)` : `comet launcher failed (rc ${e.status}): ${text.trim().slice(-300)}`);
  }
  if (CREDENTIAL_SHAPED.test(out)) throw new Error("comet launcher output withheld: credential-shaped text");
  return out;
}

/**
 * Reads kvmd's WebSocket event stream (`kvm-pilot events`): the `hid` event says whether the HID gadget is online
 * and connected and whether the keyboard is online; the `atx` event says whether power control is wired.
 * Anything missing counts as offline.
 */
export function parseEvents(raw: string): CometInfo {
  let hid: Record<string, unknown> | undefined, atx: Record<string, unknown> | undefined, seen = 0;
  for (const line of raw.split("\n")) {
    let e: { event_type?: string; event?: Record<string, unknown> };
    try { e = JSON.parse(line); } catch { continue; }
    seen += 1;
    if (e.event_type === "hid" && e.event) hid = e.event;
    if (e.event_type === "atx" && e.event) atx = e.event;
  }
  const kbd = (hid?.keyboard as Record<string, unknown> | undefined)?.online === true;
  const hidOnline = hid?.online === true && hid?.connected !== false && hid?.enabled !== false;
  const atxEnabled = typeof atx?.enabled === "boolean" ? atx.enabled : "unknown";
  return {
    reachable: seen > 0, hidOnline, keyboardOnline: kbd, atxEnabled,
    detail: `events ${seen}, hid ${hidOnline ? "online" : "offline"}, keyboard ${kbd ? "online" : "offline"}, atx ${String(atxEnabled)}`,
  };
}

function launchWarm(file: string, conn?: { host: "127.0.0.1"; port: number }): string {
  return launch([file, "1"], 90_000, "warm-snapshot", conn);
}

/**
 * Errors where kvmd's JPEG snapshot endpoint cannot return a JPEG directly and read-only `h264-snapshot` should be tried:
 * - GL encodes H.264 at the target's native resolution (kvm_pilot #107: SnapshotFormatError / non-JPEG);
 * - GL-RMQ1's RV1126-H264 encoder returns HTTP 503 UnavailableError on `/api/streamer/snapshot` while an H.264/WebRTC
 *   client holds the stream. If HDMI truly has no signal, `h264-snapshot` also fails closed and both errors are reported.
 */
export const H264_SNAPSHOT_ERROR = /SnapshotFormatError|non-JPEG|UnavailableError|HTTP 503/;

/**
 * The launcher's read-only `h264-snapshot` mode: kvmd's media WebSocket (H.264) read from the first key frame with
 * its SPS while a stream client keeps the encoder up, decoded to one JPEG by ffmpeg on this Mac. Same report shape
 * as warm-snapshot. No HID input and no Comet setting is changed.
 */
function launchH264(file: string, conn?: { host: "127.0.0.1"; port: number }): string {
  return launch([file, "10"], 90_000, "h264-snapshot", conn);
}

/** The JSON report of `kvm-pilot-keychain.py warm-snapshot`: the first frame's SHA-256, or why there was none. */
export function parseWarmSnapshot(raw: string): { warm: boolean; sha256?: string; error?: string } {
  const line = raw.split("\n").reverse().find((l) => l.trim().startsWith("{\"warm\""));
  if (!line) return { warm: false, error: "no warm-snapshot report" };
  try {
    const r = JSON.parse(line) as { warm: boolean; frames: Array<{ sha256?: string; error?: string }> };
    const f = r.frames.find((x) => x.sha256) ?? r.frames[0];
    return { warm: r.warm, sha256: f?.sha256, error: f?.sha256 ? undefined : (f?.error ?? "no frames").slice(0, 200) };
  } catch {
    return { warm: false, error: "unparseable warm-snapshot report" };
  }
}

/** Builds a Comet Q backend, optionally targeting a loopback SSH tunnel (`127.0.0.1:<port>`). */
export function createCometBackend(opts: CometConnectOptions = {}): CometBackend {
  const conn = validateConnectOptions(opts);
  return {
    info() {
      try { return parseEvents(launch(["events", "--count", "12"], 60_000, "cli", conn)); } catch (error) {
        return { reachable: false, hidOnline: false, keyboardOnline: false, atxEnabled: "unknown", detail: (error as Error).message };
      }
    },
    /**
     * The launcher's read-only `warm-snapshot` mode: it holds a kvmd stream client open (the MJPEG / H.264 keep-alive
     * kvm-pilot calls streamer_warm) for the whole capture, so GL's on-demand encoder is running when the frame is read
     * and the agent is never blind because no video client was attached. No HID input, no jiggler.
     */
    snapshot(file) {
      mkdirSync(path.dirname(file), { recursive: true });
      let report = parseWarmSnapshot(launchWarm(file, conn));
      if (!report.sha256 && H264_SNAPSHOT_ERROR.test(report.error ?? "")) {
        const h264 = parseWarmSnapshot(launchH264(file, conn));
        report = h264.sha256 ? h264 : { ...h264, error: `${report.error}; h264: ${h264.error ?? "no frame"}` };
      }
      if (!report.sha256) throw new Error(`no frame: ${report.error ?? "unknown"}`);
      return createHash("sha256").update(readFileSync(file)).digest("hex");
    },
    key(key) {
      launch(["key", key, "--yes", "--skip-healthcheck"], 60_000, "cli", conn);
    },
    type(text) {
      launch(["type", text, "--yes", "--skip-healthcheck"], 60_000, "cli", conn);
    },
    click(x, y) {
      launch(["click", "left", "--at", String(x), String(y), "--space", "percent", "--yes", "--skip-healthcheck"], 60_000, "cli", conn);
    },
  };
}

/** The real backend through kvm-pilot-keychain.py. */
export const launcherBackend: CometBackend = createCometBackend();
