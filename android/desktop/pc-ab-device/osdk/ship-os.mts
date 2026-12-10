// Which OS build is fit to ship (AWAI-4349).
//
// A ship profile lists criteria (what a shipping OS must satisfy, each with how it is measured) and candidate builds
// with one measurement per criterion. A measurement is pass, fail or unknown; unknown is never counted as pass.
// A candidate ships only when every required criterion is measured pass. The profile also carries platform
// constraints: facts about the units that every candidate must live with (for example the firmware boot order the
// TPM policy was sealed under).
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Value = "pass" | "fail" | "unknown";
export interface Criterion { id: string; label: string; required: boolean; probe: string; basis: string }
export interface Measurement { value: Value; at: string; source: string }
export interface Candidate { build: string; label: string; measurements: Record<string, Measurement> }
export interface Constraint { id: string; statement: string; evidence: string }
export interface ShipProfile {
  profileId: string; issueKey: string; device: string; criteria: Criterion[]; candidates: Candidate[];
  platformConstraints: Constraint[];
}
export type Verdict = "ship" | "not-ship" | "unknown";
export interface Assessment {
  build: string; verdict: Verdict; passed: number; required: number; failed: string[]; unknown: string[];
}

export function validate(p: ShipProfile): void {
  const ids = new Set<string>();
  for (const c of p.criteria) {
    if (ids.has(c.id)) throw new Error(`duplicate criterion ${c.id}`);
    ids.add(c.id);
  }
  for (const k of p.candidates) {
    for (const id of Object.keys(k.measurements)) if (!ids.has(id)) throw new Error(`${k.build}: unknown criterion ${id}`);
    for (const [id, m] of Object.entries(k.measurements)) {
      if (!["pass", "fail", "unknown"].includes(m.value)) throw new Error(`${k.build}/${id}: bad value ${m.value}`);
      if (m.value !== "unknown" && !m.source) throw new Error(`${k.build}/${id}: a measured value needs its source`);
    }
  }
}

export function assess(p: ShipProfile, k: Candidate): Assessment {
  const req = p.criteria.filter(c => c.required);
  const value = (id: string): Value => k.measurements[id]?.value ?? "unknown";
  const failed = req.filter(c => value(c.id) === "fail").map(c => c.id);
  const unknown = req.filter(c => value(c.id) === "unknown").map(c => c.id);
  const verdict: Verdict = failed.length ? "not-ship" : unknown.length ? "unknown" : "ship";
  return { build: k.build, verdict, passed: req.length - failed.length - unknown.length, required: req.length, failed, unknown };
}

// The candidate closest to shipping: fewest failed, then fewest unknown required criteria.
export function rank(p: ShipProfile): Assessment[] {
  validate(p);
  return p.candidates.map(k => assess(p, k))
    .sort((a, b) => a.failed.length - b.failed.length || a.unknown.length - b.unknown.length || b.build.localeCompare(a.build));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  const i = argv.indexOf("--in");
  if (cmd !== "assess" || i < 0) { console.error("usage: ship-os.mts assess --in PROFILE.json [--json]"); process.exit(2); }
  const p: ShipProfile = JSON.parse(readFileSync(argv[i + 1], "utf8"));
  const r = rank(p);
  if (argv.includes("--json")) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
  console.log(`${p.profileId} (${p.device}): ${r.filter(a => a.verdict === "ship").length} of ${r.length} candidates ship`);
  for (const a of r) {
    console.log(`  ${a.build} ${a.verdict}: ${a.passed}/${a.required} required pass` +
      (a.failed.length ? `; fail ${a.failed.join(", ")}` : "") + (a.unknown.length ? `; unknown ${a.unknown.join(", ")}` : ""));
  }
  for (const c of p.platformConstraints) console.log(`  constraint ${c.id}: ${c.statement}`);
}
