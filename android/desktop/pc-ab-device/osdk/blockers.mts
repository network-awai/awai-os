// Blockers as measured constraints (TOC), AWAI-4351.
//
// A blocker is a metric with a threshold, measured by a probe. Its gap is what must change before the work it
// blocks can run. Actions say how much they move the metric, what they cost and whether the owner must act.
// The action picked follows the TOC order: exploit the constraint with what needs no owner, then subordinate
// or redefine the work so it needs less, and only then elevate (owner approval, new capacity).
// Redefining a blocker (new threshold, metric or scope) appends to its history; the old value is never edited.
//
//   node blockers.mts measure --in blockers-7735hs.json --out blockers-7735hs.json   # runs the probes
//   node blockers.mts report  --in blockers-7735hs.json
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Comparator = ">=" | "<=" | "==";
export type Step = "exploit" | "subordinate" | "redefine" | "elevate" | "wait";
export interface Probe { kind: "ssh-df-avail-gib" | "tcp-open" | "gh-pr-merged" | "manual"; host?: string; path?: string; port?: number; portTo?: number; repo?: string; pr?: number }
export interface Action {
  actionId: string; label: string; step: Step; needsOwner: boolean; costHours: number;
  /** Expected change of the metric (same unit), or 0 when the action redefines the blocker instead. */
  delta: number; state: "proposed" | "done" | "refused"; basis: string;
  /** For a redefine action: the threshold the blocker gets when the action is taken. */
  newThreshold?: number;
}
export interface Redefinition { at: string; field: string; from: unknown; to: unknown; reason: string }
export interface Blocker {
  blockerId: string; issueKey: string; blocks: string[]; statement: string;
  metric: string; unit: string; comparator: Comparator; threshold: number; probe: Probe;
  measured?: number; measuredAt?: string; measureSource?: string;
  actions: Action[]; history: Redefinition[];
}
export interface Evaluation { blockerId: string; status: "cleared" | "open" | "unmeasured"; gap: number; next?: Action; nextReason: string }

const STEP_ORDER: Step[] = ["exploit", "subordinate", "redefine", "elevate", "wait"];

export function gap(b: Pick<Blocker, "comparator" | "threshold" | "measured">): number {
  if (b.measured === undefined) return NaN;
  if (b.comparator === ">=") return Math.max(0, b.threshold - b.measured);
  if (b.comparator === "<=") return Math.max(0, b.measured - b.threshold);
  return b.measured === b.threshold ? 0 : Math.abs(b.threshold - b.measured);
}

/** Whether an action alone closes the gap: by moving the metric, or by lowering the threshold to the measured value. */
export function closes(b: Blocker, a: Action): boolean {
  const g = gap(b);
  if (a.newThreshold !== undefined) return gap({ ...b, threshold: a.newThreshold }) === 0;
  return a.delta >= g;
}

export function evaluate(b: Blocker): Evaluation {
  if (b.measured === undefined) return { blockerId: b.blockerId, status: "unmeasured", gap: NaN, nextReason: "measure first" };
  const g = gap(b);
  if (g === 0) return { blockerId: b.blockerId, status: "cleared", gap: 0, nextReason: "metric meets the threshold" };
  const open = b.actions.filter(a => a.state === "proposed");
  const rank = (a: Action) => [closes(b, a) ? 0 : 1, a.needsOwner ? 1 : 0, STEP_ORDER.indexOf(a.step), a.costHours];
  const sorted = [...open].sort((x, y) => { const p = rank(x), q = rank(y); for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return p[i] - q[i]; return 0; });
  const next = sorted[0];
  if (!next) return { blockerId: b.blockerId, status: "open", gap: g, nextReason: "no action proposed: define one" };
  const why = `${closes(b, next) ? "closes the gap" : "narrows the gap"}; ${next.needsOwner ? "needs the owner" : "no owner step"}; ${next.step}; ${next.costHours} h`;
  return { blockerId: b.blockerId, status: "open", gap: g, next, nextReason: why };
}

/** Take a redefine action: the threshold changes and the change is appended to history. */
export function redefine(b: Blocker, actionId: string, at: string): Blocker {
  const a = b.actions.find(x => x.actionId === actionId);
  if (!a || a.newThreshold === undefined) throw new Error(`${actionId} is not a redefine action of ${b.blockerId}`);
  return {
    ...b, threshold: a.newThreshold,
    actions: b.actions.map(x => x.actionId === actionId ? { ...x, state: "done" } : x),
    history: [...b.history, { at, field: "threshold", from: b.threshold, to: a.newThreshold, reason: `${a.label} (${a.basis})` }],
  };
}

export function measure(p: Probe): { value: number; source: string } | undefined {
  const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: "utf8", timeout: 60_000 }).trim();
  try {
    if (p.kind === "ssh-df-avail-gib") return { value: +(Number(sh("ssh", [p.host!, `df -B1 --output=avail ${p.path} | tail -1`])) / 2 ** 30).toFixed(1), source: `ssh ${p.host} df ${p.path}` };
    if (p.kind === "tcp-open") { const ports = p.portTo ? `${p.port}-${p.portTo}` : String(p.port); const src = `nc -z ${p.host} ${ports}`;
      try { sh("nc", ["-z", "-G", "2", "-w", "1", p.host!, ports]); return { value: 1, source: src }; } catch { return { value: 0, source: src }; } }
    if (p.kind === "gh-pr-merged") return { value: sh("gh", ["pr", "view", String(p.pr), "-R", p.repo!, "--json", "state", "--jq", ".state"]) === "MERGED" ? 1 : 0, source: `gh pr view ${p.repo}#${p.pr}` };
  } catch { return undefined; }
  return undefined;
}

function arg(argv: string[], name: string) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  const doc = JSON.parse(readFileSync(arg(argv, "--in")!, "utf8"));
  if (cmd === "measure") {
    const now = new Date().toISOString();
    for (const b of doc.blockers as Blocker[]) {
      const m = measure(b.probe);
      if (m) Object.assign(b, { measured: m.value, measuredAt: now, measureSource: m.source });
    }
    writeFileSync(arg(argv, "--out")!, JSON.stringify(doc, null, 2) + "\n");
  }
  for (const b of doc.blockers as Blocker[]) {
    const e = evaluate(b);
    console.log(`${b.blockerId} [${e.status}] ${b.metric} ${b.measured ?? "?"} ${b.comparator} ${b.threshold} ${b.unit} gap ${Number.isNaN(e.gap) ? "?" : e.gap}`);
    if (e.next) console.log(`  next: ${e.next.actionId} (${e.nextReason})`); else console.log(`  ${e.nextReason}`);
  }
}
