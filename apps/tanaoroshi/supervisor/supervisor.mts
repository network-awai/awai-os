// Tanaoroshi's supervisor (AWAI-4392): measures worktrees and free space on this Mac and on gad, decides what comes first
// (src/tanaoroshi/control.cljc), and removes the worktrees that the collection rule in AGENTS.md allows.
//
//   node supervisor/supervisor.mts measure            measure, decide, write latest.json and one history line
//   node supervisor/supervisor.mts collect [--apply]  list, or remove, the worktrees that may go; every check runs again first
//   node supervisor/supervisor.mts finish <path> [--execute]  finishWorktree for one worktree: refusals, or removal with --execute
//   node supervisor/supervisor.mts tick               what the launch agent runs: both, from one look at the worktrees
//   node supervisor/supervisor.mts activity           what the Mac's CPU, memory, disk, network and energy go to, then keep its CPU free (every 2 minutes)
//   node supervisor/supervisor.mts cpu [--release]    the second half alone: CPU-drawn headless Chrome goes to the low-power cores
//   node supervisor/supervisor.mts score [--host a,b]  every disk consumer on every host, scored, and the growth since the last score (consumers.mts)
//   node supervisor/supervisor.mts diff               the last two scores compared again, without collecting
//   node supervisor/supervisor.mts decide [--apply]   the decision rule's verdict on each consumer, and with --apply the removals it allows
//
// It never commits, pushes, merges or deletes anything else. Push, PR and merge go only through the ship actions
// (ship.mts: push-worktree-branch, open-worktree-pr, merge-worktree-pr); a commit is the worker's decision
// (skill worktree-finish).
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as control from "../src/control.js";
import * as dc from "./consumers.mts";
import { SECRET_NAME } from "./offload.mts";
import * as placement from "./placement.mts";
import * as ev from './evidence-ontology.mts';
import * as gql from './github-graphql.mts';
export function evidenceSource(folder: string): { repoSlug: string | null; branch: string; headOid: string } {
  const read = (name: string): string => { try { return readFileSync(join(folder, name), 'utf8'); } catch { return ''; } };
  const text = read('SOURCE.txt') + String.fromCharCode(10) + read('README.md');
  const slugM = text.match(/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/);
  const headM = text.match(/\b([0-9a-f]{40})\b/);
  const branchM = text.match(/branch ([^\s,]+)/i);
  let slug = slugM && gql.isOwnedSlug(slugM[1]) ? slugM[1] : null;
  let head = headM ? headM[1] : '';
  let branch = branchM ? branchM[1] : '';
  if (!slug || !head) {
    for (const log of ['removed.jsonl', 'offload.jsonl']) {
      try { for (const line of readFileSync(join(state(), log), 'utf8').split(String.fromCharCode(10))) { if (!line.includes(folder)) continue; const o = JSON.parse(line); if (!slug && o.repository && String(o.repository).includes('/')) slug = String(o.repository); head = head || String(o.head ?? ''); branch = branch || String(o.branch ?? ''); } } catch { }
    }
  }
  return { repoSlug: slug, branch, headOid: head };
}
export async function graphqlAudit(candidates: gql.Candidate[]): Promise<{ at: string; rows: any[]; counts: Record<string, number>; simpleCounts: Record<string, number>; digest: string }> {
  const at = new Date().toISOString();
  const byRepo = new Map<string, gql.Candidate[]>();
  for (const c of candidates) { if (!gql.isOwnedSlug(c.repoSlug)) continue; byRepo.set(c.repoSlug!, [...(byRepo.get(c.repoSlug!) ?? []), c]); }
  const batches = new Map<string, gql.RepoBatch>();
  for (const pair of byRepo) {
    const slug = pair[0], cs = pair[1];
    for (let off = 0; off < cs.length; off += 40) {
      const chunk = cs.slice(off, off + 40);
      const queries = gql.buildBatchQuery(slug, chunk, 40);
      const r = await run('gh', ['api', 'graphql', '-f', 'query=' + queries[0]], 180000);
      let parsed: any = null; try { parsed = JSON.parse(r.out); } catch { parsed = null; }
      const b = gql.parseBatch(slug, chunk, parsed ?? {});
      const prev = batches.get(slug);
      batches.set(slug, prev ? { ...prev, refs: { ...prev.refs, ...b.refs }, objects: { ...prev.objects, ...b.objects }, commitPrs: { ...prev.commitPrs, ...b.commitPrs }, defaultBranch: prev.defaultBranch ?? b.defaultBranch } : b);
    }
  }
  const rows: any[] = []; const counts: Record<string, number> = {}; const simpleCounts: Record<string, number> = {};
  for (const c of candidates) {
    if (ev.isHardProtected(c.path)) { counts['KEY_OR_ENCRYPTED_OR_ACTIVE'] = (counts['KEY_OR_ENCRYPTED_OR_ACTIVE'] ?? 0) + 1; simpleCounts['PROTECT'] = (simpleCounts['PROTECT'] ?? 0) + 1; rows.push({ path: c.path, repoSlug: c.repoSlug, branch: c.branch, headOid: c.headOid, kind: c.kind, host: c.host ?? 'mac', verdict: 'KEY_OR_ENCRYPTED_OR_ACTIVE', mergeState: 'unknown', simpleRule: 'PROTECT', reason: 'hard-protected live directory or Trash' }); continue; }
    const local = await localFactsOf(c).catch(() => ({ dirtyUnique: true, buildOnlyIgnored: false, keyOrEncryptedOrActive: true }));
    const batch = c.repoSlug ? batches.get(c.repoSlug) ?? null : null;
    const v = gql.verdictOf(c, batch, { ...local, headOid: c.headOid, branch: c.branch });
    const simple = gql.simpleRuleOf(v.verdict, { dirtyShortStat: '', changedFiles: [], branch: c.branch, defaultBranch: batch?.defaultBranch?.name ?? 'main', active: local.keyOrEncryptedOrActive, locked: false });
    counts[v.verdict] = (counts[v.verdict] ?? 0) + 1; simpleCounts[simple.rule] = (simpleCounts[simple.rule] ?? 0) + 1;
    rows.push({ path: c.path, repoSlug: c.repoSlug, branch: c.branch, headOid: c.headOid, kind: c.kind, host: c.host ?? 'mac', verdict: v.verdict, mergeState: v.mergeState, simpleRule: simple.rule, reason: v.reason });
  }
  return { at, rows, counts, simpleCounts, digest: gql.batchDigest(rows.map((r) => ({ path: r.path, verdict: r.verdict, mergeState: r.mergeState }))) };
}
export async function localFactsOf(c: gql.Candidate): Promise<{ dirtyUnique: boolean; buildOnlyIgnored: boolean; keyOrEncryptedOrActive: boolean }> {


  if (c.kind !== 'worktree') return { dirtyUnique: false, buildOnlyIgnored: false, keyOrEncryptedOrActive: false };
  const st = await git(c.path, 'status', '--porcelain=v2', '--ignored=traditional', '-uall');
  if (!st.ok) return { dirtyUnique: true, buildOnlyIgnored: false, keyOrEncryptedOrActive: true };
  let dirty = false, buildOnly = true, secret = false;
  for (const line of st.out.split(String.fromCharCode(10))) {
    if (!line) continue;
    const p = line.slice(3).split(String.fromCharCode(9))[0] ?? line;
    if (ev.isKeyMaterial(p) || ev.isEncryptedArchive(p)) secret = true;
    if (line.startsWith('?')) { dirty = true; if (!/(__pycache__|node_modules|target|\.wrangler|\.pytest_cache|\.agent-output)/.test(p) && !/\.(rlib|a|o|rmeta|so|dylib|pyc)$/.test(p)) buildOnly = false; }
    else if (!line.startsWith('!')) { dirty = true; buildOnly = false; }
  }
  return { dirtyUnique: dirty && !buildOnly, buildOnlyIgnored: dirty && buildOnly, keyOrEncryptedOrActive: secret };
}
/** Fast bounded candidate collection for graphql-audit (Phase 2): no git fetch, no orca ps walk.
 * One active-path probe with a short timeout, then per-worktree rev-parse/symbolic-ref/remote/status at <=5s, concurrency 8. */
export async function fastWorktreeCandidates(activePaths: ReadonlySet<string>): Promise<gql.Candidate[]> {
  const home = homedir();
  const roots = [join(home, 'github/wt'), join(home, 'github/workspaces')];
  const dirs: string[] = [];
  for (const root of roots) {
    try { for (const a of readdirSync(root)) { const aPath = join(root, a); let aDir = false; try { aDir = lstatSync(aPath).isDirectory(); } catch { } if (!aDir) continue; for (const b of readdirSync(aPath)) { const p = join(aPath, b); try { if (lstatSync(p).isDirectory()) dirs.push(p); } catch { } } } } catch { }
  }
  const out: gql.Candidate[] = [];
  await pool(dirs, 8, async (p) => {
    if (ev.isHardProtected(p)) return;
    if (p === join(home, 'github/network-awai/awai-os')) return;
    if (p.startsWith('/Volumes/')) return;
    if (activePaths.has(p)) { out.push({ path: p, repoSlug: null, branch: '', headOid: '', kind: 'remote', host: 'active' }); return; }
    try { if (!existsSync(join(p, '.git'))) return; } catch { return; }
    const [headR, brR, urlR] = await Promise.all([
      run('git', ['-C', p, 'rev-parse', 'HEAD'], 5000),
      run('git', ['-C', p, 'symbolic-ref', '--short', '-q', 'HEAD'], 5000),
      run('git', ['-C', p, 'config', '--get', 'remote.origin.url'], 5000),
    ]);
    const headOid = headR.ok ? headR.out.trim() : '';
    if (!/^[0-9a-f]{40}$/.test(headOid)) return;
    const slug = gql.slugOf(urlR.ok ? urlR.out : '');
    out.push({ path: p, repoSlug: slug, branch: brR.ok ? brR.out.trim() : '', headOid, kind: 'worktree' });
  });
  return out;
}
export async function activeWorkerPaths(): Promise<Set<string>> {
  const s = new Set<string>();
  try {
    const r = await run('orca', ['worktree', 'ps'], 20000);
    for (const line of r.out.split(String.fromCharCode(10))) { const m = /(\/Users\/[^\s]+)/.exec(line); if (m) s.add(m[1]); }
  } catch { }
  return s;
}
const evidenceDecisions = () => join(state(), 'evidence-decisions.jsonl');

/** Walk one evidence root with Node fs only (AWAI-4545: no find/du/grep). Physical bytes are st_blocks*512; sparse logical size never counts as freed space. Symlinks are not followed. */
export function scanEvidenceRoot(root: string): ev.EvidenceEntry[] {
  const out: ev.EvidenceEntry[] = [];
  const walk = (p: string): void => {
    let st: ReturnType<typeof lstatSync>; try { st = lstatSync(p); } catch { return; }
    if (st.isDirectory()) { let names: string[] = []; try { names = readdirSync(p).sort(); } catch { return; } for (const n of names) walk(join(p, n)); return; }
    if (!st.isFile()) return;
    const physical = (st.blocks ?? 0) * 512;
    const c = ev.classifyArtifact(p);
    out.push({ path: p, artifactClass: c.artifactClass, physicalBytes: physical, logicalBytes: st.size, isSparse: st.size > physical * 2 && physical >= 0, hardlinkCount: st.nlink ?? 1, sha256: null, contentGroupId: null, isDuplicate: false, canonicalPath: null, sourceWorktree: ev.sourceWorktreeOf(p), disposalAction: 'owner-review', reason: c.reason, safe: false, mtimeMs: st.mtimeMs });
  };
  walk(root);
  return out;
}

/** Mount points as printed by mount(8); a candidate on or under a mount is never removed. */
async function mountPoints(): Promise<string[]> {
  const r = await run('mount', []);
  return r.ok ? r.out.split('\n').map((l) => { const m = / on (\/[^ ]*(?: [^ ]+)*?) \(/.exec(l); return m ? m[1] : ''; }).filter(Boolean) : [];
}
function underMount(p: string, mounts: string[]): boolean { return mounts.some((m) => { if (m === '/') return false; if (m === '/System/Volumes/Data') return false; if (m.startsWith('/System/Volumes/')) return p === m || p.startsWith(m + '/'); if (m.startsWith('/Volumes/')) return p === m || p.startsWith(m + '/'); return p === m || p.startsWith(m.replace(/\/$/, '') + '/'); }); }

function openUnderText(openText: string, p: string): string[] {
  if (!openText) return ['lsof-unavailable'];
  const hits: string[] = []; let pid = 0;
  for (const line of openText.split(String.fromCharCode(10))) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n/') && pid !== process.pid) { const f = line.slice(1); if (f === p || f.startsWith(p + '/')) hits.push(f); }
  }
  return hits;
}
/** Open files under a path from lsof, excluding this process and its lsof child. Empty when lsof cannot answer: closed, never assumed. */
async function openUnder(p: string): Promise<string[]> {
  const r = await run('lsof', ['-nP', '-Fpn'], 180000);
  if (!r.ok || !r.out) return ['lsof-unavailable'];
  const hits: string[] = []; let pid = 0;
  for (const line of r.out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n/') && pid !== process.pid) { const f = line.slice(1); if (f === p || f.startsWith(p + '/')) hits.push(f); }
  }
  return hits;
}

/** True when path or any entry under it is git-tracked in its nearest repository. Unknown is treated as tracked (fail closed). */
async function gitTracked(p: string): Promise<boolean> {
  let dir = dirname(p);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, '.git'))) {
      const rel = p.slice(dir.length + 1);
      const r = await git(dir, 'ls-files', '--', rel);
      return !r.ok || r.out.trim().length > 0;
    }
    const up = dirname(dir); if (up === dir) break; dir = up;
  }
  return false;
}

/** Free KiB of the volume holding path, from df. The only freedBytes source allowed. */
async function freeKiB(p: string): Promise<number | null> {
  const r = await run('df', ['-Pk', p]);
  const line = r.out.split('\n').filter(Boolean).at(-1)?.split(/\s+/);
  const n = line ? Number(line[3]) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Fail-closed live re-verification for one candidate, run immediately before unlink. Refuses when the path moved,
  sits on a mount, is open, is git-tracked, or its subtree holds key material or an encrypted archive. */
export async function reverifyEvidence(e: ev.EvidenceEntry, cachedMounts?: string[], cachedOpenText?: string): Promise<{ ok: boolean; why: string }> {
  if (ev.isHardProtected(e.path)) return { ok: false, why: ev.hardProtectedReason(e.path) ?? 'hard-protected live directory' };
  let st: ReturnType<typeof lstatSync>;
  try { st = lstatSync(e.path); } catch { return { ok: false, why: 'gone' }; }
  if (!st.isFile() && !st.isDirectory()) return { ok: false, why: 'not a file or directory' };
  if (st.isDirectory()) {
    const inside = scanEvidenceRoot(e.path);
    if (inside.some((x) => x.artifactClass === 'key-material')) return { ok: false, why: 'key material in subtree' };
    if (inside.some((x) => x.artifactClass === 'encrypted-archive')) return { ok: false, why: 'encrypted archive in subtree' };
  } else {
    if (ev.isKeyMaterial(e.path)) return { ok: false, why: 'key material' };
    if (ev.isEncryptedArchive(e.path)) return { ok: false, why: 'encrypted archive' };
  }
  const mounts = cachedMounts ?? await mountPoints();
  if (!mounts.length) return { ok: false, why: 'mount table unknown' };
  if (underMount(e.path, mounts)) return { ok: false, why: 'mounted' };
  const open = cachedOpenText !== undefined ? openUnderText(cachedOpenText, e.path) : await openUnder(e.path);
  if (open.length) return { ok: false, why: 'open: ' + open[0] };
  if (await gitTracked(e.path)) return { ok: false, why: 'git-tracked' };
  return { ok: true, why: '' };
}

/** VALIDATE_ONLY audit: classify every entry under the roots, dedupe inside the hash budget, write the sanitized catalog. */
/** Compact evidence catalog (Phase 2): aggregates only, never a per-file dump. Bounded output (< 5 MB) regardless of fleet size. */
export function compactEvidenceCatalog(audit: { at: string; roots: string[]; entries: ev.EvidenceEntry[]; totals: Record<string, number>; byClass: Record<string, { files: number; physicalBytes: number; logicalBytes: number }>; designDecision: ev.DesignDecision }): Record<string, unknown> {
  const byDir: Record<string, { files: number; physicalBytes: number }> = {};
  const byAction: Record<string, { files: number; physicalBytes: number }> = {};
  let dupFiles = 0, dupPhysical = 0;
  for (const e of audit.entries) {
    const parts = e.path.split('/');
    const dirKey = parts.slice(0, 7).join('/') || e.path;
    const d = (byDir[dirKey] ??= { files: 0, physicalBytes: 0 }); d.files++; d.physicalBytes += e.physicalBytes;
    const a = (byAction[e.disposalAction] ??= { files: 0, physicalBytes: 0 }); a.files++; a.physicalBytes += e.physicalBytes;
    if (e.isDuplicate) { dupFiles++; dupPhysical += e.physicalBytes; }
  }
  const top50 = [...audit.entries].sort((x, y) => y.physicalBytes - x.physicalBytes).slice(0, 50).map((e) => ({ path: e.path, artifactClass: e.artifactClass, physicalBytes: e.physicalBytes, logicalBytes: e.logicalBytes, isSparse: e.isSparse, sha256: e.sha256, isDuplicate: e.isDuplicate, canonicalPath: e.canonicalPath, disposalAction: e.disposalAction, safe: e.safe }));
  const topDirs = Object.entries(byDir).sort((x, y) => y[1].physicalBytes - x[1].physicalBytes).slice(0, 50).map(([path, v]) => ({ path, files: v.files, physicalBytes: v.physicalBytes }));
  return { at: audit.at, roots: audit.roots, files: audit.entries.length, compact: true, byClass: audit.byClass, byAction, safePhysicalBytes: audit.totals, dedup: { duplicateFiles: dupFiles, duplicatePhysicalBytes: dupPhysical }, top50, topDirs, designDecision: audit.designDecision };
}

export async function evidenceAudit(roots: string[]): Promise<{ at: string; roots: string[]; entries: ev.EvidenceEntry[]; totals: Record<string, number>; byClass: Record<string, { files: number; physicalBytes: number; logicalBytes: number }>; designDecision: ev.DesignDecision }> {
  const at = new Date().toISOString(), now = Date.now();
  let entries: ev.EvidenceEntry[] = [];
  for (const r of roots) for (const e of scanEvidenceRoot(r)) entries.push(e);
  entries = await ev.dedupeEntries(entries, ev.sha256File);
  entries = entries.map((e) => ev.classifyEvidence(e, now));
  const byClass: Record<string, { files: number; physicalBytes: number; logicalBytes: number }> = {};
  for (const e of entries) { const b = (byClass[e.artifactClass] ??= { files: 0, physicalBytes: 0, logicalBytes: 0 }); b.files++; b.physicalBytes += e.physicalBytes; b.logicalBytes += e.logicalBytes; }
  const totals: Record<string, number> = {}; for (const e of entries.filter((x) => x.safe)) totals[e.disposalAction] = (totals[e.disposalAction] ?? 0) + e.physicalBytes;
  return { at, roots, entries, totals, byClass, designDecision: ev.disposalDesignDecision(at) };
}

/** VALIDATE_AND_EXECUTE clean: tombstone first (evidence-decisions.jsonl), re-verify live, unlink, measure df delta per file. */
export async function evidenceClean(roots: string[], maxBytes: number): Promise<{ at: string; removed: any[]; kept: any[]; freedBytes: number; freeBeforeKiB: number | null; freeAfterKiB: number | null }> {
  const audit = await evidenceAudit(roots);
  const removed: any[] = [], kept: any[] = [];
  const start = await freeKiB(roots[0] ?? HOME);
  const mounts = await mountPoints();
  const openText = mounts.length ? (await run('lsof', ['-nP', '-Fpn'], 180000)).out : '';
  let spent = 0;
  const candidates = audit.entries.filter((e) => e.safe && e.physicalBytes > 0).sort((a, b) => b.physicalBytes - a.physicalBytes);
  for (const e of candidates) {
    if (ev.isHardProtected(e.path)) { kept.push({ path: e.path, why: ev.hardProtectedReason(e.path) ?? 'hard-protected live directory', physicalBytes: e.physicalBytes }); continue; }
    if (spent + e.physicalBytes > maxBytes) { kept.push({ path: e.path, why: 'over max-gib budget', physicalBytes: e.physicalBytes }); continue; }
    const dig = e.sha256 ? { sha256: e.sha256, digestMethod: 'full-sha256' } : await ev.boundedDigest(e.path, e.logicalBytes).catch(() => ({ sha256: null, digestMethod: 'full-sha256' }));
    const sha = dig.sha256;
    mkdirSync(state(), { recursive: true });
    appendFileSync(evidenceDecisions(), JSON.stringify({ at: new Date().toISOString(), path: e.path, artifactClass: e.artifactClass, sha256: sha, digestMethod: dig.digestMethod, physicalBytes: e.physicalBytes, logicalBytes: e.logicalBytes, canonicalPath: e.canonicalPath, action: e.disposalAction, reason: e.reason }) + '\n', { mode: 0o600 });
    const v = await reverifyEvidence(e, mounts, openText);
    if (!v.ok) { kept.push({ path: e.path, why: v.why, physicalBytes: e.physicalBytes }); continue; }
    try { rmSync(e.path, { recursive: true, force: false }); } catch (err: any) { kept.push({ path: e.path, why: String(err?.message ?? err), physicalBytes: e.physicalBytes }); continue; }
    spent += e.physicalBytes;
    removed.push({ path: e.path, artifactClass: e.artifactClass, action: e.disposalAction, sha256: sha, digestMethod: dig.digestMethod, canonicalPath: e.canonicalPath, physicalBytes: e.physicalBytes, freedBytes: null });
  }
  const end = await freeKiB(roots[0] ?? HOME);
  const totalFreed = start !== null && end !== null ? (end - start) * 1024 : 0;
  for (const row of removed) row.freedBytes = totalFreed && removed.length ? Math.round(totalFreed / removed.length) : row.freedBytes;
  return { at: audit.at, removed, kept, freedBytes: start !== null && end !== null ? (end - start) * 1024 : 0, freeBeforeKiB: start, freeAfterKiB: end };
}

/** Hashes already held under the evidence roots, so collect can skip an exact duplicate instead of archiving it twice. */
async function heldEvidenceHashes(): Promise<Set<string>> {
  const s = new Set<string>();
  for (const r of EVIDENCE_ROOTS) for (const e of scanEvidenceRoot(r)) if (e.sha256) s.add(e.sha256);
  return s;
}

/** Collect-side filter (AWAI-4393 root cause): regenerable build output never enters worktree-evidence, and an exact
  duplicate of content already held is recorded as a reference, not copied again. */
export function collectKeep(rel: string, sha: string | null, held: ReadonlySet<string>): boolean {
  return ev.collectVerdict(rel, sha, held) === 'keep';
}


const HOME = homedir(), FOREST = join(HOME, "github");
/** Evidence roots the ontology owns (AWAI-4393). Internal SSD only: /Volumes/Extreme SSD deletions stay read-only (Decision #511). */
export const EVIDENCE_ROOTS = [join(HOME, 'github/workspaces/worktree-evidence'), join(HOME, 'github/workspaces/workspace-cleanup/archive')];
export const ORGS = placement.ORGS;
/** Regenerable content a removal may take with it. Everything else keeps the worktree. */
export const JUNK = /(^|\/)(__pycache__|\.wrangler|node_modules|\.DS_Store|\.pytest_cache)(\/|$)|\.pyc$/;
/** The regenerable junk paths in one `git status --porcelain -z` result; never a path escaping the worktree. */
export function junkPaths(status: string): string[] {
  return status.split("\0").filter(Boolean).map((l) => l.slice(3)).filter((p) => JUNK.test(p) && !p.startsWith("/") && !p.split("/").includes(".."));
}
const IDLE_HOURS = 6;
const state = () => join(process.env.TANAOROSHI_HOME ?? join(HOME, "Library/Application Support/network.itonami.tanaoroshi"), "supervisor");

type Run = { ok: boolean; out: string };
export type RunFn = (cmd: string, args: string[], ms?: number) => Promise<Run>;
const run = (cmd: string, args: string[], ms = 60000): Promise<Run> => new Promise((done) =>
  execFile(cmd, args, { timeout: ms, maxBuffer: 64 << 20, encoding: "utf8" }, (e, out, err) => done({ ok: !e, out: (String(out ?? "") + (e ? String(err ?? "") : "")).trimEnd() })));
const git = (dir: string, ...a: string[]) => run("git", ["--no-optional-locks", "-C", dir, ...a]);
/** The command runner used by the ship executors and tests. */
export const runCommand = run;
async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) { const k = i++; out[k] = await f(xs[k]); } }));
  return out;
}

export type Pr = { number: number; state: string; isDraft: boolean; headRefOid: string; mergeable: string; url?: string; mergedAt?: string | null; reviewDecision?: string | null; mergeStateStatus?: string | null; unresolvedThreads?: number | null };
export type Worktree = { repo: string; repoSlug?: string | null; path: string; head: string; branch: string; locked: boolean; broken: boolean; dirty: number | null; left: string[]; ignored: string[]; ancestor: boolean;
  unpushed: number | null; idleHours: number; busy: boolean; prs: Pr[] | null; hold?: string; pr?: string | null; merged?: boolean; shipped?: boolean; stage?: string };

/** Why this worktree must stay whatever its Git state, or undefined. */
export function holdReason(w: Worktree, keep: string[]): string | undefined {
  const [org, name] = w.repo.replace(FOREST + "/", "").split("/");
  if (!ORGS.includes(org)) return "所有していない組織のリポジトリ";
  if (name === "hikari-baito-ludo") return "一括処理の対象外のリポジトリ";
  const zone = placement.classifyPlacement("mac", w.path, "worktree").zoneId;
  if (zone === "mac/orca-legacy" || w.path.startsWith(join(HOME, "orca") + "/")) return "Orca が管理している";
  if (w.broken) return "Git の情報が壊れている";
  if (w.locked) return "ロック中";
  if (keep.some((k) => w.path === k || w.path.startsWith(k + "/"))) return "残す一覧に入っている";
  if (w.busy) return "使用中のプロセスがある";
  if (w.idleHours < IDLE_HOURS) return `${IDLE_HOURS} 時間以内に使われた`;
  if (w.prs === null && w.branch) return "PR の状態を確認できない";
  // Decision #511 updated 2026-12-20: completed (clean, no ignored files, no keys) + shipped (merged or pushed)
  // worktrees on external disks are eligible for automatic cleanup; incomplete ones stay held so they never
  // trigger cross-volume evidence moves or external-zone ship actions.
  if (zone === "mac/external" && !(shipped(w) && w.dirty === 0 && w.ignored.length === 0)) return "外付けディスク（完了・push 済み以外は保持）";
}
/** The rule: clean, and HEAD is a merged PR's head or already in the default branch. */
export const merged = (w: Worktree) => w.ancestor || (w.prs ?? []).some((p) => p.state === "MERGED" && p.headRefOid === w.head) && !(w.prs ?? []).some((p) => p.state === "OPEN");
/** Closed without merging is terminal only for the exact pushed head with no open PR (prune on merge or close). */
export const closedTerminal = (w: Worktree) => w.unpushed === 0 && (w.prs ?? []).some((p) => p.state === "CLOSED" && p.headRefOid === w.head) && !(w.prs ?? []).some((p) => p.state === "OPEN");
export const terminal = (w: Worktree) => merged(w) || closedTerminal(w);
/** Pushed (owner 2026-12-18, Bot item 1324): on a branch, and every commit of HEAD is on origin, so the code is on GitHub and
 *  the local copy may go before its PR merges. Only measured facts count: unknown (null) unpushed is not pushed, and a detached
 *  HEAD is shipped only when it is in the default branch (merged above), never because its commit happens to be on origin. */
export const pushed = (w: Worktree) => !!w.branch && w.unpushed === 0;
/** Shipped = done: merged, or pushed. Neither says anything about what is not committed; removable checks that. */
export const shipped = (w: Worktree) => merged(w) || pushed(w);
/** Removal also deletes ignored files without a word, so they must be regenerable. Untracked files count as dirty. */
export const removable = (w: Worktree) => finishVerdict(w).ok;

/** finishWorktree's checks, each with its own refusal code: shipped (merged or pushed), clean, nothing ignored, no running
 *  process, no key material, and no other hold (lock, idle window, owned org, unreadable Git state, ...). */
export function finishVerdict(w: Worktree): { ok: boolean; refusals: string[] } {
  const refusals: string[] = [];
  if (w.busy) refusals.push("running-process");
  if (w.left.some((f) => SECRET_NAME.test(f.replace(/\/$/, "")))) refusals.push("secret-left");
  if (w.dirty === null) refusals.push("state-unknown"); else if (w.dirty > 0) refusals.push("dirty");
  if (!shipped(w)) refusals.push(w.unpushed === null ? "push-state-unknown" : "unpushed");
  if (w.ignored.length) refusals.push("ignored-files");
  // holds that one of the codes above already names
  if (w.hold && !["使用中のプロセスがある", "鍵の素材が残っている", "Git が無視するファイルが残っている"].includes(w.hold)) refusals.push(`held: ${w.hold}`);
  return { ok: refusals.length === 0, refusals };
}

/** The bot-evidence rule: nothing is left but evidence, so it moves out and the worktree goes. Untracked source is not evidence. */
export const evidenceOnly = (w: Worktree, tracked: number) => !w.hold?.match(/^(?!Git が無視)/) && shipped(w) && w.idleHours >= 24 && tracked === 0 && w.left.length > 0 &&
  w.left.every((f) => /(^|\/)\.agent-output\//.test(f) || /(^|\/)pnpm-lock\.yaml$/.test(f) || w.ignored.includes(f));

export function classify(w: Worktree, keep: string[]): Worktree {
  const open = (w.prs ?? []).find((p) => p.state === "OPEN");
  w.hold = holdReason(w, keep); w.merged = terminal(w); w.shipped = shipped(w) || closedTerminal(w);
  w.pr = open ? (!open.isDraft && open.mergeable === "MERGEABLE" ? "ready" : "open") : null;
  // Key material is never removed with a worktree, whatever Git says about it.
  if (!w.hold && w.left.some((f) => SECRET_NAME.test(f.replace(/\/$/, "")))) w.hold = "鍵の素材が残っている";
  if (!w.hold && w.shipped && w.dirty === 0 && w.ignored.length) w.hold = "Git が無視するファイルが残っている";
  w.stage = control.stage(w);
  return w;
}

async function inspect(w: Worktree, cwds: string[], commands: string): Promise<Worktree> {
  if (w.broken || !existsSync(w.path)) return { ...w, broken: true };
  const st = await git(w.path, "status", "--porcelain", "-z", "--no-renames", "--ignored=traditional", "-uall");
  const lines = st.out.split("\0").filter(Boolean), name = (l: string) => l.slice(3);
  const left = (l: string) => !JUNK.test(name(l));
  w.dirty = st.ok ? lines.filter((l) => !l.startsWith("!!")).filter((l) => !l.startsWith("??") || left(l)).length : null;
  // What is left besides tracked files; null dirty or a changed tracked file keeps the worktree out of both lists.
  w.left = lines.filter((l) => (l.startsWith("??") || l.startsWith("!!")) && left(l)).map(name);
  w.ignored = lines.filter((l) => l.startsWith("!!") && left(l)).map(name);
  const def = (await git(w.repo, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD")).out || "origin/main";
  w.ancestor = (await git(w.path, "merge-base", "--is-ancestor", "HEAD", def)).ok;
  const un = await git(w.path, "rev-list", "--count", "HEAD", "--not", "--remotes=origin"); w.unpushed = un.ok ? Number(un.out) : null;
  const gitdir = (await git(w.path, "rev-parse", "--absolute-git-dir")).out;
  const times = [w.path, join(gitdir, "index"), join(gitdir, "logs/HEAD")].map((p) => { try { return statSync(p).mtimeMs; } catch { return 0; } });
  w.idleHours = Math.max(0, (Date.now() - Math.max(...times)) / 3.6e6);
  let real = w.path; try { real = realpathSync(w.path); } catch {}
  w.busy = cwds.some((c) => [w.path, real].some((p) => c === p || c.startsWith(p + "/"))) || [w.path, real].some((p) => {
    const needle = new RegExp(`(^|[\\s'"=])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s'"\\/])`);
    return commands.split("\n").some((line) => needle.test(line));
  });
  if (w.branch && ORGS.includes(w.repo.replace(FOREST + "/", "").split("/")[0])) {
    const slug = (await git(w.repo, "remote", "get-url", "origin")).out.match(/github\.com[:/]+([^/]+\/[^/]+?)(\.git)?$/)?.[1];
    w.repoSlug = slug ?? null;
    w.prs = slug ? await listPrs(slug, w.branch) : null;
  }
  return w;
}

/** Read PRs for one exact head branch. An error is unknown (null), never an empty list. */
export async function listPrs(slug: string, branch: string, runner: RunFn = run): Promise<Pr[] | null> {
  const r = await runner("gh", ["pr", "list", "-R", slug, "--head", branch, "--state", "all", "--json", "number,state,isDraft,headRefOid,mergeable,url,mergedAt,reviewDecision,mergeStateStatus"]);
  if (!r.ok || !r.out.trim()) return null;
  try { const rows = JSON.parse(r.out); return Array.isArray(rows) ? rows : null; } catch { return null; }
}

/** Archived/disabled precheck for VALIDATE_ONLY. Unknown fails closed. */
export async function repoState(slug: string, runner: RunFn = run): Promise<{ known: boolean; archived: boolean; disabled: boolean }> {
  if (!slug) return { known: false, archived: false, disabled: false };
  const r = await runner("gh", ["api", "repos/" + slug, "--jq", "[.archived,.disabled]|@tsv"]);
  if (!r.ok) return { known: false, archived: false, disabled: false };
  const vals = r.out.trim().split(/\s+/).filter(Boolean);
  return { known: vals.length >= 2 && vals.slice(0, 2).every((v) => v === "true" || v === "false"), archived: vals[0] === "true", disabled: vals[1] === "true" };
}

/** The exact remote branch state. An ls-remote failure is unknown, never absent. */
export async function remoteBranchState(repo: string, branch: string, runner: RunFn = run): Promise<{ known: boolean; exists: boolean; head: string | null }> {
  const r = await runner("git", ["--no-optional-locks", "-C", repo, "ls-remote", "--heads", "origin", `refs/heads/${branch}`]);
  if (!r.ok) return { known: false, exists: false, head: null };
  const sha = r.out.trim().split(/\s+/)[0] ?? "";
  return /^[0-9a-f]{40}$/.test(sha) ? { known: true, exists: true, head: sha } : { known: true, exists: false, head: null };
}

/** The exact remote branch head, or null when absent or unknown. Never guesses from a local ref. */
export async function remoteHead(repo: string, branch: string, runner: RunFn = run): Promise<string | null> {
  return (await remoteBranchState(repo, branch, runner)).head;
}

/** Repository slug from origin (owner/repo), or null when it is not an owned GitHub repository. */
export async function repoSlugOf(repo: string, runner: RunFn = run): Promise<string | null> {
  const r = await runner("git", ["--no-optional-locks", "-C", repo, "remote", "get-url", "origin"]);
  const slug = r.ok ? r.out.trim().match(/github\.com[:/]+([^/]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? null : null;
  return slug && ORGS.includes(slug.split("/")[0]) ? slug : null;
}

/** A fresh inspection of one linked worktree, with the same facts and hold rules as measure/finish. */
export async function inspectWorktree(path: string): Promise<Worktree | null> {
  const [w] = (await worktrees(path)).list;
  return w ?? null;
}

export async function worktrees(only?: string): Promise<{ list: Worktree[]; stashes: number }> {
  const repos = readdirSync(FOREST).filter((o) => !placement.NON_ORG_DIRS.includes(o)).flatMap((o) => { try { return readdirSync(join(FOREST, o)).map((r) => join(FOREST, o, r)); } catch { return []; } })
    .filter((r) => { try { return statSync(join(r, ".git")).isDirectory(); } catch { return false; } });
  let list: Worktree[] = [], stashes = 0;
  await pool(repos, 6, async (repo) => {
    const [l, s] = await Promise.all([git(repo, "worktree", "list", "--porcelain"), git(repo, "stash", "list")]);
    stashes += s.out.split("\n").filter(Boolean).length;
    for (const block of l.out.split("\n\n").slice(1)) {
      const f = Object.fromEntries(block.split("\n").map((x) => [x.split(" ")[0], x.slice(x.indexOf(" ") + 1)])), path = f.worktree;
      if (path && (!only || only === path)) list.push({ repo, path, head: f.HEAD ?? "", branch: (f.branch ?? "").replace("refs/heads/", ""), locked: "locked" in f, broken: "prunable" in f,
        dirty: null, left: [], ignored: [], ancestor: false, unpushed: null, idleHours: 0, busy: false, prs: null });
    }
  });
  await pool([...new Set(list.map((w) => w.repo))].filter((r) => ORGS.includes(r.replace(FOREST + "/", "").split("/")[0])), 6, (r) => run("git", ["-C", r, "fetch", "-q", "origin"], 120000));
  // The probe itself and the shells/agents that launched it are not worktree users. Excluding this ancestry prevents a
  // ship/finish action invoked from inside a worktree from marking that worktree busy merely because its path is in argv.
  const psRows = (await run("ps", ["-axww", "-o", "pid=,ppid=,command="])).out.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }] : [];
  });
  const parent = new Map(psRows.map((x) => [x.pid, x.ppid])), own = new Set<number>();
  for (let p = process.pid; p && !own.has(p); p = parent.get(p) ?? 0) own.add(p);
  // This Codex host's REPL and command helper are part of the caller, not another worktree user. Exclude only those
  // helpers; arbitrary children of the session (builds, editors, servers) remain visible to the running-process check.
  let actor = 0;
  for (let p = parent.get(process.pid) ?? 0; p; p = parent.get(p) ?? 0) {
    const row = psRows.find((x) => x.pid === p);
    const exe = row?.command.trim().split(/\s+/)[0] ?? "";
    if (!actor && /(?:codex|mcodex)/.test(exe)) actor = p;
  }
  const children = new Map<number, number[]>();
  for (const x of psRows) children.set(x.ppid, [...(children.get(x.ppid) ?? []), x.pid]);
  if (actor) {
    const stack = [actor];
    while (stack.length) {
      const p = stack.pop()!;
      for (const c of children.get(p) ?? []) {
        const row = psRows.find((x) => x.pid === c), exe = row?.command.trim().split(/\s+/)[0] ?? "";
        if (/(?:node_repl|codex-code-mode-host)/.test(exe)) { own.add(c); stack.push(c); }
      }
    }
  }
  // `ps` and `lsof` are children of this probe; their own command lines and open files do not count as users.
  const ps = psRows.filter((x) => !own.has(x.pid) && !own.has(x.ppid)).map((x) => x.command).join("\n");
  const cwds: string[] = []; let openPid = 0;
  for (const line of (await run("lsof", ["-nP", "-Fpn"])).out.split("\n")) {
    if (line.startsWith("p")) openPid = Number(line.slice(1));
    else if (line.startsWith("n/") && parent.has(openPid) && !own.has(openPid) && !own.has(parent.get(openPid) ?? 0)) cwds.push(line.slice(1));
  }
  // A path in a running command, its environment or a launch agent is in use too. Only matched here, never stored.
  const agents = (await run("sh", ["-c", "cat ~/Library/LaunchAgents/*.plist 2>/dev/null"])).out;
  // With no list of running processes nothing can be called idle.
  const keepFile = join(state(), "keep.txt"), keep = existsSync(keepFile) ? readFileSync(keepFile, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
  list = (await pool(list, 6, (w) => inspect(w, cwds, ps + "\n" + agents))).map((w) => classify(w, cwds.length && ps ? keep : [w.path]));
  return { list, stashes };
}

const GAD = `df -Pk / | tail -1 | awk '{print $2,$4}'; find "$HOME" -xdev -name .git -type f -not -path '*/.gitlibs/*' -not -path '*/node_modules/*' -exec grep -l '/worktrees/' {} + 2>/dev/null | grep -v mithril`;
async function disks(before: Record<string, string>) {
  const mac = await run("df", ["-Pk", "/System/Volumes/Data"]), gad = await run("ssh", ["-n", "-o", "ConnectTimeout=10", "gad@gad", GAD], 90000);
  const kib = (s: string | undefined) => (s && Number.isFinite(Number(s)) ? Math.round((Number(s) / 1048576) * 10) / 10 : null);
  const m = mac.out.split("\n").at(-1)?.split(/\s+/) ?? [], g = gad.out.split("\n"), gd = g[0]?.split(" ") ?? [];
  return { disks: [{ id: "mac", name: "Mac の内蔵 SSD", freeGiB: kib(m[3]), sizeGiB: kib(m[1]) }, { id: "gad", name: "gad の内蔵 SSD", freeGiB: kib(gd[1]), sizeGiB: kib(gd[0]) }]
    .map((d) => ({ ...d, before: before[d.id] ?? null })), gadWorktrees: gd[1] ? g.slice(1).filter(Boolean).map((p) => p.replace(/\/\.git$/, "")) : null };
}

/** Looking at every worktree costs disk and CPU. A busy Mac waits, unless a disk was last seen at 30 GiB or less.
 *  The load average cannot tell: it also counts threads that wait on the low-power cores and hold nobody up. */
export const postpone = (idle: number, urgent: boolean) => !urgent && idle < 0.3;
/** The share of CPU time nobody used over the next seconds. */
async function cpuIdle(ms = 3000): Promise<number> {
  const at = () => cpus().reduce((a, { times: t }) => ({ idle: a.idle + t.idle, all: a.all + t.user + t.nice + t.sys + t.idle + t.irq }), { idle: 0, all: 0 });
  const a = at(); await new Promise((r) => setTimeout(r, ms)); const b = at();
  return b.all > a.all ? (b.idle - a.idle) / (b.all - a.all) : 1;
}
/** A headless Chrome that draws 3D on the CPU takes every core it can get. Priority 4 is macOS's background band. */
export const drawsOnCpu = (command: string) => /--type=gpu-process\b/.test(command) && /--headless\b/.test(command) && /swiftshader/.test(command);
export function cpuPlan(rows: { pid: number; pri: number; cpu: number; command: string }[], release = false): number[] {
  return rows.filter((r) => drawsOnCpu(r.command) && (release ? r.pri <= 4 : r.pri > 4 && r.cpu > 150)).map((r) => r.pid);
}
async function cpu(release: boolean) {
  const rows = (await run("ps", ["-Axo", "pid=,pri=,pcpu=,command="])).out.split("\n").flatMap((l) => { const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)/.exec(l); return m ? [{ pid: +m[1], pri: +m[2], cpu: +m[3], command: m[4] }] : []; });
  const before = await cpuIdle(), moved: number[] = [];
  for (const pid of cpuPlan(rows, release)) if ((await run("taskpolicy", [release ? "-B" : "-b", "-p", String(pid)])).ok) moved.push(pid);
  const r = { at: new Date().toISOString(), idle: +before.toFixed(2), [release ? "released" : "background"]: moved };
  if (moved.length) appendFileSync(join(state(), "cpu.jsonl"), JSON.stringify(r) + "\n", { mode: 0o600 });
  return r;
}

/** Rows for the OSDK objects ActivityReading and ActivityUse: the host, and the groups that use the most of anything. */
export function activityRows(r: any): { action: string; params: Record<string, unknown> }[] {
  const id = `mac-${r.at}`, used = new Map<string, any>();
  for (const list of Object.values(r.plan.users) as any[][]) for (const g of list) used.set(`${g.kind}:${g.name}`, g);
  const some = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
  return [{ action: "record-activity-reading", params: some({ activityId: id, measuredAt: r.at, host: "mac", constraint: r.plan.constraint ?? "", sustained: r.plan.sustained, cpuFree: r.cpu.free, loadAverage: r.cpu.load, cores: r.cores,
    memoryPressure: r.memory.pressure, swapUsedBytes: r.memory.swapUsedBytes, swapInBytesPerSec: r.memory.swapInBytesPerSec, diskMsPerOperation: r.disk?.msPerOperation, diskBytesPerSec: r.disk ? r.disk.readBytesPerSec + r.disk.writeBytesPerSec : null,
    networkBytesPerSec: r.network?.bytesPerSec, batteryPercent: r.energy.batteryPercent, onBattery: r.energy.onBattery, processes: r.processes, processesRead: r.readable, backgrounded: r.backgrounded?.length ?? 0 }) },
    ...[...used.values()].map((g) => ({ action: "record-activity-use", params: some({ useId: `${id}:${g.kind}:${g.name}`, activityId: id, kind: g.kind, name: g.name, processes: g.processes, cores: g.cores, memoryBytes: g.memoryBytes, diskBytesPerSec: g.diskBytesPerSec,
      networkBytesPerSec: g.networkBytesPerSec, energy: g.energy, processesWithoutDisk: g.diskUnknown }) }))];
}
/** The local OSDK server keeps a reading when the constraint changes, and one every half hour. Returns null when it is not time. */
async function keep(r: any, last: any): Promise<boolean | null> {
  if (last && last.constraint === (r.plan.constraint ?? null) && Date.parse(r.at) - Date.parse(last.at) < 30 * 60000) return null;
  const url = process.env.TANAOROSHI_OSDK_URL ?? "http://127.0.0.1:8790", file = process.env.TANAOROSHI_OSDK_TOKEN_FILE ?? join(FOREST, "workspaces/claude/awai-fleet-ops/osdk-data/token");
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !existsSync(file)) return false;
  const headers = { "content-type": "application/json", authorization: `Bearer ${readFileSync(file, "utf8").trim()}` };
  try {
    for (const { action, params } of activityRows(r)) {
      const a = await fetch(`${url}/api/v2/ontologies/tanaoroshi-supervisor/actions/${action}/apply`, { method: "POST", headers, body: JSON.stringify({ parameters: params }), signal: AbortSignal.timeout(5000) });
      if (!a.ok) return false;
    }
    return true;
  } catch { return false; }
}
async function activity() {
  mkdirSync(state(), { recursive: true });
  const out = await run("/usr/bin/python3", [join(import.meta.dirname, "../collector/activity.py")], 120000);
  if (!out.ok) throw new Error("the activity reading failed");
  const file = join(state(), "activity.json"), log = join(state(), "activity.jsonl"), prev = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const r = JSON.parse(out.out);
  r.plan = control.host_plan(r, prev?.plan?.constraint ?? null);
  r.backgrounded = (await cpu(false)).background;
  const kept = await keep(r, prev?.osdk ?? null);
  r.osdk = kept === true ? { at: r.at, constraint: r.plan.constraint ?? null } : prev?.osdk ?? null;
  r.osdkError = kept === false;
  delete r.groups;
  writeFileSync(file + ".tmp", JSON.stringify(r), { mode: 0o600 }); renameSync(file + ".tmp", file);
  const name = (k: string) => r.plan.users[k][0]?.name ?? null;
  appendFileSync(log, JSON.stringify({ at: r.at, constraint: r.plan.constraint ?? null, sustained: r.plan.sustained, free: r.cpu.free, load: r.cpu.load, pressure: r.memory.pressure, ms: r.disk?.msPerOperation ?? null, net: r.network?.bytesPerSec ?? null, battery: r.energy.batteryPercent, top: { cpu: name("cpu"), memory: name("memory"), disk: name("disk"), network: name("network") } }) + "\n", { mode: 0o600 });
  if (statSync(log).size > 4 << 20) { const l = readFileSync(log, "utf8").split("\n"); writeFileSync(log + ".tmp", l.slice(l.length >> 1).join("\n"), { mode: 0o600 }); renameSync(log + ".tmp", log); }
  return r;
}

async function measure(seen?: Awaited<ReturnType<typeof worktrees>>) {
  mkdirSync(state(), { recursive: true });
  const latest = join(state(), "latest.json"), prev = existsSync(latest) ? JSON.parse(readFileSync(latest, "utf8")) : null;
  const before = Object.fromEntries((prev?.levels?.disks ?? []).map((d: any) => [d.id, d.level]));
  const [w, d] = await Promise.all([seen ?? worktrees(), disks(before)]);
  const count = d.gadWorktrees === null ? null : w.list.length + d.gadWorktrees.length;
  const queue = w.list.map((x) => ({ path: x.path.replace(HOME, "~"), repo: x.repo.replace(FOREST + "/", ""), branch: x.branch, stage: x.stage, hold: x.hold ?? null, idleHours: Math.round(x.idleHours), prs: (x.prs ?? []).filter((p) => p.state === "OPEN").map((p) => p.number) }));
  const plan = control.plan({ worktrees: count ?? w.list.length, disks: d.disks, queue });
  const hist = join(state(), "history.jsonl"), line = { at: new Date().toISOString(), worktrees: count, mac: d.disks[0].freeGiB, gad: d.disks[1].freeGiB, constraint: plan.constraint };
  const past = existsSync(hist) ? readFileSync(hist, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const week = [...past, line].filter((x) => Date.parse(x.at) > Date.now() - 7 * 864e5), mean = (k: string) => { const v = week.map((x) => x[k]).filter((n) => typeof n === "number"); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
  const reading = { consumers: prev?.consumers, secondCopies: prev?.secondCopies, at: line.at, limits: control.limits, ...plan, disks: d.disks, perHost: { mac: w.list.length, gad: d.gadWorktrees?.length ?? null }, stashes: w.stashes,
    stages: Object.fromEntries(control.stages.map((s: string) => [s, queue.filter((q) => q.stage === s).length])), heldFor: queue.filter((q) => q.stage === "held"), mean: { worktrees: mean("worktrees"), mac: mean("mac"), gad: mean("gad"), readings: week.length } };
  writeFileSync(latest + ".tmp", JSON.stringify(reading, null, 1), { mode: 0o600 }); renameSync(latest + ".tmp", latest);
  appendFileSync(hist, JSON.stringify(line) + "\n", { mode: 0o600 });
  return reading;
}

const sha256 = (file: string): Promise<string> => new Promise((ok, no) => { const h = createHash("sha256"); createReadStream(file).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", no); });
function files(p: string): string[] {
  const s = lstatSync(p);
  return s.isDirectory() ? readdirSync(p).flatMap((n) => files(join(p, n))) : s.isFile() ? [p] : [];
}
/** Move what is left to workspaces, with checksums taken before and checked after. Same disk, so it is a rename. */
async function moveEvidence(w: Worktree): Promise<string> {
  const dest = placement.evidencePath(HOME, w.path, w.repo);
  if (existsSync(dest)) throw new Error(`already there: ${dest}`);
  // Root-cause filter (AWAI-4393): regenerable compiler output never enters worktree-evidence again, and an exact
  // duplicate of content already held is recorded in the manifest instead of being archived a second time.
  const held = await heldEvidenceHashes();
  const kept: string[] = [], skipped: { rel: string; verdict: string }[] = [];
  for (const rel of w.left) {
    const top = rel.replace(/\/$/, "");
    const src = join(w.path, top);
    if (!existsSync(src)) continue;
    const verdict = ev.collectVerdict(top, null, held);
    if (verdict === 'skip-regenerable') { skipped.push({ rel: top, verdict }); continue; }
    kept.push(top);
  }
  const sums: string[] = [];
  for (const rel of kept) for (const f of files(join(w.path, rel))) { const d = await sha256(f); const r = f.slice(w.path.length + 1); const v = ev.collectVerdict(r, d, held); if (v === 'skip-regenerable') continue; if (v === 'skip-duplicate') { sums.push(d + '  ' + r + '  (duplicate of held evidence, not copied)'); continue; } sums.push(d + '  ' + r); }
  for (const rel of kept) { mkdirSync(dirname(join(dest, rel)), { recursive: true }); try { renameSync(join(w.path, rel), join(dest, rel)); } catch { /* a file skipped as duplicate stays behind for the caller to see */ } }
  // Git counts a folder that only holds empty folders as untracked. rmdir refuses anything else.
  const prune = (d: string) => { if (lstatSync(d, { throwIfNoEntry: false })?.isDirectory()) { for (const n of readdirSync(d)) prune(join(d, n)); if (!readdirSync(d).length) rmdirSync(d); } };
  for (const top of new Set(w.left.map((r) => r.slice(0, r.indexOf(".agent-output/") + 13)))) if (top.endsWith(".agent-output")) prune(join(w.path, top));
  for (const l of sums) if ((await sha256(join(dest, l.slice(66)))) !== l.slice(0, 64)) throw new Error(`checksum differs: ${l.slice(66)}`);
  writeFileSync(join(dest, "SHA256SUMS"), sums.join("\n") + "\n");
  writeFileSync(join(dest, "README.md"), `# ${w.path.replace(HOME, "~")}\n\nFiles left in this worktree when Tanaoroshi's supervisor removed it on ${new Date().toISOString()}.\nRepository ${w.repo.replace(FOREST + "/", "")}, branch ${w.branch || "(detached)"}, HEAD ${w.head}.\n`);
  return dest;
}

async function collect(apply: boolean, seen?: Worktree[]) {
  const list = seen ?? (await worktrees()).list, out: any[] = [];
  const tracked = async (w: Worktree) => { const r = await git(w.path, "status", "--porcelain", "-uno"); return r.ok ? r.out.split("\n").filter(Boolean).length : -1; };
  for (const w of list) {
    const plain = removable(w), evidence = !plain && !w.broken && w.left.length > 0 && evidenceOnly(w, await tracked(w));
    if (!plain && !evidence) continue;
    if (!apply) { out.push({ path: w.path, branch: w.branch, idleHours: Math.round(w.idleHours), removed: false, evidence: evidence ? w.left.slice(0, 6) : undefined }); continue; }
    let moved: string | undefined;
    if (evidence) {
      const [now] = (await worktrees(w.path)).list;
      if (!now || now.head !== w.head || !evidenceOnly(now, await tracked(now))) { out.push({ path: w.path, removed: false, why: "状態が変わった" }); continue; }
      try { moved = await moveEvidence(now); } catch (e: any) { out.push({ path: w.path, removed: false, why: e.message }); continue; }
    }
    const [again] = (await worktrees(w.path)).list; // the state may have changed since the list was made
    if (again && moved && again.hold?.startsWith(`${IDLE_HOURS} 時間`)) again.hold = undefined; // the move itself touched it
    if (!again || !removable(again) || again.head !== w.head) { out.push({ path: w.path, removed: false, why: again?.hold ?? "状態が変わった", evidence: moved }); continue; }
    // Known regenerable junk is not evidence or a tracked change, but plain `git worktree remove` still refuses it.
    // Delete only the named junk entries after the fresh recheck; anything else remains and makes Git refuse.
    const junkStatus = await git(w.path, "status", "--porcelain", "-z", "--no-renames", "--ignored=traditional", "-uall");
    if (junkStatus.ok) for (const rel of junkPaths(junkStatus.out)) { try { rmSync(join(w.path, rel), { recursive: true, force: true }); } catch { /* Git will report the refusal */ } }
    const r = await run("git", ["-C", w.repo, "worktree", "remove", w.path], 300000);
    const b = r.ok && w.branch ? await run("git", ["-C", w.repo, "branch", "-D", w.branch]) : null; // allowed: every commit of HEAD is on origin (JUN-1596, owner 2026-12-18)
    out.push({ path: w.path, repository: w.repo.replace(FOREST + "/", ""), branch: w.branch, head: w.head, removed: r.ok, branchRemoved: b?.ok ?? null, evidence: moved, evidenceSums: moved ? join(moved, "SHA256SUMS") : undefined,
      ...(r.ok ? {} : { why: r.out.split("\n").slice(-2).join(" ").slice(0, 500) }) });
    mkdirSync(state(), { recursive: true });
    appendFileSync(join(state(), "removed.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...out.at(-1) }) + "\n", { mode: 0o600 });
  }
  return out;
}

/** finishWorktree (ontology action finish-worktree). VALIDATE_ONLY: inspect the one worktree and say whether it may go and
 *  why not. VALIDATE_AND_EXECUTE: the same, then collect it, which checks everything again just before removal, moves evidence
 *  with checksums and records the WorktreeRemoval in removed.jsonl. */
export async function finish(path: string, mode: placement.Mode) {
  const at = new Date().toISOString(), [w] = (await worktrees(path)).list;
  if (!w) {
    const refused = { at, path, mode, ok: false, refusals: ["not-a-linked-worktree"], removed: false };
    if (mode === "VALIDATE_AND_EXECUTE") {
      mkdirSync(state(), { recursive: true });
      appendFileSync(join(state(), "removed.jsonl"), JSON.stringify({ ...refused, host: "mac", repository: "", branch: "", head: "", zoneId: "", evidenceSums: "" }) + "\n", { mode: 0o600 });
    }
    return refused;
  }
  const v = finishVerdict(w), tracked = await git(w.path, "status", "--porcelain", "-uno");
  const evidence = !v.ok && !w.broken && w.left.length > 0 && evidenceOnly(w, tracked.ok ? tracked.out.split("\n").filter(Boolean).length : -1);
  const base = { at, path, mode, zone: placement.classifyPlacement("mac", path, "worktree").zoneId, stage: w.stage, ok: v.ok || evidence, refusals: evidence ? [] : v.refusals, evidenceOnly: evidence };
  if (mode !== "VALIDATE_AND_EXECUTE" || !base.ok) {
    const refused = { ...base, removed: false };
    if (mode === "VALIDATE_AND_EXECUTE") {
      mkdirSync(state(), { recursive: true });
      appendFileSync(join(state(), "removed.jsonl"), JSON.stringify({ ...refused, host: "mac", repository: w.repo.replace(FOREST + "/", ""), branch: w.branch, head: w.head, zoneId: base.zone, evidenceSums: "" }) + "\n", { mode: 0o600 });
    }
    return refused;
  }
  const [r] = await collect(true, [w]);
  const result = { ...base, ...(r ?? { removed: false, why: "collect skipped it" }) };
  if (!r) {
    mkdirSync(state(), { recursive: true });
    appendFileSync(join(state(), "removed.jsonl"), JSON.stringify({ ...result, host: "mac", repository: w.repo.replace(FOREST + "/", ""), branch: w.branch, head: w.head, zoneId: base.zone, evidenceSums: "" }) + "\n", { mode: 0o600 });
  }
  return result;
}

/** Rows cleanupPlan (ship.mts) judges: finish-worktree's verdict on every inspected worktree, without removing any. */
export async function cleanupRows() {
  const out: { path: string; branch: string; ok: boolean; refusals: string[]; evidenceOnly: boolean }[] = [];
  for (const w of (await worktrees()).list) {
    const v = finishVerdict(w);
    let evidence = false;
    if (!v.ok && !w.broken && w.left.length > 0) {
      const t = await git(w.path, "status", "--porcelain", "-uno");
      evidence = evidenceOnly(w, t.ok ? t.out.split("\n").filter(Boolean).length : -1);
    }
    out.push({ path: w.path, branch: w.branch, ok: v.ok, refusals: evidence ? [] : v.refusals, evidenceOnly: evidence });
  }
  return out;
}

/** Run the probe on a host: locally with sh, or over SSH with the script on standard input. */
const probe = (ssh: string | null, args: string[], ms = 1800000): Promise<Run> => new Promise((done) => {
  const q = (a: string) => `'${a.replace(/'/g, "'\\''")}'`;
  const p = ssh ? spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ssh, `sh -s -- ${args.map(q).join(" ")}`]) : spawn("sh", ["-s", "--", ...args]);
  let out = "", err = ""; const t = setTimeout(() => p.kill("SIGTERM"), ms);
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  p.on("close", (code) => { clearTimeout(t); done({ ok: code === 0 || out.includes("#vol"), out: out.trimEnd() || err.trim().split("\n").at(-1) || "" }); });
  p.stdin.end(dc.PROBE_SCRIPT);
});

/** Stashes and local branches of the repositories on this Mac, for the cleanup order. Reads only. */
async function refs(now: number) {
  const repos = ORGS.flatMap((o) => { try { return readdirSync(join(FOREST, o)).map((r) => join(FOREST, o, r)); } catch { return []; } }).filter((r) => existsSync(join(r, ".git")) && statSync(join(r, ".git")).isDirectory());
  const stashes: dc.Stash[] = [], branches: dc.Branch[] = [];
  await pool(repos, 6, async (repo) => {
    const def = (await git(repo, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD")).out || "origin/main";
    const st = (await git(repo, "stash", "list", "--format=%H%x09%ct%x09%gs")).out.split("\n").filter(Boolean);
    if (st.length) {
      const pushed = new Set((await run("git", ["-C", repo, "log", "--remotes=origin", "--format=%T"], 120000)).out.split("\n"));
      for (const l of st) { const [sha, at, ...m] = l.split("\t"); const tree = (await git(repo, "rev-parse", `${sha}^{tree}`)).out; stashes.push({ repo: repo.replace(FOREST + "/", ""), sha, at: Number(at), subject: m.join(" "), inPushed: pushed.has(tree) }); }
    }
    const merged = new Set((await git(repo, "branch", "--merged", def, "--format=%(refname:short)")).out.split("\n"));
    const out = new Set((await git(repo, "worktree", "list", "--porcelain")).out.split("\n").filter((l) => l.startsWith("branch ")).map((l) => l.slice(7).replace("refs/heads/", "")));
    const local = (await git(repo, "for-each-ref", "refs/heads", "--format=%(refname:short)%09%(committerdate:unix)")).out.split("\n").filter(Boolean);
    for (const l of local) {
      const [name, at] = l.split("\t");
      if (out.has(name) || name === def.replace(/^origin\//, "")) continue; // a checked-out branch belongs to its worktree
      const un = await git(repo, "rev-list", "--count", name, "--not", "--remotes=origin");
      branches.push({ repo: repo.replace(FOREST + "/", ""), name, at: Number(at), merged: merged.has(name), unpushed: !un.ok || un.out === "" || Number(un.out) > 0 });
    }
  });
  return { stashes, branches, now };
}

async function scoreAll(only?: string[]): Promise<{ snapshot: dc.Snapshot; diff: ReturnType<typeof dc.diff> }> {
  mkdirSync(state(), { recursive: true });
  const now = Date.now(), at = new Date(now).toISOString(), hs = dc.hosts().filter((h) => !only || only.includes(h.id));
  const wt = hs.some((h) => h.id === "mac") ? await worktrees() : { list: [] as Worktree[] };
  // Unique work: anything not committed (untracked counts), ignored files, or commits that are neither merged nor on origin.
  const known = new Map(wt.list.map((w) => [w.path, { shipped: !!w.shipped, busy: w.busy, idleHours: w.idleHours,
    uniqueWip: w.dirty !== 0 || w.ignored.length > 0 || (w.unpushed ?? 1) > 0 && !w.merged }]));
  const snapshot: dc.Snapshot = { at, hosts: [], volumes: [], consumers: [] };
  await pool(hs, 5, async (h) => {
    const r = await probe(h.ssh, h.probes, h.minutes * 60000);
    const p = dc.parseProbe(h.host, r.out);
    if (!p.volumes.length) { snapshot.hosts.push({ host: h.id, reachable: false, error: r.out.slice(0, 200) }); return; }
    snapshot.hosts.push({ host: h.id, reachable: true });
    for (const v of p.volumes) if (!snapshot.volumes.some((x) => x.id === v.id)) snapshot.volumes.push(v); // the Mac's two probes see the same volumes
    snapshot.consumers.push(...dc.consumersOf(h.host, p, now, h.host === "mac" ? known : dc.gitKnown(p.git ?? [])));
    for (const r of p.reserve ?? []) (snapshot.reserves ??= []).push({ ...r, host: h.host });
    for (const i of p.images ?? []) if (!(snapshot.images ??= []).some((x) => x.host === h.host && x.path === i.path)) snapshot.images.push({ ...i, host: h.host, volume: dc.volumeOf(p.volumes, h.host, i.path) });
    for (const u of p.uses ?? []) (snapshot.uses ??= []).push({ host: h.host, use: u });
  });
  if (hs.some((h) => h.id === "mac")) { const r = await refs(now); snapshot.consumers.push(...dc.refConsumers("mac", "mac", now, r.stashes, r.branches)); }
  snapshot.hosts.sort((a, b) => a.host.localeCompare(b.host));
  const file = join(state(), "consumers.json"), prevFile = join(state(), "consumers.prev.json");
  const prev = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as dc.Snapshot : null;
  // A partial run (--host) replaces only the volumes it looked into, is compared only with those, and leaves the rest of the snapshot.
  const seen = new Set(snapshot.consumers.map((c) => c.volume)), part = (x: dc.Snapshot) => ({ ...x, volumes: x.volumes.filter((v) => seen.has(v.id)), consumers: x.consumers.filter((c) => seen.has(c.volume)) });
  const d = dc.diff(prev && only ? part(prev) : prev, only ? part(snapshot) : snapshot);
  const merged: dc.Snapshot = prev && only ? { at, hosts: [...prev.hosts.filter((x) => !snapshot.hosts.some((n) => n.host === x.host)), ...snapshot.hosts],
    volumes: [...prev.volumes.filter((v) => !snapshot.volumes.some((n) => n.id === v.id)), ...snapshot.volumes],
    reserves: [...(prev.reserves ?? []).filter((r) => !(snapshot.reserves ?? []).some((n) => n.host === r.host)), ...(snapshot.reserves ?? [])],
    images: [...(prev.images ?? []).filter((i) => !snapshot.hosts.some((n) => n.reachable && dc.hosts().some((h) => h.id === n.host && h.host === i.host && h.probes.some((p) => p.startsWith("i|"))))), ...(snapshot.images ?? [])],
    uses: [...(prev.uses ?? []).filter((u) => !(snapshot.uses ?? []).some((n) => n.host === u.host)), ...(snapshot.uses ?? [])], consumers: [...prev.consumers.filter((c) => !seen.has(c.volume)), ...snapshot.consumers] } : snapshot;
  if (prev) writeFileSync(prevFile, JSON.stringify(prev), { mode: 0o600 });
  const decided = dc.decideAll(merged);
  writeFileSync(file + ".tmp", JSON.stringify(decided), { mode: 0o600 }); renameSync(file + ".tmp", file);
  record(dc.summary(decided, d));
  return { snapshot: decided, diff: d };
}
/** latest.json keeps the consumer summary next to the reading; measure keeps it too. */
function record(consumers: unknown) {
  const latest = join(state(), "latest.json"), cur = existsSync(latest) ? JSON.parse(readFileSync(latest, "utf8")) : {};
  writeFileSync(latest + ".tmp", JSON.stringify({ ...cur, consumers }, null, 1), { mode: 0o600 }); renameSync(latest + ".tmp", latest);
}
function diffAgain() {
  const file = join(state(), "consumers.json"), prevFile = join(state(), "consumers.prev.json");
  if (!existsSync(file)) throw new Error("no score yet: run score first");
  const next = JSON.parse(readFileSync(file, "utf8")) as dc.Snapshot, prev = existsSync(prevFile) ? JSON.parse(readFileSync(prevFile, "utf8")) as dc.Snapshot : null;
  return dc.diff(prev, next);
}
/** Act on the rule's verdicts in the last snapshot. Each removal is checked again first on its host (REMOVE_CHECK). Worktrees,
 *  stashes and branches are left to collect. Every verdict and outcome goes to decisions.jsonl, with the bytes the volume
 *  really gained (freedBytes, from df) next to du's count (bytes): a hard-linked file frees nothing while another name stays. */
async function decideCmd(apply: boolean, only?: string[]) {
  const file = join(state(), "consumers.json");
  if (!existsSync(file)) throw new Error("no score yet: run score first");
  const snap = dc.decideAll(JSON.parse(readFileSync(file, "utf8")) as dc.Snapshot), ssh = new Map(dc.hosts().map((h) => [h.host, h.ssh]));
  const out: any[] = [];
  for (const c of snap.consumers.filter((x) => x.decision?.action === "remove" && x.decision.via === "rm" && (!only || only.includes(x.host))).sort((a, b) => b.bytes - a.bytes)) {
    const row: any = { at: new Date().toISOString(), id: c.id, bytes: c.bytes, ...c.decision, removed: false };
    if (apply) {
      const min = dc.MIN_IDLE_HOURS[c.decision!.rebuild as "low" | "medium" | "high"];
      const h = ssh.get(c.host) ?? null, q = (a: string) => `'${a.replace(/'/g, "'\\''")}'`, check = REMOVE_CHECK(min);
      const r = h ? await run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", h, `sh -c ${q(check)} sh ${q(c.path)}`], 1800000) : await run("sh", ["-c", check, "sh", c.path], 1800000);
      Object.assign(row, removeOutcome(r.out));
    }
    out.push(row);
    if (apply) { mkdirSync(state(), { recursive: true }); appendFileSync(join(state(), "decisions.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 }); }
  }
  const images: any[] = [];
  for (const d of (snap.imageDecisions ?? []).filter((x) => x.action === "remove").sort((a, b) => b.bytes - a.bytes)) {
    const row: any = { at: new Date().toISOString(), ...d, removed: false };
    if (apply && (!only || only.includes(d.host))) {
      // Again on the host: still a file, unchanged, and no process, loop device or mount names it now.
      const check = `f="$1"; m="$2"; [ -f "$f" ] && [ ! -L "$f" ] || { echo gone; exit 3; }
now=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f"); [ "$now" = "$m" ] || { echo changed; exit 4; }
b=$(basename "$f")
# this check, its forks and the processes that started it (shell, SSH session) name the file too; they do not count.
# Each process is read in the shell itself, so no helper process of this check is running while the list is read.
if [ -d /proc/1 ]; then anc=" $$ "; q=$$; while [ "$q" -gt 1 ] 2>/dev/null; do q=$(awk '/^PPid:/ {print $2}' /proc/$q/status 2>/dev/null); [ -n "$q" ] || break; anc="$anc$q "; done
  me=$(tr '\\0' ' ' < /proc/$$/cmdline)
  for p in /proc/[0-9]*; do case "$anc" in *" \${p#/proc/} "*) continue;; esac
    cl=$(tr '\\0' ' ' < "$p/cmdline" 2>/dev/null); [ "$cl" = "$me" ] && continue
    fd=$(ls -l "$p/fd" 2>/dev/null); case "$cl $fd" in *"$b"*) echo "used by \${p#/proc/}"; exit 5;; esac
  done
  case "$(losetup -a 2>/dev/null) $(cat /proc/mounts)" in *"$b"*) echo "loop or mount"; exit 5;; esac
else me=$(ps -o command= -p $$); procs=$(ps -axww -o pid=,command= | awk -v a="$$" -v b="$PPID" -v me="$me" '$1!=a && $1!=b {p=$1; $1=""; sub(/^ /, ""); if ($0 != me) print p" "$0}')
  case "$procs $(hdiutil info 2>/dev/null)" in *"$b"*) echo used; exit 5;; esac; fi
rm -f -- "$f" && echo removed`;
      const h = ssh.get(d.host) ?? null, q = (a: string) => `'${a.replace(/'/g, "'\\''")}'`, mtime = String((snap.images ?? []).find((i) => i.host === d.host && i.path === d.path)?.mtime ?? "");
      const r = h ? await run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", h, `sh -c ${q(check)} sh ${q(d.path)} ${q(mtime)}`], 600000) : await run("sh", ["-c", check, "sh", d.path, mtime], 600000);
      row.removed = r.out.trim().endsWith("removed"); row.check = r.out.trim().split("\n").at(-1);
    }
    images.push(row);
    if (apply && (!only || only.includes(d.host))) appendFileSync(join(state(), "decisions.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 });
  }
  const settings: any[] = [];
  for (const v of (snap.volumeDecisions ?? []).filter((x) => x.action === "set-reserve" && x.command)) {
    const row: any = { at: new Date().toISOString(), ...v, applied: false, requiresOwner: true, decision: "requires-owner-gate", rule: 38, humanStep: { instruction: `Owner executes on ${v.host}: ${v.command}`, precondition: "Verified ext4 volume reserve under target", completionSignalKind: "fleet-server-event", completionSignalMatch: `tune2fs:${v.volume}` } };
    settings.push(row);
    if (apply) appendFileSync(join(state(), "decisions.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 });
  }
  writeFileSync(file + ".tmp", JSON.stringify(snap), { mode: 0o600 }); renameSync(file + ".tmp", file);
  return { images, settings, removals: out, kept: snap.consumers.filter((c) => c.decision?.action === "keep" && c.bytes >= 10 * 1024 ** 3).sort((a, b) => b.bytes - a.bytes).map((c) => ({ id: c.id, GiB: gib(c.bytes), rule: c.decision!.rule, reason: c.decision!.reason })),
    collect: snap.consumers.filter((c) => c.decision?.via === "collect").map((c) => c.id) };
}
const gib = (b: number) => Math.round((b / 1024 ** 3) * 10) / 10;

/** Where Linux and macOS keep services, timers and cron jobs. */
const SERVICES = '/etc/systemd /home/*/.config/systemd /root/.config/systemd /etc/crontab /etc/cron.d /var/spool/cron /Library/LaunchDaemons /Library/LaunchAgents "$HOME/Library/LaunchAgents"';
/** POSIX sh run on the host before one removal, closed on anything it cannot see: the folder exists and is a real folder,
 *  nothing in it was touched within the idle window, no filesystem is mounted on or under it (rm would reach into it), no file
 *  of 1 MiB or more has another hard link (its bytes stay with the other name; gad AOSP out/, 2026-12-16), and no process has
 *  a file or working directory in it, under this name or under a bind mount of it. Without a readable mount table or lsof nothing is called unused.
 *  A service or timer that names the folder's parent (in a home folder: the folder) keeps it too: between two runs it has no process (gad kotobase-client/node_modules
 *  of a oneshot service, 2026-12-25). It prints the volume's
 *  free KiB before and after (for a folder in an image file: of the volume that holds the image), and the KiB in smaller hard-linked files that the removal does not free. */
export const REMOVE_CHECK = (idleHours: number, services = SERVICES) => `p="$1"; [ -d "$p" ] && [ ! -L "$p" ] || { echo gone; exit 3; }
o=$(dirname "$p"); case "$o" in /root|/home/*/*|/Users/*/*) ;; /home/*|/Users/*) o="$p";; esac; [ "$o" = /root ] && o="$p"; for u in ${services}; do [ -e "$u" ] || continue
  if grep -rhF -- "$o" "$u" 2>/dev/null | awk -v o="$o" '{s=$0; while (i=index(s, o)) {c=substr(s, i+length(o), 1); if (c !~ /[A-Za-z0-9._-]/) f=1; s=substr(s, i+length(o))}} END {exit !f}'; then echo "a service names its folder"; exit 9; fi; done
if [ -n "$(find "$p" -maxdepth 2 -mmin -${idleHours * 60} -print -quit 2>/dev/null)" ]; then echo recent; exit 4; fi
mounts=$(mount 2>/dev/null); [ -n "$mounts" ] || { echo "mounts unknown"; exit 7; }
case "$mounts" in *" on $p "*|*" on $p/"*) echo mounted; exit 7;; esac
if [ -n "$(find "$p" -xdev -type f -links +1 -size +1M -print -quit 2>/dev/null)" ]; then echo shared; exit 6; fi
command -v lsof >/dev/null || { echo "open files unknown"; exit 5; }
open=$(lsof -nP 2>/dev/null); [ -n "$open" ] || { echo "open files unknown"; exit 5; }
if printf '%s\\n' "$open" | awk -v p="$p" 'index($0, p) {f=1} END {exit !f}'; then echo open; exit 5; fi
# The same folder may be bind-mounted under another name, and a process may hold it open there (Linux).
trim=''; if [ -r /proc/self/mountinfo ]; then
  aliases=$(awk -v p="$p" '{split($0, h, " - "); split(h[2], t, " "); d[NR]=$3; r[NR]=$4; m[NR]=$5; n=NR; q=($5=="/" ? "" : $5); if (index(p"/", q"/")==1 && length($5)>=best) {best=length($5); w=NR}}
    END {q=(m[w]=="/" ? "" : m[w]); s=(r[w]=="/" ? "" : r[w]) substr(p, length(q)+1); for (i=1; i<=n; i++) if (i!=w && d[i]==d[w]) {x=(r[i]=="/" ? "" : r[i]);
      if (r[i]==s || index(r[i], s"/")==1) print m[i]; else if (index(s, x"/")==1) print (m[i]=="/" ? "" : m[i]) substr(s, length(x)+1)}}' /proc/self/mountinfo)
  if [ -n "$aliases" ] && printf '%s\\n' "$aliases" | { r=1; while IFS= read -r a; do printf '%s\\n' "$open" | awk -v p="$a" 'index($0, p) {f=1} END {exit !f}' && r=0; done; exit $r; }; then echo "open under another mount"; exit 5; fi
  # In an image file (loop device) the host gains space only when the filesystem gives the freed blocks back.
  src=$(df -P "$p" 2>/dev/null | awk 'NR==2 {print $1}'); case "$src" in /dev/loop*) trim=$(df -P "$p" | awk 'NR==2 {print $6}'); back=$(losetup -nO BACK-FILE "$src" 2>/dev/null);; esac
fi
linked=$(find "$p" -xdev -type f -links +1 -exec du -k {} + 2>/dev/null | awk '{s+=$1} END {print s+0}')
avail() { df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}'; }
up=$(dirname "$p"); [ -n "$trim" ] && [ -f "$back" ] && up=$(dirname "$back"); before=$(avail "$up")
rm -rf -- "$p" || { echo "remove failed"; exit 8; }
[ -z "$trim" ] || { sync -f "$trim"; fstrim "$trim"; } >/dev/null 2>&1
echo "removed $before $(avail "$up") $linked"`;
/** What one REMOVE_CHECK printed: removed or the reason it kept the folder, and on removal the bytes df saw the volume gain. */
export function removeOutcome(out: string): { removed: boolean; check: string; freedBytes: number | null; linkedBytes: number | null } {
  const last = out.trim().split("\n").at(-1) ?? "", m = /^removed(?: (\d+) (\d+) (\d+))?$/.exec(last);
  if (!m) return { removed: false, check: last, freedBytes: null, linkedBytes: null };
  return { removed: true, check: "removed", freedBytes: m[1] && m[2] ? (Number(m[2]) - Number(m[1])) * 1024 : null, linkedBytes: m[3] ? Number(m[3]) * 1024 : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (platform() !== "darwin") { console.error("runs on the Mac"); process.exit(3); }
  const cmd = process.argv[2];
  if (cmd === "measure") { const r = await measure(); console.log(JSON.stringify({ at: r.at, levels: r.levels, constraint: r.constraint, priorities: r.priorities, admit: r.admit, perHost: r.perHost, stages: r.stages, stashes: r.stashes, mean: r.mean }, null, 1)); }
  else if (cmd === "tick") {
    const f = join(state(), "latest.json"), last = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null, idle = await cpuIdle();
    if (postpone(idle, last?.priorities?.includes("disk-cleanup-now") ?? false)) { console.log(`${new Date().toISOString()} postponed: CPU ${Math.round(idle * 100)}% free`); process.exit(0); }
    const seen = await worktrees(), gone = new Set((await collect(true, seen.list)).filter((r) => r.removed).map((r) => r.path));
    const r = await measure({ ...seen, list: seen.list.filter((w) => !gone.has(w.path)) });
    console.log(JSON.stringify({ at: r.at, worktrees: r.levels.worktrees.count, disks: r.disks.map((d) => `${d.id} ${d.freeGiB}`), constraint: r.constraint, removed: [...gone] }));
  } else if (cmd === "activity") { const r = await activity(); console.log(JSON.stringify({ at: r.at, constraint: r.plan.constraint ?? null, free: r.cpu.free, cpu: r.plan.users.cpu.slice(0, 2).map((g: any) => `${g.name} ${g.cores}`), background: r.backgrounded, osdk: !r.osdkError })); }
  else if (cmd === "cpu") console.log(JSON.stringify(await cpu(process.argv.includes("--release"))));
  else if (cmd === "finish") { const p = process.argv[3]; if (!p || p.startsWith("--")) { console.error("usage: supervisor.mts finish <worktree path> [--execute]"); process.exit(2); }
    const r = await finish(resolve(p), process.argv.includes("--execute") ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY"); console.log(JSON.stringify(r, null, 1)); if (!r.ok) process.exitCode = 1; }
  else if (cmd === "collect") for (const r of await collect(process.argv.includes("--apply"))) console.log(JSON.stringify(r));
  else if (cmd === "score") {
    const i = process.argv.indexOf("--host"), only = i > 0 ? process.argv[i + 1].split(",") : undefined;
    const { snapshot: s, diff: d } = await scoreAll(only), sum = dc.summary(s, d, 15);
    console.log(JSON.stringify({ at: s.at, hosts: s.hosts, volumes: sum.volumes.map((v) => ({ id: v.id, freeGiB: v.freeGiB, sizeGiB: v.sizeGiB, safeGiB: gib(v.safeBytes), protectedGiB: gib(v.protectedBytes) })),
      top: sum.top.map((c) => ({ score: c.score, safe: c.safe, GiB: gib(c.bytes), kind: c.kind, id: c.id })), largestProtected: sum.largestProtected.slice(0, 10).map((c) => ({ GiB: gib(c.bytes), kind: c.kind, id: c.id, rule: c.protectedBy })),
      writers: d.writers.slice(0, 10).map((g) => ({ GiBPerHour: gib(g.bytesPerHour), GiB: gib(g.bytes), isNew: g.isNew, id: g.id })), volumesDelta: d.volumes, from: d.from }, null, 1));
  } else if (cmd === "diff") {
    const d = diffAgain();
    console.log(JSON.stringify({ from: d.from, to: d.to, hours: d.hours, volumes: d.volumes, writers: d.writers.slice(0, 15).map((g) => ({ GiBPerHour: gib(g.bytesPerHour), GiB: gib(g.bytes), isNew: g.isNew, id: g.id })),
      growth: d.growth.slice(0, 15).map((g) => ({ deltaGiB: gib(g.deltaBytes), GiB: gib(g.bytes), id: g.id })), gone: d.gone.length }, null, 1));
  }
  else if (cmd === "decide") { const i = process.argv.indexOf("--host"), r = await decideCmd(process.argv.includes("--apply"), i > 0 ? process.argv[i + 1].split(",") : undefined); console.log(JSON.stringify({ ...r, removals: r.removals.map((x) => ({ ...x, GiB: gib(x.bytes) })) }, null, 1)); }
  else if (cmd === 'evidence-audit') {
    const roots: string[] = [];
    for (let i = 3; i < process.argv.length; i++) { const a = process.argv[i]; if (a === '--root' && process.argv[i + 1]) roots.push(resolve(process.argv[++i])); }
    const r = await evidenceAudit(roots.length ? roots : EVIDENCE_ROOTS);
    const out = join(state(), 'evidence-ontology-' + r.at.slice(0, 10).replace(/-/g, '') + '.json');
    mkdirSync(state(), { recursive: true });
    // Compact summary only (Phase 2): aggregates + top 50, never a per-file dump. Bounded < 5 MB even for 933k files.
    writeFileSync(out + '.tmp', JSON.stringify(compactEvidenceCatalog(r), null, 1), { mode: 0o600 }); renameSync(out + '.tmp', out);
    console.log(JSON.stringify({ at: r.at, catalog: out, roots: r.roots, files: r.entries.length, byClass: r.byClass, safePhysicalBytes: r.totals, designDecision: { winner: r.designDecision.winner, totals: r.designDecision.totals, inputsDigest: r.designDecision.inputsDigest, requiresOwner: r.designDecision.requiresOwner } }, null, 1));
  }
  else if (cmd === 'graphql-audit') {
    const cands: gql.Candidate[] = [];
    const active = await activeWorkerPaths();
    cands.push(...await fastWorktreeCandidates(active));
    for (const root of EVIDENCE_ROOTS) { try { for (const name of readdirSync(root)) { const folder = join(root, name); try { if (!lstatSync(folder).isDirectory()) continue; } catch { continue; } const s = evidenceSource(folder); cands.push({ path: folder, repoSlug: s.repoSlug, branch: s.branch, headOid: s.headOid, kind: 'evidence' }); } } catch { } }
    cands.push({ path: 'jacob:remote-workspaces', repoSlug: null, branch: '', headOid: '', kind: 'remote', host: 'jacob' });
    const r = await graphqlAudit(cands);
    mkdirSync(state(), { recursive: true });
    const out = join(state(), 'graphql-audit-' + r.at.slice(0, 10).replace(/-/g, '') + '.json');
    writeFileSync(out + '.tmp', JSON.stringify({ at: r.at, candidates: cands.length, counts: r.counts, simpleCounts: r.simpleCounts, digest: r.digest, rows: [] }, null, 1), { mode: 0o600 }); renameSync(out + '.tmp', out);
    writeFileSync(out + '.rows.jsonl.tmp', r.rows.map((row) => JSON.stringify(row)).join(String.fromCharCode(10)) + String.fromCharCode(10), { mode: 0o600 }); renameSync(out + '.rows.jsonl.tmp', out + '.rows.jsonl');
    console.log(JSON.stringify({ at: r.at, catalog: out, candidates: cands.length, counts: r.counts, simpleCounts: r.simpleCounts, digest: r.digest }, null, 1));
  }
  else if (cmd === 'evidence-clean') {
    const roots: string[] = [];
    for (let i = 3; i < process.argv.length; i++) { const a = process.argv[i]; if (a === '--root' && process.argv[i + 1]) roots.push(resolve(process.argv[++i])); }
    const gi = process.argv.indexOf('--max-gib'); const maxGiB = gi > 0 && process.argv[gi + 1] ? Number(process.argv[gi + 1]) : 500;
    const apply = process.argv.includes('--apply');
    const r = apply ? await evidenceClean(roots.length ? roots : EVIDENCE_ROOTS, maxGiB * 1024 ** 3) : await evidenceAudit(roots.length ? roots : EVIDENCE_ROOTS);
    console.log(JSON.stringify(apply ? r : { at: r.at, mode: 'VALIDATE_ONLY', files: r.entries.length, byClass: r.byClass, safePhysicalBytes: r.totals }, null, 1));
  }
  else { console.error("usage: supervisor.mts tick | activity | cpu [--release] | measure | collect [--apply] | finish <path> [--execute] | score [--host a,b] | diff | decide [--apply]"); process.exit(2); }
}
