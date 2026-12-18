// Second copy of local evidence in the owned Backblaze B2 evidence bucket (AWAI-4393), then release of the local copy.
//
//   node supervisor/offload.mts plan    <dir> --label NAME                   hash and scan only; nothing leaves the host
//   node supervisor/offload.mts upload  <dir> --label NAME [--bucket B] [--issue KEY --pr URL] [--jobs N]   upload content-addressed objects and verify each
//   node supervisor/offload.mts release <dir> --label NAME [--bucket B]      delete local files whose verified copy is in B2
//
// Objects are cas/sha256/<aa>/<sha256>, one per distinct content, with src_sha256 in the file info; B2 checks the SHA-1 on
// upload and the tool reads both back before it counts a copy. The manifest (kind, sha256, size, mtime, path, object) goes to
// manifests/<label>.tsv and is read back whole. Private keys, keystores and certificates with a private part never leave the
// host and are never deleted: a file is held back when its name says so, or when its bytes hold a PEM private-key block with a
// body. Release deletes a file only when it is unchanged since the plan (size and mtime) and its object verified. Never R2.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const BUCKET = "workspace-cleanup-evidence";
const state = () => join(process.env.TANAOROSHI_HOME ?? join(homedir(), "Library/Application Support/network.itonami.tanaoroshi"), "supervisor");

/** Names that are key material whatever they hold. */
export const SECRET_NAME = /(\.(key|p12|pfx|jks|pk8|keystore|kdbx|age-key)$|(^|\/)(id_(rsa|ed25519|ecdsa)[^/]*|[^/]*keystore[^/]*|[^/]*secret[^/]*|\.env[^/]*)$)/i;
/** A PEM private-key header followed by at least 40 base64 characters: real key material, not a string constant. */
export const PRIVATE_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\r?\n?[A-Za-z0-9+/=\r\n]{40}/;

export type Entry = { kind: "file" | "symlink" | "secret"; path: string; size: number; mtimeMs: number; sha256: string; sha1: string; target?: string; why?: string };

/** One pass over the bytes: both hashes, and whether a private-key block appears anywhere (blocks may span chunks). */
export function hashFile(file: string): Promise<{ sha256: string; sha1: string; privateKey: boolean }> {
  return new Promise((ok, no) => {
    const a = createHash("sha256"), b = createHash("sha1"); let tail = "", found = false;
    createReadStream(file).on("data", (d: Buffer) => {
      a.update(d); b.update(d);
      if (!found) { const s = tail + d.toString("latin1"); if (PRIVATE_BLOCK.test(s)) found = true; tail = s.slice(-200); }
    }).on("end", () => ok({ sha256: a.digest("hex"), sha1: b.digest("hex"), privateKey: found })).on("error", no);
  });
}

export function walk(root: string): string[] {
  const out: string[] = [];
  const go = (p: string) => { const s = lstatSync(p); if (!s.isDirectory()) { out.push(p); return; } let ns: string[]; try { ns = readdirSync(p).sort(); } catch { out.push(p); return; } for (const n of ns) go(join(p, n)); };
  go(root); return out;
}

export const objectKey = (sha256: string) => `cas/sha256/${sha256.slice(0, 2)}/${sha256}`;
export function manifestTsv(root: string, es: Entry[]): string {
  return ["kind\tsha256\tsize\tmtime_ms\tpath\tobject", ...es.map((e) => [e.kind, e.sha256, e.size, Math.round(e.mtimeMs), relative(root, e.path), e.kind === "file" ? objectKey(e.sha256) : e.kind === "symlink" ? `-> ${e.target}` : `held: ${e.why}`].join("\t"))].join("\n") + "\n";
}
/** Which local files the release may delete: verified, unchanged, never a secret or a symlink. */
export function releasable(es: Entry[], verified: Set<string>, now: (p: string) => { size: number; mtimeMs: number } | null): Entry[] {
  return es.filter((e) => { if (e.kind !== "file" || !verified.has(e.sha256)) return false; const s = now(e.path); return !!s && s.size === e.size && Math.round(s.mtimeMs) === Math.round(e.mtimeMs); });
}

/** The EvidenceSecondCopy object (ontology.mts) for a label, kept in latest.json under secondCopies. */
export function secondCopy(r: { at: string; label: string; root: string; bucket: string; manifest: string; manifestOk: boolean; files: number; objects: number; verified: number; bytes: number; secrets: unknown[] | number; failed: unknown[] }, released = { released: 0, releasedBytes: 0 }, refs = { issueKey: "", pullRequest: "" }) {
  return { label: r.label, recordedAt: r.at, host: hostname(), root: r.root, bucket: r.bucket, manifest: r.manifest, manifestOk: r.manifestOk, files: r.files, objects: r.objects, verified: r.verified, bytes: r.bytes,
    held: Array.isArray(r.secrets) ? r.secrets.length : r.secrets, failed: r.failed.length, ...released, ...refs };
}
function remember(obj: ReturnType<typeof secondCopy>) {
  const f = join(state(), "latest.json"), cur = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
  const prev = cur.secondCopies?.[obj.label] ?? {};
  writeFileSync(f + ".tmp", JSON.stringify({ ...cur, secondCopies: { ...(cur.secondCopies ?? {}), [obj.label]: { ...obj, issueKey: obj.issueKey || prev.issueKey || "", pullRequest: obj.pullRequest || prev.pullRequest || "" } } }, null, 1), { mode: 0o600 });
  renameSync(f + ".tmp", f);
}

type Run = { ok: boolean; out: string };
const run = (cmd: string, args: string[], ms = 3600000): Promise<Run> => new Promise((done) =>
  execFile(cmd, args, { timeout: ms, maxBuffer: 64 << 20, encoding: "utf8" }, (e, out, err) => done({ ok: !e, out: String(out ?? "") + (e ? String(err ?? "") : "") })));
async function pool<T>(xs: T[], n: number, f: (x: T) => Promise<void>) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await f(xs[i++]); })); }

async function plan(root: string): Promise<Entry[]> {
  const es: Entry[] = [];
  await pool(walk(root), 4, async (p) => {
    const s = lstatSync(p);
    if (s.isSymbolicLink()) { es.push({ kind: "symlink", path: p, size: 0, mtimeMs: s.mtimeMs, sha256: "", sha1: "", target: readlinkSync(p) }); return; }
    if (s.isDirectory()) { es.push({ kind: "secret", path: p, size: 0, mtimeMs: s.mtimeMs, sha256: "", sha1: "", why: "unreadable directory" }); return; }
    if (!s.isFile()) return;
    let h: Awaited<ReturnType<typeof hashFile>>;
    try { h = await hashFile(p); } catch { es.push({ kind: "secret", path: p, size: s.size, mtimeMs: s.mtimeMs, sha256: "", sha1: "", why: "unreadable: kept, not uploaded" }); return; }
    const byName = SECRET_NAME.test(relative(root, p));
    es.push({ kind: byName || h.privateKey ? "secret" : "file", path: p, size: s.size, mtimeMs: s.mtimeMs, ...h, why: byName ? "key-material name" : h.privateKey ? "private-key block in content" : undefined });
  });
  return es.sort((a, b) => a.path.localeCompare(b.path));
}

/** The object's stored hashes: B2's SHA-1 (or large_file_sha1) and our src_sha256. */
async function stored(bucket: string, key: string): Promise<{ sha1: string; sha256: string; size: number } | null> {
  const r = await run("b2", ["file", "info", `b2://${bucket}/${key}`], 120000);
  if (!r.ok) return null;
  try { const j = JSON.parse(r.out); const sha1 = j.contentSha1 && j.contentSha1 !== "none" ? j.contentSha1.replace(/^unverified:/, "") : j.fileInfo?.large_file_sha1 ?? ""; return { sha1, sha256: j.fileInfo?.src_sha256 ?? "", size: Number(j.contentLength ?? j.size) }; } catch { return null; }
}

async function upload(root: string, label: string, bucket: string, refs: { issueKey: string; pullRequest: string }, jobs = 6) {
  const es = await plan(root), files = es.filter((e) => e.kind === "file"), uniq = [...new Map(files.map((e) => [e.sha256, e])).values()];
  const verified = new Set<string>(), failed: string[] = [];
  await pool(uniq, jobs, async (e) => {
    const key = objectKey(e.sha256), have = await stored(bucket, key);
    if (!(have && have.sha256 === e.sha256 && have.sha1 === e.sha1 && have.size === e.size)) {
      const r = await run("b2", ["file", "upload", "--no-progress", "--sha1", e.sha1, "--info", `src_sha256=${e.sha256}`, bucket, e.path, key]);
      if (!r.ok) { failed.push(`${relative(root, e.path)}: upload failed`); return; }
    }
    const got = await stored(bucket, key);
    if (got && got.sha256 === e.sha256 && got.sha1 === e.sha1 && got.size === e.size) verified.add(e.sha256); else failed.push(`${relative(root, e.path)}: read-back differs`);
  });
  const tsv = manifestTsv(root, es), mkey = `manifests/${label}.tsv`, tmp = join(tmpdir(), `offload-${process.pid}.tsv`);
  writeFileSync(tmp, tsv);
  const up = await run("b2", ["file", "upload", "--no-progress", bucket, tmp, mkey]), back = join(tmpdir(), `offload-${process.pid}.back.tsv`);
  const dl = up.ok ? await run("b2", ["file", "download", "--no-progress", `b2://${bucket}/${mkey}`, back]) : up;
  const manifestOk = dl.ok && existsSync(back) && readFileSync(back, "utf8") === tsv;
  for (const f of [tmp, back]) if (existsSync(f)) unlinkSync(f);
  const rec = { at: new Date().toISOString(), label, root, bucket, manifest: mkey, manifestOk, files: files.length, objects: uniq.length, verified: verified.size, bytes: files.reduce((a, e) => a + e.size, 0),
    secrets: es.filter((e) => e.kind === "secret").map((e) => ({ path: relative(root, e.path), why: e.why })), symlinks: es.filter((e) => e.kind === "symlink").length, failed };
  mkdirSync(state(), { recursive: true });
  writeFileSync(join(state(), `offload-${label}.json`), JSON.stringify({ ...rec, entries: es.map((e) => ({ ...e, verified: verified.has(e.sha256) })) }), { mode: 0o600 });
  appendFileSync(join(state(), "offload.jsonl"), JSON.stringify({ ...rec, secrets: rec.secrets.length }) + "\n", { mode: 0o600 });
  remember(secondCopy(rec, undefined, refs));
  return rec;
}

/** Delete what the last verified upload of this label covers. A failed manifest read-back or any upload failure stops it. */
function release(root: string, label: string) {
  const f = join(state(), `offload-${label}.json`);
  if (!existsSync(f)) throw new Error("no upload record for this label");
  const r = JSON.parse(readFileSync(f, "utf8"));
  if (r.root !== root || !r.manifestOk || r.failed.length) throw new Error("upload record is incomplete: nothing released");
  const es: (Entry & { verified: boolean })[] = r.entries, verified = new Set(es.filter((e) => e.verified).map((e) => e.sha256));
  const go = releasable(es, verified, (p) => { try { const s = lstatSync(p); return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null; } catch { return null; } });
  let bytes = 0; for (const e of go) { unlinkSync(e.path); bytes += e.size; }
  const prune = (d: string) => { if (!lstatSync(d, { throwIfNoEntry: false })?.isDirectory()) return; try { for (const n of readdirSync(d)) prune(join(d, n)); if (d !== root && !readdirSync(d).length) rmdirSync(d); } catch { /* unreadable: kept */ } };
  prune(root);
  writeFileSync(join(root, "OFFLOADED-TO-B2.md"), `# Second copy in Backblaze B2\n\nOn ${new Date().toISOString()} the files listed in b2://${r.bucket}/${r.manifest} were removed here after their content-addressed copies\n(cas/sha256/<aa>/<sha256>) were read back with matching SHA-1 and SHA-256. Files held back as key material stay in place.\n`);
  const rec = { at: new Date().toISOString(), label, root, bucket: r.bucket, manifest: r.manifest, released: go.length, releasedBytes: bytes, kept: es.length - go.length };
  appendFileSync(join(state(), "offload.jsonl"), JSON.stringify({ release: true, ...rec }) + "\n", { mode: 0o600 });
  remember(secondCopy(r, { released: go.length, releasedBytes: bytes }));
  return rec;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [cmd, dir] = process.argv.slice(2), opt = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const label = opt("--label"), bucket = opt("--bucket") ?? BUCKET;
  if (!dir || !label || !/^[\w.-]+$/.test(label) || !statSync(dir).isDirectory()) { console.error("usage: offload.mts plan|upload|release <dir> --label NAME [--bucket B]"); process.exit(2); }
  const root = resolve(dir);
  if (cmd === "plan") { const es = await plan(root); console.log(JSON.stringify({ files: es.filter((e) => e.kind === "file").length, bytes: es.reduce((a, e) => a + e.size, 0), secrets: es.filter((e) => e.kind === "secret").map((e) => ({ path: relative(root, e.path), why: e.why })), symlinks: es.filter((e) => e.kind === "symlink").length }, null, 1)); }
  else if (cmd === "upload") console.log(JSON.stringify({ ...(await upload(root, label, bucket, { issueKey: opt("--issue") ?? "", pullRequest: opt("--pr") ?? "" }, Math.min(32, Math.max(1, Number(opt("--jobs") ?? 6) || 6)))) }, null, 1));
  else if (cmd === "release") console.log(JSON.stringify(release(root, label), null, 1));
  else process.exit(2);
}
