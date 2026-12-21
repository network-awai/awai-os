// ADR state for this repository, controlled by the owner-gates evaluators (owner decision
// 2026-12-16: ADR state proposed / accepted / superseded / rejected moves only through
// deterministic acceptance conditions).
//
// docs/adr/adr-state.json is the registry. Every change goes through evaluateAdrTransition (state
// changes) or evaluateAdrRegistry (ADR identity: repo:path primary key, numbers never change).
// Commands default to VALIDATE_ONLY and print the decision; --execute writes the registry only
// when the decision is agent-autonomous-execute. Owner-reserved topics return requires-owner-gate
// and are not applied.
//
//   node adr-state.mts check
//   node adr-state.mts register --file docs/adr/<n>-<slug>.md --linear AWAI-1|none [--topics a,b] [--l1] [--execute]
//   node adr-state.mts transition --adr ADR-<n> --action propose-adr|accept-adr|reject-adr|supersede-adr
//        --ref <evidence ref> [--superseded-by ADR-<n>] [--unresolved-rule-conflicts 0] [--execute]

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyAdrTransition,
  checkAdrRegistry,
  loadOwnerGates,
  readPin,
  staleAdrContent,
  type AdrAction,
  type AdrStateEntry,
  type AdrStateRegistry,
  type OwnerGates,
} from "./owner-gates-runtime.mts";

export const REPO_SLUG = "network-awai/awai-os" as const;
const HERE = fileURLToPath(new URL(".", import.meta.url));
export const REPO_ROOT = join(HERE, "../../../..");
export const REGISTRY_FILE = "docs/adr/adr-state.json" as const;

export function readRegistry(root: string = REPO_ROOT): AdrStateRegistry {
  return JSON.parse(readFileSync(join(root, REGISTRY_FILE), "utf8")) as AdrStateRegistry;
}

export function writeRegistry(reg: AdrStateRegistry, root: string = REPO_ROOT): void {
  writeFileSync(join(root, REGISTRY_FILE), `${JSON.stringify(reg, null, 2)}\n`);
}

/** ADR number as written in the file name (`20261129-lineageos-build-base.md` -> `20261129`). */
export function adrNumberOf(file: string): string {
  const m = /^(\d{3,10})-/.exec(basename(file));
  if (!m) throw new Error(`${file}: ADR file names start with their number`);
  return m[1]!;
}

export function identityInput(reg: AdrStateRegistry, observedAt: string, newFile?: string) {
  return {
    entries: reg.adrs.map((a) => ({ repo: reg.repo, path: a.file, number: a.adrId.slice("ADR-".length), previousNumber: adrNumberOf(a.file) })),
    ...(newFile ? { newAdr: { repo: reg.repo, path: newFile, requestedNumber: undefined } } : {}),
    observedAt,
    secretsLogged: false,
    mutatesPort8788: false,
  };
}

export function checkAll(og: OwnerGates, reg: AdrStateRegistry, root: string = REPO_ROOT, now: Date = new Date()) {
  const problems = checkAdrRegistry(og, reg);
  if (reg.repo !== REPO_SLUG) problems.push(`repo must be ${REPO_SLUG}`);
  for (const a of reg.adrs) {
    if (a.adrId !== `ADR-${adrNumberOf(a.file)}`) problems.push(`${a.adrId}: id differs from the number in ${a.file}`);
  }
  for (const id of staleAdrContent(reg, (f) => readFileSync(join(root, f)))) problems.push(`${id}: file changed after its last decision; decide the new text again`);
  const identity = og.evaluateAdrRegistry(identityInput(reg, now.toISOString()), now);
  if (identity.decision !== "agent-autonomous-execute") problems.push(...identity.reasons.map((r) => `identity: ${r}`));
  return { ok: problems.length === 0, problems, identityDigest: identity.digest, adrs: reg.adrs.map((a) => ({ adrId: a.adrId, state: a.state })) };
}

export function register(og: OwnerGates, reg: AdrStateRegistry, file: string, linearKey: string, topics: string[], l1: boolean, now: Date = new Date()) {
  const number = adrNumberOf(file);
  // The file name carries the number, so the identity check runs on the registry with the new entry in it.
  const entry: AdrStateEntry = { adrId: `ADR-${number}`, file, linearKey, topics, requiresL1DeviceEvidence: l1, state: null, contentSha256: null, history: [] };
  const next: AdrStateRegistry = { ...reg, adrs: [...reg.adrs, entry] };
  const identity = og.evaluateAdrRegistry(identityInput(next, now.toISOString()), now);
  return { applied: identity.decision === "agent-autonomous-execute", decision: identity.decision, reasons: identity.reasons, digest: identity.digest, registry: identity.decision === "agent-autonomous-execute" ? next : reg };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "check";
  const execute = args.includes("--execute");
  const pin = readPin();
  let og: OwnerGates;
  try {
    og = await loadOwnerGates(undefined, pin);
  } catch (e) {
    console.log(JSON.stringify({ ok: false, phase: "VALIDATE_ONLY", code: "OWNER_GATES_UNAVAILABLE", reason: e instanceof Error ? e.message : String(e) }, null, 2));
    return 1;
  }
  const reg = readRegistry();
  const phase = execute ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY";
  if (cmd === "check") {
    const r = checkAll(og, reg);
    console.log(JSON.stringify({ ...r, ownerGates: og.OWNER_GATES_VERSION, pin: pin.commit }, null, 2));
    return r.ok ? 0 : 1;
  }
  if (cmd === "register") {
    const file = flag(args, "--file");
    const linear = flag(args, "--linear");
    if (!file || !linear) throw new Error("--file and --linear required");
    readFileSync(join(REPO_ROOT, file));
    const r = register(og, reg, file, linear === "none" ? "" : linear, (flag(args, "--topics") ?? "").split(",").filter(Boolean), args.includes("--l1"));
    if (execute && r.applied) writeRegistry(r.registry);
    console.log(JSON.stringify({ phase, applied: execute && r.applied, decision: r.decision, reasons: r.reasons, digest: r.digest }, null, 2));
    return r.applied ? 0 : 1;
  }
  if (cmd === "transition") {
    const adrId = flag(args, "--adr");
    const action = flag(args, "--action") as AdrAction | undefined;
    const ref = flag(args, "--ref");
    if (!adrId || !action || !ref) throw new Error("--adr, --action and --ref required");
    const entry = reg.adrs.find((a) => a.adrId === adrId);
    if (!entry) throw new Error(`unknown ${adrId}`);
    const conflicts = flag(args, "--unresolved-rule-conflicts");
    const r = applyAdrTransition(og, reg, {
      action,
      adrId,
      content: readFileSync(join(REPO_ROOT, entry.file)),
      observedAt: new Date().toISOString(),
      ref,
      unresolvedRuleConflicts: conflicts === undefined ? undefined : Number(conflicts),
      supersededBy: flag(args, "--superseded-by"),
    });
    if (execute && r.applied) writeRegistry(r.registry);
    console.log(JSON.stringify({ phase, applied: execute && r.applied, decision: r.decision, requiresOwner: r.requiresOwner, reasons: r.reasons, digest: r.digest }, null, 2));
    return r.applied ? 0 : 1;
  }
  console.error(`unknown command ${cmd}`);
  return 2;
}

function isDirect(): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirect()) process.exit(await main());
