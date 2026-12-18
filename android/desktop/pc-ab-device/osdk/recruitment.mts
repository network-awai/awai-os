// External user recruitment as an OSDK action (KOTOBA-154; owner decision 2026-12-16).
//
// The recruitment method is defined by west-manifest owner-gates-policy.mts
// (evaluateExternalUserRecruitment): owned channels only, explicit and withdrawable
// opt-in with a stated purpose and 1..365 days of retention, PII-free records, and
// data sent only to owned destinations. This module is the runtime caller:
//
//   define   evaluates a method definition (define-method) and returns its digest.
//   post     evaluates a recruitment post (publish-recruitment-post) against the
//            evaluated method digest; the post text must carry no contact data and
//            its claims must pass the AWAI-18 benchmark rule.
//   record   admits one participant record only with allowlisted PII-free fields.
//
// Every call is VALIDATE_ONLY unless --execute is given, and --execute is refused
// unless the evaluator returned agent-autonomous-execute. Contacting individuals
// and paid promotion are requiresOwner: true and are never executed here. The
// module publishes nothing to a network: an executed post is written as an
// approved post file plus a receipt for the channel's own publishing step.

import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadOwnerGates, sha256Hex, type OwnerGateResult, type OwnerGates } from "./owner-gates-runtime.mts";

export const RECRUITMENT_METHOD_SCHEMA = "awai-recruitment-method.v1" as const;
export const RECRUITMENT_RECEIPT_SCHEMA = "awai-recruitment-receipt.v1" as const;

export interface RecruitmentMethod {
  schema: typeof RECRUITMENT_METHOD_SCHEMA;
  programId: string;
  linearKey: string;
  channel: string;
  consent: { explicitOptIn: boolean; withdrawable: boolean; purposeStated: boolean; minimalRetentionDays: number };
  recordFields: string[];
  externalSendDestinations: string[];
  ownedDestinations: string[];
}

export type RecruitmentOperation = "define-method" | "publish-recruitment-post" | "contact-individual" | "paid-promotion";

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** Content digest of a method definition; a post must name this digest. */
export function methodDigest(m: RecruitmentMethod): string {
  return sha256Hex(stable(m));
}

export function recruitmentInput(
  m: RecruitmentMethod,
  operation: RecruitmentOperation,
  observedAt: string,
  extra: { postText?: string; methodDefinitionDigest?: string; recordFields?: string[] } = {},
): Record<string, unknown> {
  return {
    operation,
    channel: m.channel,
    consent: m.consent,
    recordFields: extra.recordFields ?? m.recordFields,
    externalSendDestinations: m.externalSendDestinations,
    ownedDestinations: m.ownedDestinations,
    ...(extra.postText !== undefined ? { postText: extra.postText } : {}),
    ...(extra.methodDefinitionDigest !== undefined ? { methodDefinitionDigest: extra.methodDefinitionDigest } : {}),
    observedAt,
    secretsLogged: false,
    mutatesPort8788: false,
  };
}

export interface RecruitmentDecision {
  phase: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
  operation: RecruitmentOperation;
  executable: boolean;
  gate: Pick<OwnerGateResult, "rule" | "decision" | "requiresOwner" | "reasons" | "digest">;
  methodDigest: string;
}

/** Evaluates one recruitment operation; execution is allowed only on agent-autonomous-execute. */
export function decideRecruitment(
  og: OwnerGates,
  m: RecruitmentMethod,
  operation: RecruitmentOperation,
  opts: { execute: boolean; observedAt?: string; postText?: string; recordFields?: string[]; now?: Date },
): RecruitmentDecision {
  const observedAt = opts.observedAt ?? new Date().toISOString();
  const md = methodDigest(m);
  const input = recruitmentInput(m, operation, observedAt, {
    postText: opts.postText,
    recordFields: opts.recordFields,
    methodDefinitionDigest: operation === "publish-recruitment-post" ? md : undefined,
  });
  const g = og.evaluateExternalUserRecruitment(input, opts.now);
  const executable = g.decision === "agent-autonomous-execute" && g.requiresOwner === false;
  return {
    phase: opts.execute && executable ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY",
    operation,
    executable,
    gate: { rule: g.rule, decision: g.decision, requiresOwner: g.requiresOwner, reasons: g.reasons, digest: g.digest },
    methodDigest: md,
  };
}

/** A participant record is admitted only when its own field names pass the PII-free allowlist. */
export function admitParticipantRecord(og: OwnerGates, m: RecruitmentMethod, record: Record<string, unknown>, opts: { observedAt?: string; now?: Date } = {}) {
  const d = decideRecruitment(og, m, "define-method", { execute: false, observedAt: opts.observedAt, recordFields: Object.keys(record), now: opts.now });
  return { admitted: d.executable, gate: d.gate };
}

export function receipt(d: RecruitmentDecision, extra: Record<string, unknown> = {}) {
  const base = { schema: RECRUITMENT_RECEIPT_SCHEMA, ...d, ...extra, recordedAt: new Date().toISOString(), authority: "assessment-only" };
  return { ...base, receiptDigest: sha256Hex(stable(base)) };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const methodFile = flag(args, "--method");
  if (!cmd || !["define", "post", "record"].includes(cmd) || !methodFile) {
    console.error("usage: recruitment.mts define|post|record --method FILE [--text FILE] [--record FILE] [--out DIR] [--execute]");
    process.exit(2);
  }
  const m = JSON.parse(readFileSync(methodFile, "utf8")) as RecruitmentMethod;
  if (m.schema !== RECRUITMENT_METHOD_SCHEMA) throw new Error(`method schema must be ${RECRUITMENT_METHOD_SCHEMA}`);
  const og = await loadOwnerGates();
  const execute = args.includes("--execute");
  const out = flag(args, "--out") ?? join(dirname(methodFile), ".recruitment");
  if (cmd === "record") {
    const record = JSON.parse(readFileSync(flag(args, "--record") ?? "", "utf8")) as Record<string, unknown>;
    const r = admitParticipantRecord(og, m, record);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.admitted ? 0 : 1);
  }
  const postText = cmd === "post" ? readFileSync(flag(args, "--text") ?? "", "utf8") : undefined;
  const d = decideRecruitment(og, m, cmd === "define" ? "define-method" : "publish-recruitment-post", { execute, postText });
  const r = receipt(d, postText !== undefined ? { postSha256: sha256Hex(postText) } : {});
  if (d.phase === "VALIDATE_AND_EXECUTE") {
    mkdirSync(out, { recursive: true });
    if (postText !== undefined) writeFileSync(join(out, `post-${r.receiptDigest.slice(0, 16)}.md`), postText);
    appendFileSync(join(out, "receipts.ndjson"), `${JSON.stringify(r)}\n`);
  }
  console.log(JSON.stringify(r, null, 2));
  process.exit(d.executable ? 0 : 1);
}

function isDirect(): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirect()) await main();
