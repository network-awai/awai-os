// AWAI-2987 / AWAI-2999. Explicit operator migration of public CI artifacts, not a codec.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import cp from "node:child_process";
import net from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

export const REPO = "network-awai/awai-os";
export const PART = 8 * 1024 * 1024;
const MAX_ARTIFACT = 32 * 1024 ** 3;
const MAX_COLD = 2 * 1024 ** 3;
const PEER_OUTPUT_ROOT = ["", "Users", "node", "github", "workspaces", "codex", "awai-2987", ".agent-output"].join("/");

export interface GitHubArtifact {
  id: number; name?: string; digest: string; size_in_bytes: number;
  expired: boolean; expires_at?: string; workflow_run: { id: number; [key: string]: unknown };
  [key: string]: unknown;
}
export interface ArchivePart { name: string; bytes: number; sha256: string; verified?: boolean; snapshot?: string }
export interface ArtifactProgressState {
  id: number; digest: string; sourceRun: number; source: GitHubArtifact;
  bytes?: number; sha256?: string; parts: ArchivePart[]; receipt?: ArchivePart;
  deleted?: boolean; deletedAt?: string; deleteIntentAt?: string; observedAbsent?: boolean;
}
export interface WorkBinding { repo: string; work: string; sourceSha256: string; previousWork?: string; relocatedAt?: string }
export interface RecoveryRoot {
  schema: "awai.operator.archive-root.v1"; repo: string; catalog: string; profile: string; publishedAt: string;
}
export interface ArchiveProgress {
  schema: "awai.operator.github-archive-progress.v1"; repo: string;
  pin: { source: string; sha256: string; node: string; nbb: string; rclone: string };
  runtimeFingerprint?: string; recoveryRoot?: RecoveryRoot; artifacts: Record<string, ArtifactProgressState>;
}
export interface LegacyExtent { offset: number; length: number; pack: number; "pack-offset": number; sha: string }
export interface LegacyFileMeta { "file-size": number; entries: LegacyExtent[] }
export interface OperatorArchiveConfig {
  work: string; volume: string; app: string; credentialsPlist: string;
  maxArtifacts?: number; maxArtifactBytes?: number; batchBytes?: number; applyDelete?: boolean;
  coldHost?: "jacob"; artifactIds?: number[]; sortBy?: "size" | "expires_at"; relocateWorkFrom?: string;
  stageDownload?: boolean; rcloneTransfers?: number; downloadTimeoutMs?: number;
}
export interface ArtifactSelectionOptions {
  artifactIds?: number[]; maxArtifactBytes?: number; sortBy?: "size" | "expires_at"; maxArtifacts?: number;
}
interface DaemonPlistVars { AWAI_B2_KEY_ID?: string; AWAI_B2_APP_KEY?: string; AWAI_B2_BUCKET_NAME?: string; AWAI_B2_PREFIX?: string }
interface ColdHashState { next: number; bytes: number; h: crypto.Hash; sha256?: string }
interface CatalogManifest { files: Record<string, LegacyFileMeta>; packs: Array<{ "pack-index": number; bytes: number }> }

const hash = (b: crypto.BinaryLike): string => crypto.createHash("sha256").update(b).digest("hex");
const check = (v: unknown, m: string): asserts v => { if (!v) throw Error(m); };
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const exec = (bin: string, args: string[], options: cp.ExecFileSyncOptionsWithStringEncoding = {}): string =>
  cp.execFileSync(bin, args, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], ...options });
const gh = <T>(args: string[]): T => JSON.parse(exec("gh", ["api", ...args])) as T;

export function installedFingerprint(app: string): string {
  const rows: Array<[string, string]> = [];
  let total = 0;
  function visit(dir: string): void {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const s = fs.lstatSync(p);
      check(!s.isSymbolicLink(), "source symlink refused");
      if (s.isDirectory()) visit(p);
      else if (/\.(cljc|cjs|mjs|js)$/.test(name)) {
        total += s.size;
        check(rows.length < 10000 && total <= 128 * 1024 ** 2, "source fingerprint bound");
        rows.push([path.relative(app, p), hash(fs.readFileSync(p))]);
      }
    }
  }
  for (const name of fs.readdirSync(app).filter((n) => /\.(cljc|cjs|mjs|js)$/.test(n)).sort()) {
    const p = path.join(app, name);
    const s = fs.lstatSync(p);
    check(s.isFile() && !s.isSymbolicLink(), "source file refused");
    rows.push([name, hash(fs.readFileSync(p))]);
  }
  visit(path.join(app, "src"));
  return hash(Buffer.from(JSON.stringify(rows)));
}

export function admitArtifact(a: GitHubArtifact): GitHubArtifact {
  check(Number.isSafeInteger(a.id) && a.id > 0 && !a.expired && /^sha256:[a-f0-9]{64}$/.test(a.digest), "unqualified artifact identity");
  check(Number.isSafeInteger(a.size_in_bytes) && a.size_in_bytes >= 0 && a.size_in_bytes <= MAX_ARTIFACT, "artifact bound");
  check(Number.isSafeInteger(a.workflow_run?.id), "missing source run");
  return a;
}

export function admitRedirect(raw: string): URL {
  const u = new URL(raw);
  check(
    u.protocol === "https:" && !u.username && !u.password && !u.port &&
      (u.hostname.endsWith(".blob.core.windows.net") ||
        u.hostname.endsWith(".actions.githubusercontent.com") ||
        u.hostname.endsWith(".githubusercontent.com")),
    "download redirect outside artifact CDN",
  );
  return u;
}

export function admitWorkBinding(
  existing: WorkBinding,
  owner: WorkBinding,
  opts: { relocateWorkFrom?: string; saveFileExists: boolean; recoveryCatalog?: string; manifestSha256?: string },
): { relocated: boolean; binding: WorkBinding } {
  if (existing.repo === owner.repo && existing.sourceSha256 === owner.sourceSha256 && existing.work === owner.work) {
    return { relocated: false, binding: existing };
  }
  const canRelocate =
    typeof opts.relocateWorkFrom === "string" && opts.relocateWorkFrom.length > 0 &&
    existing.repo === owner.repo && existing.sourceSha256 === owner.sourceSha256 &&
    existing.work === opts.relocateWorkFrom && owner.work !== opts.relocateWorkFrom &&
    opts.saveFileExists && /^[a-f0-9]{64}$/.test(opts.recoveryCatalog ?? "") &&
    opts.recoveryCatalog === opts.manifestSha256;
  check(canRelocate, "foreign archive volume");
  return { relocated: true, binding: { ...owner, previousWork: opts.relocateWorkFrom, relocatedAt: new Date().toISOString() } };
}

export function selectArtifacts(
  inventory: GitHubArtifact[],
  stateArtifacts: Record<string, { deleted?: boolean } | undefined>,
  options: ArtifactSelectionOptions = {},
): GitHubArtifact[] {
  const maxArtifactBytes = options.maxArtifactBytes ?? MAX_ARTIFACT;
  const sortBy = options.sortBy ?? "size";
  const maxArtifacts = options.maxArtifacts ?? inventory.length;
  check(sortBy === "size" || sortBy === "expires_at", "unsupported sortBy");
  check(Number.isSafeInteger(maxArtifacts) && maxArtifacts >= 0, "maxArtifacts bound");
  if (options.artifactIds !== undefined) {
    check(Array.isArray(options.artifactIds), "artifactIds must be an array");
    const byId = new Map(inventory.map((a) => [a.id, a]));
    const seen = new Set<number>();
    const selected: GitHubArtifact[] = [];
    for (const id of options.artifactIds) {
      check(Number.isSafeInteger(id) && id > 0, "invalid artifactId");
      if (seen.has(id)) continue;
      seen.add(id);
      if (stateArtifacts[String(id)]?.deleted) continue;
      const item = byId.get(id);
      check(item, `requested artifact ${id} absent from live inventory`);
      check(item.size_in_bytes <= maxArtifactBytes, `requested artifact ${id} exceeds maxArtifactBytes`);
      selected.push(item);
    }
    return selected.slice(0, maxArtifacts);
  }
  const eligible = inventory.filter((a) => a.size_in_bytes <= maxArtifactBytes && !stateArtifacts[String(a.id)]?.deleted);
  eligible.sort((a, b) => {
    if (sortBy === "expires_at") {
      const cmp = (a.expires_at ?? "").localeCompare(b.expires_at ?? "");
      if (cmp !== 0) return cmp;
    }
    return a.size_in_bytes - b.size_in_bytes || a.id - b.id;
  });
  return eligible.slice(0, maxArtifacts);
}

export async function* split(stream: AsyncIterable<Uint8Array | ArrayBufferView | string>, size: number = PART): AsyncGenerator<Buffer> {
  check(Number.isInteger(size) && size > 0 && size <= PART, "part bound");
  let b = Buffer.alloc(size);
  let n = 0;
  for await (const item of stream) {
    const c = Buffer.isBuffer(item) ? item : Buffer.from(item as Uint8Array);
    for (let i = 0; i < c.length; ) {
      const take = Math.min(c.length - i, size - n);
      c.copy(b, n, i, i + take);
      n += take; i += take;
      if (n === size) { yield b; b = Buffer.alloc(size); n = 0; }
    }
  }
  if (n) yield b.subarray(0, n);
}

export async function verifyColdTranscript(
  stream: AsyncIterable<Buffer | Uint8Array>,
  parts: Array<{ bytes: number; sha256: string }>,
  onBytes: (p: { bytes: number; sha256: string; name?: string }, b: Buffer) => void = () => {},
  onComplete: (p: { bytes: number; sha256: string; name?: string }) => void = () => {},
): Promise<void> {
  let i = 0; let seen = 0; let h = crypto.createHash("sha256");
  for await (const rawItem of stream) {
    const item = Buffer.isBuffer(rawItem) ? rawItem : Buffer.from(rawItem);
    for (let offset = 0; offset < item.length; ) {
      const p = parts[i];
      check(p && p.bytes > 0 && p.bytes <= PART, "unexpected cold proof bytes");
      const n = Math.min(p.bytes - seen, item.length - offset);
      const b = item.subarray(offset, offset + n);
      h.update(b); onBytes(p, b); offset += n; seen += n;
      if (seen === p.bytes) {
        check(h.digest("hex") === p.sha256, "cold transcript SHA256");
        onComplete(p); i++; seen = 0; h = crypto.createHash("sha256");
      }
    }
  }
  check(i === parts.length && seen === 0, "cold transcript truncated");
}

export function readLegacyPart(
  root: string, fm: LegacyFileMeta, expected: { bytes: number; sha256: string }, onBytes: (b: Buffer) => void = () => {},
): boolean {
  check(fm && fm["file-size"] === expected.bytes && expected.bytes <= PART && Array.isArray(fm.entries), "cold file size");
  const whole = crypto.createHash("sha256");
  let total = 0;
  for (const e of fm.entries) {
    check(
      e.offset === total && Number.isSafeInteger(e.length) && e.length > 0 && e.length <= PART &&
        Number.isSafeInteger(e.pack) && e.pack >= 0 && Number.isSafeInteger(e["pack-offset"]) &&
        e["pack-offset"] >= 0 && /^[a-f0-9]{64}$/.test(e.sha),
      "cold extent contract",
    );
    const fd = fs.openSync(path.join(root, "packs", `pack-${e.pack}.car`), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      check(st.isFile() && e["pack-offset"] + e.length <= st.size, "cold pack extent");
      const bytes = Buffer.alloc(e.length);
      check(fs.readSync(fd, bytes, 0, e.length, e["pack-offset"]) === e.length && hash(bytes) === e.sha, "cold chunk SHA256");
      whole.update(bytes); onBytes(bytes); total += bytes.length;
    } finally { fs.closeSync(fd); }
  }
  check(total === expected.bytes && whole.digest("hex") === expected.sha256, "cold part SHA256");
  return true;
}

export async function confirmAbsent(
  read: () => { status: number | null; stderr: string }, wait: (ms: number) => Promise<void> = pause,
): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const r = read();
    if (r.status !== 0 && /HTTP 404/.test(r.stderr)) return;
    await wait(1000);
  }
  throw Error("deletion readback unknown");
}

export function deletionAllowed(a: GitHubArtifact, s: ArtifactProgressState | undefined, fresh: Set<string> = new Set()): boolean {
  return !!(
    s && s.id === a.id && s.digest === a.digest && s.sourceRun === a.workflow_run.id &&
    s.bytes === a.size_in_bytes && s.sha256 === a.digest.slice(7) &&
    s.receipt?.verified && fresh.has(s.receipt.name) &&
    s.parts.length && s.parts.every((p) => p.verified && p.snapshot && fresh.has(p.name))
  );
}

function atomic(file: string, value: unknown): void {
  const tmp = `${file}.pending-${crypto.randomUUID()}`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
  const d = fs.openSync(path.dirname(file), "r");
  try { fs.fsyncSync(d); } finally { fs.closeSync(d); }
}

async function verifyFileDigest(filePath: string, expectedBytes: number, expectedSha256: string): Promise<boolean> {
  const st = fs.lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink() || st.size !== expectedBytes) return false;
  const h = crypto.createHash("sha256");
  let bytes = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length; h.update(buf);
  }
  return bytes === expectedBytes && h.digest("hex") === expectedSha256;
}

export async function run(config: OperatorArchiveConfig): Promise<ArchiveProgress> {
  const {
    work, volume, app, credentialsPlist, maxArtifacts = 441, maxArtifactBytes = MAX_ARTIFACT,
    batchBytes = 128 * 1024 ** 2, applyDelete = false, coldHost, artifactIds,
    sortBy = "size", relocateWorkFrom, stageDownload = true, rcloneTransfers = 8, downloadTimeoutMs = 3600000,
  } = config;
  check(!coldHost || coldHost === "jacob", "only the reviewed Tailscale peer is admitted");
  check(Number.isInteger(rcloneTransfers) && rcloneTransfers >= 1 && rcloneTransfers <= 16, "rcloneTransfers bound");
  check(Number.isSafeInteger(downloadTimeoutMs) && downloadTimeoutMs >= 1000, "downloadTimeoutMs bound");
  for (const p of [work, volume, app, credentialsPlist]) check(path.isAbsolute(p), "explicit absolute paths required");
  check(volume === path.join(process.env.HOME ?? "", ".awaivol", "archives", "awai-os-actions-20261116"), "fixed dedicated archive namespace only");
  check(batchBytes >= PART && batchBytes <= 1024 ** 3, "batch staging bound");
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  fs.mkdirSync(volume, { recursive: true, mode: 0o700 });
  check(!fs.lstatSync(volume).isSymbolicLink() && !fs.lstatSync(work).isSymbolicLink(), "no symlink storage roots");
  const lock = path.join(volume, ".operator-writer");
  fs.mkdirSync(lock, { mode: 0o700 });

  let child: cp.ChildProcess | undefined;
  const saveFile = path.join(work, "progress.json");
  const log = (o: Record<string, unknown>): void => {
    const row = { at: new Date().toISOString(), ...o };
    fs.appendFileSync(path.join(work, "events.jsonl"), `${JSON.stringify(row)}\n`, { mode: 0o600 });
    console.log(JSON.stringify(row));
  };
  const installed = path.join(app, "awaivol.cljc");
  const pin = {
    source: installed, sha256: hash(fs.readFileSync(installed)), node: process.version,
    nbb: exec("/opt/homebrew/bin/nbb", ["--version"]).trim(), rclone: exec("rclone", ["version"]).split("\n")[0] ?? "",
  };
  const state: ArchiveProgress = fs.existsSync(saveFile)
    ? (JSON.parse(fs.readFileSync(saveFile, "utf8")) as ArchiveProgress)
    : { schema: "awai.operator.github-archive-progress.v1", repo: REPO, pin, artifacts: {} };
  check(state.repo === REPO && state.pin.sha256 === pin.sha256, "archive binding/source changed");
  const runtimeFingerprint = installedFingerprint(app);
  state.runtimeFingerprint ??= runtimeFingerprint;
  check(state.runtimeFingerprint === runtimeFingerprint, "installed helper/source changed");
  log({
    event: "run-start", operatorSha256: hash(fs.readFileSync(fileURLToPath(import.meta.url))),
    runtimeFingerprint, applyDelete, maxArtifacts, maxArtifactBytes, batchBytes, sortBy,
    stageDownload, rcloneTransfers, artifactIds: artifactIds ?? null,
  });

  const ownerFile = path.join(volume, "operator-binding.json");
  const owner: WorkBinding = { repo: REPO, work, sourceSha256: pin.sha256 };
  if (fs.existsSync(ownerFile)) {
    const existing = JSON.parse(fs.readFileSync(ownerFile, "utf8")) as WorkBinding;
    const manifestPath = path.join(volume, "manifest.json");
    const manifestSha256 = fs.existsSync(manifestPath) ? hash(fs.readFileSync(manifestPath)) : undefined;
    const verdict = admitWorkBinding(existing, owner, {
      relocateWorkFrom, saveFileExists: fs.existsSync(saveFile), recoveryCatalog: state.recoveryRoot?.catalog, manifestSha256,
    });
    if (verdict.relocated) { atomic(ownerFile, verdict.binding); log({ event: "work-relocated", from: relocateWorkFrom, to: work, manifestSha256 }); }
  } else {
    check(fs.readdirSync(volume).every((x) => x === ".operator-writer"), "new volume must be empty");
    atomic(ownerFile, owner);
  }

  // Secret values remain in process memory and child environments, never argv/logs.
  const vars = JSON.parse(exec("/usr/bin/plutil", ["-extract", "EnvironmentVariables", "json", "-o", "-", credentialsPlist])) as DaemonPlistVars;
  const prefix = [vars.AWAI_B2_PREFIX, "operator-archives", "awai-os-actions-20261116"].filter(Boolean).join("/");
  check(!prefix.split("/").some((x) => !x || x === "." || x === ".."), "remote namespace");
  const remote = `awaiarchive:${vars.AWAI_B2_BUCKET_NAME}/${prefix}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env, RCLONE_CONFIG_AWAIARCHIVE_TYPE: "b2",
    RCLONE_CONFIG_AWAIARCHIVE_ACCOUNT: vars.AWAI_B2_KEY_ID, RCLONE_CONFIG_AWAIARCHIVE_KEY: vars.AWAI_B2_APP_KEY,
  };
  if (coldHost) {
    Object.assign(env, {
      RCLONE_CONFIG_COLDPROOF_TYPE: "sftp",
      RCLONE_CONFIG_COLDPROOF_SSH: "ssh -l node -o BatchMode=yes -o StrictHostKeyChecking=yes jacob",
      RCLONE_CONFIG_COLDPROOF_DISABLE_HASHCHECK: "true",
    });
  }
  check(vars.AWAI_B2_KEY_ID && vars.AWAI_B2_APP_KEY && vars.AWAI_B2_BUCKET_NAME, "existing AwaiFS credentials required");
  const rclone = (args: string[]): string => {
    try {
      return exec("rclone", [...args, "--retries", "4", "--low-level-retries", "4", "--contimeout", "15s", "--timeout", "300s"], { env, timeout: 1800000, maxBuffer: 8 * 1024 ** 2 });
    } catch { throw Error("bounded AwaiFS remote operation refused; no source deletion qualified"); }
  };

  let origin = "";
  let pending: ArchivePart[] = [];
  let staged = 0;
  const fresh = new Set<string>();
  const coldHashes = new Map<number, ColdHashState>();
  const stagedFiles = new Map<number, string>();
  const sshArgs = ["-l", "node", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "jacob"];
  const remoteJS = (code: string): string => exec("ssh", [...sshArgs, "/opt/homebrew/bin/node --input-type=module"], { input: code, timeout: 60000 });
  let remoteTools = "";
  if (coldHost) {
    const files = ["actions-to-awaifs.mts", "remote-cold-proof.mts"].map((name) => ({ name, bytes: fs.readFileSync(new URL(name, import.meta.url)) }));
    const id = hash(Buffer.concat(files.map((x) => x.bytes)));
    remoteTools = `${PEER_OUTPUT_ROOT}/archive-tools/${id}`;
    remoteJS(`import fs from'node:fs';fs.mkdirSync(${JSON.stringify(remoteTools)},{recursive:true,mode:0o700});`);
    for (const f of files) exec("ssh", [...sshArgs, `cat > ${remoteTools}/${f.name}`], { input: f.bytes as unknown as string });
    const actual = JSON.parse(remoteJS(`import fs from'node:fs';import crypto from'node:crypto';console.log(JSON.stringify(${JSON.stringify(files.map((x) => x.name))}.map(n=>crypto.createHash('sha256').update(fs.readFileSync(${JSON.stringify(remoteTools)}+'/'+n)).digest('hex'))));`)) as string[];
    check(actual.every((h, i) => h === hash(files[i]!.bytes)), "peer verification source changed");
  }

  async function start(): Promise<void> {
    check(hash(fs.readFileSync(installed)) === state.pin.sha256 && installedFingerprint(app) === runtimeFingerprint, "installed AwaiFS changed; qualification held");
    exec(process.execPath, ["/opt/homebrew/bin/nbb", "-cp", path.join(app, "src"), installed, "init", volume], { cwd: app, timeout: 60000 });
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const addr = probe.address();
    check(addr && typeof addr !== "string", "ephemeral port unavailable");
    const port = addr.port;
    await new Promise<void>((r) => probe.close(() => r()));
    const fd = fs.openSync(path.join(work, "volume-server.log"), "a", 0o600);
    child = cp.spawn(process.execPath, ["/opt/homebrew/bin/nbb", "-cp", path.join(app, "src"), installed, "serve", volume, String(port)], { cwd: app, stdio: ["ignore", fd, fd] });
    fs.closeSync(fd);
    origin = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 120; i++) {
      check(child.exitCode === null, "archive volume exited");
      try { const r = await fetch(`${origin}/`, { method: "OPTIONS", signal: AbortSignal.timeout(1000) }); if (r.ok) return; } catch {}
      await pause(250);
    }
    throw Error("archive volume startup timeout");
  }

  async function stop(): Promise<void> {
    if (!child) return;
    const c = child; child = undefined; c.kill("SIGTERM");
    await Promise.race([once(c, "close"), pause(10000).then(() => { if (c.exitCode === null) throw Error("archive volume did not stop"); })]);
  }

  async function put(name: string, bytes: Buffer): Promise<void> {
    check(bytes.length <= PART && name.startsWith("github-actions/"), "owned logical path bound");
    const dirs = name.split("/");
    for (let i = 1; i < dirs.length; i++) {
      const r = await fetch(`${origin}/${dirs.slice(0, i).join("/")}`, { method: "MKCOL", signal: AbortSignal.timeout(30000) });
      check([201, 405].includes(r.status), "archive directory refused");
    }
    const head = await fetch(`${origin}/${name}`, { method: "HEAD", signal: AbortSignal.timeout(30000) });
    if (head.ok) {
      const r = await fetch(`${origin}/${name}`, { signal: AbortSignal.timeout(120000) });
      check(Number(r.headers.get("content-length")) === bytes.length, "existing part length");
      const b = Buffer.from(await r.arrayBuffer());
      check(b.length <= PART && hash(b) === hash(bytes), "existing part differs");
      return;
    }
    check(head.status === 404, "archive destination unknown");
    const r = await fetch(`${origin}/${name}`, { method: "PUT", body: new Uint8Array(bytes), signal: AbortSignal.timeout(120000) });
    check(r.status === 201, "archive PUT refused");
  }

  async function flush(): Promise<void> {
    if (!pending.length) return;
    const barrier = `github-actions/barrier-${crypto.randomUUID()}`;
    await put(barrier, Buffer.alloc(0));
    let catalog: CatalogManifest | undefined;
    let raw = Buffer.alloc(0);
    for (let i = 0; i < 120; i++) {
      raw = fs.readFileSync(path.join(volume, "manifest.json"));
      const parsed = JSON.parse(raw.toString("utf8")) as CatalogManifest;
      if (parsed.files[barrier] && pending.every((p) => parsed.files[p.name]?.["file-size"] === p.bytes) && fs.statSync(path.join(volume, "journal.jsonl")).size === 0) {
        catalog = parsed; break;
      }
      await pause(250);
    }
    check(catalog, "archive checkpoint did not commit");
    await stop();
    const snapshot = hash(raw);
    const snapshotFile = path.join(work, `catalog-${snapshot}.json`);
    fs.writeFileSync(snapshotFile, raw, { flag: "w", mode: 0o600 });
    const local = fs.readdirSync(path.join(volume, "packs")).filter((x) => /^pack-\d+\.car$/.test(x));
    const indices = new Set(local.map((x) => Number(x.match(/\d+/)?.[0])));
    for (const p of pending) for (const e of catalog.files[p.name]!.entries) indices.add(e.pack);
    const descriptors = new Map(catalog.packs.map((p) => [p["pack-index"], p.bytes]));
    let coldBytes = 0;
    for (const i of indices) { const d = descriptors.get(i); check(Number.isSafeInteger(i) && i >= 0 && Number.isSafeInteger(d), "unknown cold Pack"); coldBytes += d!; }
    check(coldBytes <= MAX_COLD, "cold recovery staging bound");
    let peerCold = "";
    if (coldHost) {
      peerCold = `${PEER_OUTPUT_ROOT}/archive-cold/cold-${crypto.randomUUID()}`;
      const space = JSON.parse(remoteJS(`import fs from'node:fs';fs.mkdirSync(${JSON.stringify(`${peerCold}/packs`)},{recursive:true,mode:0o700});const s=fs.statfsSync(${JSON.stringify(peerCold)});console.log(JSON.stringify({free:s.bavail*s.bsize}));`)) as { free: number };
      check(space.free > coldBytes + 4 * 1024 ** 3, "peer recovery disk reserve");
    } else {
      const space = fs.statfsSync(work);
      check(space.bavail * space.bsize > coldBytes + 4 * 1024 ** 3, "recovery disk reserve");
    }
    const cold = fs.mkdtempSync(path.join(work, "cold-"));
    fs.mkdirSync(path.join(cold, "packs"));
    const list = path.join(cold, "selected-packs.txt");
    fs.writeFileSync(list, `${[...indices].map((i) => `pack-${i}.car`).join("\n")}\n`, { mode: 0o600 });
    const xfer = String(rcloneTransfers);
    rclone(["copy", path.join(volume, "packs"), `${remote}/packs`, "--checksum", "--immutable", "--transfers", xfer, "--checkers", xfer]);
    rclone(["copyto", snapshotFile, `${remote}/manifests/sha256-${snapshot}.json`, "--checksum", "--immutable"]);
    const coldTarget = peerCold ? `coldproof:${peerCold}` : cold;
    rclone(["copyto", `${remote}/manifests/sha256-${snapshot}.json`, `${coldTarget}/manifest.json`]);
    rclone(["copy", `${remote}/packs`, `${coldTarget}/packs`, "--files-from-raw", list, "--transfers", xfer, "--checkers", xfer, "--no-traverse"]);

    const context = (p: { name?: string }): ColdHashState | undefined => {
      const match = p.name?.match(/^github-actions\/(\d+)\/part-(\d+)\.bin$/);
      if (!match) return undefined;
      const id = Number(match[1]);
      if (!coldHashes.has(id)) coldHashes.set(id, { next: 0, bytes: 0, h: crypto.createHash("sha256") });
      const sum = coldHashes.get(id)!;
      check(sum.next === Number(match[2]), "cold artifact part order");
      return sum;
    };
    const finish = (p: ArchivePart, sum: ColdHashState | undefined): void => { if (sum) sum.next++; p.verified = true; p.snapshot = snapshot; fresh.add(p.name); };

    if (peerCold) {
      const localPacks = local.map((name) => { const b = fs.readFileSync(path.join(volume, "packs", name)); return { name, bytes: b.length, sha256: hash(b) }; });
      const request = { snapshot, localPacks, parts: pending.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })) };
      remoteJS(`import fs from'node:fs';fs.writeFileSync(${JSON.stringify(`${peerCold}/request.json`)},${JSON.stringify(JSON.stringify(request))},{mode:0o600});`);
      const proc = cp.spawn("ssh", [...sshArgs, `/opt/homebrew/bin/node ${remoteTools}/remote-cold-proof.mts ${peerCold}`], { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      proc.stderr.on("data", (b: Buffer) => { stderr += b.toString("utf8"); if (stderr.length > 1024 ** 2) proc.kill(); });
      const done = new Promise<void>((resolve, reject) => { proc.once("error", reject); proc.once("close", (code) => (code === 0 ? resolve() : reject(Error("peer cold proof failed")))); });
      done.catch(() => {});
      let activeName = ""; let active: ColdHashState | undefined;
      try {
        await verifyColdTranscript(proc.stdout, pending, (p, b) => {
          if (activeName !== p.name) { activeName = p.name ?? ""; active = context(p); }
          if (active) { active.h.update(b); active.bytes += b.length; }
        }, (p) => finish(p as ArchivePart, active));
        await done;
      } catch (e) { proc.kill(); await done.catch(() => {}); throw e; }
      const report = JSON.parse(stderr.trim().split("\n").at(-1) ?? "{}") as { verified?: boolean; snapshot?: string };
      check(report.verified === true && report.snapshot === snapshot, "peer proof receipt");
    } else {
      check(hash(fs.readFileSync(path.join(cold, "manifest.json"))) === snapshot, "remote catalog SHA256");
      for (const name of local) {
        const a = fs.readFileSync(path.join(volume, "packs", name));
        const b = fs.readFileSync(path.join(cold, "packs", name));
        check(hash(a) === hash(b), "remote complete Pack SHA256");
      }
      for (const p of pending) {
        const sum = context(p);
        readLegacyPart(cold, catalog.files[p.name]!, p, (b) => { if (sum) { sum.h.update(b); sum.bytes += b.length; } });
        finish(p, sum);
      }
    }
    atomic(saveFile, state);
    if (Object.values(state.artifacts).some((s) => !s.deleted && deletionAllowed(s.source, s, fresh))) {
      const root: RecoveryRoot = { schema: "awai.operator.archive-root.v1", repo: REPO, catalog: snapshot, profile: "installed-legacy-raw-pack", publishedAt: new Date().toISOString() };
      const rootFile = path.join(work, "recovery-root.json");
      atomic(rootFile, root);
      rclone(["copyto", rootFile, `${remote}/recovery-root.json`, "--checksum"]);
      rclone(["copyto", `${remote}/recovery-root.json`, path.join(cold, "root.json")]);
      check(hash(fs.readFileSync(rootFile)) === hash(fs.readFileSync(path.join(cold, "root.json"))), "recovery root publication refused");
      state.recoveryRoot = root; atomic(saveFile, state);
      log({ event: "recovery-root-published", catalog: snapshot });
    }
    for (const name of local) fs.unlinkSync(path.join(volume, "packs", name));
    log({ event: "cold-readback-verified", files: pending.length, bytes: staged, coldPackBytes: coldBytes, snapshot, evictedLocalPacks: local.length, recoveryPeer: coldHost || "local" });
    pending = []; staged = 0;
    fs.unlinkSync(snapshotFile);
    fs.rmSync(cold, { recursive: true });
    if (peerCold) remoteJS(`import fs from'node:fs';fs.rmSync(${JSON.stringify(peerCold)},{recursive:true});`);
    await deleteQualified();
    for (const [id, filePath] of [...stagedFiles.entries()]) {
      const s = state.artifacts[String(id)];
      if (s?.receipt?.verified && fresh.has(s.receipt.name) && (!applyDelete || s.deleted)) {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        stagedFiles.delete(id);
        log({ event: "staging-download-removed", id });
      }
    }
    await start();
  }

  async function deleteQualified(): Promise<void> {
    for (const s of Object.values(state.artifacts)) {
      const a = s.source;
      if (s.deleted || !deletionAllowed(a, s, fresh)) continue;
      const sum = coldHashes.get(a.id);
      check(sum && sum.next === s.parts.length && sum.bytes === a.size_in_bytes, "cold complete artifact coverage");
      sum.sha256 ??= sum.h.digest("hex");
      check(sum.sha256 === a.digest.slice(7), "cold complete original ZIP SHA256");
      if (!applyDelete) { log({ event: "deletion-qualified-plan-only", id: a.id }); continue; }
      let current: GitHubArtifact;
      try { current = gh<GitHubArtifact>([`repos/${REPO}/actions/artifacts/${a.id}`]); } catch (error) {
        if (/HTTP 404/.test(String((error as { stderr?: unknown }).stderr ?? ""))) {
          s.deleted = true; s.deletedAt = new Date().toISOString(); s.observedAbsent = true;
          atomic(saveFile, state); log({ event: "verified-copy-source-already-absent", id: a.id }); continue;
        }
        throw Error("source metadata readback failed; deletion held");
      }
      check(current.id === a.id && current.digest === a.digest && current.workflow_run?.id === a.workflow_run.id, "source identity changed; deletion held");
      s.deleteIntentAt = new Date().toISOString(); atomic(saveFile, state);
      exec("gh", ["api", "-X", "DELETE", `repos/${REPO}/actions/artifacts/${a.id}`]);
      await confirmAbsent(() => cp.spawnSync("gh", ["api", `repos/${REPO}/actions/artifacts/${a.id}`], { encoding: "utf8" }));
      s.deleted = true; s.deletedAt = new Date().toISOString(); atomic(saveFile, state);
      log({ event: "github-artifact-deleted", id: a.id, bytes: a.size_in_bytes, sha256: s.sha256 });
    }
  }

  async function downloadToStaging(a: GitHubArtifact): Promise<string> {
    const stagingDir = path.join(work, "staging");
    fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
    check(!fs.lstatSync(stagingDir).isSymbolicLink(), "no symlink staging dir");
    const stagedPath = path.join(stagingDir, `artifact-${a.id}.zip`);
    const expectedSha = a.digest.slice(7);
    if (fs.existsSync(stagedPath)) {
      if (await verifyFileDigest(stagedPath, a.size_in_bytes, expectedSha)) {
        log({ event: "staging-download-reused", id: a.id, bytes: a.size_in_bytes, sha256: expectedSha });
        return stagedPath;
      }
      fs.unlinkSync(stagedPath);
    }
    const space = fs.statfsSync(stagingDir);
    check(space.bavail * space.bsize > a.size_in_bytes + MAX_COLD + 4 * 1024 ** 3, "staging disk reserve");
    const pendingPath = `${stagedPath}.pending`;
    if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
    const token = exec("gh", ["auth", "token"]).trim();
    const first = await fetch(`https://api.github.com/repos/${REPO}/actions/artifacts/${a.id}/zip`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, redirect: "manual", signal: AbortSignal.timeout(30000),
    });
    check(first.status === 302, "artifact download admission");
    const location = first.headers.get("location");
    check(location, "artifact redirect missing");
    const response = await fetch(admitRedirect(location), { redirect: "error", signal: AbortSignal.timeout(downloadTimeoutMs) });
    check(response.ok && response.body, "artifact CDN response");
    const fd = fs.openSync(pendingPath, "wx", 0o600);
    const whole = crypto.createHash("sha256");
    let bytes = 0;
    try {
      for await (const rawChunk of response.body) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        bytes += chunk.length; check(bytes <= MAX_ARTIFACT, "artifact streaming bound"); whole.update(chunk);
        for (let off = 0; off < chunk.length; ) off += fs.writeSync(fd, chunk, off, chunk.length - off);
      }
      check(bytes === a.size_in_bytes && whole.digest("hex") === expectedSha, "staged archive bytes/SHA256 differ");
      fs.fsyncSync(fd);
    } catch (err) {
      fs.closeSync(fd); if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath); throw err;
    }
    fs.closeSync(fd); fs.renameSync(pendingPath, stagedPath);
    const dirFd = fs.openSync(stagingDir, "r");
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    log({ event: "staging-download-complete", id: a.id, bytes, sha256: expectedSha });
    return stagedPath;
  }

  try {
    check(gh<{ private: boolean }>([`repos/${REPO}`]).private === false, "expected public source repository");
    const inventory: GitHubArtifact[] = [];
    for (let page = 1; ; page++) {
      const x = gh<{ artifacts: GitHubArtifact[] }>([`repos/${REPO}/actions/artifacts?per_page=100&page=${page}`]);
      inventory.push(...x.artifacts);
      if (x.artifacts.length < 100) break;
    }
    for (const a of inventory) admitArtifact(a);
    atomic(path.join(work, "inventory.json"), inventory); atomic(saveFile, state);
    await start();
    const present = new Set(inventory.map((a) => a.id));
    for (const s of Object.values(state.artifacts).filter((s) => !s.deleted)) {
      if (!present.has(s.id)) check(s.receipt?.verified && s.parts.every((p) => p.verified), "missing source without complete preserved copy");
      for (const p of [...s.parts, ...(s.receipt ? [s.receipt] : [])]) { pending.push(p); staged += p.bytes; if (staged >= batchBytes) await flush(); }
      await flush();
    }

    const selected = selectArtifacts(inventory, state.artifacts, { artifactIds, maxArtifactBytes, sortBy, maxArtifacts });
    let completed = 0;
    for (const a of selected) {
      let s = state.artifacts[String(a.id)];
      s ??= state.artifacts[String(a.id)] = { id: a.id, digest: a.digest, sourceRun: a.workflow_run.id, source: a, parts: [] };
      check(s.digest === a.digest && s.sourceRun === a.workflow_run.id, "resume source changed");
      let byteSource: AsyncIterable<Uint8Array>;
      if (stageDownload) {
        const stagedPath = await downloadToStaging(a);
        stagedFiles.set(a.id, stagedPath);
        byteSource = fs.createReadStream(stagedPath);
      } else {
        const token = exec("gh", ["auth", "token"]).trim();
        const first = await fetch(`https://api.github.com/repos/${REPO}/actions/artifacts/${a.id}/zip`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, redirect: "manual", signal: AbortSignal.timeout(30000),
        });
        check(first.status === 302, "artifact download admission");
        const location = first.headers.get("location");
        check(location, "artifact redirect missing");
        const response = await fetch(admitRedirect(location), { redirect: "error", signal: AbortSignal.timeout(downloadTimeoutMs) });
        check(response.ok && response.body, "artifact CDN response");
        byteSource = response.body;
      }
      let bytes = 0; let index = 0; const whole = crypto.createHash("sha256");
      for await (const b of split(byteSource)) {
        bytes += b.length; check(bytes <= MAX_ARTIFACT, "artifact streaming bound"); whole.update(b);
        const name = `github-actions/${a.id}/part-${String(index).padStart(6, "0")}.bin`;
        const sha256 = hash(b);
        let p = s.parts[index];
        if (p) check(p.name === name && p.bytes === b.length && p.sha256 === sha256, "resume bytes changed");
        else { p = { name, bytes: b.length, sha256 }; s.parts.push(p); }
        if (!p.verified) await put(name, b);
        if (!fresh.has(p.name) && !pending.includes(p)) { pending.push(p); staged += b.length; }
        index++;
        if (index % 16 === 0) atomic(saveFile, state);
        if (staged >= batchBytes) await flush();
      }
      check(bytes === a.size_in_bytes && whole.digest("hex") === a.digest.slice(7) && s.parts.length === index, "original archive bytes/SHA256 differ");
      s.bytes = bytes; s.sha256 = a.digest.slice(7);
      const receipt = {
        schema: "awai.operator.github-artifact.v1", repo: REPO, source: a, bytes, sha256: s.sha256,
        parts: s.parts.map(({ name, bytes: partBytes, sha256: partSha }) => ({ name, bytes: partBytes, sha256: partSha })),
        storage: "installed legacy AwaiFS; bounded raw-Pack operator archive; not CARv2/WNFS/Native qualification", pin: state.pin,
      };
      const body = Buffer.from(JSON.stringify(receipt));
      check(body.length <= PART, "receipt bound");
      const priorReceipt = s.receipt;
      s.receipt = { name: `github-actions/${a.id}/receipt.json`, bytes: body.length, sha256: hash(body) };
      if (priorReceipt?.verified) {
        check(priorReceipt.name === s.receipt.name && priorReceipt.bytes === body.length && priorReceipt.sha256 === s.receipt.sha256, "resume receipt changed");
      } else await put(s.receipt.name, body);
      pending.push(s.receipt); staged += body.length; atomic(saveFile, state); completed++;
      if (staged >= batchBytes || a.size_in_bytes >= batchBytes || completed % 16 === 0) await flush();
      log({ event: "artifact-ingested", id: a.id, bytes, parts: index });
    }
    await flush(); await stop();
    log({
      event: "run-complete",
      deleted: Object.values(state.artifacts).filter((s) => s.deleted).length,
      qualified: Object.values(state.artifacts).filter((s) => deletionAllowed(s.source, s, fresh)).length,
    });
    return state;
  } finally { await stop(); fs.rmdirSync(lock); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  check(file && path.isAbsolute(file), "explicit absolute operator config required");
  run(JSON.parse(fs.readFileSync(file, "utf8")) as OperatorArchiveConfig).catch((e: unknown) => {
    console.error(`ARCHIVE_HELD: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
