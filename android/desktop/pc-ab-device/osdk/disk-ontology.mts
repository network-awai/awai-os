// Build-host disk ontology (awai-build-host-disk), AWAI-4348.
//
// gad's root volume is a constraint on the ship path: a build that would push free space below the floor
// is refused before it starts, and the space other work holds is listed with the rule that keeps or frees it.
// disk-control.mts is the executor. It measures over ssh at idle I/O priority and records through these
// Actions. It deletes nothing: freeing space stays with the owner or the session that owns the files
// (AGENTS.md "Worktree garbage collection"; JUN-1302 forest-storage for released tasks).
//
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineLink, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const long = { type: "long" } as const;

/** What a consumer is. Drives which collection rule applies. */
export const DISK_CONSUMER_KINDS = [
  "git-worktree", // a checkout with its own HEAD: the worktree GC rule applies
  "workspace", // github/workspaces/<agent>/<task>: evidence and scratch, held until released
  "aosp-tree", // a source tree with an out/ dir
  "build-output", // out/ or an image directory that a build can regenerate
  "container-store", // docker/containerd
  "system", // /var/log, /root, /usr and the like
  "other",
] as const;

/** collectable: every rule allows removal. held: a rule keeps it. unknown: a fact is missing. */
export const DISK_VERDICTS = ["collectable", "held", "unknown"] as const;

export const hostVolume = defineObject({
  apiName: "HostVolume",
  displayName: "Host Volume",
  pluralDisplayName: "Host Volumes",
  description: "A filesystem on a build host, measured at one time (for example gad:/).",
  primaryKeyPropertyApiName: "volumeId",
  titlePropertyApiName: "volumeId",
  properties: {
    volumeId: string,
    host: string,
    mountPoint: string,
    sizeBytes: long,
    freeBytes: long,
    /** Builds stop below this. 40 GiB on gad, the value the build scripts already enforce. */
    floorBytes: long,
    measuredAt: timestamp,
    source: string,
  },
});

export const diskConsumer = defineObject({
  apiName: "DiskConsumer",
  displayName: "Disk Consumer",
  pluralDisplayName: "Disk Consumers",
  description: "One directory holding space on a host volume, with its owner and the rule that keeps or frees it.",
  primaryKeyPropertyApiName: "consumerId",
  titlePropertyApiName: "path",
  properties: {
    consumerId: string,
    volumeId: string,
    path: string,
    bytes: long,
    /** codex | claude | gad | <session id> | unknown. Taken from the path layout, never guessed. */
    owner: string,
    kind: string,
    verdict: string,
    /** The rule behind the verdict, for example "open PR #701" or "HEAD equals merged PR #657 head". */
    reason: string,
    /** JSON of the facts the verdict used: branch, head, dirty, untracked, PR state, headRefOid. */
    facts: string,
    measuredAt: timestamp,
  },
});

export const diskAdmission = defineObject({
  apiName: "DiskAdmission",
  displayName: "Disk Admission",
  pluralDisplayName: "Disk Admissions",
  description: "A decision whether a job may start on a volume: free minus the job's projected bytes must stay at or above the floor.",
  primaryKeyPropertyApiName: "admissionId",
  titlePropertyApiName: "job",
  properties: {
    admissionId: string,
    volumeId: string,
    job: string,
    issue: string,
    projectedBytes: long,
    freeBytes: long,
    floorBytes: long,
    /** admitted | refused */
    decision: string,
    /** Bytes still to free before the job fits; 0 when admitted. */
    shortfallBytes: long,
    /** Bytes the collectable consumers would free (measured, not removed). */
    collectableBytes: long,
    decidedAt: timestamp,
  },
});

export const volumeConsumers = defineLink({
  apiName: "host-volume-consumers",
  one: { object: hostVolume, metadata: { apiName: "volume", displayName: "Volume", pluralDisplayName: "Volumes", visibility: "NORMAL" } },
  toMany: { object: diskConsumer, metadata: { apiName: "consumers", displayName: "Consumers", pluralDisplayName: "Consumers", visibility: "NORMAL" } },
  manyForeignKeyProperty: "volumeId",
} as never);

export const volumeAdmissions = defineLink({
  apiName: "host-volume-admissions",
  one: { object: hostVolume, metadata: { apiName: "volume", displayName: "Volume", pluralDisplayName: "Volumes", visibility: "NORMAL" } },
  toMany: { object: diskAdmission, metadata: { apiName: "admissions", displayName: "Admissions", pluralDisplayName: "Admissions", visibility: "NORMAL" } },
  manyForeignKeyProperty: "volumeId",
} as never);

export const recordHostVolume = defineCreateObjectAction({
  objectType: hostVolume,
  apiName: "record-host-volume",
  displayName: "Record Host Volume",
  description: "Record one measurement of a host volume (df).",
  primaryKeyOption: "userInput",
});

export const recordDiskConsumer = defineCreateObjectAction({
  objectType: diskConsumer,
  apiName: "record-disk-consumer",
  displayName: "Record Disk Consumer",
  description: "Record one measured directory with its owner and GC verdict. Recording never removes anything.",
  primaryKeyOption: "userInput",
});

export const recordDiskAdmission = defineCreateObjectAction({
  objectType: diskAdmission,
  apiName: "record-disk-admission",
  displayName: "Record Disk Admission",
  description: "Record whether a job was admitted against the volume floor.",
  primaryKeyOption: "userInput",
});
