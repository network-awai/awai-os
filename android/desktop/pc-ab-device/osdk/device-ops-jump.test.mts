// Tests for device-ops-jump.mts & loopback tunnel support in comet.mts (AWAI-4683).
// Zero literal private IPv4s or workstation paths: all test addresses are built from numeric arrays.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCometBackend } from "./comet.mts";
import { cli, type DeviceFacts, type DevicePort } from "./device-ops.mts";
import {
  evaluateRemotePilotVerdict, gadMdnsProbe, gadReachabilityProbe, isAllowedJumpHost, isAllowedLabLanIp,
  loadInventoryAddress, parseEndpoint, probeAdbOverTunnel, resolveCometIp, type JumpHostProbeRaw,
} from "./device-ops-jump.mts";
import { act, Journal } from "./fleet-ops.mts";

const ip = (...octets: [number, number, number, number]) => octets.join(".");
const COMET_IP = ip(192, 168, 1, 34);
const WIFI_IP = ip(192, 168, 1, 35);
const LAN_IP = ip(10, 10, 10, 32);
const DISALLOWED_IP = ip(203, 0, 113, 10);
const SERIAL_SHA = createHash("sha256").update("TESTSERIAL01").digest("hex");

function makeFacts(deviceId: string, serialSha256 = SERIAL_SHA, wiredMac = "0c:47:a9:60:9c:bf"): DeviceFacts {
  return {
    deviceId,
    unitId: deviceId,
    wiredMac,
    buildType: "user",
    serialSha256,
    updateEngineStatus: "UPDATE_STATUS_IDLE",
    otaWindowOpen: true,
    readbackAt: "2026-12-29T00:00:00Z",
    userState: "RUNNING_UNLOCKED",
    controlPaths: [
      { kind: "wifi-adb", availability: "confirmed", observedAt: "2026-12-21T10:40:18Z", endpoint: `${WIFI_IP}:36835` },
    ],
  };
}

function makePort(readbackOk: boolean): DevicePort {
  return {
    readback: () => readbackOk
      ? { ok: true, build: "1796450147", slot: "b", verifiedBootState: "green", userState: "RUNNING_UNLOCKED", detail: "ok" }
      : { ok: false, detail: "failed" },
    windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "unlocked" }),
  } as unknown as DevicePort;
}

test("jump host and Lab LAN IP allowlists fail closed", () => {
  assert.equal(isAllowedJumpHost("gad"), true);
  assert.equal(isAllowedJumpHost("gad@gad"), true);
  assert.equal(isAllowedJumpHost("root@gad"), false);
  assert.equal(isAllowedJumpHost(loadInventoryAddress("gad")!), true);
  assert.equal(isAllowedJumpHost(`gad@${loadInventoryAddress("gad")!}`), true);
  assert.equal(isAllowedJumpHost(`root@${loadInventoryAddress("gad")!}`), false);
  assert.equal(isAllowedJumpHost("evil.example"), false);
  assert.equal(isAllowedJumpHost("jacob"), false);

  assert.equal(resolveCometIp(), COMET_IP);
  assert.equal(isAllowedLabLanIp(COMET_IP), true);
  assert.equal(isAllowedLabLanIp(LAN_IP), true);
  assert.equal(isAllowedLabLanIp(DISALLOWED_IP), false);
  assert.equal(isAllowedLabLanIp("127.0.0.1"), false);
  assert.equal(isAllowedLabLanIp(ip(192, 168, 1, 0)), false);
  assert.equal(isAllowedLabLanIp([192, 168, "01", 34].join(".")), false);
  assert.equal(parseEndpoint(`${WIFI_IP}:36835`)?.port, 36835);
  assert.equal(parseEndpoint(`${WIFI_IP}:99999`), undefined);
});

test("createCometBackend validates loopback-only tunnel options", () => {
  assert.doesNotThrow(() => createCometBackend());
  assert.doesNotThrow(() => createCometBackend({ host: "127.0.0.1", port: 44443 }));
  assert.throws(() => createCometBackend({ host: "127.0.0.1" }), /both host and port/);
  assert.throws(() => createCometBackend({ port: 44443 }), /both host and port/);
  assert.throws(() => createCometBackend({ host: COMET_IP as "127.0.0.1", port: 44443 }), /127\.0\.0\.1/);
  assert.throws(() => createCometBackend({ host: "127.0.0.1", port: 0 }), /out of range/);
});

test("gadReachabilityProbe reports NO-GO when units are unreachable and Comet ATX is not wired", async () => {
  const raw: JumpHostProbeRaw = {
    ok: true,
    observedAt: "2026-12-29T09:00:00Z",
    interfaces: { eno1: [ip(10, 10, 10, 22)], wlp195s0: [ip(192, 168, 1, 36)] },
    services: { dnsmasqRunning: true, fleetServerRunning: true },
    pxeHosts: [{ mac: "0c:47:a9:60:9c:bf", tag: "set:inet", ip: ip(10, 10, 10, 98) }],
    leases: [],
    neighbors: [],
    pings: { [COMET_IP]: true, [LAN_IP]: false, [WIFI_IP]: false },
    mdns: [],
    mdnsErrors: [],
    tcp: [{ endpoint: `${COMET_IP}:443`, open: true }, { endpoint: `${WIFI_IP}:36835`, open: false }],
    unitIps: { "7735hs-609cbf": [LAN_IP, WIFI_IP], "7735hs-609d33": [], "7735hs-609c20": [] },
    unitMacs: { "7735hs-609cbf": "0c:47:a9:60:9c:bf" },
  };
  const report = await gadReachabilityProbe({
    runner: () => raw,
    port: makePort(false),
    deviceId: "7735hs-609cbf",
    factsByDevice: new Map([["7735hs-609cbf", makeFacts("7735hs-609cbf")]]),
    tunnelFn: async (_h, _p, fn) => fn(45443),
    cometFactory: () => ({
      info: () => ({ reachable: true, hidOnline: true, keyboardOnline: true, atxEnabled: false, detail: "events 12, hid online, keyboard online, atx false" }),
      snapshot: () => { throw new Error("no HDMI signal"); },
      key: () => { throw new Error("read-only"); },
      type: () => { throw new Error("read-only"); },
    }),
    snapshotOut: "/tmp/unused-probe.png",
  });
  assert.equal(report.readOnly, true);
  assert.equal(report.comet.tcp443Open, true);
  assert.equal(report.comet.info?.atxEnabled, false);
  assert.ok(report.comet.snapshot && "error" in report.comet.snapshot);
  assert.equal(report.remotePilotAcceptance.verdict, "NO-GO");
  assert.equal(report.units[0].controlPaths["comet-hid"].status, "confirmed");
  assert.equal(report.units[0].controlPaths["comet-atx"].status, "unavailable");
  assert.equal(report.units[0].controlPaths["wifi-adb"].status, "unavailable");
});

test("evaluateRemotePilotVerdict returns GO only when adbKeyTrusted and control path confirmed", () => {
  const noGo = evaluateRemotePilotVerdict("7735hs-609cbf", [{
    deviceId: "7735hs-609cbf", wiredMac: "0c:47:a9:60:9c:bf", pxeEntry: null, ips: [WIFI_IP],
    reachableIps: [WIFI_IP], leases: [], mdnsConnectEndpoints: [`${WIFI_IP}:37000`], mdnsPairingEndpoints: [],
    recordedWifiAdbEndpoint: `${WIFI_IP}:36835`, tcpOpenEndpoints: [`${WIFI_IP}:37000`],
    controlPaths: {
      "wifi-adb": { status: "unavailable", detail: "unauthorized" },
      "wired-adb": { status: "unavailable", detail: "closed" },
      "comet-hid": { status: "unavailable", detail: "off" },
      "comet-atx": { status: "unavailable", detail: "off" },
      "pxe": { status: "unknown", detail: "off" },
    },
    adbKeyTrusted: false,
    adbProbe: { endpoint: `${WIFI_IP}:37000`, tunnelOpened: true, adbState: "unauthorized", trusted: false, detail: "unauthorized" },
  }]);
  assert.equal(noGo.verdict, "NO-GO");

  const go = evaluateRemotePilotVerdict("7735hs-609cbf", [{
    deviceId: "7735hs-609cbf", wiredMac: "0c:47:a9:60:9c:bf", pxeEntry: null, ips: [WIFI_IP],
    reachableIps: [WIFI_IP], leases: [], mdnsConnectEndpoints: [`${WIFI_IP}:37000`], mdnsPairingEndpoints: [],
    recordedWifiAdbEndpoint: `${WIFI_IP}:36835`, tcpOpenEndpoints: [`${WIFI_IP}:37000`],
    controlPaths: {
      "wifi-adb": { status: "confirmed", detail: `${WIFI_IP}:37000` },
      "wired-adb": { status: "unavailable", detail: "closed" },
      "comet-hid": { status: "unavailable", detail: "off" },
      "comet-atx": { status: "unavailable", detail: "off" },
      "pxe": { status: "unknown", detail: "off" },
    },
    adbKeyTrusted: true,
    adbProbe: { endpoint: `${WIFI_IP}:37000`, tunnelOpened: true, adbState: "device", trusted: true, detail: "trusted" },
  }]);
  assert.equal(go.verdict, "GO");
  assert.equal(go.preferredUnit, "7735hs-609cbf");
});

test("gadMdnsProbe and probeAdbOverTunnel respect ADR-0093 and reject disallowed hosts", async () => {
  const f = makeFacts("7735hs-609cbf");
  const mdns = gadMdnsProbe(() => ({
    ok: true,
    mdns: [{
      serviceType: "_adb-tls-connect._tcp",
      endpoint: `${WIFI_IP}:39999`,
      serialSha256: SERIAL_SHA,
      matchedDeviceId: "7735hs-609cbf",
      iface: "wlp195s0",
      source: "udp-mdns",
    }],
    mdnsErrors: [],
  }), f);
  assert.equal(mdns.seen, true);
  assert.equal(mdns.endpoint, `${WIFI_IP}:39999`);
  assert.equal(JSON.stringify(mdns).includes("TESTSERIAL01"), false);

  const refused = await probeAdbOverTunnel(`${DISALLOWED_IP}:5555`, makePort(false));
  assert.equal(refused.tunnelOpened, false);
  assert.equal(refused.detail, "endpoint-disallowed");

  await assert.rejects(() => gadReachabilityProbe({
    runner: () => ({ ok: true }),
    port: makePort(false),
    deviceId: "7735hs-609cbf",
    factsByDevice: new Map(),
    jumpHost: "attacker.example",
  }), /jump host not allowed/);
});

test("device-ops CLI parses standalone --via-gad on adb-mdns without eating the next flag", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "awai-jump-cli-"));
  try {
    const journal = new Journal(dir);
    const writer = { journal, mirror: async () => "local:test" };
    await act(writer, "register-device", {
      deviceId: "7735hs-609cbf", unitId: "7735hs-609cbf", model: "7735HS", serialSha256: SERIAL_SHA,
      abi: "x86_64", build: "1796450147", buildType: "user", slot: "b", wiredMac: "0c:47:a9:60:9c:bf",
      updateEngineStatus: "UPDATE_STATUS_IDLE", otaWindow: JSON.stringify({ open: true }),
      verifiedBootState: "green", userState: "RUNNING_UNLOCKED", readbackAt: "2026-12-29T00:00:00Z",
    });
    const out = await cli(["function", "adb-mdns", "--via-gad", "--device", "7735hs-609cbf"], {
      writer,
      port: makePort(false),
      runner: () => ({ ok: true, mdns: [], mdnsErrors: [] }),
    }) as { seen: boolean };
    assert.equal(out.seen, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
