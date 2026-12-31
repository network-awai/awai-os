import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyArtifact, classifyEvidence, dedupeEntries, disposalDesignDecision, evaluateDesignDecision, classifyGate, collectVerdict, isKeyMaterial, isEncryptedArchive, isHardProtected, hardProtectedReason, sha256File, DESIGN_CRITERIA, type EvidenceEntry } from '../supervisor/evidence-ontology.mts';

test('hard-protected: ~/.Trash and the four live claude ledgers never classify safe', () => {
  for (const p of ['~/.Trash', '/Users/a/.Trash/claude/awai-fleet-ops/actions.jsonl', '~/github/workspaces/claude/awai-sign-publish-audit/ledger.jsonl', '/Users/a/github/workspaces/claude/awai-signing-ledger/x.rlib', '~/github/workspaces/claude/awai-fleet-ops/actions.jsonl', '~/github/workspaces/claude/awai-comet-kvm-pilot/comet.mts']) {
    assert.equal(isHardProtected(p), true, p);
    const c = classifyEvidence(entry(p, { artifactClass: 'build-output' }), now);
    assert.deepEqual([c.safe, c.disposalAction], [false, 'protect-key-or-active'], p);
    assert.equal(classifyArtifact(p).artifactClass, 'key-material', p);
  }
  assert.equal(isHardProtected('~/github/workspaces/claude/other-task/lib.rlib'), false);
  for (const p of ['~/.local/state/awai-fleet-ops', '/' + 'home/gad/.local/state/awai-fleet-ops/op-1/result.json', '/' + 'home/gad/github/workspaces/claude/awai-fleet-ops/efi/a.efi']) assert.equal(isHardProtected(p), true, p);
  for (const p of ['~/github/workspaces/claude/awai-fleet-ops-backup/x', '~/.local/state/awai-fleet-ops-old/x', '~/.local/state/other/x']) assert.equal(isHardProtected(p), false, p);
  assert.equal(collectVerdict('~/github/workspaces/claude/awai-fleet-ops/lib.rlib', null, new Set()), 'keep');
});
import { scanEvidenceRoot, collectKeep, EVIDENCE_ROOTS } from '../supervisor/supervisor.mts';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const now = Date.parse('2026-12-21T12:00:00.000Z');
const entry = (path: string, o: Partial<EvidenceEntry> = {}): EvidenceEntry => ({ path, artifactClass: classifyArtifact(path).artifactClass, physicalBytes: 4096, logicalBytes: 4096, isSparse: false, hardlinkCount: 1, sha256: null, contentGroupId: null, isDuplicate: false, canonicalPath: null, sourceWorktree: null, disposalAction: 'owner-review', reason: '', safe: false, mtimeMs: now - 30 * 864e5, ...o });

test('classification: build output, audit evidence, key material, encrypted archive, fixtures, models', () => {
  assert.equal(classifyArtifact('/x/claude/lib.rlib').artifactClass, 'build-output');
  assert.equal(classifyArtifact('/x/a/target/debug/lib.o').artifactClass, 'build-output');
  assert.equal(classifyArtifact('/x/node_modules/pkg/index.js').artifactClass, 'build-output');
  assert.equal(classifyArtifact('/x/SHA256SUMS').artifactClass, 'audit-evidence');
  assert.equal(classifyArtifact('/x/receipt.json').artifactClass, 'audit-evidence');
  assert.equal(classifyArtifact('/x/run.log').artifactClass, 'audit-evidence');
  assert.equal(classifyArtifact('/x/id_ed25519').artifactClass, 'key-material');
  assert.equal(classifyArtifact('/x/release.p12').artifactClass, 'key-material');
  assert.equal(classifyArtifact('/x/.ssh/config').artifactClass, 'key-material');
  assert.equal(classifyArtifact('/x/blob.age').artifactClass, 'encrypted-archive');
  assert.equal(classifyArtifact('/x/disk.raw').artifactClass, 'vm-fixture-image');
  assert.equal(classifyArtifact('/x/ota-131.zip').artifactClass, 'package-artifact');
  assert.equal(classifyArtifact('/x/runtime.squashfs').artifactClass, 'package-artifact');
  assert.equal(classifyArtifact('/x/Qwen3.5-4B-Q4_K_M.gguf').artifactClass, 'model-weight');
  assert.equal(classifyArtifact('/x/mystery.bin').artifactClass, 'unknown');
  assert.equal(isKeyMaterial('/x/.env.production'), true);
  assert.equal(isEncryptedArchive('/x/backup.enc'), true);
});

test('disposal: regenerable and idle fixtures may go behind a tombstone; protected classes never do', () => {
  const build = classifyEvidence(entry('/x/lib.rlib'), now);
  assert.deepEqual([build.disposalAction, build.safe], ['delete-regenerable', true]);
  const audit = classifyEvidence(entry('/x/SHA256SUMS'), now);
  assert.deepEqual([audit.disposalAction, audit.safe], ['keep-audit-evidence', false]);
  const key = classifyEvidence(entry('/x/id_rsa'), now);
  assert.deepEqual([key.disposalAction, key.safe], ['protect-key-or-active', false]);
  const enc = classifyEvidence(entry('/x/blob.age'), now);
  assert.deepEqual([enc.disposalAction, enc.safe], ['protect-encrypted-unknown', false]);
  const fixture = classifyEvidence(entry('/x/old.raw'), now);
  assert.deepEqual([fixture.disposalAction, fixture.safe], ['delete-superseded-fixture', true]);
  const recent = classifyEvidence(entry('/x/new.raw', { mtimeMs: now - 864e5 }), now);
  assert.equal(recent.safe, false);
  const linked = classifyEvidence(entry('/x/old.raw', { hardlinkCount: 2 }), now);
  assert.equal(linked.safe, false);
  const model = classifyEvidence(entry('/x/m.gguf'), now);
  assert.deepEqual([model.disposalAction, model.safe], ['owner-review', false]);
  const dup = classifyEvidence(entry('/x/copy.squashfs', { isDuplicate: true, canonicalPath: '/x/runtime.squashfs', sha256: 'a'.repeat(64) }), now);
  assert.deepEqual([dup.disposalAction, dup.safe], ['deduplicate-keep-one', true]);
});

test('dedup: same-size copies hash to one group, canonical kept, others duplicate; budget caps hashing', async () => {
  const t = mkdtempSync(join(tmpdir(), 'ev-ontology-'));
  try {
    const a = join(t, 'a.squashfs'), b = join(t, 'b.squashfs'), c = join(t, 'c.squashfs');
    writeFileSync(a, 'x'.repeat(2 << 20)); writeFileSync(b, 'x'.repeat(2 << 20)); writeFileSync(c, 'y'.repeat(2 << 20));
    const big = { physicalBytes: 2 << 20, logicalBytes: 2 << 20 };
    const es = [entry(b, big), entry(a, big), entry(c, big)];
    await dedupeEntries(es, sha256File);
    const by = Object.fromEntries(es.map((e) => [e.path, e]));
    assert.equal(by[a].isDuplicate, false);
    assert.equal(by[a].contentGroupId, by[b].contentGroupId);
    assert.deepEqual([by[b].isDuplicate, by[b].canonicalPath], [true, a]);
    assert.equal(by[c].isDuplicate, false);
    assert.match(by[a].sha256 ?? '', /^[0-9a-f]{64}$/);
    const capped = [entry(b), entry(a)];
    await dedupeEntries(capped, sha256File, { maxBytes: 1 });
    assert.equal(capped.every((e) => e.sha256 === null && !e.isDuplicate), true);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test('sparse fixtures: physical bytes decide, logical size never counts as freed', () => {
  const sparse = classifyEvidence(entry('/x/nvme.raw', { physicalBytes: 1 << 20, logicalBytes: 256 * 1024 ** 3, isSparse: true }), now);
  assert.equal(sparse.physicalBytes, 1 << 20);
  assert.equal(sparse.safe, true, 'an idle sparse fixture may go, but only its physical bytes are freed');
});

test('collect filter: regenerable output and held duplicates never enter the evidence store', () => {
  const held = new Set(['b'.repeat(64)]);
  assert.equal(collectVerdict('.agent-output/claude/lib.rlib', null, held), 'skip-regenerable');
  assert.equal(collectVerdict('.agent-output/target/debug/app', null, held), 'skip-regenerable');
  assert.equal(collectVerdict('.agent-output/node_modules/x/index.js', null, held), 'skip-regenerable');
  assert.equal(collectVerdict('.agent-output/receipt.json', 'b'.repeat(64), held), 'skip-duplicate');
  assert.equal(collectVerdict('.agent-output/receipt.json', 'c'.repeat(64), held), 'keep');
  assert.equal(collectKeep('.agent-output/run.log', null, held), true);
  assert.equal(collectKeep('.agent-output/lib.so', null, held), false);
});

test('design decision: canonical weights, deterministic winner, tie and unknown gates go to the owner', () => {
  const d = disposalDesignDecision('2026-12-21T12:00:00.000Z');
  assert.equal(d.criteriaSetId, 'design-default@2026-12-18.2');
  assert.deepEqual(DESIGN_CRITERIA.map((c) => c.weight), [4, 3, 3, 2, 1, 3]);
  assert.deepEqual(d.totals, { 'classify-then-tombstone': 73, 'regenerable-only': 63, 'delete-everything': 16 });
  assert.equal(d.winner, 'classify-then-tombstone');
  assert.deepEqual([d.tie, d.requiresOwner], [false, false]);
  assert.match(d.inputsDigest, /^[0-9a-f]{64}$/);
  assert.equal(disposalDesignDecision('2026-12-21T12:00:00.000Z').inputsDigest, d.inputsDigest, 'same inputs, same digest');
  assert.equal(classifyGate('classify-then-tombstone').requiresOwner, false);
  assert.equal(classifyGate('delete-everything').requiresOwner, true);
  assert.equal(classifyGate('nonsense').requiresOwner, true);
  assert.throws(() => evaluateDesignDecision({ decisionId: 'x', question: 'q', scope: 's', options: [{ id: 'a', title: 'A' }], scores: [], hold: false, observedAt: '2026-12-21T12:00:00.000Z' }), /missing score/);
});

test('scan: Node fs walk reports physical bytes and does not follow symlinks', () => {
  const t = mkdtempSync(join(tmpdir(), 'ev-scan-'));
  try {
    mkdirSync(join(t, 'sub'), { recursive: true });
    writeFileSync(join(t, 'sub', 'f.rlib'), Buffer.alloc(8192));
    writeFileSync(join(t, 'note.json'), '{}');
    symlinkSync(join(t, 'note.json'), join(t, 'link.json'));
    const es = scanEvidenceRoot(t);
    assert.deepEqual(es.map((e) => e.path).sort(), [join(t, 'note.json'), join(t, 'sub', 'f.rlib')].sort());
    const f = es.find((e) => e.path.endsWith('f.rlib'))!;
    assert.equal(f.artifactClass, 'build-output');
    assert.ok(f.physicalBytes > 0 && f.logicalBytes === 8192);
    for (const r of EVIDENCE_ROOTS) assert.match(r, /github\/workspaces\/(worktree-evidence|workspace-cleanup\/archive)$/);
  } finally { rmSync(t, { recursive: true, force: true }); }
});
