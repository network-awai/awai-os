// run-guard.mts: a program refuses to run unless the OSDK Action that runs it is executing right now (item 1336).
//
// Owner rule 2026-12-19: a program reached only through an Action fails closed when it is started any other way.
// The Action that runs the program records, at VALIDATE_ONLY, a guard binding in its run row (`guard`, or
// `facts.guard`): the program's repository path, its SHA-256 and the exact arguments it will get. At
// VALIDATE_AND_EXECUTE it starts the program with
//   AWAI_OSDK_RUN_RECEIPT  the run's validate receipt digest
//   AWAI_OSDK_RUN_JOURNAL  the absolute path of the journal that holds the run (JSONL)
//   AWAI_OSDK_NODE         the node binary of the Action (optional; the guard needs node >= 22.18)
// and the program's first step is
//   "${AWAI_OSDK_NODE:-node}" "<repo>/android/desktop/pc-ab-device/osdk/run-guard.mts" check \
//     --program <repo-relative path> --file "$0" -- "$@" || exit 64
// The guard exits 0 only when the journal holds a run whose receipt is that digest, whose latest state is
// `executing` under VALIDATE_AND_EXECUTE, whose VALIDATE_ONLY is at most 30 minutes old, and whose binding names
// this program path, the SHA-256 of the running file and exactly these arguments. Anything else exits 64. The
// journal formats of build-ops (`params`) and sign-publish (`object`) are both read; nothing is written.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const GUARD_ENV = { receipt: "AWAI_OSDK_RUN_RECEIPT", journal: "AWAI_OSDK_RUN_JOURNAL", node: "AWAI_OSDK_NODE" } as const;
export const GUARD_EXIT = 64;
export const GUARD_MAX_AGE_MS = 30 * 60_000;
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

export type GuardBinding = { program: string; programSha256: string; argv: string[] };

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** The binding an Action records at VALIDATE_ONLY for a repository program it will run with `argv`. */
export function guardBinding(program: string, argv: string[], root = REPO_ROOT): GuardBinding {
  return { program, programSha256: sha256(readFileSync(path.join(root, program))), argv: [...argv] };
}

/** The environment an Action adds when it starts a guarded program. */
export function guardEnv(receipt: string, journalFile: string): Record<string, string> {
  return { [GUARD_ENV.receipt]: receipt, [GUARD_ENV.journal]: journalFile, [GUARD_ENV.node]: process.execPath };
}

/** Run rows of a journal (build-ops `params` or sign-publish `object` lines), merged by runId. */
export function journalRuns(text: string): Map<string, Record<string, unknown>> {
  const runs = new Map<string, Record<string, unknown>>();
  for (const raw of text.split("\n").filter(Boolean)) {
    let line: { action?: string; params?: Record<string, unknown>; object?: Record<string, unknown> };
    try { line = JSON.parse(raw); } catch { continue; }
    const o = line.params ?? line.object;
    if (!o || typeof o.runId !== "string" || !/^(record|complete)-[a-z-]*run$/.test(String(line.action))) continue;
    runs.set(o.runId, { ...(runs.get(o.runId) ?? {}), ...o });
  }
  return runs;
}

const bindingOf = (row: Record<string, unknown>): GuardBinding | undefined => {
  const b = (row.guard ?? (row.facts as Record<string, unknown> | undefined)?.guard) as GuardBinding | undefined;
  return b && typeof b.program === "string" && typeof b.programSha256 === "string" && Array.isArray(b.argv) ? b : undefined;
};

/** Reasons to refuse; empty means the program runs inside its executing Action. */
export function guardProblems(a: { receipt?: string; journalText?: string; program: string; fileSha256: string; argv: string[]; now: number }): string[] {
  if (!a.receipt || !/^[0-9a-f]{64}$/.test(a.receipt)) return [`${GUARD_ENV.receipt}-missing`];
  if (a.journalText === undefined) return [`${GUARD_ENV.journal}-unreadable`];
  const row = [...journalRuns(a.journalText).values()].find((r) => r.validateReceiptDigest === a.receipt);
  if (!row) return ["receipt-not-in-journal"];
  const out: string[] = [];
  if (row.mode !== "VALIDATE_AND_EXECUTE" || row.state !== "executing") out.push(`run-not-executing:${String(row.state)}`);
  const age = a.now - Date.parse(String(row.at));
  if (!(age >= 0 && age <= GUARD_MAX_AGE_MS)) out.push("receipt-not-fresh");
  const b = bindingOf(row);
  if (!b) return [...out, "run-has-no-guard-binding"];
  if (b.program !== a.program) out.push(`program-mismatch:${b.program}`);
  if (b.programSha256 !== a.fileSha256) out.push("program-sha256-mismatch");
  if (JSON.stringify(b.argv) !== JSON.stringify(a.argv)) out.push("argv-mismatch");
  return out;
}

export function cli(argv: string[], env: NodeJS.ProcessEnv = process.env, now = Date.now()): { code: number; reasons: string[] } {
  const dd = argv.indexOf("--");
  const head = dd >= 0 ? argv.slice(0, dd) : argv, args = dd >= 0 ? argv.slice(dd + 1) : [];
  const flag = (name: string) => { const i = head.indexOf(name); return i >= 0 ? head[i + 1] : undefined; };
  if (head[0] !== "check" || !flag("--program") || !flag("--file") || dd < 0) return { code: 2, reasons: ["usage: run-guard.mts check --program REL --file PATH -- ARGS..."] };
  let fileSha256 = "", journalText: string | undefined;
  try { fileSha256 = sha256(readFileSync(String(flag("--file")))); } catch { return { code: GUARD_EXIT, reasons: ["program-file-unreadable"] }; }
  const journal = env[GUARD_ENV.journal];
  try { journalText = journal && path.isAbsolute(journal) ? readFileSync(journal, "utf8") : undefined; } catch { journalText = undefined; }
  const reasons = guardProblems({ receipt: env[GUARD_ENV.receipt], journalText, program: String(flag("--program")), fileSha256, argv: args, now });
  return { code: reasons.length ? GUARD_EXIT : 0, reasons };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const r = cli(process.argv.slice(2));
  if (r.code) console.error(`run-guard: refused (${r.reasons.join(", ")}); run this program through its OSDK Action`);
  process.exit(r.code);
}
