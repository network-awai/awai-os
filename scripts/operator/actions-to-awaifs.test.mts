import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  admitArtifact,
  admitRedirect,
  admitWorkBinding,
  selectArtifacts,
  split,
  readLegacyPart,
  deletionAllowed,
  confirmAbsent,
  installedFingerprint,
  verifyColdTranscript,
  PART,
  type GitHubArtifact,
  type ArtifactProgressState,
  type WorkBinding,
} from "./actions-to-awaifs.mts";

const sha = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");
const a: GitHubArtifact = {
  id: 10,
  digest: `sha256:${"a".repeat(64)}`,
  size_in_bytes: 8,
  expired: false,
  expires_at: "2027-02-12T00:00:00Z",
  workflow_run: { id: 9 },
};

test("admission rejects unknown digest, expired archive, changed size and unbound run", () => {
  assert.equal(admitArtifact(a), a);
  for (const p of [
    { digest: null as unknown as string },
    { expired: true },
    { size_in_bytes: 33 * 1024 ** 3 },
    { workflow_run: null as unknown as { id: number } },
    { id: -1 },
  ]) {
    assert.throws(() => admitArtifact({ ...a, ...p }));
  }
});

test("a peer proof byte stream must cover exactly the ordered parts, never only a peer success flag", async () => {
  const first = Buffer.from("first");
  const second = Buffer.from("second");
  const parts = [
    { bytes: first.length, sha256: sha(first) },
    { bytes: second.length, sha256: sha(second) },
  ];
  const bytes = Buffer.concat([first, second]);
  async function* feed(buf: Buffer): AsyncGenerator<Buffer> {
    yield buf.subarray(0, 2);
    yield buf.subarray(2, 8);
    yield buf.subarray(8);
  }
  await verifyColdTranscript(feed(bytes), parts);
  await assert.rejects(() => verifyColdTranscript(feed(bytes.subarray(0, bytes.length - 1)), parts));
  await assert.rejects(() => verifyColdTranscript(feed(Buffer.concat([bytes, Buffer.from("extra")])), parts));
  const wrong = Buffer.from(bytes);
  wrong[3]! ^= 1;
  await assert.rejects(() => verifyColdTranscript(feed(wrong), parts));
});

test("eventually consistent source deletion is retried, an unknown outcome never becomes success", async () => {
  let calls = 0;
  await confirmAbsent(() => (++calls < 3 ? { status: 0, stderr: "" } : { status: 1, stderr: "HTTP 404" }), async () => {});
  assert.equal(calls, 3);
  await assert.rejects(() => confirmAbsent(() => ({ status: 0, stderr: "" }), async () => {}));
  await assert.rejects(() => confirmAbsent(() => ({ status: 1, stderr: "HTTP 401" }), async () => {}));
});

test("a changed installed helper changes the runtime admission fingerprint", () => {
  const base = path.resolve(".agent-output/operator-tests");
  fs.mkdirSync(base, { recursive: true });
  const app = fs.mkdtempSync(path.join(base, "app-"));
  fs.mkdirSync(path.join(app, "src"));
  fs.writeFileSync(path.join(app, "awaivol.cljc"), "one");
  fs.writeFileSync(path.join(app, "src", "hash.cljc"), "two");
  const before = installedFingerprint(app);
  fs.writeFileSync(path.join(app, "src", "hash.cljc"), "changed");
  assert.notEqual(installedFingerprint(app), before);
  fs.rmSync(app, { recursive: true });
});

test("signed CDN redirect is HTTPS-only and never an arbitrary credential recipient", () => {
  assert.equal(
    admitRedirect("https://productionresultssa1.blob.core.windows.net/a?sig=private").hostname,
    "productionresultssa1.blob.core.windows.net",
  );
  for (const u of [
    "http://x.blob.core.windows.net/a",
    "https://github.com/a",
    "https://x.blob.core.windows.net.evil.test/a",
    "https://user:password@x.blob.core.windows.net/a",
    "https://x.blob.core.windows.net:8443/a",
  ]) {
    assert.throws(() => admitRedirect(u));
  }
});

test("arbitrary incoming frame boundaries preserve exact complete archive with bounded pieces", async () => {
  const bytes = crypto.randomBytes(PART * 2 + 73);
  async function* incoming(): AsyncGenerator<Buffer> {
    yield bytes.subarray(0, 11);
    yield bytes.subarray(11, PART + 1);
    yield bytes.subarray(PART + 1);
  }
  const parts: Buffer[] = [];
  for await (const p of split(incoming())) {
    assert.ok(p.length <= PART);
    parts.push(p);
  }
  assert.equal(parts.length, 3);
  assert.deepEqual(Buffer.concat(parts), bytes);
});

test("cold recovery validates offsets, full logical coverage and every SHA; corruption/missing data refuses", () => {
  const base = path.resolve(".agent-output/operator-tests");
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "cold-"));
  fs.mkdirSync(path.join(root, "packs"));
  const bytes = Buffer.from("abcdefgh");
  const pack = path.join(root, "packs", "pack-8.car");
  fs.writeFileSync(pack, Buffer.concat([Buffer.from("pad"), bytes]));
  const fm = {
    "file-size": 8,
    entries: [
      { offset: 0, length: 4, pack: 8, "pack-offset": 3, sha: sha(bytes.subarray(0, 4)) },
      { offset: 4, length: 4, pack: 8, "pack-offset": 7, sha: sha(bytes.subarray(4)) },
    ],
  };
  const p = { bytes: 8, sha256: sha(bytes) };
  assert.equal(readLegacyPart(root, fm, p), true);
  assert.throws(() => readLegacyPart(root, { ...fm, "file-size": 7 }, p));
  assert.throws(() => readLegacyPart(root, { ...fm, entries: [fm.entries[1]!, fm.entries[0]!] }, p));
  fs.writeFileSync(pack, Buffer.alloc(11));
  assert.throws(() => readLegacyPart(root, fm, p));
  fs.unlinkSync(pack);
  assert.throws(() => readLegacyPart(root, fm, p));
  fs.symlinkSync("/etc/hosts", pack);
  assert.throws(() => readLegacyPart(root, fm, p));
  fs.unlinkSync(pack);
  fs.rmdirSync(path.join(root, "packs"));
  fs.rmdirSync(root);
});

test("deletion requires complete independent readback and exact original identity, never local PUT acceptance", () => {
  const s: ArtifactProgressState = {
    id: a.id,
    digest: a.digest,
    sourceRun: 9,
    source: a,
    bytes: 8,
    sha256: a.digest.slice(7),
    receipt: { name: "receipt", bytes: 1, sha256: "d".repeat(64), verified: true },
    parts: [{ name: "part", bytes: 8, sha256: "c".repeat(64), verified: true, snapshot: "b".repeat(64) }],
  };
  const fresh = new Set(["receipt", "part"]);
  assert.equal(deletionAllowed(a, s, fresh), true);
  assert.equal(deletionAllowed(a, s), false);
  assert.equal(deletionAllowed(a, s, new Set(["part"])), false);
  for (const p of [
    { id: 11 },
    { digest: `sha256:${"b".repeat(64)}` },
    { sourceRun: 11 },
    { bytes: 9 },
    { receipt: { name: "receipt", bytes: 1, sha256: "d".repeat(64), verified: false } },
    { parts: [{ name: "part", bytes: 8, sha256: "c".repeat(64), verified: false, snapshot: "b".repeat(64) }] },
    { parts: [{ name: "part", bytes: 8, sha256: "c".repeat(64), verified: true }] },
    { parts: [] },
  ]) {
    assert.equal(deletionAllowed(a, { ...s, ...p }, fresh), false);
  }
});

test("selectArtifacts preserves explicit artifactIds order, skips deleted, rejects missing, and sorts by expires_at", () => {
  const inv: GitHubArtifact[] = [
    { ...a, id: 1, size_in_bytes: 500, expires_at: "2027-02-13T00:00:00Z" },
    { ...a, id: 2, size_in_bytes: 300, expires_at: "2027-02-11T00:00:00Z" },
    { ...a, id: 3, size_in_bytes: 200, expires_at: "2027-02-12T00:00:00Z" },
    { ...a, id: 4, size_in_bytes: 100, expires_at: "2027-02-11T00:00:00Z" },
  ];
  assert.deepEqual(
    selectArtifacts(inv, { "3": { deleted: true } }, { sortBy: "expires_at" }).map((x) => x.id),
    [4, 2, 1],
  );
  assert.deepEqual(
    selectArtifacts(inv, { "3": { deleted: true } }, { sortBy: "size" }).map((x) => x.id),
    [4, 2, 1],
  );
  assert.deepEqual(
    selectArtifacts(inv, { "3": { deleted: true } }, { artifactIds: [1, 3, 2, 1] }).map((x) => x.id),
    [1, 2],
  );
  assert.throws(() => selectArtifacts(inv, {}, { artifactIds: [999] }));
  assert.throws(() => selectArtifacts(inv, {}, { artifactIds: [1], maxArtifactBytes: 100 }));
  assert.throws(() => selectArtifacts(inv, {}, { artifactIds: [-1] }));
});

test("admitWorkBinding allows explicit work relocation only when repo, sourceSha256, ledger, and manifest match", () => {
  const digest = "e".repeat(64);
  const existing: WorkBinding = {
    repo: "network-awai/awai-os",
    work: "/old/pilot",
    sourceSha256: "f".repeat(64),
  };
  const owner: WorkBinding = {
    repo: "network-awai/awai-os",
    work: "/new/pilot",
    sourceSha256: "f".repeat(64),
  };
  const same = admitWorkBinding(existing, existing, { saveFileExists: false });
  assert.equal(same.relocated, false);

  const ok = admitWorkBinding(existing, owner, {
    relocateWorkFrom: "/old/pilot",
    saveFileExists: true,
    recoveryCatalog: digest,
    manifestSha256: digest,
  });
  assert.equal(ok.relocated, true);
  assert.equal(ok.binding.work, "/new/pilot");
  assert.equal(ok.binding.previousWork, "/old/pilot");

  assert.throws(() =>
    admitWorkBinding(existing, owner, { saveFileExists: true, recoveryCatalog: digest, manifestSha256: digest }),
  );
  assert.throws(() =>
    admitWorkBinding(existing, owner, {
      relocateWorkFrom: "/wrong/pilot",
      saveFileExists: true,
      recoveryCatalog: digest,
      manifestSha256: digest,
    }),
  );
  assert.throws(() =>
    admitWorkBinding(existing, owner, {
      relocateWorkFrom: "/old/pilot",
      saveFileExists: false,
      recoveryCatalog: digest,
      manifestSha256: digest,
    }),
  );
  assert.throws(() =>
    admitWorkBinding(existing, owner, {
      relocateWorkFrom: "/old/pilot",
      saveFileExists: true,
      recoveryCatalog: digest,
      manifestSha256: "0".repeat(64),
    }),
  );
  assert.throws(() =>
    admitWorkBinding({ ...existing, sourceSha256: "1".repeat(64) }, owner, {
      relocateWorkFrom: "/old/pilot",
      saveFileExists: true,
      recoveryCatalog: digest,
      manifestSha256: digest,
    }),
  );
});
