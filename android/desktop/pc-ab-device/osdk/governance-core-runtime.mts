// Shared governance interfaces (west-manifest oac/governance-core.kotoba, codex:awai-network-oac-wave3).
//
// decision-ontology results (decide.mts Result) implement gov/GovernorDecision. The interfaces are
// declared once in west-manifest (private); this public repo keeps only their sha256 pin
// (governance-core-pin.json), like owner-gates-pin.json. loadGovernanceCore() reads the module from a
// west-manifest checkout (GOVERNANCE_CORE_DIR, default ~/github/com-junkawasaki/west-manifest/<pin.path>),
// or the pinned commit's files from that checkout's repository when its branch has moved on, and refuses to
// load unless every pinned file matches byte for byte (fail closed). A verdict is assessment-only.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Result } from "./decide.mts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHA256_HEX = /^[0-9a-f]{64}$/;
const sha256 = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");

/** gov/GovernorDecision (governance-core.kotoba); the key set is checked against the pinned module. */
export interface GovernorDecision {
  readonly decision: string;
  readonly evaluatedAt: string;
  readonly digest: string;
  readonly requiresOwner: boolean;
  readonly reasons: readonly string[];
  readonly authority: "assessment-only";
}

export interface GovernanceCorePin {
  schema: "awai-governance-core-pin.v1";
  source: string;
  commit: string;
  path: string;
  files: Record<string, string>;
}

export function readGovernanceCorePin(file: string = join(HERE, "governance-core-pin.json")): GovernanceCorePin {
  const pin = JSON.parse(readFileSync(file, "utf8")) as GovernanceCorePin;
  if (pin.schema !== "awai-governance-core-pin.v1" || !/^[0-9a-f]{40}$/.test(pin.commit)) throw new Error("governance-core pin: bad schema or commit");
  if (!pin.files["governance-core.kotoba"]) throw new Error("governance-core pin: governance-core.kotoba missing");
  for (const [name, sum] of Object.entries(pin.files)) {
    if (!/^[\w./-]+\.(kotoba|mts)$/.test(name) || name.includes("..") || !SHA256_HEX.test(sum)) throw new Error(`governance-core pin: bad entry ${name}`);
  }
  return pin;
}

export function governanceCoreMismatches(dir: string, pin: GovernanceCorePin): string[] {
  const out: string[] = [];
  for (const [name, sum] of Object.entries(pin.files)) {
    let actual: string;
    try {
      actual = sha256(readFileSync(join(dir, name)));
    } catch {
      out.push(`${name}: missing`);
      continue;
    }
    if (actual !== sum) out.push(`${name}: ${actual} (pinned ${sum})`);
  }
  return out;
}

function extractPinned(dir: string, pin: GovernanceCorePin): string | null {
  // The pinned directory may not exist yet on a checkout whose branch is behind the pin: use the nearest existing parent.
  let base = dir;
  while (!existsSync(base) && dirname(base) !== base) base = dirname(base);
  const top = spawnSync("git", ["-C", base, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) return null;
  const out = mkdtempSync(join(tmpdir(), "governance-core-"));
  for (const name of Object.keys(pin.files)) {
    const r = spawnSync("git", ["-C", top.stdout.trim(), "show", `${pin.commit}:${pin.path}/${name}`], { maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) return null;
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), r.stdout);
  }
  return out;
}

export interface GovernanceCore {
  commit: string;
  /** camelCase property names of a governance-core interface (including :extends). */
  interfaceProperties(name: string): string[];
}

/** Loads the pinned module from a matching checkout; throws otherwise (fail closed). */
export function loadGovernanceCore(dir?: string, pin: GovernanceCorePin = readGovernanceCorePin()): GovernanceCore {
  let root = dir ?? process.env.GOVERNANCE_CORE_DIR ?? join(homedir(), "github/com-junkawasaki/west-manifest", pin.path);
  let bad = governanceCoreMismatches(root, pin);
  if (bad.length > 0) {
    const pinned = extractPinned(root, pin);
    if (pinned && governanceCoreMismatches(pinned, pin).length === 0) {
      root = pinned;
      bad = [];
    }
  }
  if (bad.length > 0) throw new Error(`governance-core checkout ${root} does not match pin ${pin.commit.slice(0, 12)}: ${bad.join("; ")}`);
  const src = readFileSync(join(root, "governance-core.kotoba"), "utf8");
  const props = (name: string): string[] => {
    const m = new RegExp(`\\(interface :gov/${name}\\s+\\(:extends \\[([^\\]]*)\\]\\)\\s+\\(:properties \\[([^\\]]*)\\]\\)`).exec(src);
    if (!m) throw new Error(`governance-core: interface ${name} not found`);
    const own = m[2]!.trim().split(/\s+/).filter(Boolean).map((k) => k.slice(k.indexOf("/") + 1).replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase()));
    return [...m[1]!.trim().split(/\s+/).filter(Boolean).flatMap((p) => props(p.slice(p.indexOf("/") + 1))), ...own];
  };
  return { commit: pin.commit, interfaceProperties: props };
}

/**
 * gov/GovernorDecision view of a decision-ontology result. The owner is required while the question is not
 * decided and the recommended path needs owner approvals, or when a rule blocks it; agents never substitute
 * owner consent.
 */
export function toGovernorDecision(r: Result, evaluatedAt: string): GovernorDecision {
  const best = r.ranking.find((s) => s.optionId === r.recommendedOptionId) ?? r.ranking[0];
  const requiresOwner = r.status === "rule-blocked" || (r.status !== "decided" && (best?.ownerApprovals ?? 0) > 0);
  const stable = JSON.stringify({ questionId: r.questionId, issueKey: r.issueKey, status: r.status, recommendedOptionId: r.recommendedOptionId, choice: r.choice?.optionId ?? null, ruleViolations: r.ruleViolations });
  return {
    decision: r.status,
    evaluatedAt,
    digest: sha256(`${evaluatedAt}\n${stable}`),
    requiresOwner,
    reasons: [r.rationale, ...r.ruleViolations].filter((x) => x.length > 0),
    authority: "assessment-only",
  };
}
