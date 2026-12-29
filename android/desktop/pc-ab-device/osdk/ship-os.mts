// Which OS build is fit to ship (AWAI-4349).
//
// A ship profile lists criteria (what a shipping OS must satisfy, each with how it is measured) and candidate builds
// with one measurement per criterion. A measurement is pass, fail or unknown; unknown is never counted as pass.
// A candidate ships only when every required criterion is measured pass. The profile also carries platform
// constraints: facts about the units that every candidate must live with (for example the firmware boot order the
// TPM policy was sealed under).
//
// The criteria come in two parts (AWAI-4808). ship-common.json holds what every Awai OS target must satisfy. A target
// profile (ship-os-<target>.json) names that file and adds only what differs: `restated` gives a common criterion the
// wording or probe of the target's hardware, `criteria` holds the target's own criteria, and one of those may carry
// `specializes` to take the place of a common criterion with a stricter one. A target cannot drop a common criterion
// or make it optional, so a new target starts with every common criterion unknown. Read a profile with
// loadShipProfile; validate refuses one that was not resolved, so its common criteria cannot be skipped by mistake.
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type Value = "pass" | "fail" | "unknown";
export interface Criterion {
  id: string; label: string; required: boolean; probe: string; basis: string;
  /** Resolved profiles only: the common criterion this one comes from; absent for a criterion of the target alone. */
  common?: string;
}
export interface Measurement { value: Value; at: string; source: string }
export interface Candidate { build: string; label: string; measurements: Record<string, Measurement> }
export interface Constraint { id: string; statement: string; evidence: string }
export interface ShipProfile {
  profileId: string; issueKey: string; device: string; criteria: Criterion[]; candidates: Candidate[];
  platformConstraints: Constraint[];
}
export interface ShipCommon { schema: "awai.ship-common.v1"; issueKey: string; note: string; criteria: Criterion[] }
/** A target profile as stored: the common criteria are named, not copied. */
export interface TargetProfile extends Omit<ShipProfile, "criteria"> {
  targetId: string; commonCriteria: string;
  restated: Record<string, Partial<Pick<Criterion, "label" | "probe" | "basis">>>;
  criteria: (Omit<Criterion, "common"> & { specializes?: string })[];
}
export type Verdict = "ship" | "not-ship" | "unknown";
export interface Assessment {
  build: string; verdict: Verdict; passed: number; required: number; failed: string[]; unknown: string[];
}

const RESTATABLE = ["label", "probe", "basis"];

/** The full criteria of a target: every common criterion (restated or specialized), then the target's own. */
export function resolveProfile(t: TargetProfile, common: ShipCommon): ShipProfile & { targetId: string } {
  if (common.schema !== "awai.ship-common.v1" || !common.criteria?.length) throw new Error("not a common criteria file");
  const ids = new Set(common.criteria.map(c => c.id));
  for (const c of common.criteria) if (c.required !== true) throw new Error(`common criterion ${c.id} must be required`);
  for (const [id, r] of Object.entries(t.restated)) {
    if (!ids.has(id)) throw new Error(`${t.targetId}: restates unknown common criterion ${id}`);
    for (const k of Object.keys(r)) if (!RESTATABLE.includes(k)) throw new Error(`${t.targetId}/${id}: a target cannot restate ${k}`);
  }
  const special = new Map<string, TargetProfile["criteria"][number]>();
  for (const c of t.criteria) {
    if (ids.has(c.id)) throw new Error(`${t.targetId}: ${c.id} is a common criterion; restate it instead`);
    if (c.specializes === undefined) continue;
    if (!ids.has(c.specializes)) throw new Error(`${t.targetId}/${c.id}: specializes unknown common criterion ${c.specializes}`);
    if (special.has(c.specializes) || t.restated[c.specializes]) throw new Error(`${t.targetId}: ${c.specializes} is replaced twice`);
    if (c.required !== true) throw new Error(`${t.targetId}/${c.id}: a specialized common criterion must stay required`);
    special.set(c.specializes, c);
  }
  const { commonCriteria: _file, restated, criteria, ...rest } = t;
  const plain = ({ specializes: _s, ...c }: TargetProfile["criteria"][number]): Criterion => c;
  return {
    ...rest,
    criteria: [
      ...common.criteria.map(c => {
        const s = special.get(c.id);
        return s ? { ...plain(s), common: c.id } : { ...c, ...restated[c.id], common: c.id };
      }),
      ...criteria.filter(c => c.specializes === undefined).map(plain),
    ],
  };
}

/** Read a target profile and the common criteria file it names, which lies next to it. */
export function loadShipProfile(path: string | URL, read = (f: string) => readFileSync(f, "utf8")): ShipProfile & { targetId: string } {
  const file = path instanceof URL ? fileURLToPath(path) : path;
  const t: TargetProfile = JSON.parse(read(file));
  if (typeof t.commonCriteria !== "string" || basename(t.commonCriteria) !== t.commonCriteria) {
    throw new Error(`${file}: commonCriteria must name a file next to the profile`);
  }
  const p = resolveProfile(t, JSON.parse(read(join(dirname(file), t.commonCriteria))));
  validate(p);
  return p;
}

export function validate(p: ShipProfile): void {
  if ("commonCriteria" in p) throw new Error(`${p.profileId}: read the profile with loadShipProfile; its common criteria are not resolved`);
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
  const p = loadShipProfile(argv[i + 1]);
  const r = rank(p);
  if (argv.includes("--json")) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
  console.log(`${p.profileId} (${p.device}): ${r.filter(a => a.verdict === "ship").length} of ${r.length} candidates ship`);
  for (const a of r) {
    console.log(`  ${a.build} ${a.verdict}: ${a.passed}/${a.required} required pass` +
      (a.failed.length ? `; fail ${a.failed.join(", ")}` : "") + (a.unknown.length ? `; unknown ${a.unknown.join(", ")}` : ""));
  }
  for (const c of p.platformConstraints) console.log(`  constraint ${c.id}: ${c.statement}`);
}
