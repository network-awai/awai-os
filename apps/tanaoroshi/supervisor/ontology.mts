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
  description: "Free space on one host's internal disk in one reading. Ideal 300 GiB (owner 2026-12-18), mean 50, at least 30.",
  primaryKeyPropertyApiName: "diskReadingId", titlePropertyApiName: "host",
  properties: { diskReadingId: string, readingId: string, host: string, freeGiB: double,
    /** ok | watch (under 300) | low (50 or less, until above 55) | urgent (30 or less) | unknown */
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

export const activityReading = defineObject({
  apiName: "ActivityReading", displayName: "Activity Reading", pluralDisplayName: "Activity Readings",
  description: "What the Mac's CPU, memory, disk, network and energy were doing over a few seconds, from the counters behind Activity Monitor, and the resource that limits it.",
  primaryKeyPropertyApiName: "activityId", titlePropertyApiName: "activityId",
  properties: { activityId: string, measuredAt: timestamp, host: string,
    /** cpu | memory | disk | energy, or empty. The network has no known limit and is never the constraint. */
    constraint: string,
    /** The same constraint as in the reading before. */
    sustained: boolean,
    /** Share of CPU time nobody used, 0 to 1. Load average is kept only for comparison. */
    cpuFree: double, loadAverage: double, cores: integer,
    /** macOS's own level: 1 normal, 2 warning, 4 critical. */
    memoryPressure: integer, swapUsedBytes: double, swapInBytesPerSec: double,
    diskMsPerOperation: double, diskBytesPerSec: double, networkBytesPerSec: double, batteryPercent: integer, onBattery: boolean,
    /** macOS lets disk figures be read only for this user's processes. */
    processes: integer, processesRead: integer,
    /** Processes moved to the low-power cores because of this reading. */
    backgrounded: integer },
});

export const activityUse = defineObject({
  apiName: "ActivityUse", displayName: "Activity Use", pluralDisplayName: "Activity Uses",
  description: "What one task, application or macOS service used in one activity reading. Holds no command lines.",
  primaryKeyPropertyApiName: "useId", titlePropertyApiName: "name",
  properties: { useId: string, activityId: string,
    /** task | app | system */
    kind: string,
    /** A folder under ~/github for a task, else the application's or service's name. */
    name: string, processes: integer, cores: double, memoryBytes: double, diskBytesPerSec: double, networkBytesPerSec: double,
    /** top's power figure. It follows CPU use and is not Activity Monitor's Energy Impact. */
    energy: double,
    processesWithoutDisk: integer },
});

export const activityUses = defineLink({
  apiName: "activity-reading-uses", one: { object: activityReading, metadata: { apiName: "reading", displayName: "Reading", pluralDisplayName: "Readings", visibility: "NORMAL" } },
  toMany: { object: activityUse, metadata: { apiName: "uses", displayName: "Uses", pluralDisplayName: "Uses", visibility: "NORMAL" } }, manyForeignKeyProperty: "activityId" } as never);

export const diskVolume = defineObject({
  apiName: "DiskVolume", displayName: "Disk Volume", pluralDisplayName: "Disk Volumes",
  description: "One filesystem of one host in one consumer snapshot: the Mac's internal disk and external SSD, gad, and the Lab LAN Mac minis.",
  primaryKeyPropertyApiName: "volumeReadingId", titlePropertyApiName: "volumeId",
  properties: { volumeReadingId: string, snapshotAt: timestamp,
    /** The host itself for its data volume, "extreme" for the Mac's external SSD, else host:mount. */
    volumeId: string, host: string, mount: string, sizeGiB: double, freeGiB: double,
    /** Change in free space since the previous snapshot; empty on the first. */
    deltaFreeGiB: double,
    /** Bytes in consumers that the removal rule allows, and in consumers a rule protects. */
    safeBytes: double, protectedBytes: double },
});

export const diskConsumer = defineObject({
  apiName: "DiskConsumer", displayName: "Disk Consumer", pluralDisplayName: "Disk Consumers",
  description: "What takes space on a volume (worktree, stash, branch, cache, build output, writer), with a deterministic cleanup score and its growth since the previous snapshot. Recording never removes anything.",
  primaryKeyPropertyApiName: "consumerReadingId", titlePropertyApiName: "path",
  properties: { consumerReadingId: string, snapshotAt: timestamp, consumerId: string, host: string, volumeId: string, path: string,
    /** worktree | stash | branch | cache | build | vm | model | cas | evidence | session | database | user | system | other */
    kind: string, bytes: double,
    /** Hours since last use: a worktree's index or HEAD log, else the directory's modification time. */
    ageHours: integer,
    /** The code is on GitHub: merged, or every commit is on origin (owner 2026-12-18). Unknown (empty) unless Git state was read. */
    shipped: boolean, liveAgent: boolean, uniqueWip: boolean, regenerable: boolean,
    /** The rule that keeps it, or empty. */
    protectedBy: string, basis: string,
    /** 0 to 100 (consumers.mts score). 0 when protected, live or holding unique work. */
    score: integer,
    /** The removal rule (consumers.mts safe): regenerable cache or build output, or shipped (merged or pushed), clean and idle 48 hours. */
    safe: boolean,
    /** Growth since the previous snapshot, the rate per hour, new since then, and a writer (1 GiB an hour, or new and 1 GiB). */
    growthBytes: double, growthBytesPerHour: double, isNew: boolean, writer: boolean,
    /** The decision rule (consumers.mts decide), closed on missing data: remove | keep, the rule that decided, and why. */
    decision: string, decisionRule: string, decisionReason: string,
    /** low (a cache) | medium | high (build output of 10 GiB or more, removed only after 14 days and under the volume's target) | none */
    rebuildCost: string },
});

export const evidenceSecondCopy = defineObject({
  apiName: "EvidenceSecondCopy", displayName: "Evidence Second Copy", pluralDisplayName: "Evidence Second Copies",
  description: "Local evidence copied to the owned Backblaze B2 evidence bucket as content-addressed objects (cas/sha256/<aa>/<sha256>), each read back before it counts. Kept for records made before 2026-12-18: the owner then dropped B2 as a release prerequisite, and evidence now stays on the host. Key material is held back and stays on the host.",
  primaryKeyPropertyApiName: "label", titlePropertyApiName: "root",
  properties: { label: string, recordedAt: timestamp, host: string, root: string, bucket: string,
    /** manifests/<label>.tsv: kind, sha256, size, mtime, path and object of every file, read back whole. */
    manifest: string, manifestOk: boolean, files: integer, objects: integer, verified: integer, bytes: double,
    /** Files held on the host (key material by name or content, unreadable), never uploaded or deleted. */
    held: integer, failed: integer,
    /** Files and bytes released locally after the copy verified; 0 until release. */
    released: integer, releasedBytes: double,
    /** The issue and merged PR the evidence belongs to. */
    issueKey: string, pullRequest: string },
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
export const recordActivity = record(activityReading, "record-activity-reading", "Record Activity Reading");
export const recordUse = record(activityUse, "record-activity-use", "Record Activity Use");
export const recordVolume = record(diskVolume, "record-disk-volume", "Record Disk Volume");
export const recordConsumer = record(diskConsumer, "record-disk-consumer", "Record Disk Consumer");
export const recordSecondCopy = record(evidenceSecondCopy, "record-evidence-second-copy", "Record Evidence Second Copy");
