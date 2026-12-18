import assert from "node:assert/strict";
import { test } from "node:test";
import { gatewayObjects, appLevel, appObjects, assess, blockerObjects, cleared, ledgerObjects, merge, parseSums, probeUnit, routeObjects, unitObjects, type Shell } from "./maturity.mts";
import { readFileSync } from "node:fs";

const AT = "2026-12-08T04:45:00.000Z";
const SUM = "92203413174d7a24aed93cf6471c468936e40d7759ea58e12cff7b3c610fcd36";

// A fake unit shaped like 609cbf on RC 125 (measured 2026-12-08), answering only the commands probeUnit sends.
function fakeUnit(opts: { launch?: boolean; wrongDigest?: boolean } = {}): Shell {
  const props: Record<string, string> = {
    "ro.build.version.incremental": "1796450125", "ro.build.id": "CP2A.260605.016", "ro.product.name": "lineage_Generic_x86_64_awai_ab",
    "ro.build.type": "user", "ro.boot.verifiedbootstate": "green", "ro.boot.vbmeta.device_state": "locked", "ro.boot.slot_suffix": "_b",
  };
  let top = "";
  return c => {
    if (c.startsWith("getprop ")) return props[c.slice(8)] ?? "";
    if (c.startsWith("cmd package resolve-activity")) return "priority=0 preferredOrder=0\ncom.android.launcher3/.uioverrides.QuickstepLauncher\n";
    if (c.startsWith("sha256sum")) return `${opts.wrongDigest ? "0".repeat(64) : SUM}  /system/product/app/AwaiStandardMurakumo/AwaiStandardMurakumo.apk\n`;
    if (c === "pm path network.awai.murakumo") return "package:/system/product/app/AwaiStandardMurakumo/AwaiStandardMurakumo.apk\n";
    if (c === "pm path com.android.launcher3") return "package:/system/system_ext/priv-app/Launcher3QuickStep/Launcher3QuickStep.apk\n";
    if (c.startsWith("pm path ")) return "";
    if (c.startsWith("dumpsys package network.awai.murakumo")) return "    versionCode=1000 minSdk=33\n";
    if (c.startsWith("dumpsys package com.android.launcher3")) return "    versionCode=17\n";
    if (c.startsWith("monkey -p ")) { top = c.split(" ")[2]; return ""; }
    if (c === "dumpsys activity activities") return `  topResumedActivity=ActivityRecord{1 u0 ${top}/.MainActivity t9}\n`;
    if (c.startsWith("pidof ")) return opts.launch === false ? "" : "5158\n";
    if (c.startsWith("settings get secure user_setup_complete")) return "1\n";
    if (c.startsWith("settings get global device_provisioned")) return "1\n";
    return "";
  };
}

test("parseSums keeps the file name and the digest", () => {
  assert.deepEqual(parseSums(`${SUM}  AwaiStandardMurakumo.apk\n${SUM}  /a/b/X.apk\nnoise`), { "AwaiStandardMurakumo.apk": SUM, "X.apk": SUM });
});

test("unit probe -> Unit, OsRelease, OsComponent; absent and unmeasured stay distinct", () => {
  const u = probeUnit(fakeUnit(), { unitId: "609cbf", serial: "10.10.10.98:5555", adbChannel: "adb via gad", launch: true, at: AT, receipt: { "AwaiStandardMurakumo.apk": SUM } });
  const o = unitObjects(u);
  assert.equal(o.Unit[0].releaseId, "1796450125");
  assert.equal(o.Unit[0].avbState, "green");
  assert.equal(o.Unit[0].homeActivity, "com.android.launcher3/.uioverrides.QuickstepLauncher");
  const mk = o.OsComponent.find(c => c.packageName === "network.awai.murakumo")!;
  assert.equal(mk.digestMatchesReceipt, "true");
  assert.equal(mk.launchOk, "true");
  assert.equal(mk.versionCode, "1000");
  const home = o.OsComponent.find(c => c.packageName === "network.awai.home")!;
  assert.equal(home.codePath, "absent");
  const l3 = o.OsComponent.find(c => c.packageName === "com.android.launcher3")!;
  assert.equal(l3.launchOk, "unknown", "launch is only measured for standard apps");
  assert.equal(l3.digestMatchesReceipt, "unknown", "no receipt entry");
});

test("digest mismatch and a failed launch are false, not unknown", () => {
  const u = probeUnit(fakeUnit({ launch: false, wrongDigest: true }), { unitId: "x", serial: "s", adbChannel: "c", launch: true, at: AT, receipt: { "AwaiStandardMurakumo.apk": SUM } });
  const mk = unitObjects(u).OsComponent.find(c => c.packageName === "network.awai.murakumo")!;
  assert.equal(mk.digestMatchesReceipt, "false");
  assert.equal(mk.launchOk, "false");
});

test("app levels from the 6 OSDK signals", () => {
  assert.deepEqual([6, 5, 4, 3, 2, 0].map(appLevel), ["M4", "M3", "M2", "M2", "M1", "M1"]);
  const sig = (n: number) => Object.fromEntries(["hasMakerOntology", "hasGeneratedSdk", "hasClientAdapter", "hasSemanticProjection", "hasDryRunApprovalAudit", "hasRuntimeUiTests"].map((s, i) => [s, { value: i < n }]));
  const o = appObjects({ probedAt: AT, tracks: [{ trackId: "a", signals: sig(5) }, { trackId: "b", signals: sig(6) }] });
  assert.equal(o.App[0].level, "M3");
  assert.equal(o.App[0].missing, JSON.stringify(["hasRuntimeUiTests"]));
});

const LEDGER = {
  cycleId: "c1", observedAt: "2026-12-08T02:13:37.582Z",
  inference: { poolHealthy: true, closedRouterReadyNodes: ["benjamin", "issachar", "levi"], expectedQwen4Nodes: ["benjamin", "issachar", "levi"], queueDepth: 0, retries503: 0, publicReadyStatus: 200, gatewayVersion: "2.0.0", tunnelUp: true },
  bots: [{ botName: "Itonami", tier: "core-pipeline", inProgress: 1, waiting: 21, needsYou: 2, planned: 6, totalActive: 30, probeOk: true }],
};

test("ledger -> bots, 3/3 qwen4 nodes ready, staleness computed", () => {
  const o = merge(ledgerObjects(LEDGER));
  assert.equal(o.InferenceNode.filter(n => n.ready === "true").length, 3);
  const fresh = assess(o, "2026-12-08T03:13:37.582Z", { unit: false, apps: false, ledger: true });
  assert.equal(fresh.find(x => x.subject === "inference")!.score, "1");
  const a = assess(o, AT, { unit: false, apps: false, ledger: true });
  const inf = a.find(x => x.subject === "inference")!;
  assert.equal(inf.score, "unknown", "151 min is past two hourly cycles");
  assert.match(String(inf.summary), /151 min stale/);
  assert.equal(a.find(x => x.subject === "os")!.score, "unknown");
  assert.equal(a.find(x => x.subject === "apps")!.score, "unknown");
});

test("missing inference block gives no nodes and an unknown inference score", () => {
  const o = ledgerObjects({ cycleId: "c", observedAt: AT, bots: LEDGER.bots });
  assert.equal(assess(o, AT, { unit: false, apps: false, ledger: true }).find(x => x.subject === "bots")!.score, "1");
  assert.equal(o.InferenceNode.length, 0);
  assert.equal(assess(o, AT, { unit: false, apps: false, ledger: true }).find(x => x.subject === "inference")!.score, "unknown");
});

test("blocker cleared is tri-state", () => {
  assert.equal(cleared(1, ">=", 1), "true");
  assert.equal(cleared(10, "<=", 0), "false");
  assert.equal(cleared("1", ">=", 1), "unknown");
  const o = blockerObjects({ blockers: [{ blockerId: "b", metric: "m", comparator: ">=", threshold: 1 }] });
  assert.equal(o.Blocker[0].measured, "unknown");
  assert.equal(o.Blocker[0].cleared, "unknown");
});

test("route edges carry their Dijkstra plan membership (route-ship-1212)", () => {
  const r = JSON.parse(readFileSync(new URL("./route-ship-1212.json", import.meta.url), "utf8"));
  const o = routeObjects(r);
  const onPlan = o.RouteEdge.filter(e => e.onPlan === "true").map(e => String(e.edgeId).split(":")[1]);
  // Live data: assert the plan's shape, not which edge happens to be open today.
  assert.ok(onPlan.includes("ship"));
  assert.ok(onPlan.includes("owner-ship"));
  assert.ok(!onPlan.includes("home-tauri"));
});

test("gateway health gives a fresh inference score; unreachable is 0, not unknown", () => {
  const h = { ok: true, version: "2.0.0", model: "qwen4-35b-a3b", tunnel: { up: true }, pool: { in_flight: 0, queued: 0 }, metrics: { requests_total: 241, completed_ok: 238, failed: 0, retries_503: 0, avg_latency_ms: 7093, last_node: "issachar" } };
  const stale = merge(ledgerObjects(LEDGER), gatewayObjects(h, AT, "http://127.0.0.1:18236"));
  const inf = assess(stale, AT, { unit: false, apps: false, ledger: true, gateway: true }).find(x => x.subject === "inference")!;
  assert.equal(inf.score, "0.988");
  assert.match(String(inf.summary), /238\/241 completed/);
  assert.equal(assess(merge(gatewayObjects(undefined, AT, "u")), AT, { unit: false, apps: false, ledger: false, gateway: true }).find(x => x.subject === "inference")!.score, "0");
  const down = gatewayObjects({ ...h, tunnel: { up: false } }, AT, "u");
  assert.equal(assess(down, AT, { unit: false, apps: false, ledger: false, gateway: true }).find(x => x.subject === "inference")!.score, "0");
});

test("inference uses the last hour when the gateway reports it, and is unknown with no requests in it", () => {
  const base = { ok: true, tunnel: { up: true }, metrics: { requests_total: 2831, completed_ok: 1099, failed: 1688 } };
  const score = (last_hour: object) => assess(gatewayObjects({ ...base, last_hour }, AT, "u"), AT, { unit: false, apps: false, ledger: false, gateway: true }).find(x => x.subject === "inference")!.score;
  assert.equal(score({ ok: 72, failed: 1 }), "0.986");
  assert.equal(score({ ok: 0, failed: 0 }), "unknown");
});
