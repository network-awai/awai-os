// Worktree and free-space supervision (tanaoroshi-supervisor), AWAI-4393. The rule is src/tanaoroshi/control.cljc and the
// executor is supervisor.mts; this says what they record. Recording never removes anything. Placement (FolderZone,
// WorktreePlacement, WorktreeCreation; codex:folder-worktree-ontology, Bot item 1334): the zone rules are placement.mts
// FOLDER_ZONES, and new or finished worktrees go only through create-worktree and finish-worktree (VALIDATE_ONLY first,
// VALIDATE_AND_EXECUTE only as a separate, audited run of placement.mts create --execute or supervisor.mts finish --execute).
// Ship (WorktreeShip; codex:mac-worktree-ship-ontology, Bot item 1339): a worktree's branch is pushed, its PR opened or
// reused, and merged only through push-worktree-branch, open-worktree-pr and merge-worktree-pr (executor supervisor/ship.mts;
// autonomous-pr-policy-v1: owned 4 orgs, checks green, mergeable, no unresolved threads, requiresOwner false, squash+delete-branch).
// The read-only Functions shipPlan, shipState and cleanupPlan (SHIP_FUNCTION_NAMES) say what comes next.
//   pnpm --dir ../../../android/desktop/pc-ab-device/osdk exec maker -i <this file> -o ontology.json
import { defineCreateObjectAction, defineLink, defineObject } from "@osdk/maker";

const string = { type: "string" } as const, timestamp = { type: "timestamp" } as const, integer = { type: "integer" } as const, double = { type: "double" } as const, boolean = { type: "boolean" } as const;
const nullable = { noNulls: false, noEmptyCollections: false } as const;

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
    /** Placement report of the same round (placement.mts report): folders outside their canonical zone, and hosts not seen. */
    migrateCandidates: integer, placementUnreachable: string,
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
  properties: { removalId: string, path: string, branch: string, head: string, evidencePath: string, removedAt: timestamp,
    /** finish-worktree: the host, repository and zone, the mode it ran in, what refused it (JSON list, empty when removed), and
     *  the SHA256SUMS file of the evidence it moved. */
    host: string, repository: string, zoneId: string, mode: string, removed: boolean, refusals: string, evidenceSums: string },
});

export const folderZone = defineObject({
  apiName: "FolderZone", displayName: "Folder Zone", pluralDisplayName: "Folder Zones",
  description: "Where one kind of folder belongs on one class of host (mac: this Mac and the Lab LAN Mac minis; gad). The rules are placement.mts FOLDER_ZONES; zone is the Zone vocabulary of consumers.mts.",
  primaryKeyPropertyApiName: "zoneId", titlePropertyApiName: "zoneId",
  properties: { zoneId: string,
    /** mac | gad */
    host: string,
    /** canonical-checkout | task-worktree | workspace | evidence | ... (consumers.mts Zone) */
    zone: string,
    /** canonical (new work goes here) | legacy (report, migrate, nothing new) | protected (leave) */
    status: string,
    /** ~ is the home folder, <x> one path segment. */
    rootPattern: string,
    /** JSON list: worktree | checkout | workspace | evidence | vm | build | scratch */
    allowedKinds: string,
    /** Whether create-worktree may put a new worktree here. */
    createWorktree: boolean,
    /** -1 when only the host-wide limits apply. */
    maxCount: integer, maxBytes: double, description: string },
});

export const worktreePlacement = defineObject({
  apiName: "WorktreePlacement", displayName: "Worktree Placement", pluralDisplayName: "Worktree Placements",
  description: "One worktree or task folder on one host in one reading, its zone and verdict (classifyPlacement), and where it is in its life.",
  primaryKeyPropertyApiName: "placementId", titlePropertyApiName: "path",
  properties: { placementId: string, readingId: string, host: string, repository: string, branch: string, path: string, zoneId: string, zone: string,
    /** canonical | legacy | protected | misplaced */
    status: string,
    /** ok | container | migrate | misplaced | protected */
    verdict: string,
    /** planned | listed | folder, or a supervisor stage: remove | merge | finish-pr | open-pr | push | commit | held */
    stage: string,
    /** merged | pushed | unpushed | unknown */
    shipState: string,
    agent: string, task: string, idleHours: integer,
    /** Why it must stay, or why create-worktree refused it; empty otherwise. */
    holdReason: string },
});

export const worktreeCreation = defineObject({
  apiName: "WorktreeCreation", displayName: "Worktree Creation", pluralDisplayName: "Worktree Creations",
  description: "One request to create a task worktree: the checks of create-worktree, the planned command, and, only after a separate VALIDATE_AND_EXECUTE run, its outcome.",
  primaryKeyPropertyApiName: "creationId", titlePropertyApiName: "path",
  properties: { creationId: string, requestedAt: timestamp, host: string, repository: string, branch: string, path: string, agent: string, task: string,
    /** VALIDATE_ONLY | VALIDATE_AND_EXECUTE */
    mode: string, valid: boolean,
    /** JSON lists: org-not-owned, non-canonical-path, zone-refuses, secret-path, path-exists, worktree-count-unknown, worktree-limit, free-space-unknown, disk-floor, bad-* */
    failures: string, warnings: string,
    /** JSON argv of the git command it would run. */
    command: string,
    /** planned | refused | executing | created | failed */
    outcome: string },
});

export const worktreeShip = defineObject({
  apiName: "WorktreeShip", displayName: "Worktree Ship", pluralDisplayName: "Worktree Ships",
  description: "One run of a ship action on one worktree (push its branch, open or reuse its PR, merge it): the checks against fresh facts, the one git or gh command, and what was read back. Rows go to worktree-ships.jsonl, before and after an execution.",
  primaryKeyPropertyApiName: "shipId", titlePropertyApiName: "path",
  properties: { shipId: string, readingId: string, placementId: string, at: timestamp, host: string, repository: string, branch: string, head: string, path: string, zoneId: string,
    /** VALIDATE_ONLY | VALIDATE_AND_EXECUTE */
    mode: string, valid: boolean, failures: string, warnings: string, remoteBranch: string,
    /** push-worktree-branch | open-worktree-pr | merge-worktree-pr */
    action: string,
    /** JSON argv of the one command it runs. */
    command: string, mergeCommit: string,
    prNumber: { ...integer, nullability: nullable }, prUrl: { ...string, nullability: nullable }, prState: string, mergedAt: { ...timestamp, nullability: nullable },
    /** planned | refused | executing | pushed | opened | reused | failed */
    outcome: string, auditedAt: timestamp },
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

export const provenanceReading = defineObject({
  apiName: "ProvenanceReading", displayName: "Provenance Reading", pluralDisplayName: "Provenance Readings",
  description: "How much of one volume's ledger has a known origin, by bytes and by entries, for one scan (AWAI-4392). Shares are empty when the ledger is empty. Files that were not opened are counted beside it, because their contents are not in the shares.",
  primaryKeyPropertyApiName: "provenanceReadingId", titlePropertyApiName: "volumeId",
  properties: { provenanceReadingId: string, volumeId: string, host: string, scannedAt: timestamp, entries: double, bytes: double,
    /** Any grade but unknown; more than a name; a record that names the file itself. 0 to 1. */
    knownByteShare: { ...double, nullability: nullable }, evidencedByteShare: { ...double, nullability: nullable }, recordedByteShare: { ...double, nullability: nullable },
    knownEntryShare: { ...double, nullability: nullable }, evidencedEntryShare: { ...double, nullability: nullable }, recordedEntryShare: { ...double, nullability: nullable },
    /** Places the scan could not read. */
    unreadable: integer,
    /** Disk images and encrypted files of 64 MiB or more whose contents no ledger holds. */
    unopenedFiles: integer, unopenedBytes: double },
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

export const evidenceArtifact = defineObject({
  apiName: 'EvidenceArtifact', displayName: 'Evidence Artifact', pluralDisplayName: 'Evidence Artifacts',
  description: 'One inventoried path inside an evidence root (evidence-ontology.mts, AWAI-4393), classed by physical bytes. Recording never removes anything; removal is evidence-clean VALIDATE_AND_EXECUTE only.',
  primaryKeyPropertyApiName: 'artifactId', titlePropertyApiName: 'path',
  properties: { artifactId: string, catalogAt: timestamp, path: string,
    artifactClass: string, physicalBytes: double, logicalBytes: double, isSparse: boolean, hardlinkCount: integer,
    sha256: { ...string, nullability: nullable }, contentGroupId: { ...string, nullability: nullable }, isDuplicate: boolean, canonicalPath: { ...string, nullability: nullable }, sourceWorktree: { ...string, nullability: nullable },
    disposalAction: string, reason: string, safe: boolean, mtimeMs: double },
});
export const evidenceDecision = defineObject({
  apiName: 'EvidenceDecision', displayName: 'Evidence Decision', pluralDisplayName: 'Evidence Decisions',
  description: 'One evidence-clean removal tombstone from evidence-decisions.jsonl (AWAI-4393): SHA-256, physical and logical bytes, canonical path when duplicate, action and reason, written before unlink. Freed space is the df delta in freedBytes, never sparse logical size.',
  primaryKeyPropertyApiName: 'decisionId', titlePropertyApiName: 'path',
  properties: { decisionId: string, at: timestamp, path: string, artifactClass: string,
    sha256: { ...string, nullability: nullable }, physicalBytes: double, logicalBytes: double,
    canonicalPath: { ...string, nullability: nullable }, action: string, reason: string, freedBytes: { ...double, nullability: nullable } },
});
export const evidenceArtifacts = defineLink({
  apiName: 'evidence-decision-artifacts', one: { object: evidenceDecision, metadata: { apiName: 'decision', displayName: 'Decision', pluralDisplayName: 'Decisions', visibility: 'NORMAL' } },
  toMany: { object: evidenceArtifact, metadata: { apiName: 'artifacts', displayName: 'Artifacts', pluralDisplayName: 'Artifacts', visibility: 'NORMAL' } }, manyForeignKeyProperty: 'artifactId' } as never);
export const recordEvidenceArtifact = defineCreateObjectAction({ objectType: evidenceArtifact, apiName: 'record-evidence-artifact', displayName: 'Record Evidence Artifact', primaryKeyOption: 'userInput', description: 'Record Evidence Artifact. Adds a record only.' });
export const recordEvidenceDecision = defineCreateObjectAction({ objectType: evidenceDecision, apiName: 'record-evidence-decision', displayName: 'Record Evidence Decision', primaryKeyOption: 'userInput', description: 'Record Evidence Decision. Adds a record only.' });
/** evidence-clean (supervisor.mts). VALIDATE_ONLY by default (evidence-audit): classifies every entry, dedupes inside the hash budget, writes the catalog. VALIDATE_AND_EXECUTE (evidence-clean --apply) re-verifies each candidate live, writes the tombstone first, unlinks, and records df-measured freedBytes. */
export const cleanEvidence = defineCreateObjectAction({ objectType: evidenceDecision, apiName: 'clean-evidence', displayName: 'Clean Evidence', primaryKeyOption: 'userInput',
  description: 'cleanEvidence (evidence-ontology.mts + supervisor.mts evidence-clean). Removes only regenerable build output, exact SHA-256 duplicates and idle superseded fixtures behind tombstones; key material, encrypted archives, audit evidence and unknown classes are protected or owner-review and never removed.' });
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
export const readingPlacements = link("supervision-reading-placements", worktreePlacement, "placements");
export const readingShips = link("supervision-reading-ships", worktreeShip, "ships");
export const zonePlacements = defineLink({
  apiName: "folder-zone-placements", one: { object: folderZone, metadata: { apiName: "folderZone", displayName: "Folder Zone", pluralDisplayName: "Folder Zones", visibility: "NORMAL" } },
  toMany: { object: worktreePlacement, metadata: { apiName: "placements", displayName: "Placements", pluralDisplayName: "Placements", visibility: "NORMAL" } }, manyForeignKeyProperty: "zoneId" } as never);
export const placementShips = defineLink({
  apiName: "worktree-placement-ships", one: { object: worktreePlacement, metadata: { apiName: "placement", displayName: "Placement", pluralDisplayName: "Placements", visibility: "NORMAL" } },
  toMany: { object: worktreeShip, metadata: { apiName: "ships", displayName: "Ships", pluralDisplayName: "Ships", visibility: "NORMAL" } }, manyForeignKeyProperty: "placementId" } as never);

const record = (objectType: any, apiName: string, displayName: string) => defineCreateObjectAction({ objectType, apiName, displayName, description: `${displayName}. Adds a record only.`, primaryKeyOption: "userInput" });
export const recordReading = record(supervisionReading, "record-supervision-reading", "Record Supervision Reading");
export const recordDisk = record(diskReading, "record-disk-reading", "Record Disk Reading");
export const recordWorktree = record(supervisedWorktree, "record-supervised-worktree", "Record Supervised Worktree");
export const recordRemoval = record(worktreeRemoval, "record-worktree-removal", "Record Worktree Removal");
export const recordActivity = record(activityReading, "record-activity-reading", "Record Activity Reading");
export const recordUse = record(activityUse, "record-activity-use", "Record Activity Use");
export const recordVolume = record(diskVolume, "record-disk-volume", "Record Disk Volume");
export const recordProvenance = record(provenanceReading, "record-provenance-reading", "Record Provenance Reading");
export const recordConsumer = record(diskConsumer, "record-disk-consumer", "Record Disk Consumer");
export const recordSecondCopy = record(evidenceSecondCopy, "record-evidence-second-copy", "Record Evidence Second Copy");
export const recordZone = record(folderZone, "record-folder-zone", "Record Folder Zone");
export const recordPlacement = record(worktreePlacement, "record-worktree-placement", "Record Worktree Placement");
export const recordCreation = record(worktreeCreation, "record-worktree-creation", "Record Worktree Creation");
export const recordShip = record(worktreeShip, "record-worktree-ship", "Record Worktree Ship");
/** The development lifecycle. Each adds its record; the git work is done only by the executor named in the description. */
export const createWorktree = defineCreateObjectAction({ objectType: worktreeCreation, apiName: "create-worktree", displayName: "Create Worktree", primaryKeyOption: "userInput",
  description: "createWorktree (placement.mts planCreateWorktree). VALIDATE_ONLY by default: owned org, canonical path, worktree limit (30 at most), disk floor (30 GiB), no secret path; records the plan. git worktree add runs only in a separate VALIDATE_AND_EXECUTE run (placement.mts create --execute) that validates again with fresh facts and is audited." });
export const finishWorktree = defineCreateObjectAction({ objectType: worktreeRemoval, apiName: "finish-worktree", displayName: "Finish Worktree", primaryKeyOption: "userInput",
  description: "finishWorktree (supervisor.mts finish). Rechecks shipped, clean, idle, no running process and no key material; VALIDATE_ONLY records the refusals; VALIDATE_AND_EXECUTE removes the worktree through collect, moving evidence with SHA-256 sums to ~/github/workspaces/worktree-evidence/<repo>/<task>." });
export const pushWorktreeBranch = defineCreateObjectAction({ objectType: worktreeShip, apiName: "push-worktree-branch", displayName: "Push Worktree Branch", primaryKeyOption: "userInput",
  description: "executeShip push (ship.mts). VALIDATE_ONLY by default: rechecks owned org, archived/disabled repo, canonical zone, clean tracked state (untracked .agent-output and logs are not pushed and do not dirty), no secret paths in the commit range, non-detached non-default branch, remote branch state and no running process except a bounded caller-worktree self-ship exemption; records the plan and runs nothing. VALIDATE_AND_EXECUTE (--execute --head <validated head>) revalidates with fresh facts, pushes exactly that branch, verifies the remote ref equals head, and audits before and after in worktree-ships.jsonl." });
export const openWorktreePr = defineCreateObjectAction({ objectType: worktreeShip, apiName: "open-worktree-pr", displayName: "Open Worktree PR", primaryKeyOption: "userInput",
  description: "executeShip open-pr (ship.mts). VALIDATE_ONLY by default. VALIDATE_AND_EXECUTE requires the branch already on origin at the recorded head, reuses an existing open PR for that head, creates at most one PR, verifies headRefOid equals head, and records number, url, state and head in worktree-ships.jsonl." });
export const mergeWorktreePr = defineCreateObjectAction({ objectType: worktreeShip, apiName: "merge-worktree-pr", displayName: "Merge Worktree PR", primaryKeyOption: "userInput",
  description: "executeShip merge (ship.mts; autonomous-pr-policy-v1). VALIDATE_ONLY by default prechecks archived/disabled repo, owned org, checks green, mergeable, no unresolved review threads, non-draft, head pinned. VALIDATE_AND_EXECUTE runs gh pr merge --squash --delete-branch --match-head-commit <head>, never --admin, reads the PR back MERGED, and audits to worktree-ships.jsonl. requiresOwner false." });
export const SHIP_ACTION_NAMES = ["push-worktree-branch", "open-worktree-pr", "merge-worktree-pr"];
export const SHIP_FUNCTION_NAMES = ["shipPlan", "shipState", "cleanupPlan"];
