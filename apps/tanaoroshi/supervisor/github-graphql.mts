// Batched GitHub GraphQL evaluation for Tanaoroshi (AWAI-4393 pivot, 2026-12-21).
// One aliased query per repository chunk replaces per-folder gh/git-log walks: default branch tip,
// branch ref tip, the local HEAD object, pull requests for the branch, and pull requests associated
// with the HEAD commit (detached or renamed branches). Owned orgs only; anything outside them, a
// GraphQL error, or a partial response is unknown and fail-closed, never safe.
import { createHash } from 'node:crypto';
import { isKeyMaterial, isEncryptedArchive, isHardProtected } from './evidence-ontology.mts';
export type SimpleRule = 'MERGED_DELETE' | 'UNPUSHED_COMMIT_PUSH_THEN_DELETE' | 'PROTECT';
/** Owner simplification (2026-12-21): merged deletes, unpushed or unsaved commits and pushes first, then deletes.
 * Secret, encrypted, active, oversized-binary and default-branch cases fail closed to PROTECT. */
export function simpleRuleOf(v: Verdict, local: { dirtyShortStat: string; changedFiles: { path: string; bytes: number }[]; branch: string; defaultBranch: string; active: boolean; locked: boolean }): { rule: SimpleRule; reason: string } {
  if (local.changedFiles.some((f) => isHardProtected(f.path))) return { rule: 'PROTECT', reason: 'hard-protected live directory or ~/.Trash' };
  if (local.active || local.locked) return { rule: 'PROTECT', reason: 'active worker or locked worktree' };
  if (local.branch && local.branch === local.defaultBranch) return { rule: 'PROTECT', reason: 'checked out on the default branch' };
  for (const f of local.changedFiles) {
    if (f.bytes > 10 * 1024 * 1024) return { rule: 'PROTECT', reason: 'changed file over 10 MiB: ' + f.path };
    if (isKeyMaterial(f.path) || isEncryptedArchive(f.path)) return { rule: 'PROTECT', reason: 'secret or encrypted changed file: ' + f.path };
    if (/(^|\/)(node_modules|target|\.agent-output)(\/|$)/.test(f.path)) return { rule: 'PROTECT', reason: 'build or evidence output must not be committed: ' + f.path };
    if (/\.(rlib|a|o|rmeta|so|dylib|gguf|raw|squashfs)$/i.test(f.path)) return { rule: 'PROTECT', reason: 'regenerable or fixture binary must not be committed: ' + f.path };
  }
  if (v === 'KEY_OR_ENCRYPTED_OR_ACTIVE' || v === 'GRAPHQL_UNKNOWN_OR_EXTERNAL') return { rule: 'PROTECT', reason: 'fail-closed verdict ' + v };
  if (v === 'MERGED_CLEAN' || v === 'PUSHED_CLEAN' || v === 'MERGED_OR_PUSHED_IGNORED_OR_BUILD_ONLY' || v === 'MERGED_OR_PUSHED_DIRTY_UNIQUE') {
    if (v === 'MERGED_OR_PUSHED_DIRTY_UNIQUE') return { rule: 'UNPUSHED_COMMIT_PUSH_THEN_DELETE', reason: 'shipped head with dirty unique files: commit source only, push, verify, then delete' };
    return { rule: 'MERGED_DELETE', reason: 'merged or pushed and clean: delete worktree and local branch' };
  }
  if (v === 'UNPUSHED_OR_MISSING_ON_GITHUB') return { rule: 'UNPUSHED_COMMIT_PUSH_THEN_DELETE', reason: 'head missing on GitHub: commit source only, push, verify, then delete' };
  return { rule: 'PROTECT', reason: 'unclassified verdict ' + v };
}
/** True when a changed path must never enter a commit under the simple rule. */
export function neverCommit(path: string, bytes: number): boolean {
  if (bytes > 10 * 1024 * 1024) return true;
  if (isKeyMaterial(path) || isEncryptedArchive(path)) return true;
  if (/(^|\/)(node_modules|target|\.agent-output)(\/|$)/.test(path)) return true;
  return /\.(rlib|a|o|rmeta|so|dylib|gguf|raw|squashfs|age|enc|gpg)$/i.test(path);
}

export const OWNED_ORGS = ['cloud-itonami', 'network-awai', 'kotoba-lang', 'com-junkawasaki'] as const;
export const EXCLUDED_REPOS = new Set(['kotoba-lang/hikari-baito-ludo']);
export type PrNode = { number: number; state: string; mergedAt: string | null; mergeCommitOid: string | null; headRefOid: string | null; url: string | null };
export type Candidate = { path: string; repoSlug: string | null; branch: string; headOid: string; kind: 'worktree' | 'evidence' | 'remote'; host?: string };
export type MergeState = 'merged' | 'pushed-only' | 'in-default-branch' | 'open-pr' | 'closed-unmerged' | 'missing-on-github' | 'unknown';
export type RepoBatch = { slug: string; defaultBranch: { name: string; oid: string } | null; refs: Record<string, { oid: string; prs: PrNode[] }>; objects: Record<string, boolean>; commitPrs: Record<string, PrNode[]> };
export type Verdict = 'MERGED_CLEAN' | 'PUSHED_CLEAN' | 'MERGED_OR_PUSHED_IGNORED_OR_BUILD_ONLY' | 'MERGED_OR_PUSHED_DIRTY_UNIQUE' | 'UNPUSHED_OR_MISSING_ON_GITHUB' | 'KEY_OR_ENCRYPTED_OR_ACTIVE' | 'GRAPHQL_UNKNOWN_OR_EXTERNAL';

const OID = /^[0-9a-f]{40}$/;
export function isOwnedSlug(slug: string | null): boolean {
  if (!slug || EXCLUDED_REPOS.has(slug)) return false;
  const org = slug.split('/')[0];
  return (OWNED_ORGS as readonly string[]).includes(org);
}
export function slugOf(remoteUrl: string): string | null {
  const m = remoteUrl.trim().match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/);
  return m && isOwnedSlug(m[1]) ? m[1] : null;
}

const prFields = 'number state mergedAt mergeCommit { oid } headRefOid url';
function prNode(n: any): PrNode {
  return { number: Number(n?.number ?? 0), state: String(n?.state ?? 'UNKNOWN'), mergedAt: n?.mergedAt ?? null, mergeCommitOid: n?.mergeCommit?.oid ?? null, headRefOid: n?.headRefOid ?? null, url: n?.url ?? null };
}
function nodes(x: any): PrNode[] { return Array.isArray(x?.nodes) ? x.nodes.map(prNode) : []; }

/** Build one batched aliased query for a chunk of <= chunkSize candidates of a single repository. */
export function buildBatchQuery(slug: string, candidates: Candidate[], chunkSize = 40): string[] {
  const [owner, name] = slug.split('/');
  const queries: string[] = [];
  for (let i = 0; i < candidates.length; i += chunkSize) {
    const chunk = candidates.slice(i, i + chunkSize);
    const parts: string[] = [`r0: repository(owner:${JSON.stringify(owner)}, name:${JSON.stringify(name)}) { defaultBranchRef { name target { oid } } }`];
    let a = 1;
    for (const c of chunk) {
      const branch = `b${a}`, prs = `p${a}`, obj = `o${a}`, com = `c${a}`; a++;
      if (c.branch) parts.push(`r0_${branch}: ref(qualifiedName:${JSON.stringify('refs/heads/' + c.branch)}) { target { oid } }`);
      parts.push(`r0_${prs}: pullRequests(headRefName:${JSON.stringify(c.branch)}, first:5, orderBy:{field:UPDATED_AT, direction:DESC}) { nodes { ${prFields} } }`);
      if (OID.test(c.headOid)) {
        parts.push(`r0_${obj}: object(expression:${JSON.stringify(c.headOid)}) { oid }`);
        parts.push(`r0_${com}: object(expression:${JSON.stringify(c.headOid)}) { ... on Commit { associatedPullRequests(first:5) { nodes { ${prFields} } } } }`);
      }
    }
    // Repository-scoped aliases need the repository field; GraphQL aliases on subfields resolve against it via inline fragments in practice through the top-level repository alias only, so emit per-candidate repository aliases instead.
    void parts;
    queries.push('query { ' + chunk.map((c, idx) => repoQuery(owner, name, c, idx)).join(' ') + ' }');
  }
  return queries;
}
function repoQuery(owner: string, name: string, c: Candidate, idx: number): string {
  const p = 'r' + idx;
  const inner: string[] = ['defaultBranchRef { name target { oid } }'];
  if (c.branch) inner.push(`branchRef: ref(qualifiedName:${JSON.stringify('refs/heads/' + c.branch)}) { target { oid } }`);
  inner.push(`branchPrs: pullRequests(headRefName:${JSON.stringify(c.branch)}, first:5, orderBy:{field:UPDATED_AT, direction:DESC}) { nodes { ${prFields} } }`);
  if (OID.test(c.headOid)) {
    inner.push(`headObject: object(expression:${JSON.stringify(c.headOid)}) { oid }`);
    inner.push(`headCommit: object(expression:${JSON.stringify(c.headOid)}) { ... on Commit { associatedPullRequests(first:5) { nodes { ${prFields} } } } }`);
  }
  return `${p}: repository(owner:${JSON.stringify(owner)}, name:${JSON.stringify(name)}) { ${inner.join(' ')} }`;
}

export function parseBatch(slug: string, candidates: Candidate[], data: any): RepoBatch {
  const refs: Record<string, { oid: string; prs: PrNode[] }> = {};
  const objects: Record<string, boolean> = {};
  const commitPrs: Record<string, PrNode[]> = {};
  let def: { name: string; oid: string } | null = null;
  candidates.forEach((c, idx) => {
    const r = data?.data?.['r' + idx];
    if (!r) return;
    if (!def && r.defaultBranchRef) def = { name: String(r.defaultBranchRef.name ?? ''), oid: String(r.defaultBranchRef.target?.oid ?? '') };
    const key = (c.branch || c.headOid);
    if (r.branchRef?.target?.oid) refs[key] = { oid: String(r.branchRef.target.oid), prs: nodes(r.branchPrs) };
    else if (r.branchPrs) refs[key] = { oid: '', prs: nodes(r.branchPrs) };
    if (OID.test(c.headOid)) {
      objects[c.headOid] = !!r.headObject?.oid;
      commitPrs[c.headOid] = nodes(r.headCommit?.associatedPullRequests);
    }
  });
  return { slug, defaultBranch: def, refs, objects, commitPrs };
}

/** Deterministic merge state from one candidate plus its batch row. Missing data is unknown. */
export function mergeStateOf(c: Candidate, batch: RepoBatch | null): { mergeState: MergeState; reason: string } {
  if (!isOwnedSlug(c.repoSlug) || !batch) return { mergeState: 'unknown', reason: 'external or unqueried repository' };
  const key = c.branch || c.headOid;
  const ref = batch.refs[key];
  const prs = [...(ref?.prs ?? []), ...(batch.commitPrs[c.headOid] ?? [])];
  const mergedPr = prs.find((p) => p.state === 'MERGED' || !!p.mergedAt);
  const defOid = batch.defaultBranch?.oid ?? '';
  if (defOid && c.headOid === defOid) return { mergeState: 'in-default-branch', reason: 'HEAD is the default branch tip' };
  if (mergedPr) return { mergeState: 'merged', reason: 'PR #' + mergedPr.number + ' merged' };
  const present = batch.objects[c.headOid];
  const branchTip = ref?.oid ?? '';
  if (present === true || (c.branch && branchTip === c.headOid)) return { mergeState: 'pushed-only', reason: 'HEAD object present on GitHub' + (prs.length ? '; PRs: ' + prs.map((p) => '#' + p.number + ' ' + p.state).join(', ') : '') };
  if (prs.some((p) => p.state === 'OPEN')) return { mergeState: 'open-pr', reason: 'open PR for branch ' + c.branch };
  if (prs.length && prs.every((p) => p.state === 'CLOSED' && !p.mergedAt)) return { mergeState: 'closed-unmerged', reason: 'PR closed without merging' };
  if (present === false && !branchTip) return { mergeState: 'missing-on-github', reason: 'HEAD object absent and branch ref absent on GitHub' };
  return { mergeState: 'unknown', reason: 'GraphQL returned no conclusive row' };
}

export type LocalFacts = { dirtyUnique: boolean; buildOnlyIgnored: boolean; keyOrEncryptedOrActive: boolean; headOid: string; branch: string };
export function verdictOf(c: Candidate, batch: RepoBatch | null, local: LocalFacts): { verdict: Verdict; mergeState: MergeState; reason: string } {
  if (isHardProtected(c.path)) return { verdict: 'KEY_OR_ENCRYPTED_OR_ACTIVE', mergeState: 'unknown', reason: 'hard-protected live directory or ~/.Trash' };
  if (local.keyOrEncryptedOrActive) return { verdict: 'KEY_OR_ENCRYPTED_OR_ACTIVE', mergeState: 'unknown', reason: 'key material, encrypted archive or active process' };
  if (!isOwnedSlug(c.repoSlug) || !batch) return { verdict: 'GRAPHQL_UNKNOWN_OR_EXTERNAL', mergeState: 'unknown', reason: 'external or unqueried repository' };
  const m = mergeStateOf(c, batch);
  const shipped = m.mergeState === 'merged' || m.mergeState === 'in-default-branch' || m.mergeState === 'pushed-only';
  if (m.mergeState === 'missing-on-github') return { verdict: 'UNPUSHED_OR_MISSING_ON_GITHUB', mergeState: m.mergeState, reason: m.reason } ;
  if (m.mergeState === 'unknown') return { verdict: 'GRAPHQL_UNKNOWN_OR_EXTERNAL', mergeState: m.mergeState, reason: m.reason } ;
  if (!shipped) return { verdict: 'GRAPHQL_UNKNOWN_OR_EXTERNAL', mergeState: m.mergeState, reason: m.reason + '; not shipped, fail-closed' } ;
  if (local.dirtyUnique) return { verdict: 'MERGED_OR_PUSHED_DIRTY_UNIQUE', mergeState: m.mergeState, reason: m.reason + '; dirty unique work present' } ;
  if (local.buildOnlyIgnored) return { verdict: 'MERGED_OR_PUSHED_IGNORED_OR_BUILD_ONLY', mergeState: m.mergeState, reason: m.reason + '; only regenerable ignored/build content left' } ;
  return { verdict: m.mergeState === 'pushed-only' ? 'PUSHED_CLEAN' : 'MERGED_CLEAN', mergeState: m.mergeState, reason: m.reason + '; clean' } ;
}

/** Batch digest: stable over the normalized candidates and merged verdicts, for the audit record. */
export function batchDigest(rows: { path: string; verdict: Verdict; mergeState: MergeState }[]): string {
  const h = createHash('sha256');
  for (const r of [...rows].sort((a, b) => a.path.localeCompare(b.path))) h.update(r.path + '\n' + r.verdict + '\n' + r.mergeState + '\n');
  return h.digest('hex');
}
