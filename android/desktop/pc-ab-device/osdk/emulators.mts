// Test environments for Awai OS (AWAI-4413): which emulator to use for which job, and how far it is from the PC.
//
//   node emulators.mts check                                   # the data is complete
//   node emulators.mts rank --role ui|pc-image                 # the order, with the reasons
//   node emulators.mts use --role ui                           # the environment decided for the job
//   node emulators.mts fidelity --test SERIAL --target SERIAL  # reads both over adb; changes nothing
//   node emulators.mts runs                                    # what was measured on gad
//   node emulators.mts objects                                 # OSDK rows (emulator-ontology.mts)
//
// rank: an environment with "no" on a hard criterion is out. Of the rest, fewer open hard criteria (unknown or
// partial) come first, then more soft criteria met, then fewer setup hours. Unknown is never counted as yes.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Value = "yes" | "no" | "partial" | "unknown";
export type Environment = { envId: string; name: string; hostId: string; setupHours: number; values: Record<string, Value>; basis: string; next: string; sources: string[] };
export type Run = { runId: string; envId: string; vmm: string; gpuMode: string; at: string; ok: boolean; note: string; launchSeconds?: number; frameMs50?: number; frameMs95?: number; jankyPercent?: number; frames?: number; settingsStartMs?: number; homeStartMs?: number; android?: string; webview?: string; abi?: string };
export type Policy = { policyId: string; role: string; environmentId: string; decidedBy: string; decidedAt: string; scope: string; exceptions: string };
export type Doc = { policies: Policy[]; runs: Run[]; schema: string; issueKey: string; recordedAt: string; roles: Record<string, { purpose: string; hard: string[]; soft: string[] }>; criteria: Record<string, string>; environments: Environment[] };
export type Rank = { envId: string; out: boolean; failed: string[]; open: string[]; soft: number; setupHours: number };
export type Facts = { android: string; webview: string; abi: string; size: string; density: string };

export const VALUES: Value[] = ["yes", "no", "partial", "unknown"];

export function check(d: Doc): string[] {
  const e: string[] = [], ids = new Set<string>(), names = Object.keys(d.criteria);
  for (const [r, x] of Object.entries(d.roles)) for (const c of [...x.hard, ...x.soft]) if (!names.includes(c)) e.push(`role ${r}: unknown criterion ${c}`);
  for (const x of d.environments) {
    if (ids.has(x.envId)) e.push(`${x.envId}: listed twice`);
    ids.add(x.envId);
    for (const c of names) if (!VALUES.includes(x.values[c])) e.push(`${x.envId}: no value for ${c}`);
    for (const c of Object.keys(x.values)) if (!names.includes(c)) e.push(`${x.envId}: unknown criterion ${c}`);
    if (!x.basis || !x.next || !x.sources.length) e.push(`${x.envId}: needs a basis, a next step and a source`);
    if (!Number.isFinite(x.setupHours)) e.push(`${x.envId}: setupHours is not a number`);
  }
  for (const p of d.policies) {
    if (!d.roles[p.role]) { e.push(`policy ${p.policyId}: unknown role ${p.role}`); continue; }
    if (d.policies.filter((x) => x.role === p.role).length > 1) e.push(`policy ${p.policyId}: ${p.role} has more than one environment`);
    const r = rank(d, p.role).find((x) => x.envId === p.environmentId);
    if (!r) e.push(`policy ${p.policyId}: unknown environment ${p.environmentId}`);
    else if (r.out) e.push(`policy ${p.policyId}: ${p.environmentId} fails ${r.failed.join(", ")}`);
  }
  const seen = new Set<string>();
  for (const r of d.runs) {
    if (seen.has(r.runId)) e.push(`run ${r.runId}: listed twice`);
    seen.add(r.runId);
    if (!ids.has(r.envId)) e.push(`run ${r.runId}: unknown environment ${r.envId}`);
    if (!r.ok && !r.note) e.push(`run ${r.runId}: failed without a reason`);
    if (r.ok) for (const k of ["launchSeconds", "frameMs50", "frameMs95", "jankyPercent", "frames"] as const) if (!Number.isFinite(r[k])) e.push(`run ${r.runId}: no ${k}`);
  }
  return e;
}

/** The environment decided for a job. An undecided job is an error, never a silent fallback. */
export function use(d: Doc, role: string): Policy {
  const p = d.policies.find((x) => x.role === role);
  if (!p) throw new Error(`no environment is decided for ${role}`);
  return p;
}

/** The runs that started, smoothest first: fewer janky frames, then the shorter 95th percentile frame. */
export const byRun = (d: Doc) => d.runs.filter((r) => r.ok).sort((a, b) => a.jankyPercent! - b.jankyPercent! || a.frameMs95! - b.frameMs95!);

export function rank(d: Doc, role: string): Rank[] {
  const r = d.roles[role];
  if (!r) throw new Error(`unknown role ${role}`);
  return d.environments.map((x) => ({
    envId: x.envId, failed: r.hard.filter((c) => x.values[c] === "no"), out: r.hard.some((c) => x.values[c] === "no"),
    open: r.hard.filter((c) => x.values[c] === "unknown" || x.values[c] === "partial"),
    soft: r.soft.filter((c) => x.values[c] === "yes").length, setupHours: x.setupHours,
  })).sort((a, b) => Number(a.out) - Number(b.out) || a.open.length - b.open.length || b.soft - a.soft || a.setupHours - b.setupHours);
}

/** What the test environment and the PC differ in. A fact that could not be read is an error, not a match. */
export function differences(test: Facts, target: Facts): string[] {
  for (const f of [test, target]) for (const [k, v] of Object.entries(f)) if (!v) throw new Error(`${k} could not be read`);
  return (Object.keys(target) as (keyof Facts)[]).filter((k) => test[k] !== target[k]);
}

export function facts(sh: (cmd: string) => string): Facts {
  const of = (cmd: string, re: RegExp) => sh(cmd).match(re)?.[1] ?? "";
  return {
    android: of("getprop ro.build.version.release", /^(\d+)/),
    webview: of("dumpsys webviewupdate", /Current WebView package[^\n]*, (\d+)\./),
    abi: of("getprop ro.product.cpu.abi", /^(\S+)/),
    size: of("wm size", /Physical size: (\S+)/),
    density: of("wm density", /Physical density: (\d+)/),
  };
}

export const objects = (d: Doc) => [...d.policies.map((p) => ({ action: "record-test-policy", params: { ...p, issueKey: d.issueKey } as Record<string, unknown> })), ...d.runs.map((r) => ({ action: "record-vm-run", params: { ...r, issueKey: d.issueKey } as Record<string, unknown> })), ...d.environments.map((x) => ({
  action: "record-test-environment",
  params: {
    environmentId: x.envId, name: x.name, hostId: x.hostId, issueKey: d.issueKey,
    uiPlace: place(d, "ui", x.envId), pcImagePlace: place(d, "pc-image", x.envId),
    basis: x.basis, nextStep: x.next, recordedAt: d.recordedAt,
  } as Record<string, unknown>,
}))];
/** "1", "2", ... or "out" with the criteria it fails. */
export function place(d: Doc, role: string, envId: string): string {
  const all = rank(d, role), i = all.findIndex((x) => x.envId === envId);
  return all[i].out ? `out: ${all[i].failed.join(", ")}` : String(i + 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const d = JSON.parse(readFileSync(new URL("./emulators.json", import.meta.url), "utf8")) as Doc;
  const [cmd, ...rest] = process.argv.slice(2), arg = (k: string) => { const i = rest.indexOf(`--${k}`); return i < 0 ? undefined : rest[i + 1]; };
  if (cmd === "check") { const e = check(d); console.log(e.length ? e.join("\n") : "ok"); process.exitCode = e.length ? 1 : 0; }
  else if (cmd === "rank") for (const [i, r] of rank(d, arg("role") ?? "ui").entries()) console.log(r.out ? `out  ${r.envId}: ${r.failed.join(", ")}` : `${i + 1}    ${r.envId}${r.open.length ? ` (to check: ${r.open.join(", ")})` : ""}`);
  else if (cmd === "use") { const p = use(d, arg("role") ?? "ui"); console.log(`${p.environmentId} (${p.decidedBy}, ${p.decidedAt})\n${p.scope}\nExceptions: ${p.exceptions}`); }
  else if (cmd === "runs") { for (const r of byRun(d)) console.log(`${r.runId}: launch ${r.launchSeconds} s, frame ${r.frameMs50}/${r.frameMs95} ms (50/95%), janky ${r.jankyPercent}%, WebView ${r.webview}`); for (const r of d.runs.filter((x) => !x.ok)) console.log(`${r.runId}: ${r.note}`); }
  else if (cmd === "fidelity") {
    const read = (serial?: string) => { if (!serial) throw new Error("--test and --target need an adb serial"); return facts((c) => execFileSync("adb", ["-s", serial, "shell", c], { encoding: "utf8", timeout: 20_000 })); };
    const test = read(arg("test")), target = read(arg("target")), diff = differences(test, target);
    console.log(JSON.stringify({ measured: diff.length, of: Object.keys(target).length, differ: diff, test, target }));
  } else if (cmd === "objects") console.log(JSON.stringify(objects(d), null, 1));
  else { console.error("check | rank --role ROLE | use --role ROLE | fidelity --test SERIAL --target SERIAL | runs | objects"); process.exitCode = 2; }
}
