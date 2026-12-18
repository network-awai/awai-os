// Flow control for the whole Awai work system (drum-buffer-rope), AWAI-4352.
//
// The Goal: work in progress and stock that is not moving toward shipment is cost, not progress. This module
// measures the work system as a queue and controls what may start:
//   - WIP: issues In Progress; stock: Todo/Backlog issues, open PRs, held disk bytes.
//   - Throughput: issues completed per day over a window.
//   - Lead time by Little's law: WIP / throughput.
//   - WIP limit: throughput x target lead time. Excess WIP is the amount to finish or put back before starting more.
//   - Rope: a new start is admitted only under the limit, or when it feeds the drum (the current constraint).
// It changes no issue by itself. Putting stale WIP back is listed as proposals; bulk state changes to issues
// other sessions own need the owner's go-ahead (AGENTS.md process cycle: no bulk edits to move a number).
//
//   node flow.mts snapshot --team "Awai Network" --drum AWAI-4349 --out flow-snapshot.json
//   node flow.mts admit --in flow-snapshot.json --issue AWAI-1234 [--feeds-drum]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const DAY = 86_400_000;
export interface Item { key: string; state: string; createdAt: string; updatedAt: string; project?: string }
export interface FlowInput { measuredAt: string; windowDays: number; completedInWindow: number; inProgress: Item[]; todo: number; backlog: number; openPrs?: number; openPrsOlder7d?: number; targetLeadDays: number; drum: string }
export interface Flow {
  measuredAt: string; drum: string; wip: number; throughputPerDay: number; leadTimeDays: number; targetLeadDays: number;
  wipLimit: number; excessWip: number; staleOver7d: number; staleOver14d: number; stock: { todo: number; backlog: number; openPrs?: number; openPrsOlder7d?: number };
  putBack: { key: string; idleDays: number; project?: string }[];
}

export function flow(i: FlowInput): Flow {
  const now = Date.parse(i.measuredAt);
  const tp = i.completedInWindow / i.windowDays;
  const wip = i.inProgress.length;
  const wipLimit = Math.max(1, Math.floor(tp * i.targetLeadDays));
  const idle = i.inProgress.map(x => ({ key: x.key, idleDays: Math.floor((now - Date.parse(x.updatedAt)) / DAY), project: x.project }));
  // Put back the longest-idle items first: they hold capacity without moving.
  const putBack = idle.filter(x => x.idleDays > 7).sort((a, b) => b.idleDays - a.idleDays).slice(0, Math.max(0, wip - wipLimit));
  return {
    measuredAt: i.measuredAt, drum: i.drum, wip, throughputPerDay: +tp.toFixed(2),
    leadTimeDays: tp > 0 ? +(wip / tp).toFixed(1) : Infinity, targetLeadDays: i.targetLeadDays, wipLimit,
    excessWip: Math.max(0, wip - wipLimit), staleOver7d: idle.filter(x => x.idleDays > 7).length, staleOver14d: idle.filter(x => x.idleDays > 14).length,
    stock: { todo: i.todo, backlog: i.backlog, openPrs: i.openPrs, openPrsOlder7d: i.openPrsOlder7d }, putBack,
  };
}

/** The rope: may this issue start now? */
export function admit(f: Flow, issue: string, feedsDrum: boolean): { admitted: boolean; reason: string } {
  if (issue === f.drum || feedsDrum) return { admitted: true, reason: `feeds the drum ${f.drum}` };
  if (f.wip < f.wipLimit) return { admitted: true, reason: `WIP ${f.wip} is under the limit ${f.wipLimit}` };
  return { admitted: false, reason: `WIP ${f.wip} is over the limit ${f.wipLimit} (excess ${f.excessWip}); finish or put back work first` };
}

function listIssues(team: string, state: string, extra: string[] = []): Item[] {
  const out = execFileSync("orca", ["linear", "list-issues", "--team", team, "--state", state, ...extra, "--json"], { encoding: "utf8", maxBuffer: 256 << 20 });
  const d = JSON.parse(out); const xs = (d.result ?? d).issues ?? [];
  return xs.map((x: any) => ({ key: x.identifier, state, createdAt: x.createdAt, updatedAt: x.updatedAt, project: typeof x.project === "object" ? x.project?.name : x.project }));
}

function arg(argv: string[], n: string) { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; }

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  if (cmd === "snapshot") {
    const team = arg(argv, "--team")!, windowDays = Number(arg(argv, "--window") ?? 7);
    const input: FlowInput = {
      measuredAt: new Date().toISOString(), windowDays, targetLeadDays: Number(arg(argv, "--target-lead-days") ?? 3), drum: arg(argv, "--drum") ?? "",
      // Proxy: completed issues updated within the window (orca exposes updatedAt, not completedAt).
      completedInWindow: listIssues(team, "completed", ["--updated-at", `-P${windowDays}D`]).length,
      inProgress: listIssues(team, "In Progress"), todo: listIssues(team, "Todo").length, backlog: listIssues(team, "Backlog").length,
      openPrs: arg(argv, "--open-prs") ? Number(arg(argv, "--open-prs")) : undefined,
      openPrsOlder7d: arg(argv, "--open-prs-older7d") ? Number(arg(argv, "--open-prs-older7d")) : undefined,
    };
    const f = flow(input);
    writeFileSync(arg(argv, "--out")!, JSON.stringify({ input: { ...input, inProgress: input.inProgress.length }, flow: f }, null, 2) + "\n");
    const { putBack, ...summary } = f;
    console.log(JSON.stringify(summary, null, 2));
    console.log(`put back first (${putBack.length}): ${putBack.slice(0, 10).map(x => `${x.key} idle ${x.idleDays}d`).join(", ")}${putBack.length > 10 ? ", ..." : ""}`);
  } else if (cmd === "admit") {
    const f: Flow = JSON.parse(readFileSync(arg(argv, "--in")!, "utf8")).flow;
    console.log(JSON.stringify(admit(f, arg(argv, "--issue")!, argv.includes("--feeds-drum"))));
  } else console.error("usage: flow.mts snapshot|admit (see the header)");
}
