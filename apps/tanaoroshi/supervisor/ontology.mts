// Worktree and free-space supervision (tanaoroshi-supervisor), AWAI-4393. The rule is src/tanaoroshi/control.cljc and the
// executor is supervisor.mts; this says what they record. Recording never removes anything.
//   pnpm --dir ../../../android/desktop/pc-ab-device/osdk exec maker -i <this file> -o ontology.json
import { defineCreateObjectAction, defineLink, defineObject } from "@osdk/maker";

const string = { type: "string" } as const, timestamp = { type: "timestamp" } as const, integer = { type: "integer" } as const, double = { type: "double" } as const, boolean = { type: "boolean" } as const;

export const supervisionReading = defineObject({
  apiName: "SupervisionReading", displayName: "Supervision Reading", pluralDisplayName: "Supervision Readings",
  description: "One measurement of every host, and the one constraint that comes first (theory of constraints: identify).",
  primaryKeyPropertyApiName: "readingId", titlePropertyApiName: "readingId",
  properties: {
    readingId: string, measuredAt: timestamp,
    /** All linked worktrees on all hosts. Target mean 20, at most 30. Null when a host did not answer. */
    worktrees: integer,
    /** ok | busy (20 or more) | over (more than 30) | unknown */
    worktreeLevel: string,
    /** worktrees | mac | gad, or empty when nothing is constrained. */
    constraint: string,
    /** JSON list, most urgent first: disk-cleanup-now, disk-cleanup, worktree-finish, normal. */
    priorities: string,
    /** Subordinate: what other work must wait for. */
    admitNewWorktree: boolean, admitHeavyBuild: boolean,
  },
});

export const diskReading = defineObject({
  apiName: "DiskReading", displayName: "Disk Reading", pluralDisplayName: "Disk Readings",
  description: "Free space on one host's internal disk in one reading. Ideal 100 GiB, mean 50, at least 30.",
  primaryKeyPropertyApiName: "diskReadingId", titlePropertyApiName: "host",
  properties: { diskReadingId: string, readingId: string, host: string, freeGiB: double,
    /** ok | watch (under 100) | low (50 or less, until above 55) | urgent (30 or less) | unknown */
    level: string },
});

export const supervisedWorktree = defineObject({
  apiName: "SupervisedWorktree", displayName: "Supervised Worktree", pluralDisplayName: "Supervised Worktrees",
  description: "One worktree in one reading and the step it needs next.",
  primaryKeyPropertyApiName: "supervisedId", titlePropertyApiName: "path",
  properties: { supervisedId: string, readingId: string, path: string, repository: string, branch: string,
    /** remove | merge | finish-pr | open-pr | push | commit | held */
    stage: string,
    /** Why it must stay; empty unless held. */
    holdReason: string, idleHours: integer },
});

export const worktreeRemoval = defineObject({
  apiName: "WorktreeRemoval", displayName: "Worktree Removal", pluralDisplayName: "Worktree Removals",
  description: "One worktree removed under the collection rule, with the commit that proves nothing was lost.",
  primaryKeyPropertyApiName: "removalId", titlePropertyApiName: "path",
  properties: { removalId: string, path: string, branch: string, head: string, evidencePath: string, removedAt: timestamp },
});

const link = (apiName: string, object: any, many: string, one = supervisionReading) => defineLink({
  apiName, one: { object: one, metadata: { apiName: "reading", displayName: "Reading", pluralDisplayName: "Readings", visibility: "NORMAL" } },
  toMany: { object, metadata: { apiName: many, displayName: many, pluralDisplayName: many, visibility: "NORMAL" } }, manyForeignKeyProperty: "readingId" } as never);
export const readingDisks = link("supervision-reading-disks", diskReading, "disks");
export const readingWorktrees = link("supervision-reading-worktrees", supervisedWorktree, "worktreeItems");

const record = (objectType: any, apiName: string, displayName: string) => defineCreateObjectAction({ objectType, apiName, displayName, description: `${displayName}. Adds a record only.`, primaryKeyOption: "userInput" });
export const recordReading = record(supervisionReading, "record-supervision-reading", "Record Supervision Reading");
export const recordDisk = record(diskReading, "record-disk-reading", "Record Disk Reading");
export const recordWorktree = record(supervisedWorktree, "record-supervised-worktree", "Record Supervised Worktree");
export const recordRemoval = record(worktreeRemoval, "record-worktree-removal", "Record Worktree Removal");
