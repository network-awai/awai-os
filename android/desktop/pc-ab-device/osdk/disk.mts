// Free disk space on a build host, managed as a TOC buffer (AWAI-4349).
//
// Free space is the constraint that gates every RC build on gad. The protective floor stays untouched;
// the buffer above it is split into green / yellow / red thirds (buffer management). A job is admitted only
// when its projected bytes leave the floor intact, and its projection is replaced by the measured delta once it
// has run (so the next admission uses data, not an estimate). When the buffer leaves green, the planner orders
// reclaim candidates: verified-lossless first, then regenerable, largest first. Candidates without proof, or held
// by a running process, are never offered. Each deletion still needs the owner (permanent), so the second metric
// is owner touches per build admission.
//
//   node disk.mts status --in disk-gad.json
import { readFileSync } from "node:fs";

export type Job = { jobId: string; issueKey: string; label: string; projectedGiB: number; measuredGiB?: number;
  state: "proposed" | "running" | "done" | "stopped" | "refused"; basis: string };
export type Reclaim = { id: string; path: string; sizeGiB: number;
  proof: { kind: "lossless-copy" | "regenerable" | "none"; detail: string };
  heldBy: string[]; needsOwner: boolean; state: "candidate" | "approved" | "done" | "held"; basis: string };
export type Disk = { schema: string; host: string; issueKey: string; floorGiB: number; bufferGiB: number;
  measured: { at: string; availGiB: number; source: string }; jobs: Job[]; reclaim: Reclaim[];
  history: { at: string; availGiB: number; note: string }[] };
export type Zone = "green" | "yellow" | "red" | "below-floor";

/** Buffer zone: how much of the buffer above the floor is consumed. */
export function zone(d: Disk, availGiB = d.measured.availGiB): { zone: Zone; consumed: number; bufferLeftGiB: number } {
  const left = availGiB - d.floorGiB;
  const consumed = 1 - left / d.bufferGiB;
  const z: Zone = left < 0 ? "below-floor" : consumed < 1 / 3 ? "green" : consumed < 2 / 3 ? "yellow" : "red";
  return { zone: z, consumed: Math.max(0, Math.round(consumed * 100) / 100), bufferLeftGiB: Math.round(left * 10) / 10 };
}

/** Ratio measured/projected over finished jobs: the planning factor for the next projection (1 with no data). */
export function projectionFactor(d: Disk): number {
  const done = d.jobs.filter(j => j.measuredGiB !== undefined && j.projectedGiB > 0);
  if (!done.length) return 1;
  return Math.round(Math.max(...done.map(j => (j.measuredGiB as number) / j.projectedGiB)) * 100) / 100;
}

/** Admission: the job's projection, scaled by the worst observed factor, must leave the floor intact. */
export function admit(d: Disk, j: Job): { admitted: boolean; needGiB: number; shortfallGiB: number } {
  const need = Math.round(j.projectedGiB * projectionFactor(d) * 10) / 10;
  const short = Math.round((d.floorGiB + need - d.measured.availGiB) * 10) / 10;
  return { admitted: short <= 0, needGiB: need, shortfallGiB: Math.max(0, short) };
}

/** Reclaim plan to bring the buffer back to green (or cover a shortfall): proven candidates only, not held. */
export function reclaimPlan(d: Disk, extraGiB = 0): { picks: Reclaim[]; gainGiB: number; enough: boolean; targetGiB: number } {
  const target = Math.max(extraGiB, d.floorGiB + d.bufferGiB * 2 / 3 - d.measured.availGiB);
  const rank = (r: Reclaim) => (r.proof.kind === "lossless-copy" ? 0 : 1);
  const pool = d.reclaim.filter(r => r.state === "candidate" && r.proof.kind !== "none" && !r.heldBy.length)
    .sort((a, b) => rank(a) - rank(b) || b.sizeGiB - a.sizeGiB);
  const picks: Reclaim[] = []; let gain = 0;
  for (const r of pool) { if (gain >= target) break; picks.push(r); gain += r.sizeGiB; }
  return { picks, gainGiB: Math.round(gain * 10) / 10, enough: gain >= target, targetGiB: Math.round(Math.max(0, target) * 10) / 10 };
}

/** Data errors: a candidate offered without proof, a done job without a measurement. */
export function validate(d: Disk): string[] {
  const e: string[] = [];
  for (const r of d.reclaim) if (r.state === "candidate" && r.proof.kind !== "none" && !r.proof.detail.trim()) e.push(`reclaim ${r.id} claims ${r.proof.kind} without detail`);
  // Without the owner: regenerable proof, or a lossless copy deleted under the standing delegation
  // gad-disk-reclaim (delegation.json), whose basis must record the delegate.mts verdict.
  const delegated = (r: Disk["reclaim"][number]) => r.proof.kind === "lossless-copy" && r.proof.detail.trim() !== "" && /gad-disk-reclaim allowed/.test(r.basis ?? "");
  for (const r of d.reclaim) if (r.state === "done" && !r.needsOwner && r.proof.kind !== "regenerable" && !delegated(r)) e.push(`reclaim ${r.id} done without the owner and without regenerable proof or a delegated lossless copy`);
  for (const j of d.jobs) if (j.state === "done" && j.measuredGiB === undefined) e.push(`job ${j.jobId} done without a measured delta`);
  if (d.floorGiB <= 0 || d.bufferGiB <= 0) e.push("floor and buffer must be positive");
  return e;
}

function main(argv: string[]) {
  const i = argv.indexOf("--in");
  const d: Disk = JSON.parse(readFileSync(i >= 0 ? argv[i + 1] : "disk-gad.json", "utf8"));
  if (argv[0] !== "status") { console.error("usage: disk.mts status [--in FILE]"); process.exitCode = 2; return; }
  const errs = validate(d); for (const e of errs) console.log(`error: ${e}`);
  const z = zone(d);
  console.log(`${d.host} ${d.measured.availGiB} GiB free at ${d.measured.at}; floor ${d.floorGiB}, buffer ${d.bufferGiB}: ${z.zone} (consumed ${z.consumed}, ${z.bufferLeftGiB} GiB left)`);
  console.log(`projection factor ${projectionFactor(d)}`);
  for (const j of d.jobs.filter(j => j.state === "proposed" || j.state === "running")) {
    const a = admit(d, j); console.log(`job ${j.jobId} [${j.state}] needs ${a.needGiB} GiB: ${a.admitted ? "admitted" : `short ${a.shortfallGiB} GiB`}`);
  }
  const p = reclaimPlan(d);
  if (p.targetGiB > 0) {
    console.log(`reclaim to green: ${p.targetGiB} GiB, proven candidates give ${p.gainGiB}${p.enough ? "" : " (not enough: find more or redefine)"}`);
    for (const r of p.picks) console.log(`  ${r.id} ${r.sizeGiB} GiB ${r.proof.kind}${r.needsOwner ? " (owner)" : ""}: ${r.path}`);
  }
  process.exitCode = errs.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
