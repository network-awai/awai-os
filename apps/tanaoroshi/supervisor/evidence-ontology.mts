// Artifact & Evidence Ontology (AWAI-4393, linked AWAI-4392, Bot item 1513).
// Recording classifies; classifyEvidence decides disposal, closed on missing data.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export type ArtifactClass = 'audit-evidence' | 'build-output' | 'vm-fixture-image' | 'package-artifact' | 'model-weight' | 'encrypted-archive' | 'key-material' | 'unknown';
export type DisposalAction = 'delete-regenerable' | 'deduplicate-keep-one' | 'delete-superseded-fixture' | 'keep-audit-evidence' | 'protect-key-or-active' | 'protect-encrypted-unknown' | 'owner-review';
export type EvidenceEntry = { path: string; artifactClass: ArtifactClass; physicalBytes: number; logicalBytes: number; isSparse: boolean; hardlinkCount: number; sha256: string | null; contentGroupId: string | null; isDuplicate: boolean; canonicalPath: string | null; sourceWorktree: string | null; disposalAction: DisposalAction; reason: string; safe: boolean; mtimeMs: number; };
const GiB = 1024 ** 3;
export const HASH_MIN_BYTES = 1 << 20;
export const HASH_MAX_BYTES = 8 * GiB;
export const HASH_MAX_FILES = 2048;

export function isKeyMaterial(path: string): boolean {
  const base = path.split('/').pop() ?? path;
  if (/(^|\/)(\.ssh|\.gnupg|\.aws|\.kube|\.password-store|\.awai-signing)(\/|$)/.test(path)) return true;
  if (/(keystore|secret)/i.test(base)) return true;
  if (/\.(p12|pfx|key|pem|pk8|jks|kdbx|age-key)$/i.test(base)) return true;
  if (/^id_(rsa|ed25519|ecdsa|dsa)/.test(base)) return true;
  if (/^\.env/.test(base)) return true;
  return false;
}
export function isEncryptedArchive(path: string): boolean { return /\.(age|enc|gpg|asc)$/i.test(path); }
/** Hard-protected live directories (2026-12-21 urgent handoff, chat 4791e3e7). Never delete, move, clean, or commit-push.
 * ~/.Trash is never emptied or scanned for removal. The four ~/github/workspaces/claude/* roots and the run folder of gad below hold
 * live signing ledgers and fleet state; exact-path match only, so sibling folders stay classifiable. */
export const HARD_PROTECTED_ROOTS = ['~/.Trash', '~/github/workspaces/claude/awai-sign-publish-audit', '~/github/workspaces/claude/awai-signing-ledger', '~/github/workspaces/claude/awai-fleet-ops', '~/github/workspaces/claude/awai-comet-kvm-pilot', '~/.local/state/awai-fleet-ops'] as const;
const HARD_PROTECTED_RE = /^~\/(\.Trash|\.local\/state\/awai-fleet-ops|github\/workspaces\/claude\/(awai-sign-publish-audit|awai-signing-ledger|awai-fleet-ops|awai-comet-kvm-pilot))(\/|$)/;
export function isHardProtected(path: string): boolean {
  const p = path.replace(/\/$/, '');
  const tilde = p.replace(/^\/(?:Users|home)\/[^/]+/, '~');
  return HARD_PROTECTED_RE.test(tilde) || HARD_PROTECTED_RE.test(p);
}
export function hardProtectedReason(path: string): string | null {
  if (!isHardProtected(path)) return null;
  return path.includes('.Trash') ? 'hard-protected: ~/.Trash is never emptied or cleaned' : 'hard-protected live directory (signing ledger / fleet ops)';
}
const BUILD_SUFFIX = /\.(rlib|rmeta|o|a|so|dylib|pdb)$/;
const BUILD_DIRS = /(^|\/)(target|node_modules|__pycache__|\.pytest_cache|\.wrangler|superseded-build-inputs|\.next|build-work|out)(\/|$)/;
const VM_SUFFIX = /\.(raw|qcow2|img|vmdk|ext4|btrfs|iso|sparseimage|dmg)$/i;
const PACKAGE_SUFFIX = /\.(apk|zip|tar|tgz|bz2|xz|zst|squashfs|deb|rpm)$/i;
const MODEL_SUFFIX = /\.(gguf|safetensors|onnx)$/i;
const AUDIT_SUFFIX = /\.(json|jsonl|log|md|txt|tsv|csv|sha256|sha512)$/i;
const AUDIT_NAMES = new Set(['SHA256SUMS', 'SOURCE.txt', 'MANIFEST.tsv', 'manifest.tsv']);
const CERT_SUFFIX = /\.(crt|cer|der|pub)$/i;
const SHOT_SUFFIX = /\.(png|jpg|jpeg|gif|webp|heic)$/i;

export function sourceWorktreeOf(path: string): string | null {
  const m = path.match(/\/workspaces\/worktree-evidence\/(.+)$/);
  return m ? m[1].split('/').slice(0, 2).join('/') : null;
}
export function classifyArtifact(path: string): { artifactClass: ArtifactClass; reason: string } {
  const base = path.split('/').pop() ?? path;
  if (isHardProtected(path)) return { artifactClass: 'key-material', reason: hardProtectedReason(path) ?? 'hard-protected live directory' };
  if (isKeyMaterial(path)) return { artifactClass: 'key-material', reason: 'key material by name' };
  if (CERT_SUFFIX.test(base)) return { artifactClass: 'key-material', reason: 'certificate or public-key material' };
  if (isEncryptedArchive(path)) return { artifactClass: 'encrypted-archive', reason: 'encrypted archive, plaintext unknown' };
  if (AUDIT_NAMES.has(base) || AUDIT_SUFFIX.test(base)) return { artifactClass: 'audit-evidence', reason: 'audit receipt, manifest, log or note' };
  if (SHOT_SUFFIX.test(base)) return { artifactClass: 'audit-evidence', reason: 'screenshot evidence' };
  if (MODEL_SUFFIX.test(base)) return { artifactClass: 'model-weight', reason: 'model weight file' };
  if (BUILD_DIRS.test(path)) return { artifactClass: 'build-output', reason: 'regenerable build directory' };
  if (BUILD_SUFFIX.test(base)) return { artifactClass: 'build-output', reason: 'compiler output suffix' };
  if (VM_SUFFIX.test(base)) return { artifactClass: 'vm-fixture-image', reason: 'VM or disk fixture image' };
  if (PACKAGE_SUFFIX.test(base)) return { artifactClass: 'package-artifact', reason: 'package or OTA artifact' };
  if (/\/models?(\/|$)/.test(path) || /huggingface/i.test(path)) return { artifactClass: 'model-weight', reason: 'model directory' };
  return { artifactClass: 'unknown', reason: 'no class rule matched' };
}

export function classifyEvidence(e: EvidenceEntry, nowMs: number): EvidenceEntry {
  const ageDays = (nowMs - e.mtimeMs) / 864e5;
  const done = (disposalAction: DisposalAction, reason: string, safe: boolean): EvidenceEntry => ({ ...e, disposalAction, reason: e.reason ? e.reason + '; ' + reason : reason, safe });
  if (isHardProtected(e.path)) return done('protect-key-or-active', hardProtectedReason(e.path) ?? 'hard-protected live directory', false);
  if (e.artifactClass === 'key-material') return done('protect-key-or-active', 'key material is never removed by evidence-clean', false);
  if (e.artifactClass === 'encrypted-archive') return done('protect-encrypted-unknown', 'encrypted archive without a verified decrypt or owner decision', false);
  if (e.artifactClass === 'audit-evidence') return done('keep-audit-evidence', 'audit evidence is kept', false);
  if (e.isDuplicate && e.canonicalPath && e.sha256) return done('deduplicate-keep-one', 'exact SHA-256 duplicate of ' + e.canonicalPath, true);
  if (e.artifactClass === 'build-output') {
    if (e.physicalBytes <= 0) return done('owner-review', 'build output with no measured physical bytes', false);
    return done('delete-regenerable', 'regenerable compiler or package-manager output', true);
  }
  if (e.artifactClass === 'vm-fixture-image' || e.artifactClass === 'package-artifact') {
    const base = e.path.split('/').pop() ?? e.path;
    if (/(signed|release|factory|target-files|vbmeta|avb|uki|shipment|-ota\b|\.ota\b)/i.test(base)) return done('owner-review', 'signed or release fixture stays', false);
    if (!Number.isFinite(ageDays) || ageDays < 7) return done('owner-review', 'fixture under 7 days old', false);
    if (e.hardlinkCount > 1) return done('owner-review', 'fixture has another hard link', false);
    return done('delete-superseded-fixture', 'idle fixture, SHA-256 tombstone required before removal', true);
  }
  if (e.artifactClass === 'model-weight') return done('owner-review', 'model weight: exact duplicate only, else owner decision', false);
  return done('owner-review', 'unknown class: owner review', false);
}

export async function dedupeEntries(entries: EvidenceEntry[], hash: (p: string) => Promise<string>, opts: { maxBytes?: number; maxFiles?: number } = {}): Promise<EvidenceEntry[]> {
  const maxBytes = opts.maxBytes ?? HASH_MAX_BYTES, maxFiles = opts.maxFiles ?? HASH_MAX_FILES;
  const bySize = new Map<number, EvidenceEntry[]>();
  for (const e of entries) {
    if (e.logicalBytes < HASH_MIN_BYTES) continue;
    if (e.artifactClass === 'audit-evidence' || e.artifactClass === 'key-material' || e.artifactClass === 'encrypted-archive') continue;
    bySize.set(e.logicalBytes, [...(bySize.get(e.logicalBytes) ?? []), e]);
  }
  let spent = 0, hashed = 0;
  const groups = new Map<string, EvidenceEntry[]>();
  for (const pair of [...bySize.entries()].sort((a, b) => a[0] - b[0])) {
    const size = pair[0], members = pair[1];
    if (members.length < 2) continue;
    for (const m of [...members].sort((a, b) => a.path.localeCompare(b.path))) {
      if (spent + size > maxBytes || hashed >= maxFiles) continue;
      try { const sha = await hash(m.path); if (!/^[0-9a-f]{64}$/.test(sha)) continue; spent += size; hashed++; m.sha256 = sha; groups.set(sha, [...(groups.get(sha) ?? []), m]); } catch { }
    }
  }
  for (const pair of groups) {
    const sha = pair[0], members = pair[1];
    if (members.length < 2) continue;
    const sorted = [...members].sort((a, b) => a.path.localeCompare(b.path));
    const canonical = sorted[0].path;
    for (const m of sorted) { m.contentGroupId = 'sha256:' + sha.slice(0, 16); if (m.path !== canonical) { m.isDuplicate = true; m.canonicalPath = canonical; } }
  }
  return entries;
}
export function sha256File(file: string): Promise<string> {
  return new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(file).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); });
}
export async function boundedDigest(file: string, logicalBytes: number): Promise<{ sha256: string | null; digestMethod: string }> {
  if (logicalBytes <= 64 * 1024 * 1024) return { sha256: await sha256File(file).catch(() => null), digestMethod: 'full-sha256' };
  const { openSync, readSync, closeSync } = await import('node:fs');
  const WINDOW = 1024 * 1024;
  const starts = [0, Math.max(0, Math.floor(logicalBytes / 2) - WINDOW / 2), Math.max(0, logicalBytes - WINDOW)];
  const h = createHash('sha256');
  h.update('bounded-size:' + logicalBytes + ':');
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(WINDOW);
    for (const off of starts) { const n = readSync(fd, buf, 0, WINDOW, off); h.update(String(off) + ':'); h.update(buf.subarray(0, n)); }
    return { sha256: h.digest('hex'), digestMethod: 'sampled-head-mid-tail-1MiB' };
  } catch { return { sha256: null, digestMethod: 'sampled-head-mid-tail-1MiB' }; } finally { if (fd !== null) try { closeSync(fd); } catch { } }
}

export const DESIGN_CRITERIA_SET_ID = 'design-default@2026-12-18.2' as const;
export const DESIGN_CRITERIA = [
  { id: 'verified-goal-throughput', weight: 4 },
  { id: 'reversibility', weight: 3 },
  { id: 'canonical-source-alignment', weight: 3 },
  { id: 'impact-containment', weight: 2 },
  { id: 'operational-simplicity', weight: 1 },
  { id: 'cost-performance', weight: 3 },
] as const;
export type DesignCriterionId = (typeof DESIGN_CRITERIA)[number]['id'];
export type DesignOption = { id: string; title: string };
export type DesignScore = { optionId: string; criterionId: DesignCriterionId; score: number; evidence: string[] };
export type DesignDecision = { decisionId: string; question: string; scope: string; criteriaSetId: typeof DESIGN_CRITERIA_SET_ID; options: DesignOption[]; scores: DesignScore[]; totals: Record<string, number>; winner: string | null; tie: boolean; observedAt: string; inputsDigest: string; requiresOwner: boolean; };
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + stableJson(o[k])).join(',') + '}';
}
export function designInputsDigest(input: { decisionId: string; question: string; scope: string; criteriaSetId: string; options: DesignOption[]; scores: DesignScore[]; hold: boolean }): string {
  return createHash('sha256').update(stableJson({ criteriaSetId: input.criteriaSetId, criteria: DESIGN_CRITERIA, decisionId: input.decisionId, question: input.question, scope: input.scope, options: input.options, scores: input.scores, hold: input.hold })).digest('hex');
}
export function classifyGate(optionId: string): { requiresOwner: boolean; reason: string } {
  if (optionId === 'classify-then-tombstone' || optionId === 'regenerable-only' || optionId === 'duplicates-only') return { requiresOwner: false, reason: 'owned evidence roots, tombstone plus df freedBytes' };
  return { requiresOwner: true, reason: 'unknown or destructive disposal option fails closed to the owner' };
}
export const routeGate = classifyGate;
export function evaluateDesignDecision(input: { decisionId: string; question: string; scope: string; options: DesignOption[]; scores: DesignScore[]; hold: boolean; observedAt: string }): DesignDecision {
  const weights = new Map<string, number>(DESIGN_CRITERIA.map((c) => [c.id, c.weight]));
  const totals: Record<string, number> = {};
  for (const o of input.options) {
    let sum = 0;
    for (const c of DESIGN_CRITERIA) {
      const s = input.scores.find((x) => x.optionId === o.id && x.criterionId === c.id);
      if (!s || !Number.isFinite(s.score)) throw new Error('missing score ' + o.id + '/' + c.id);
      sum += s.score * (weights.get(c.id) ?? 0);
    }
    totals[o.id] = sum;
  }
  const ranked = [...input.options].sort((a, b) => (totals[b.id] ?? 0) - (totals[a.id] ?? 0));
  const top = ranked[0]; const second = ranked[1];
  const tie = !!second && totals[top.id] === totals[second.id];
  return { decisionId: input.decisionId, question: input.question, scope: input.scope, criteriaSetId: DESIGN_CRITERIA_SET_ID, options: input.options, scores: input.scores, totals, winner: tie ? null : top.id, tie, observedAt: input.observedAt, inputsDigest: designInputsDigest({ decisionId: input.decisionId, question: input.question, scope: input.scope, criteriaSetId: DESIGN_CRITERIA_SET_ID, options: input.options, scores: input.scores, hold: input.hold }), requiresOwner: tie || classifyGate(tie ? '' : top.id).requiresOwner };
}
const score6 = (optionId: string, values: readonly number[], evidence: readonly string[][]): DesignScore[] => DESIGN_CRITERIA.map((c, i) => ({ optionId, criterionId: c.id, score: values[i], evidence: [...evidence[i]] }));
export function disposalDesignDecision(observedAt: string): DesignDecision {
  const options: DesignOption[] = [
    { id: 'classify-then-tombstone', title: 'classify all evidence, tombstone removals, df-measured freedBytes' },
    { id: 'regenerable-only', title: 'remove compiler output only, keep every duplicate and fixture' },
    { id: 'delete-everything', title: 'remove everything large from the evidence roots' },
  ];
  const scores: DesignScore[] = [
    ...score6('classify-then-tombstone', [5, 4, 5, 4, 3, 5], [
      ['29 GiB free on / at sweep start; regenerable, duplicate and idle-fixture classes cover the physical bulk'],
      ['each removal writes a SHA-256 tombstone before unlink; canonical copy kept for duplicates'],
      ['single canonical .mts ontology in apps/tanaoroshi/supervisor, VALIDATE_ONLY to VALIDATE_AND_EXECUTE'],
      ['owned evidence roots only; key-material and encrypted classes excluded'],
      ['one audit and one clean command beside collect and decide; no new service'],
      ['no spend; frees physical bytes measured by df, sparse logical size never counted'],
    ]),
    ...score6('regenerable-only', [3, 5, 4, 5, 5, 3], [
      ['frees compiler output but leaves duplicate squashfs, APK and zip copies'],
      ['smallest blast radius; nothing non-regenerable is touched'],
      ['same canonical module, narrower rule'],
      ['owned evidence roots only; fixtures and duplicates stay for owner review'],
      ['simplest rule to operate'],
      ['no spend; leaves duplicate and fixture physical bytes on a 29 GiB-free disk'],
    ]),
    ...score6('delete-everything', [2, 0, 1, 0, 2, 1], [
      ['space returns fast but unique audit evidence and the protected .age blob would be destroyed unverified'],
      ['irreversible: no tombstone restores a deleted unique fixture'],
      ['deletes the canonical evidence store the ontology exists to describe'],
      ['reaches key material, encrypted archives and unique source'],
      ['one blunt command, no classification'],
      ['no spend, but the cost is unrecoverable evidence loss'],
    ]),
  ];
  return evaluateDesignDecision({ decisionId: 'awai-4393-evidence-disposal', question: 'How should Tanaoroshi dispose of mixed evidence roots on a 29 GiB-free internal SSD?', scope: 'codex:AWAI-4393', options, scores, hold: false, observedAt });
}
export type CollectVerdict = 'keep' | 'skip-regenerable' | 'skip-duplicate';
export function collectVerdict(path: string, sha256: string | null, heldHashes: ReadonlySet<string>): CollectVerdict {
  if (isHardProtected(path)) return 'keep';
  if (sha256 && heldHashes.has(sha256)) return 'skip-duplicate';
  if (classifyArtifact(path).artifactClass === 'build-output') return 'skip-regenerable';
  return 'keep';
}

