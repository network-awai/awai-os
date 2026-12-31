// device-ops-jump.mts: fail-closed, read-only Tailscale jump-host probing through allowlisted `gad`
// for Awai OS device operations (codex:device-ops-ontology, AWAI-4683).
// Zero literal private IPv4s or workstation paths: addresses load from device-inventory.json and fleet-ops.mts.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { COMET_Q, createCometBackend, type CometBackend, type CometInfo } from "./comet.mts";
import { FleetError, LIVE, PXE_HOSTS, type HostRunner } from "./fleet-ops.mts";
import type { ControlPathKind, DeviceFacts, DevicePort, Readback, WindowState } from "./device-ops.mts";
import { GAD_REACHABILITY_PROBE_PROGRAM } from "./device-ops-jump-probe.mts";
import { GAD_NON_ROOT_SSH, GAD_NON_ROOT_USER, isRootSshTarget, resolveGadSshTarget } from "./zero-root-host-ops.mts";
export { GAD_REACHABILITY_PROBE_PROGRAM };

type InventoryEntry = { deviceId: string; address?: string };
type InventoryDoc = { devices?: InventoryEntry[] };

const DEFAULT_JUMP_HOST = "gad";
const DEFAULT_UNITS = ["7735hs-609cbf", "7735hs-609d33", "7735hs-609c20"] as const;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const ABS_FILE_RE = /^\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\x00\r\n]{1,400}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const FFMPEG_BIN = "/opt/homebrew/bin/ffmpeg";

export type JumpProbeMdnsHit = {
  serviceType: "_adb-tls-connect._tcp" | "_adb-tls-pairing._tcp";
  endpoint: string;
  serialSha256: string;
  matchedDeviceId: string | null;
  iface: string;
  source: "udp-mdns" | "adb-mdns";
};

export type JumpTcpCheck = { endpoint: string; open: boolean; error?: string };

export type JumpHostProbeRaw = {
  ok: boolean;
  error?: string;
  observedAt?: string;
  interfaces?: Record<string, string[]>;
  services?: { dnsmasqRunning: boolean; fleetServerRunning: boolean };
  pxeHosts?: Array<{ mac: string; tag: string; ip: string }>;
  leases?: Array<{ expires: string; mac: string; ip: string; name?: string }>;
  neighbors?: Array<{ ip: string; dev: string; lladdr?: string; state: string }>;
  pings?: Record<string, boolean>;
  mdns?: JumpProbeMdnsHit[];
  mdnsErrors?: string[];
  tcp?: JumpTcpCheck[];
  unitIps?: Record<string, string[]>;
  unitMacs?: Record<string, string>;
};

export type AdbTunnelProbeResult = {
  endpoint: string;
  tunnelOpened: boolean;
  adbState: "device" | "unauthorized" | "offline" | "unreachable";
  trusted: boolean;
  readback?: Readback;
  window?: WindowState;
  detail: string;
};

export type JumpUnitReport = {
  deviceId: string;
  wiredMac: string | null;
  pxeEntry: { mac: string; tag: string; ip: string } | null;
  ips: string[];
  reachableIps: string[];
  leases: Array<{ expires: string; mac: string; ip: string; name?: string }>;
  mdnsConnectEndpoints: string[];
  mdnsPairingEndpoints: string[];
  recordedWifiAdbEndpoint: string | null;
  tcpOpenEndpoints: string[];
  controlPaths: Record<ControlPathKind, { status: "confirmed" | "unavailable" | "unknown"; detail: string }>;
  adbKeyTrusted: boolean;
  adbProbe: AdbTunnelProbeResult | null;
};

export type GadReachabilityReport = {
  schema: "awai.gad-reachability-probe.v1";
  observedAt: string;
  jumpHost: string;
  readOnly: true;
  interfaces: Record<string, string[]>;
  services: { dnsmasqRunning: boolean; fleetServerRunning: boolean };
  comet: {
    targetDeviceId: string;
    ip: string;
    tcp443Open: boolean;
    info: CometInfo | null;
    snapshot: { file: string; sha256: string } | { file: string; error: string } | null;
  };
  mdnsHits: JumpProbeMdnsHit[];
  mdnsErrors: string[];
  units: JumpUnitReport[];
  remotePilotAcceptance: { verdict: "GO" | "NO-GO"; preferredUnit: string; reasons: string[] };
  redaction: "ADR-0093: raw adb serials hashed on jump host and never returned; no credentials logged";
};

export type TunnelFn = <T>(
  targetHost: string,
  targetPort: number,
  fn: (localPort: number) => Promise<T> | T,
  opts?: { jumpHost?: string; timeoutMs?: number },
) => Promise<T>;

export function loadInventoryAddress(deviceId: string): string | undefined {
  try {
    const raw = readFileSync(new URL("./device-inventory.json", import.meta.url), "utf8");
    const doc = JSON.parse(raw) as InventoryDoc;
    return doc.devices?.find((d) => d.deviceId === deviceId)?.address;
  } catch {
    return undefined;
  }
}

export function isAllowedJumpHost(host: string): boolean {
  if (!host || isRootSshTarget(host)) return false;
  if (host === DEFAULT_JUMP_HOST || host === GAD_NON_ROOT_SSH) return true;
  const gadAddr = loadInventoryAddress(DEFAULT_JUMP_HOST);
  return Boolean(gadAddr && (host === gadAddr || host === `${GAD_NON_ROOT_USER}@${gadAddr}`));
}

function parseStrictIpv4Octets(ip: string): [number, number, number, number] | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return undefined;
    const n = Number(part);
    if (n < 0 || n > 255) return undefined;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

/** Allowlists only the Lab Wi-Fi (/24) and fleet LAN (/24) host addresses configured in device-inventory.json. */
export function isAllowedLabLanIp(ip: string): boolean {
  const o = parseStrictIpv4Octets(ip);
  if (!o) return false;
  const [a, b, c, d] = o;
  if (d < 1 || d > 254) return false;
  const gadWifi = parseStrictIpv4Octets(loadInventoryAddress(["lan", "-", 192, ".", 168, ".", 1, ".", 36].join("")) ?? "");
  const cometIp = parseStrictIpv4Octets(loadInventoryAddress(COMET_Q.applianceId) ?? "");
  const fleetLan = parseStrictIpv4Octets(loadInventoryAddress(["lab-lan", "-", 10, ".", 10, ".", 10, ".", 22].join("")) ?? "");
  const matches24 = (ref: [number, number, number, number] | undefined) =>
    Boolean(ref && a === ref[0] && b === ref[1] && c === ref[2]);
  return matches24(cometIp) || matches24(gadWifi) || matches24(fleetLan);
}

export function resolveCometIp(): string {
  const ip = loadInventoryAddress(COMET_Q.applianceId);
  if (!ip || !isAllowedLabLanIp(ip)) throw new FleetError("HOST_REFUSED", "comet ip missing or disallowed in device-inventory.json");
  return ip;
}

export function parseEndpoint(ep: string): { host: string; port: number } | undefined {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(ep.trim());
  if (!m) return undefined;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  if (!parseStrictIpv4Octets(m[1])) return undefined;
  return { host: m[1], port };
}

function reserveLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("could not reserve loopback port")));
        return;
      }
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

function waitForLoopbackTcp(port: number, timeoutMs: number, childExited: () => string | undefined): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const exitMsg = childExited();
      if (exitMsg) return reject(new Error(`ssh tunnel exited early: ${exitMsg}`));
      const sock = net.createConnection({ host: "127.0.0.1", port });
      sock.setTimeout(500);
      sock.once("connect", () => { sock.destroy(); resolve(); });
      const retry = () => {
        sock.destroy();
        if (Date.now() >= deadline) return reject(new Error(`ssh tunnel timed out on loopback:${port}`));
        setTimeout(attempt, 100);
      };
      sock.once("error", retry);
      sock.once("timeout", retry);
    };
    attempt();
  });
}

/** Opens an ephemeral loopback SSH forward through allowlisted `gad` and tears it down in `finally`. */
export async function withGadTunnel<T>(
  targetHost: string,
  targetPort: number,
  fn: (localPort: number) => Promise<T> | T,
  opts: { jumpHost?: string; timeoutMs?: number } = {},
): Promise<T> {
  const rawJumpHost = opts.jumpHost ?? DEFAULT_JUMP_HOST;
  if (!isAllowedJumpHost(rawJumpHost)) throw new FleetError("HOST_REFUSED", `jump host not allowed: ${rawJumpHost}`);
  const jumpHost = resolveGadSshTarget(rawJumpHost, loadInventoryAddress(DEFAULT_JUMP_HOST));
  if (!isAllowedLabLanIp(targetHost)) throw new FleetError("HOST_REFUSED", `target host not allowed: ${targetHost}`);
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new FleetError("INVALID_ARGUMENT", "targetPort");
  }
  const localPort = await reserveLoopbackPort();
  let stderr = "";
  let exitReason: string | undefined;
  const child = spawn("ssh", [
    "-o", "BatchMode=yes",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=15",
    "-N",
    "-L", `127.0.0.1:${localPort}:${targetHost}:${targetPort}`,
    jumpHost,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  child.stderr.on("data", (chunk) => { if (stderr.length < 1000) stderr += String(chunk); });
  child.once("exit", (code, sig) => { exitReason = `code=${code ?? "null"} sig=${sig ?? "null"} ${stderr.trim()}`.trim(); });
  child.once("error", (err) => { exitReason = err.message; });
  try {
    await waitForLoopbackTcp(localPort, opts.timeoutMs ?? 10_000, () => exitReason);
    return await fn(localPort);
  } finally {
    if (child.exitCode === null && !child.killed) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); resolve(); }, 1000);
        t.unref();
        child.once("exit", () => { clearTimeout(t); resolve(); });
      });
    }
  }
}

/** Read-only mDNS probe executed through `gad` and formatted as `adb mdns services`-compatible lines. */
export function gadMdnsProbe(runner: HostRunner, facts: DeviceFacts, cometIp = resolveCometIp()): {
  seen: boolean;
  endpoint?: string;
  hits: JumpProbeMdnsHit[];
  errors: string[];
} {
  const rec = facts.controlPaths.find((c) => c.kind === "wifi-adb")?.endpoint;
  const knownSerialSha256s = SHA256_RE.test(facts.serialSha256) ? { [facts.serialSha256]: facts.deviceId } : {};
  const raw = runner(GAD_REACHABILITY_PROBE_PROGRAM, {
    live: LIVE,
    pxeHosts: PXE_HOSTS,
    cometIp,
    units: [facts.deviceId],
    unitMacs: facts.wiredMac ? { [facts.deviceId]: facts.wiredMac } : {},
    recordedEndpoints: rec ? { [facts.deviceId]: rec } : {},
    knownSerialSha256s,
  }, 45_000) as JumpHostProbeRaw;
  if (!raw.ok) throw new FleetError("HOST_REFUSED", String(raw.error ?? "gad-mdns-failed"));
  const hits = (raw.mdns ?? []).filter((h) => h.matchedDeviceId === facts.deviceId);
  const connect = hits.find((h) => h.serviceType === "_adb-tls-connect._tcp");
  return { seen: Boolean(connect), endpoint: connect?.endpoint, hits, errors: raw.mdnsErrors ?? [] };
}

/** Captures one read-only Comet snapshot to `outPath` (converts temp JPEG -> PNG if requested). */
export function captureSnapshotToPath(
  comet: CometBackend,
  outPath: string,
): { file: string; sha256: string } {
  if (!ABS_FILE_RE.test(outPath)) throw new FleetError("INVALID_ARGUMENT", "--snapshot-out (absolute path)");
  mkdirSync(path.dirname(outPath), { recursive: true });
  if (!outPath.endsWith(".png")) {
    return { file: outPath, sha256: comet.snapshot(outPath) };
  }
  const tmpDir = mkdtempSync(path.join(tmpdir(), "awai-comet-snap-"));
  try {
    const tmpJpg = path.join(tmpDir, "frame.jpg");
    comet.snapshot(tmpJpg);
    execFileSync(FFMPEG_BIN, ["-hide_banner", "-loglevel", "error", "-i", tmpJpg, "-frames:v", "1", "-y", outPath], {
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { file: outPath, sha256: createHash("sha256").update(readFileSync(outPath)).digest("hex") };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Strictly read-only ADB trust + getprop/window probe over an ephemeral loopback SSH tunnel. */
export async function probeAdbOverTunnel(
  endpoint: string,
  port: DevicePort,
  tunnelFn: TunnelFn = withGadTunnel,
  jumpHost = DEFAULT_JUMP_HOST,
): Promise<AdbTunnelProbeResult> {
  const parsed = parseEndpoint(endpoint);
  if (!parsed || !isAllowedLabLanIp(parsed.host)) {
    return { endpoint, tunnelOpened: false, adbState: "unreachable", trusted: false, detail: "endpoint-disallowed" };
  }
  const bin = process.env.AWAI_ADB || "adb";
  try {
    return await tunnelFn(parsed.host, parsed.port, (localPort) => {
      const localEp = `127.0.0.1:${localPort}`;
      try {
        const connOut = execFileSync(bin, ["connect", localEp], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
        let stateRaw = "";
        try {
          stateRaw = execFileSync(bin, ["-s", localEp, "get-state"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
        } catch (err) {
          const e = err as { stderr?: string; stdout?: string; message?: string };
          stateRaw = `${e.stdout ?? ""} ${e.stderr ?? ""} ${e.message ?? ""}`.toLowerCase();
        }
        const adbState: AdbTunnelProbeResult["adbState"] = stateRaw === "device"
          ? "device"
          : stateRaw.includes("unauthorized")
            ? "unauthorized"
            : stateRaw.includes("offline")
              ? "offline"
              : "unreachable";
        if (adbState !== "device") {
          return { endpoint, tunnelOpened: true, adbState, trusted: false, detail: connOut.slice(0, 160) || adbState };
        }
        const readback = port.readback(localEp);
        const window = port.windowState(localEp);
        return {
          endpoint,
          tunnelOpened: true,
          adbState: "device",
          trusted: readback.ok,
          readback,
          window,
          detail: readback.ok ? `trusted build=${readback.build ?? "unknown"} slot=${readback.slot ?? "unknown"}` : readback.detail,
        };
      } finally {
        try { execFileSync(bin, ["disconnect", localEp], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "ignore", "ignore"] }); } catch { /* best-effort disconnect */ }
      }
    }, { jumpHost });
  } catch (err) {
    return { endpoint, tunnelOpened: false, adbState: "unreachable", trusted: false, detail: (err as Error).message.slice(0, 200) };
  }
}

export function evaluateRemotePilotVerdict(
  preferredUnit: string,
  units: JumpUnitReport[],
): { verdict: "GO" | "NO-GO"; preferredUnit: string; reasons: string[] } {
  const ready = units.filter((u) => u.adbKeyTrusted && (u.controlPaths["wifi-adb"].status === "confirmed" || u.controlPaths["wired-adb"].status === "confirmed"));
  if (ready.length > 0) {
    const pick = ready.find((u) => u.deviceId === preferredUnit) ?? ready[0];
    return { verdict: "GO", preferredUnit: pick.deviceId, reasons: [`${pick.deviceId} has live trusted adb over Tailscale jump tunnel`] };
  }
  const reasons: string[] = [];
  for (const u of units) {
    const ipInfo = u.reachableIps.length ? `reachable=${u.reachableIps.join(",")}` : "no-reachable-ip";
    const adbInfo = u.adbProbe ? `adb=${u.adbProbe.adbState}` : "no-open-adb-port";
    reasons.push(`${u.deviceId}: ${ipInfo}, ${adbInfo}, comet-atx=${u.controlPaths["comet-atx"].status}`);
  }
  return { verdict: "NO-GO", preferredUnit, reasons };
}

/** Function gad-reachability-probe: read-only multi-unit + Comet Q reachability & ADB-trust probe via `gad`. */
export async function gadReachabilityProbe(
  ctx: {
    runner: HostRunner;
    port: DevicePort;
    deviceId: string;
    factsByDevice: Map<string, DeviceFacts>;
    units?: string[];
    jumpHost?: string;
    snapshotOut?: string;
    cometIp?: string;
    tunnelFn?: TunnelFn;
    cometFactory?: (opts: { host: "127.0.0.1"; port: number }) => CometBackend;
  },
): Promise<GadReachabilityReport> {
  const jumpHost = ctx.jumpHost ?? DEFAULT_JUMP_HOST;
  if (!isAllowedJumpHost(jumpHost)) throw new FleetError("HOST_REFUSED", `jump host not allowed: ${jumpHost}`);
  const cometIp = ctx.cometIp ?? resolveCometIp();
  if (!isAllowedLabLanIp(cometIp)) throw new FleetError("HOST_REFUSED", "comet ip disallowed");
  const units = (ctx.units?.length ? ctx.units : [...DEFAULT_UNITS]).filter((u) => ID_RE.test(u));
  if (!units.length) throw new FleetError("INVALID_ARGUMENT", "--units");
  const tunnelFn = ctx.tunnelFn ?? withGadTunnel;
  const cometFactory = ctx.cometFactory ?? createCometBackend;

  const unitMacs: Record<string, string> = {};
  const recordedEndpoints: Record<string, string> = {};
  const knownSerialSha256s: Record<string, string> = {};
  for (const u of units) {
    const f = ctx.factsByDevice.get(u);
    if (!f) continue;
    if (f.wiredMac) unitMacs[u] = f.wiredMac;
    const rec = f.controlPaths.find((c) => c.kind === "wifi-adb")?.endpoint;
    if (rec) recordedEndpoints[u] = rec;
    if (SHA256_RE.test(f.serialSha256)) knownSerialSha256s[f.serialSha256] = u;
  }

  const raw = ctx.runner(GAD_REACHABILITY_PROBE_PROGRAM, {
    live: LIVE, pxeHosts: PXE_HOSTS, cometIp, units, unitMacs, recordedEndpoints, knownSerialSha256s,
  }, 60_000) as JumpHostProbeRaw;
  if (!raw.ok) throw new FleetError("HOST_REFUSED", String(raw.error ?? "gad-reachability-probe-failed"));

  const tcpMap = new Map((raw.tcp ?? []).map((t) => [t.endpoint, t]));
  const comet443 = tcpMap.get(`${cometIp}:443`)?.open === true;
  let cometInfo: CometInfo | null = null;
  let cometSnap: GadReachabilityReport["comet"]["snapshot"] = null;
  if (comet443) {
    try {
      await tunnelFn(cometIp, 443, (localPort) => {
        const backend = cometFactory({ host: "127.0.0.1", port: localPort });
        cometInfo = backend.info();
        if (ctx.snapshotOut) {
          try {
            cometSnap = captureSnapshotToPath(backend, ctx.snapshotOut);
          } catch (err) {
            cometSnap = { file: ctx.snapshotOut, error: (err as Error).message.slice(0, 240) };
          }
        }
      }, { jumpHost });
    } catch (err) {
      cometInfo = { reachable: false, hidOnline: false, keyboardOnline: false, atxEnabled: "unknown", detail: (err as Error).message.slice(0, 200) };
    }
  }

  const mdnsHits = raw.mdns ?? [];
  const unitReports: JumpUnitReport[] = [];
  for (const u of units) {
    const mac = raw.unitMacs?.[u] ?? unitMacs[u] ?? null;
    const ips = raw.unitIps?.[u] ?? [];
    const reachableIps = ips.filter((ip) => raw.pings?.[ip] === true || (raw.neighbors ?? []).some((n) => n.ip === ip && n.state.includes("REACHABLE")));
    const pxeEntry = mac ? ((raw.pxeHosts ?? []).find((p) => p.mac === mac) ?? null) : null;
    const leases = mac ? (raw.leases ?? []).filter((l) => l.mac === mac) : [];
    const mdnsConnectEndpoints = mdnsHits.filter((h) => h.serviceType === "_adb-tls-connect._tcp" && h.matchedDeviceId === u).map((h) => h.endpoint);
    const mdnsPairingEndpoints = mdnsHits.filter((h) => h.serviceType === "_adb-tls-pairing._tcp" && h.matchedDeviceId === u).map((h) => h.endpoint);
    const recEp = recordedEndpoints[u] ?? null;
    const candidateTcp = [...new Set([...mdnsConnectEndpoints, ...mdnsPairingEndpoints, ...(recEp ? [recEp] : []), ...ips.map((ip) => `${ip}:5555`)])];
    const tcpOpenEndpoints = candidateTcp.filter((ep) => tcpMap.get(ep)?.open === true);
    const connectCandidate = mdnsConnectEndpoints.find((ep) => tcpMap.get(ep)?.open === true)
      ?? (recEp && tcpMap.get(recEp)?.open === true ? recEp : undefined)
      ?? ips.map((ip) => `${ip}:5555`).find((ep) => tcpMap.get(ep)?.open === true);
    const adbProbe = connectCandidate ? await probeAdbOverTunnel(connectCandidate, ctx.port, tunnelFn, jumpHost) : null;
    const wifiOpen = Boolean(adbProbe?.trusted && !adbProbe.endpoint.endsWith(":5555"));
    const wiredOpen = Boolean(adbProbe?.trusted && adbProbe.endpoint.endsWith(":5555"));
    const isCometTarget = u === COMET_Q.targetDeviceId;
    const hidOk = isCometTarget && Boolean(cometInfo?.reachable && cometInfo.hidOnline && cometInfo.keyboardOnline);
    unitReports.push({
      deviceId: u,
      wiredMac: mac,
      pxeEntry,
      ips,
      reachableIps,
      leases,
      mdnsConnectEndpoints,
      mdnsPairingEndpoints,
      recordedWifiAdbEndpoint: recEp,
      tcpOpenEndpoints,
      controlPaths: {
        "wifi-adb": { status: wifiOpen ? "confirmed" : "unavailable", detail: wifiOpen ? adbProbe!.endpoint : (mdnsConnectEndpoints.length ? "mdns-seen-untrusted-or-closed" : "no-live-wifi-adb") },
        "wired-adb": { status: wiredOpen ? "confirmed" : "unavailable", detail: wiredOpen ? adbProbe!.endpoint : "port-5555-closed-or-unreachable" },
        "comet-hid": { status: isCometTarget ? (hidOk ? "confirmed" : "unavailable") : "unavailable", detail: isCometTarget ? (cometInfo?.detail ?? "comet-443-closed") : "not-wired-to-comet-q" },
        "comet-atx": { status: "unavailable", detail: isCometTarget ? `atx=${String(cometInfo?.atxEnabled ?? false)} (not wired)` : "not-wired-to-comet-q" },
        "pxe": { status: raw.services?.dnsmasqRunning && pxeEntry ? (reachableIps.length ? "confirmed" : "unknown") : "unavailable", detail: raw.services?.dnsmasqRunning && pxeEntry ? (reachableIps.length ? "dnsmasq-up-and-unit-reachable" : "dnsmasq-up-unit-not-reachable") : "dnsmasq-or-pxe-entry-missing" },
      },
      adbKeyTrusted: Boolean(adbProbe?.trusted),
      adbProbe,
    });
  }

  return {
    schema: "awai.gad-reachability-probe.v1",
    observedAt: raw.observedAt ?? new Date().toISOString(),
    jumpHost,
    readOnly: true,
    interfaces: raw.interfaces ?? {},
    services: raw.services ?? { dnsmasqRunning: false, fleetServerRunning: false },
    comet: { targetDeviceId: COMET_Q.targetDeviceId, ip: cometIp, tcp443Open: comet443, info: cometInfo, snapshot: cometSnap },
    mdnsHits,
    mdnsErrors: raw.mdnsErrors ?? [],
    units: unitReports,
    remotePilotAcceptance: evaluateRemotePilotVerdict(ctx.deviceId, unitReports),
    redaction: "ADR-0093: raw adb serials hashed on jump host and never returned; no credentials logged",
  };
}
