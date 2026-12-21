import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBatchQuery, parseBatch, mergeStateOf, verdictOf, simpleRuleOf, neverCommit, isOwnedSlug, slugOf, batchDigest, type Candidate, type RepoBatch } from '../supervisor/github-graphql.mts';

const oid = (c: string) => c.repeat(40).slice(0, 40);
const cand = (o: Partial<Candidate> = {}): Candidate => ({ path: '/wt/x', repoSlug: 'network-awai/awai-os', branch: 'feat/x', headOid: oid('a'), kind: 'worktree', ...o });
const batch = (o: Partial<RepoBatch> = {}): RepoBatch => ({ slug: 'network-awai/awai-os', defaultBranch: { name: 'main', oid: oid('d') }, refs: {}, objects: {}, commitPrs: {}, ...o });
const clean = { dirtyUnique: false, buildOnlyIgnored: false, keyOrEncryptedOrActive: false, headOid: oid('a'), branch: 'feat/x' };

test('owned orgs only: hikari-baito-ludo, GFTD and mithril never query', () => {
test('hard-protected: ~/.Trash and live claude ledgers verdict PROTECT and simple PROTECT', () => {
  for (const p of ['/Users/a/.Trash/x', '/Users/a/github/workspaces/claude/awai-fleet-ops/actions.jsonl', '/Users/a/github/workspaces/claude/awai-signing-ledger/x']) {
    assert.equal(verdictOf(cand({ path: p }), batch({ objects: { [oid('a')]: true } }), clean).verdict, 'KEY_OR_ENCRYPTED_OR_ACTIVE', p);
  }
  assert.equal(simpleRuleOf('MERGED_CLEAN', { dirtyShortStat: '', changedFiles: [{ path: '/Users/a/.Trash/x', bytes: 1 }], branch: 'feat/x', defaultBranch: 'main', active: false, locked: false }).rule, 'PROTECT');
  assert.equal(neverCommit('/Users/a/github/workspaces/claude/awai-comet-kvm-pilot/comet.mts', 1) || simpleRuleOf('MERGED_CLEAN', { dirtyShortStat: '', changedFiles: [{ path: '/Users/a/github/workspaces/claude/awai-comet-kvm-pilot/comet.mts', bytes: 1 }], branch: 'feat/x', defaultBranch: 'main', active: false, locked: false }).rule, 'PROTECT');
});
  assert.equal(isOwnedSlug('network-awai/awai-os'), true);
  assert.equal(isOwnedSlug('cloud-itonami/itonami'), true);
  assert.equal(isOwnedSlug('kotoba-lang/hikari-baito-ludo'), false);
  assert.equal(isOwnedSlug('gftd/secret'), false);
  assert.equal(isOwnedSlug(null), false);
  assert.equal(slugOf('git@github.com:network-awai/awai-os.git'), 'network-awai/awai-os');
  assert.equal(slugOf('https://github.com/kotoba-lang/hikari-baito-ludo.git'), null);
});

test('batch query: aliased, chunked, carries branch ref, HEAD object, branch PRs and commit PRs', () => {
  const many = Array.from({ length: 45 }, (_, i) => cand({ path: '/wt/' + i, headOid: oid(String(i % 10)) }));
  const queries = buildBatchQuery('network-awai/awai-os', many, 40);
  assert.equal(queries.length, 2);
  assert.match(queries[0], /repository\(owner:"network-awai", name:"awai-os"\)/);
  assert.match(queries[0], /ref\(qualifiedName:"refs\/heads\/feat\/x"\)/);
  assert.match(queries[0], /pullRequests\(headRefName:"feat\/x"/);
  assert.match(queries[0], /associatedPullRequests/);
  assert.match(queries[0], /defaultBranchRef/);
});

test('merge states: merged PR, pushed-only, in default branch, open PR, closed unmerged, missing', () => {
  const merged = batch({ refs: { 'feat/x': { oid: oid('b'), prs: [{ number: 9, state: 'MERGED', mergedAt: '2026-12-20T00:00:00Z', mergeCommitOid: oid('c'), headRefOid: oid('a'), url: 'u' }] } } });
  assert.equal(mergeStateOf(cand(), merged).mergeState, 'merged');
  assert.equal(verdictOf(cand(), merged, clean).verdict, 'MERGED_CLEAN');
  const pushed = batch({ objects: { [oid('a')]: true } });
  assert.equal(mergeStateOf(cand(), pushed).mergeState, 'pushed-only');
  assert.equal(verdictOf(cand(), pushed, clean).verdict, 'PUSHED_CLEAN');
  const inDef = batch({ defaultBranch: { name: 'main', oid: oid('a') } });
  assert.equal(mergeStateOf(cand(), inDef).mergeState, 'in-default-branch');
  const open = batch({ refs: { 'feat/x': { oid: oid('b'), prs: [{ number: 3, state: 'OPEN', mergedAt: null, mergeCommitOid: null, headRefOid: oid('a'), url: 'u' }] } } });
  assert.equal(mergeStateOf(cand(), open).mergeState, 'open-pr');
  assert.equal(verdictOf(cand(), open, clean).verdict, 'GRAPHQL_UNKNOWN_OR_EXTERNAL');
  const closed = batch({ refs: { 'feat/x': { oid: '', prs: [{ number: 4, state: 'CLOSED', mergedAt: null, mergeCommitOid: null, headRefOid: oid('a'), url: 'u' }] } } });
  assert.equal(mergeStateOf(cand(), closed).mergeState, 'closed-unmerged');
  const missing = batch({ objects: { [oid('a')]: false } });
  assert.equal(mergeStateOf(cand(), missing).mergeState, 'missing-on-github');
  assert.equal(verdictOf(cand(), missing, clean).verdict, 'UNPUSHED_OR_MISSING_ON_GITHUB');
  const detached = batch({ commitPrs: { [oid('a')]: [{ number: 7, state: 'MERGED', mergedAt: '2026-12-20T00:00:00Z', mergeCommitOid: oid('c'), headRefOid: oid('a'), url: 'u' }] } });
  assert.equal(mergeStateOf(cand({ branch: '' }), detached).mergeState, 'merged', 'detached HEAD merged via its commit');
});

test('fail-closed: partial or error rows are unknown, external repos never safe, dirty unique protects', () => {
  assert.equal(verdictOf(cand(), null, clean).verdict, 'GRAPHQL_UNKNOWN_OR_EXTERNAL');
  assert.equal(verdictOf(cand({ repoSlug: 'evil/x' }), batch(), clean).verdict, 'GRAPHQL_UNKNOWN_OR_EXTERNAL');
  assert.equal(verdictOf(cand(), batch(), { ...clean, keyOrEncryptedOrActive: true }).verdict, 'KEY_OR_ENCRYPTED_OR_ACTIVE');
  const pushed = batch({ objects: { [oid('a')]: true } });
  assert.equal(verdictOf(cand(), pushed, { ...clean, dirtyUnique: true }).verdict, 'MERGED_OR_PUSHED_DIRTY_UNIQUE');
  assert.equal(verdictOf(cand(), pushed, { ...clean, buildOnlyIgnored: true }).verdict, 'MERGED_OR_PUSHED_IGNORED_OR_BUILD_ONLY');
});

test('simple rule: merged deletes, unpushed commits and pushes, secrets and big binaries protect', () => {
  const base = { dirtyShortStat: '', changedFiles: [] as { path: string; bytes: number }[], branch: 'feat/x', defaultBranch: 'main', active: false, locked: false };
  assert.equal(simpleRuleOf('MERGED_CLEAN', base).rule, 'MERGED_DELETE');
  assert.equal(simpleRuleOf('PUSHED_CLEAN', base).rule, 'MERGED_DELETE');
  assert.equal(simpleRuleOf('UNPUSHED_OR_MISSING_ON_GITHUB', base).rule, 'UNPUSHED_COMMIT_PUSH_THEN_DELETE');
  assert.equal(simpleRuleOf('MERGED_OR_PUSHED_DIRTY_UNIQUE', base).rule, 'UNPUSHED_COMMIT_PUSH_THEN_DELETE');
  assert.equal(simpleRuleOf('KEY_OR_ENCRYPTED_OR_ACTIVE', base).rule, 'PROTECT');
  assert.equal(simpleRuleOf('MERGED_CLEAN', { ...base, active: true }).rule, 'PROTECT');
  assert.equal(simpleRuleOf('MERGED_CLEAN', { ...base, branch: 'main' }).rule, 'PROTECT');
  assert.equal(simpleRuleOf('UNPUSHED_OR_MISSING_ON_GITHUB', { ...base, changedFiles: [{ path: 'src/.env', bytes: 10 }] }).rule, 'PROTECT');
  assert.equal(simpleRuleOf('UNPUSHED_OR_MISSING_ON_GITHUB', { ...base, changedFiles: [{ path: 'src/big.bin', bytes: 11 * 1024 * 1024 }] }).rule, 'PROTECT');
  assert.equal(simpleRuleOf('UNPUSHED_OR_MISSING_ON_GITHUB', { ...base, changedFiles: [{ path: 'target/lib.rlib', bytes: 100 }] }).rule, 'PROTECT');
  assert.equal(neverCommit('keys/id_ed25519', 10), true);
  assert.equal(neverCommit('.agent-output/x.json', 10), true);
  assert.equal(neverCommit('src/app.mts', 10), false);
});

test('parseBatch and digest are deterministic over mocked GraphQL data', () => {
  const cs = [cand()];
  const data = { data: { r0: { defaultBranchRef: { name: 'main', target: { oid: oid('d') } }, branchRef: { target: { oid: oid('b') } }, branchPrs: { nodes: [] }, headObject: { oid: oid('a') }, headCommit: { associatedPullRequests: { nodes: [] } } } } };
  const b = parseBatch('network-awai/awai-os', cs, data);
  assert.deepEqual([b.defaultBranch?.oid, b.objects[oid('a')], mergeStateOf(cs[0], b).mergeState], [oid('d'), true, 'pushed-only']);
  const rows = [{ path: '/wt/x', verdict: 'PUSHED_CLEAN' as const, mergeState: 'pushed-only' as const }];
  assert.equal(batchDigest(rows), batchDigest(rows));
  assert.match(batchDigest(rows), /^[0-9a-f]{64}$/);
});
