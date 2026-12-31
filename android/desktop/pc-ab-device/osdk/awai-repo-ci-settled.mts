/**
 * What a run needs to know when its turn comes (AWAI-4687): whether the work is still wanted, and what each step used.
 *
 * A run waits behind others, and meanwhile the pull request may get a newer commit, or another session may finish the same
 * job of the same commit. Neither needs the slot any more. In doubt (no answer, unreadable line, anything but a complete
 * success) the job runs.
 */
import { sha256, stableStringify } from "./awai-pr-ci.mts";
import type { RepoCiReceipt } from "./awai-repo-ci.mts";

/**
 * The receipt that makes this run needless: the newest one for the same repository, commit and job is a complete success and
 * was written after this run was asked for. So a red result is never reused, and a run asked for again always runs.
 */
export function settledReceipt(
  ledgerLines: string,
  want: { repo: string; sha: string; context: string; stepsTotal: number; requestedAtMs: number },
): RepoCiReceipt | null {
  let newest: RepoCiReceipt | null = null;
  for (const line of ledgerLines.split("\n")) {
    if (!line.trim()) continue;
    let r: RepoCiReceipt;
    try {
      r = JSON.parse(line) as RepoCiReceipt;
    } catch {
      return null; // the unreadable line could be a red result
    }
    if (r.repo !== want.repo || r.sha !== want.sha || r.context !== want.context) continue;
    if (!newest || Date.parse(r.recordedAt) >= Date.parse(newest.recordedAt)) newest = r;
  }
  if (!newest || newest.state !== "success" || newest.stepsTotal !== want.stepsTotal || newest.stepsPassed !== want.stepsTotal) return null;
  if (!(Date.parse(newest.recordedAt) > want.requestedAtMs)) return null;
  const { receiptDigest, ...base } = newest;
  return receiptDigest === sha256(stableStringify(base)) ? newest : null;
}

/** The newer head of the pull request, when it has one. `answer` is `<state> <head sha>` from GitHub; anything else means: run. */
export function newerHead(sha: string, answer: string | null): string | null {
  const m = /^open ([0-9a-f]{40})$/.exec(answer?.trim() ?? "");
  return m && m[1] !== sha ? m[1]! : null;
}

export interface StepUse {
  /** The highest memory of the step's container, page cache included, so never less than it needed. */
  memoryPeakMiB: number;
  cpuSeconds: number;
  /** The folder and the store before the step began. They are in memory too, and not in the step's own peak. */
  folderBeforeMiB?: number;
}

/** Put before a step's command: its container writes how large the folder is, and when the step ends what it used. The exit code of the step stays. */
export const useTrap = (id: string): string =>
  `{ du -scm /w /awai-store | tail -n 1 | cut -f 1 > /w/.awai-ci/${id}.before; } 2>/dev/null || true\ntrap '{ cat /sys/fs/cgroup/memory.peak /sys/fs/cgroup/cpu.stat > /w/.awai-ci/${id}.use; } 2>/dev/null || true' EXIT\n`;

/** Reads what `useTrap` wrote, one line per step: `<id> <bytes> <microseconds>`, and the MiB of the folder before it when they are known. */
export const useCommand = (awaiCiDir: string): string =>
  `cd '${awaiCiDir}' && for f in *.use; do [ -f "$f" ] && [ ! -L "$f" ] && echo "\${f%.use} $(awk 'NR==1{m=$1} $1=="usage_usec"{c=$2} END{print m, c}' "$f") $([ -L "\${f%.use}.before" ] || head -c 20 "\${f%.use}.before" 2>/dev/null)"; done; true`;

export function parseUse(text: string): Map<string, StepUse> {
  const out = new Map<string, StepUse>();
  for (const l of text.split("\n")) {
    const m = /^(\S+) (\d+) (\d+)(?: (\d+))?$/.exec(l.trim());
    if (m) out.set(m[1]!, { memoryPeakMiB: Math.ceil(Number(m[2]) / 1048576), cpuSeconds: Math.round(Number(m[3]) / 1e5) / 10, ...(Number(m[4]) > 0 ? { folderBeforeMiB: Number(m[4]) } : {}) });
  }
  return out;
}
