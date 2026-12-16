// Runtime callers of the owner-gates evaluators (west-manifest owner-gates-policy.mts, owner
// decisions 2026-12-16, PRT prt-runtime-adoption).
//
// The evaluators live in west-manifest (private), so this public repo keeps only their sha256 pin
// (owner-gates-pin.json). loadOwnerGates() reads them from a west-manifest checkout
// (OWNER_GATES_POLICY_DIR, default ~/github/com-junkawasaki/west-manifest/<pin.path>), or the
// pinned commit's files from that checkout's repository when its branch has moved on, and refuses
// to load unless every pinned file matches byte for byte; a missing or different checkout fails
// closed, and callers stay in VALIDATE_ONLY. Two runtime paths call them here:
//
// 1. The owned-device runner. awai-pr-ci.mts runs PR checks on bare-metal KVM `gad`; before it
//    executes anything there it asks evaluateOwnedDeviceVerification whether the run is covered
//    by the standing owner approval for owned devices (registered device, compatibility checked,
//    image hash pinned, stop conditions defined). Anything but agent-autonomous-execute keeps the
//    run in VALIDATE_ONLY.
// 2. ADR state. docs/adr/adr-state.json holds each ADR's state (proposed / accepted / superseded /
//    rejected) and its transition history. A transition is applied only when evaluateAdrTransition
//    returns agent-autonomous-execute, and the record keeps the decision digest. Owner-reserved
//    ADR topics come back as requires-owner-gate and are never applied here.
//
// Records hold registry ids and digests only: no serials, secrets, screen or transcript data.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type AdrState = "proposed" | "accepted" | "superseded" | "rejected";
export type AdrAction = "propose-adr" | "accept-adr" | "supersede-adr" | "reject-adr";
export type OwnedDeviceOperation = "runtime-verification" | "device-acceptance" | "os-flash";
export type OwnerGateDecision = "agent-autonomous-execute" | "requires-owner-gate" | "fail-closed-block";

export interface OwnerGateResult {
  rule: string;
  decision: OwnerGateDecision;
  requiresOwner: boolean;
  reasons: string[];
  digest: string;
  [k: string]: unknown;
}

export interface L1DeviceRecord {
  recordId: string;
  adrId: string;
  deviceDecisionDigest: string;
  deviceDecision: OwnerGateDecision;
  deviceClass: string;
  observedAt: string;
  personalDataRecorded: boolean;
}

/** The evaluators this repo calls (west-manifest owner-gates-policy.mts). */
export interface OwnerGates {
  OWNER_GATES_VERSION: string;
  ADR_TRANSITIONS: Record<AdrAction, { from: AdrState | null; to: AdrState }>;
  evaluateOwnedDeviceVerification(input: Record<string, unknown>, now?: Date): OwnerGateResult;
  evaluateAdrTransition(input: Record<string, unknown>, now?: Date): OwnerGateResult;
  evaluateAdrRegistry(input: Record<string, unknown>, now?: Date): OwnerGateResult;
  evaluateExternalUserRecruitment(input: Record<string, unknown>, now?: Date): OwnerGateResult;
}

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHA256_HEX = /^[0-9a-f]{64}$/;

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// ---------------------------------------------------------------------------- pinned loader

export interface OwnerGatesPin {
  schema: "awai-owner-gates-pin.v1";
  source: string;
  commit: string;
  path: string;
  files: Record<string, string>;
}

export function readPin(file: string = join(HERE, "owner-gates-pin.json")): OwnerGatesPin {
  const pin = JSON.parse(readFileSync(file, "utf8")) as OwnerGatesPin;
  if (pin.schema !== "awai-owner-gates-pin.v1" || !/^[0-9a-f]{40}$/.test(pin.commit)) throw new Error("owner-gates pin: bad schema or commit");
  if (!pin.files["owner-gates-policy.mts"]) throw new Error("owner-gates pin: owner-gates-policy.mts missing");
  for (const [name, sum] of Object.entries(pin.files)) {
    if (!/^[\w.-]+\.mts$/.test(name) || !SHA256_HEX.test(sum)) throw new Error(`owner-gates pin: bad entry ${name}`);
  }
  return pin;
}

export function defaultPolicyDir(pin: OwnerGatesPin, env: NodeJS.ProcessEnv = process.env): string {
  return env.OWNER_GATES_POLICY_DIR ?? join(homedir(), "github/com-junkawasaki/west-manifest", pin.path);
}

/**
 * The pinned commit's files, read with `git show` from the checkout's repository into a fresh
 * temporary directory, so a checkout whose branch has moved on still serves the pinned evaluators.
 * Returns null when the commit or a file is not available.
 */
export function extractPinnedCommit(dir: string, pin: OwnerGatesPin): string | null {
  const top = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) return null;
  const out = mkdtempSync(join(tmpdir(), "owner-gates-"));
  for (const name of Object.keys(pin.files)) {
    const r = spawnSync("git", ["-C", top.stdout.trim(), "show", `${pin.commit}:${pin.path}/${name}`], { maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) return null;
    writeFileSync(join(out, name), r.stdout);
  }
  return out;
}

/** Problems with the checkout against the pin; empty when every pinned file matches. */
export function pinMismatches(dir: string, pin: OwnerGatesPin): string[] {
  const out: string[] = [];
  for (const [name, sum] of Object.entries(pin.files)) {
    let actual: string;
    try {
      actual = sha256Hex(readFileSync(join(dir, name)));
    } catch {
      out.push(`${name}: missing`);
      continue;
    }
    if (actual !== sum) out.push(`${name}: ${actual} (pinned ${sum})`);
  }
  return out;
}

/** Loads the evaluators only from a checkout that matches the pin; throws otherwise (fail closed). */
export async function loadOwnerGates(dir?: string, pin: OwnerGatesPin = readPin()): Promise<OwnerGates> {
  let root = dir ?? defaultPolicyDir(pin);
  let bad = pinMismatches(root, pin);
  if (bad.length > 0) {
    const pinned = extractPinnedCommit(root, pin);
    if (pinned && pinMismatches(pinned, pin).length === 0) {
      root = pinned;
      bad = [];
    }
  }
  if (bad.length > 0) throw new Error(`owner-gates checkout ${root} does not match pin ${pin.commit.slice(0, 12)}: ${bad.join("; ")}`);
  return (await import(pathToFileURL(join(root, "owner-gates-policy.mts")).href)) as OwnerGates;
}

// ---------------------------------------------------------------------------- owned-device runner

/** Owned-device registry entries the runners may use (registry ids, never serials). */
export const OWNED_DEVICE_REGISTRY: Readonly<Record<string, { deviceClass: string; images: ReadonlySet<string> }>> = {
  gad: { deviceClass: "gad-baremetal-kvm", images: new Set(["awai-local-noble:9a04f13b"]) },
};

/** Device identity; the serial is only ever a sha256 (raw serials are never read off the device). */
export interface DeviceIdentity {
  serialSha256: string;
  abi: string;
  imageSha256: string;
}

/** Inventory (棚卸し) record kept on the device's own state directory, never in this public repo. */
export interface DeviceInventory extends DeviceIdentity {
  inventoryId: string;
  accessChannel: "comet-q" | "lab-lan";
  inventoriedAt: string;
}

export interface RunnerDeviceInput {
  operation: OwnedDeviceOperation;
  deviceRegistryId: string;
  /** Image tag the runner starts (must be listed for the device in OWNED_DEVICE_REGISTRY). */
  imageTag: string;
  /** Content id of that image on the device (`sha256:<hex>` from `docker image inspect`). */
  imageId: string;
  /** The runner's toolchain probe passed on the device. */
  toolchainOk: boolean;
  /** Timeouts, memory/pid caps and teardown are defined for the run. */
  stopConditionsDefined: boolean;
  /** The device was reached on the Lab LAN segment (an address inside FLEET_SUBNETS). */
  onLabLan: boolean;
  /** Inventory record read from the device, null when none. */
  inventory: DeviceInventory | null;
  /** Identity read from the device for this run (serial sha256, ABI); the image hash comes from imageId. */
  observed: { serialSha256: string; abi: string };
  observedAt: string;
}

/** `uname -m` to the Android ABI names the evaluator uses. */
export function abiOf(machine: string): string {
  return ({ x86_64: "x86_64", amd64: "x86_64", aarch64: "arm64-v8a", arm64: "arm64-v8a", i686: "x86", riscv64: "riscv64" } as Record<string, string>)[machine] ?? machine;
}

export function evaluateRunnerDevice(og: OwnerGates, input: RunnerDeviceInput, now: Date = new Date()): OwnerGateResult {
  const entry = OWNED_DEVICE_REGISTRY[input.deviceRegistryId];
  const imageSha256 = input.imageId.startsWith("sha256:") ? input.imageId.slice("sha256:".length) : "";
  return og.evaluateOwnedDeviceVerification(
    {
      operation: input.operation,
      deviceClass: entry?.deviceClass ?? "unregistered",
      deviceRegistryId: input.deviceRegistryId,
      registeredOwnedDevice: entry !== undefined,
      compatibilityVerified: entry !== undefined && entry.images.has(input.imageTag) && input.toolchainOk,
      imageSha256,
      stopConditionsDefined: input.stopConditionsDefined,
      deviceAccess: {
        channel: input.inventory?.accessChannel ?? "lab-lan",
        onLabLan: input.onLabLan,
        ...(input.inventory ? { inventory: input.inventory } : {}),
        observed: { serialSha256: input.observed.serialSha256, abi: input.observed.abi, imageSha256 },
        observedAt: input.observedAt,
      },
      observedAt: input.observedAt,
      secretsLogged: false,
      mutatesPort8788: false,
      personalDataRecorded: false,
    },
    now,
  );
}

// ---------------------------------------------------------------------------- ADR state

export interface AdrHistoryEntry {
  action: AdrAction;
  from: AdrState | null;
  to: AdrState;
  contentSha256: string;
  decision: string;
  decisionDigest: string;
  observedAt: string;
  ref: string;
}

export interface AdrStateEntry {
  adrId: string;
  file: string;
  linearKey: string;
  topics: string[];
  requiresL1DeviceEvidence: boolean;
  state: AdrState | null;
  contentSha256: string | null;
  supersededBy?: string;
  history: AdrHistoryEntry[];
}

export interface AdrStateRegistry {
  schema: "awai-adr-state.v1";
  repo: string;
  adrs: AdrStateEntry[];
}

export interface AdrTransitionRequest {
  action: AdrAction;
  adrId: string;
  /** Bytes of the ADR file as it is being decided. */
  content: string | Buffer;
  observedAt: string;
  ref: string;
  l1Records?: L1DeviceRecord[];
  unresolvedRuleConflicts?: number;
  supersededBy?: string;
}

export interface AdrTransitionOutcome {
  applied: boolean;
  decision: string;
  requiresOwner: boolean;
  reasons: string[];
  digest: string;
  registry: AdrStateRegistry;
}

/** Evaluates one transition; returns a new registry with it applied only when the evaluator allows it. */
export function applyAdrTransition(og: OwnerGates, reg: AdrStateRegistry, req: AdrTransitionRequest, now: Date = new Date()): AdrTransitionOutcome {
  const entry = reg.adrs.find((a) => a.adrId === req.adrId);
  if (!entry) throw new Error(`unknown ADR ${req.adrId}: add it to the registry with state null first`);
  const contentSha256 = sha256Hex(req.content);
  const adr = {
    adrId: entry.adrId,
    state: entry.state,
    contentSha256,
    linearKey: entry.linearKey,
    repo: reg.repo,
    topics: entry.topics,
    requiresL1DeviceEvidence: entry.requiresL1DeviceEvidence,
  };
  const successor = req.supersededBy ? reg.adrs.find((a) => a.adrId === req.supersededBy) : undefined;
  const result = og.evaluateAdrTransition(
    {
      action: req.action,
      adr,
      l1Records: req.l1Records,
      unresolvedRuleConflicts: req.unresolvedRuleConflicts,
      supersededBy: req.supersededBy ? { adrId: req.supersededBy, state: successor?.state ?? null } : undefined,
      observedAt: req.observedAt,
      secretsLogged: false,
      mutatesPort8788: false,
    },
    now,
  );
  const applied = result.decision === "agent-autonomous-execute";
  if (!applied) {
    return { applied, decision: result.decision, requiresOwner: result.requiresOwner, reasons: result.reasons, digest: result.digest, registry: reg };
  }
  const t = og.ADR_TRANSITIONS[req.action];
  const next: AdrStateEntry = {
    ...entry,
    state: t.to,
    contentSha256,
    ...(req.action === "supersede-adr" ? { supersededBy: req.supersededBy } : {}),
    history: [
      ...entry.history,
      { action: req.action, from: t.from, to: t.to, contentSha256, decision: result.decision, decisionDigest: result.digest, observedAt: req.observedAt, ref: req.ref },
    ],
  };
  return {
    applied,
    decision: result.decision,
    requiresOwner: result.requiresOwner,
    reasons: result.reasons,
    digest: result.digest,
    registry: { ...reg, adrs: reg.adrs.map((a) => (a.adrId === req.adrId ? next : a)) },
  };
}

/** Structural check of a registry: states follow the recorded history and every applied step kept its digest. */
export function checkAdrRegistry(og: OwnerGates, reg: AdrStateRegistry): string[] {
  const problems: string[] = [];
  if (reg.schema !== "awai-adr-state.v1") problems.push("schema must be awai-adr-state.v1");
  const ids = new Set<string>();
  for (const a of reg.adrs) {
    if (!/^ADR-\d{3,10}$/.test(a.adrId)) problems.push(`${a.adrId}: id must be ADR-<digits>`);
    if (ids.has(a.adrId)) problems.push(`${a.adrId}: repeated`);
    ids.add(a.adrId);
    let state: AdrState | null = null;
    for (const h of a.history) {
      const t = og.ADR_TRANSITIONS[h.action];
      if (!t || t.from !== state || t.to !== h.to) problems.push(`${a.adrId}: ${h.action} from ${state ?? "<none>"} is not a legal step`);
      if (h.decision !== "agent-autonomous-execute" || !SHA256_HEX.test(h.decisionDigest)) problems.push(`${a.adrId}: ${h.action} lacks an approving decision digest`);
      state = h.to;
    }
    if (state !== a.state) problems.push(`${a.adrId}: state ${a.state ?? "<none>"} differs from its history (${state ?? "<none>"})`);
    if (a.history.length > 0 && a.contentSha256 !== a.history[a.history.length - 1]!.contentSha256) problems.push(`${a.adrId}: contentSha256 differs from its last decision`);
  }
  return problems;
}

/** ADRs whose file changed after their last decision (the decided text is no longer the text on disk). */
export function staleAdrContent(reg: AdrStateRegistry, read: (file: string) => Buffer): string[] {
  return reg.adrs.filter((a) => a.contentSha256 !== null && sha256Hex(read(a.file)) !== a.contentSha256).map((a) => a.adrId);
}
