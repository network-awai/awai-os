// Awai OS maturity loader (AWAI-4356). See maturity-ontology.mts.
//
//   node maturity.mts probe-unit --unit 609cbf --serial 10.10.10.98:5555 [--ssh gad] [--receipt SHA256SUMS] [--launch] --out FILE
//   node maturity.mts osdk-coverage [--root DIR] [--items] [--objects] [--check BASELINE | --write-baseline BASELINE]
//   node maturity.mts objects [--unit-probe F] [--apps-probe F] [--bot-ledger F] [--gateway URL] [--blockers F] [--route F]... [--at ISO]
//
// probe-unit reads a unit over adb (read-only, except --launch, which opens each standard app and returns Home).
// objects turns the measured sources into OSDK objects keyed by type. A source that is not given or cannot be read
// yields no objects of its kind and an assessment with score "unknown"; nothing is filled with 0.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { plan, type Route } from "./route.mts";
import { baselineOf, checkCoverage, coverageObjects, fsTree, osdkCoverage, REPO_ROOT, type CoverageBaseline } from "./osdk-coverage.mts";

export type Tri = "true" | "false" | "unknown";
const tri = (v: boolean | undefined | null): Tri => (v === undefined || v === null ? "unknown" : v ? "true" : "false");

// ---------- unit probe ----------
export const STANDARD_APPS: Record<string, string> = {
  "network.awai.murakumo": "AwaiStandardMurakumo.apk",
  "network.itonami.app": "AwaiStandardItonami.apk",
  "network.awai.gaka": "AwaiStandardGaka.apk",
  "network.itonami.dougaka": "AwaiStandardDougaka.apk",
  // codex:awai-app-android-pkg-wamei: Hozon ships as network.awai.hozon; network.awai.drive stays only as the
  // final handover build while an updated image still has data under the retired ID.
  "network.awai.hozon": "AwaiStandardHozon.apk",
  "network.awai.drive": "AwaiStandardDrive.apk",
  "network.awai.store": "AwaiStandardItonamiStore.apk",
};
export const ROLE: Record<string, string> = {
  "network.awai.home": "home",
  "org.lineageos.setupwizard": "setup-wizard",
  "com.android.launcher3": "launcher",
  "network.awai.agentaccess": "agent-access",
  ...Object.fromEntries(Object.keys(STANDARD_APPS).map(p => [p, "standard-app"])),
};

export interface PackageProbe { packageName: string; versionCode?: string; codePath?: string; sha256?: string; launchOk?: boolean }
export interface UnitProbe {
  schema: "awai.unit-probe.v1"; unitId: string; serial: string; adbChannel: string; measuredAt: string;
  props: Record<string, string>; homeActivity?: string; setupComplete?: string; deviceProvisioned?: string;
  packages: PackageProbe[]; receipt?: Record<string, string>;
}
export type Shell = (cmd: string) => string;

/** Parses `sha256sum` output into file name -> digest. */
export function parseSums(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/);
    if (m) out[m[2].split("/").pop()!] = m[1];
  }
  return out;
}

export function probeUnit(sh: Shell, o: { unitId: string; serial: string; adbChannel: string; launch: boolean; at: string; receipt?: Record<string, string> }): UnitProbe {
  const keys = ["ro.build.version.incremental", "ro.build.id", "ro.product.name", "ro.build.type", "ro.boot.verifiedbootstate", "ro.boot.vbmeta.device_state", "ro.boot.slot_suffix"];
  const props: Record<string, string> = {};
  for (const k of keys) props[k] = sh(`getprop ${k}`).trim();
  const home = sh("cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME").trim().split("\n").pop()?.trim();
  const sums = parseSums(sh("sha256sum /system/product/app/AwaiStandard*/*.apk 2>/dev/null"));
  const packages: PackageProbe[] = [];
  for (const p of Object.keys(ROLE)) {
    const path = sh(`pm path ${p}`).trim().split("\n")[0]?.replace(/^package:/, "");
    if (!path) { packages.push({ packageName: p }); continue; }
    const vc = sh(`dumpsys package ${p}`).match(/versionCode=(\d+)/)?.[1];
    const file = path.split("/").pop()!;
    const pk: PackageProbe = { packageName: p, versionCode: vc, codePath: path, sha256: sums[file] };
    if (o.launch && ROLE[p] === "standard-app") {
      sh("logcat -c");
      sh(`monkey -p ${p} -c android.intent.category.LAUNCHER 1`);
      sh("sleep 6");
      const top = sh("dumpsys activity activities").match(/(?:topResumedActivity|mResumedActivity)[^\n]*?([a-z][\w.]*)\//)?.[1];
      const pid = sh(`pidof ${p}`).trim();
      const crash = sh("logcat -d -b crash").includes(p);
      const anr = sh("logcat -d").includes(`ANR in ${p}`);
      pk.launchOk = top === p && pid !== "" && !crash && !anr;
      sh("input keyevent KEYCODE_HOME");
    }
    packages.push(pk);
  }
  return {
    schema: "awai.unit-probe.v1", unitId: o.unitId, serial: o.serial, adbChannel: o.adbChannel, measuredAt: o.at, props,
    homeActivity: home || undefined,
    setupComplete: sh("settings get secure user_setup_complete").trim() || undefined,
    deviceProvisioned: sh("settings get global device_provisioned").trim() || undefined,
    packages, receipt: o.receipt,
  };
}

// ---------- objects ----------
export interface Objects { [type: string]: Record<string, unknown>[] }

export function unitObjects(u: UnitProbe): Objects {
  const p = u.props, rel = p["ro.build.version.incremental"] || "unknown";
  const comps = u.packages.map(pk => {
    const file = STANDARD_APPS[pk.packageName];
    const want = file && u.receipt ? u.receipt[file] : undefined;
    return {
      componentId: `${u.unitId}:${pk.packageName}`, unitId: u.unitId, packageName: pk.packageName, role: ROLE[pk.packageName] ?? "other",
      versionCode: pk.versionCode ?? (pk.codePath ? "unknown" : "absent"), codePath: pk.codePath ?? "absent", sha256: pk.sha256 ?? "unknown",
      digestMatchesReceipt: want && pk.sha256 ? tri(want === pk.sha256) : "unknown",
      launchOk: tri(pk.launchOk), measuredAt: u.measuredAt,
    };
  });
  return {
    OsRelease: [{ releaseId: rel, buildId: p["ro.build.id"] || "unknown", product: p["ro.product.name"] || "unknown", buildType: p["ro.build.type"] || "unknown", firstSeenAt: u.measuredAt }],
    Unit: [{
      unitId: u.unitId, serial: u.serial, releaseId: rel, avbState: p["ro.boot.verifiedbootstate"] || "unknown",
      deviceState: p["ro.boot.vbmeta.device_state"] || "unknown", slot: p["ro.boot.slot_suffix"] || "unknown",
      homeActivity: u.homeActivity ?? "unknown", setupComplete: u.setupComplete ?? "unknown", deviceProvisioned: u.deviceProvisioned ?? "unknown",
      adbChannel: u.adbChannel, measuredAt: u.measuredAt, source: `adb ${u.serial}`,
    }],
    OsComponent: comps,
  };
}

const APP_SIGNALS = ["hasMakerOntology", "hasGeneratedSdk", "hasClientAdapter", "hasSemanticProjection", "hasDryRunApprovalAudit", "hasRuntimeUiTests"];
/** M4: all 6 signals; M3: 5; M2: 3-4; M1: 0-2. */
export function appLevel(n: number): string { return n >= 6 ? "M4" : n === 5 ? "M3" : n >= 3 ? "M2" : "M1"; }

export function appObjects(probe: { probedAt: string; tracks: { trackId: string; probedRepo?: string; commit?: string; signals: Record<string, { value: boolean }> }[] }): Objects {
  return {
    App: probe.tracks.map(t => {
      const missing = APP_SIGNALS.filter(s => t.signals[s]?.value !== true);
      const n = APP_SIGNALS.length - missing.length;
      return { appId: t.trackId, repo: t.probedRepo ?? "unknown", commit: t.commit ?? "unknown", signalsTrue: n, signalsTotal: APP_SIGNALS.length, level: appLevel(n), missing: JSON.stringify(missing), probedAt: probe.probedAt };
    }),
  };
}

export interface LedgerLine {
  cycleId: string; observedAt: string;
  inference?: { poolHealthy?: boolean; closedRouterReadyNodes?: string[]; expectedQwen4Nodes?: string[]; queueDepth?: number; retries503?: number; publicReadyStatus?: number; gatewayVersion?: string; tunnelUp?: boolean };
  bots?: { botName: string; tier: string; inProgress: number; waiting: number; needsYou: number; planned: number; totalActive: number; probeOk?: boolean }[];
}

export function ledgerObjects(l: LedgerLine): Objects {
  const inf = l.inference;
  const nodes = inf?.expectedQwen4Nodes ?? [];
  const ready = new Set(inf?.closedRouterReadyNodes ?? []);
  const metric = (name: string, v: unknown) => ({ metricId: `${l.cycleId}:${name}`, pool: "qwen4", name, value: v === undefined ? "unknown" : String(v), observedAt: l.observedAt, cycleId: l.cycleId });
  return {
    Bot: (l.bots ?? []).map(b => ({ botId: b.botName, tier: b.tier, inProgress: b.inProgress, waiting: b.waiting, needsYou: b.needsYou, planned: b.planned, totalActive: b.totalActive, probeOk: tri(b.probeOk), cycleId: l.cycleId, observedAt: l.observedAt })),
    InferenceNode: nodes.map(n => ({ nodeId: n, pool: "qwen4", ready: inf?.closedRouterReadyNodes ? tri(ready.has(n)) : "unknown", observedAt: l.observedAt, cycleId: l.cycleId })),
    InferenceMetric: inf ? [
      metric("poolHealthy", inf.poolHealthy), metric("queueDepth", inf.queueDepth), metric("retries503", inf.retries503),
      metric("publicReadyStatus", inf.publicReadyStatus), metric("gatewayVersion", inf.gatewayVersion), metric("tunnelUp", inf.tunnelUp),
    ] : [],
  };
}

export interface GatewayHealth {
  ok?: boolean; version?: string; model?: string; tunnel?: { up?: boolean; reconnects?: number };
  pool?: { in_flight?: number; queued?: number; max_concurrent?: number };
  last_hour?: { ok?: number; failed?: number; client_aborted?: number; success_rate?: number | null };
  metrics?: { requests_total?: number; completed_ok?: number; failed?: number; retries_503?: number; avg_latency_ms?: number; last_node?: string; last_error?: string | null };
}

/** The local Murakumo gateway's /health, read directly (loopback, GET only), so inference is measured even when the bot ledger is stale. */
export function gatewayObjects(h: GatewayHealth | undefined, at: string, url: string): Objects {
  const id = `gateway:${at}`;
  const m = (name: string, v: unknown) => ({ metricId: `${id}:${name}`, pool: "qwen4", name, value: v === undefined || v === null ? "unknown" : String(v), observedAt: at, cycleId: `gateway ${url}` });
  if (!h) return { InferenceMetric: [m("gatewayReachable", false)] };
  const x = h.metrics ?? {};
  return {
    InferenceMetric: [
      m("gatewayReachable", true), m("gatewayOk", h.ok), m("gatewayVersion", h.version), m("model", h.model), m("tunnelUp", h.tunnel?.up),
      m("inFlight", h.pool?.in_flight), m("queued", h.pool?.queued), m("requestsTotal", x.requests_total), m("completedOk", x.completed_ok),
      m("failed", x.failed), m("retries503", x.retries_503), m("avgLatencyMs", x.avg_latency_ms), m("lastNode", x.last_node),
      m("lastHourOk", h.last_hour?.ok), m("lastHourFailed", h.last_hour?.failed),
    ],
  };
}

export function cleared(measured: unknown, comparator: string, threshold: number): Tri {
  if (typeof measured !== "number") return "unknown";
  switch (comparator) {
    case ">=": return tri(measured >= threshold);
    case "<=": return tri(measured <= threshold);
    case "==": return tri(measured === threshold);
    case ">": return tri(measured > threshold);
    case "<": return tri(measured < threshold);
    default: return "unknown";
  }
}

export function blockerObjects(b: { blockers: { blockerId: string; issueKey?: string; metric: string; comparator: string; threshold: number; measured?: unknown; measuredAt?: string }[] }): Objects {
  return {
    Blocker: b.blockers.map(x => ({
      blockerId: x.blockerId, issueKey: x.issueKey ?? "unknown", metric: x.metric, comparator: x.comparator, threshold: x.threshold,
      measured: x.measured === undefined ? "unknown" : String(x.measured), cleared: cleared(x.measured, x.comparator, x.threshold), measuredAt: x.measuredAt ?? "unknown",
    })),
  };
}

export function routeObjects(r: Route): Objects {
  let onPlan = new Set<string>();
  try { onPlan = new Set(plan(r).path.map(e => e.actionId)); } catch { /* invalid route: onPlan stays unknown below */ }
  return {
    RouteEdge: r.edges.map(e => ({
      edgeId: `${r.routeId}:${e.actionId}`, routeId: r.routeId, fromState: e.from, toState: e.to, label: e.label,
      costHours: e.costHours, needsOwner: e.needsOwner, state: e.state, onPlan: e.state === "done" ? "false" : tri(onPlan.has(e.actionId)),
    })),
  };
}

/** A ledger older than two hourly cycles no longer describes now: its scores become "unknown". */
export const STALE_AFTER_MIN = 120;

const ratio = (n: number, d: number) => (d === 0 ? "unknown" : (Math.round((n / d) * 1000) / 1000).toString());

/** Rolled-up scores. Each subject's score is "unknown" when its source was not given. */
export function assess(o: Objects, at: string, sources: { unit: boolean; apps: boolean; ledger: boolean; gateway?: boolean }): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const comps = (o.OsComponent ?? []).filter(c => c.role === "standard-app");
  const unitRow = (o.Unit ?? [])[0];
  if (sources.unit && unitRow) {
    const checks = [unitRow.avbState === "green", unitRow.deviceState === "locked", ...comps.map(c => c.digestMatchesReceipt === "true"), ...comps.map(c => c.launchOk === "true")];
    const known = [unitRow.avbState !== "unknown", unitRow.deviceState !== "unknown", ...comps.map(c => c.digestMatchesReceipt !== "unknown"), ...comps.map(c => c.launchOk !== "unknown")];
    out.push({ assessmentId: `os:${unitRow.unitId}:${at}`, subject: "os", score: known.every(Boolean) ? ratio(checks.filter(Boolean).length, checks.length) : "unknown",
      summary: `${unitRow.unitId} on ${unitRow.releaseId}: AVB ${unitRow.avbState}/${unitRow.deviceState}; apps digest ${comps.filter(c => c.digestMatchesReceipt === "true").length}/${comps.length}, launch ${comps.filter(c => c.launchOk === "true").length}/${comps.length}; home ${unitRow.homeActivity}`,
      basis: "share of passed checks: AVB green, locked, each standard app's digest equals the receipt and it launches; unknown if any check was not measured", measuredAt: at });
  } else out.push({ assessmentId: `os:${at}`, subject: "os", score: "unknown", summary: "no unit probe", basis: "source missing", measuredAt: at });
  const apps = o.App ?? [];
  if (sources.apps && apps.length) {
    const lv = (l: string) => apps.filter(a => a.level === l).length;
    out.push({ assessmentId: `apps:${at}`, subject: "apps", score: ratio(apps.reduce((t, a) => t + (a.signalsTrue as number), 0), apps.length * APP_SIGNALS.length),
      summary: `M1=${lv("M1")} M2=${lv("M2")} M3=${lv("M3")} M4=${lv("M4")} of ${apps.length}`, basis: "mean share of the 6 OSDK signals per app", measuredAt: at });
  } else out.push({ assessmentId: `apps:${at}`, subject: "apps", score: "unknown", summary: "no apps probe", basis: "source missing", measuredAt: at });
  const bots = o.Bot ?? [], all = o.InferenceMetric ?? [], nodes = o.InferenceNode ?? [];
  const gw = all.filter(x => String(x.metricId).startsWith("gateway:")), m = all.filter(x => !String(x.metricId).startsWith("gateway:"));
  if (sources.ledger && (bots.length || m.length)) {
    const obs = String((bots[0] ?? m[0]).observedAt), staleMin = Math.round((Date.parse(at) - Date.parse(obs)) / 60000);
    const totals = bots.reduce((t, b) => ({ ip: t.ip + (b.inProgress as number), w: t.w + (b.waiting as number), n: t.n + (b.needsYou as number) }), { ip: 0, w: 0, n: 0 });
    const fresh = staleMin <= STALE_AFTER_MIN;
    out.push({ assessmentId: `bots:${at}`, subject: "bots", score: fresh ? ratio(bots.filter(b => b.probeOk === "true").length, bots.length) : "unknown",
      summary: `${bots.length} bots; inProgress ${totals.ip}, waiting ${totals.w}, needsYou ${totals.n}; cycle ${obs}, ${staleMin} min stale`, basis: `share of bots whose probe answered in the latest cycle; unknown when the cycle is over ${STALE_AFTER_MIN} min old`, measuredAt: at });
    const ready = nodes.filter(n => n.ready === "true").length;
    out.push({ assessmentId: `inference:${at}`, subject: "inference", score: !fresh || nodes.some(n => n.ready === "unknown") || !nodes.length ? "unknown" : ratio(ready, nodes.length),
      summary: `qwen4 pool ${ready}/${nodes.length} ready; ${m.map(x => `${x.name}=${x.value}`).join(", ")}; ${staleMin} min stale`, basis: `share of expected nodes the closed router saw ready in the latest cycle; unknown when the cycle is over ${STALE_AFTER_MIN} min old`, measuredAt: at });
  } else {
    out.push({ assessmentId: `bots:${at}`, subject: "bots", score: "unknown", summary: "no bot ledger", basis: "source missing", measuredAt: at });
    out.push({ assessmentId: `inference:${at}`, subject: "inference", score: "unknown", summary: "no bot ledger", basis: "source missing", measuredAt: at });
  }
  if (sources.gateway) {
    const v = (n: string) => gw.find(x => x.name === n)?.value;
    const total = Number(v("requestsTotal")), ok = Number(v("completedOk"));
    // The last hour describes now; the totals since start keep counting an outage that is over (gateway 2.1.0, AWAI-4366).
    const hOk = Number(v("lastHourOk")), hFailed = Number(v("lastHourFailed"));
    const windowed = Number.isFinite(hOk) && Number.isFinite(hFailed);
    const done = windowed ? hOk : ok, of = windowed ? hOk + hFailed : total;
    const usable = v("gatewayReachable") === "true" && v("gatewayOk") === "true" && v("tunnelUp") === "true";
    const i = out.findIndex(x => x.subject === "inference");
    const row = { assessmentId: `inference:${at}`, subject: "inference",
      score: v("gatewayReachable") !== "true" ? "0" : !usable ? "0" : Number.isFinite(of) && of > 0 && Number.isFinite(done) ? ratio(done, of) : "unknown",
      summary: `gateway ${v("gatewayReachable") === "true" ? `ok=${v("gatewayOk")} tunnel=${v("tunnelUp")} ${v("model")} ${v("gatewayVersion")}; ${windowed ? `last hour ${hOk} ok, ${hFailed} failed; ` : ""}${ok}/${total} completed since start, failed ${v("failed")}, 503 retries ${v("retries503")}, avg ${v("avgLatencyMs")} ms, in flight ${v("inFlight")}, queued ${v("queued")}, last node ${v("lastNode")}` : "unreachable"}`,
      basis: "local Murakumo gateway /health read directly: 0 if unreachable, not ok or tunnel down; else ok / (ok + failed) over the last hour when the gateway reports it, or completed_ok / requests_total since start (unknown with no requests). Requests the client dropped are not failures. Per-node readiness still comes from the bot ledger", measuredAt: at };
    if (i >= 0) out[i] = row; else out.push(row);
  }
  return out;
}

export function merge(...xs: Objects[]): Objects {
  const out: Objects = {};
  for (const x of xs) for (const [k, v] of Object.entries(x)) (out[k] ??= []).push(...v);
  return out;
}

const lastJsonLine = (path: string) => JSON.parse(readFileSync(path, "utf8").trim().split("\n").pop()!);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  const one = (k: string) => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1]; };
  const all = (k: string) => argv.flatMap((a, i) => (a === k ? [argv[i + 1]] : []));
  const at = one("--at") ?? new Date().toISOString();
  if (cmd === "probe-unit") {
    const serial = one("--serial")!, ssh = one("--ssh");
    const sh: Shell = c => {
      const args = ["-s", serial, "shell", c];
      try { return ssh ? execFileSync("ssh", ["-o", "ConnectTimeout=8", ssh, ["adb", ...args.slice(0, 3), JSON.stringify(c)].join(" ")], { encoding: "utf8" }) : execFileSync("adb", args, { encoding: "utf8" }); }
      catch (e) { return String((e as { stdout?: string }).stdout ?? ""); }
    };
    const receipt = one("--receipt") ? parseSums(readFileSync(one("--receipt")!, "utf8")) : undefined;
    const u = probeUnit(sh, { unitId: one("--unit")!, serial, adbChannel: `adb ${serial}${ssh ? ` via ${ssh}` : ""}`, launch: argv.includes("--launch"), at, receipt });
    const text = JSON.stringify(u, null, 2) + "\n";
    if (one("--out")) writeFileSync(one("--out")!, text); else process.stdout.write(text);
  } else if (cmd === "objects") {
    const gwUrl = one("--gateway");
    let gwHealth: GatewayHealth | undefined;
    if (gwUrl) {
      if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(gwUrl)) { console.error("--gateway must be a loopback http origin"); process.exit(2); }
      try { const r = await fetch(`${gwUrl}/health`, { signal: AbortSignal.timeout(5000) }); gwHealth = r.ok ? await r.json() as GatewayHealth : undefined; } catch { gwHealth = undefined; }
    }
    const up = one("--unit-probe"), ap = one("--apps-probe"), bl = one("--bot-ledger"), bk = one("--blockers");
    const o = merge(
      up ? unitObjects(JSON.parse(readFileSync(up, "utf8"))) : {},
      ap ? appObjects(JSON.parse(readFileSync(ap, "utf8"))) : {},
      bl ? ledgerObjects(lastJsonLine(bl)) : {},
      bk ? blockerObjects(JSON.parse(readFileSync(bk, "utf8"))) : {},
      ...all("--route").map(f => routeObjects(JSON.parse(readFileSync(f, "utf8")))),
      gwUrl ? gatewayObjects(gwHealth, at, gwUrl) : {},
    );
    o.MaturityAssessment = assess(o, at, { unit: !!up, apps: !!ap, ledger: !!bl, gateway: !!gwUrl });
    process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  } else if (cmd === "osdk-coverage") {
    // Read-only Function (osdk-coverage.mts): per-area coverage and the uncovered paths.
    const r = osdkCoverage(fsTree(one("--root") ?? REPO_ROOT));
    const check = one("--check"), write = one("--write-baseline");
    if (write) {
      let enforce = false;
      try { enforce = (JSON.parse(readFileSync(write, "utf8")) as CoverageBaseline).enforceTarget === true; } catch { /* new baseline */ }
      writeFileSync(write, JSON.stringify(baselineOf(r, enforce), null, 2) + "\n");
    }
    if (argv.includes("--objects")) process.stdout.write(JSON.stringify(coverageObjects(r, at, one("--commit")), null, 2) + "\n");
    else if (argv.includes("--json")) process.stdout.write(JSON.stringify(argv.includes("--items") ? r : { ...r, items: undefined }, null, 2) + "\n");
    else {
      for (const a of r.areas) console.log(`${a.area.padEnd(16)} ${String(a.covered).padStart(4)}/${String(a.denominator).padEnd(4)} ${a.ratio}`);
      if (argv.includes("--items")) for (const i of r.items.filter(x => !x.covered)) console.log(`  [${i.area}] ${i.path}${i.line ? `:${i.line}` : ""} ${i.reason}${i.text ? ` | ${i.text}` : ""}`);
    }
    if (check) {
      const fails = checkCoverage(r, JSON.parse(readFileSync(check, "utf8")) as CoverageBaseline);
      for (const f of fails) console.error(`osdk-coverage: ${f}`);
      if (fails.length) process.exit(1);
    }
  } else {
    console.error("usage: maturity.mts probe-unit ... | objects ... | osdk-coverage ..."); process.exit(2);
  }
}
