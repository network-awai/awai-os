// What a run asks of the queue on gad and what its ticket says. Types only: awai-repo-ci-gad.mts is sent to gad as one file.

export interface CiRequest {
  runId: string;
  repo: string;
  sha: string;
  job: string;
  /** The `--memory` of the job's containers: what it may take. The gates keep less when its last runs took less (Reserve). */
  memoryMiB: number;
  /** The pull request it runs for. */
  pr?: number;
  /** How long ago the run was asked for: its place counts from then. A duration, so the clients' clocks do not matter. */
  waitedMs?: number;
}

export interface Ticket extends CiRequest {
  schema: "awai-repo-ci-ticket.v1";
  requestedAtMs: number;
  /** `left`: the client went away while it waited; only its place is kept. */
  state: "waiting" | "running" | "left";
  /** The process that holds it: boot id, pid and start time, so a pid used again is not mistaken for it. */
  holder: string;
  beatAtMs: number;
  slot: number | null;
  startedAtMs: number | null;
  folderMiB: number;
  /** The largest folderMiB so far. */
  folderPeakMiB?: number;
  /** How long the job takes as a rule. Missing: the client is from before the order by length. */
  expectedMs?: number;
  /** The client knows that at most MAX_APK_JOBS run at once. */
  apkLimit?: true;
  /** The client knows that a short job may go past the first one. */
  mayPass?: true;
  /** This running job went past the first one. */
  passed?: true;
  /** Since when it is the first and does not fit. */
  blockedAtMs?: number;
}

/** What the gates keep free for one job. */
export interface Reserve {
  memoryMiB: number;
  folderMiB: number;
  /** Both, with the folder counted once: it is in memory, and what a step writes there is in the peak of its container too. Missing: the sum. */
  togetherMiB?: number;
}
