// Resumable parallel HTTP Range downloader for staged GitHub Actions artifact ZIPs (AWAI-2999).
// Preserves completed chunk ledger (.ranges.json) on transient errors so crashes resume cleanly;
// deletes .pending and .ranges.json only on final whole-file SHA-256 mismatch or after atomic publish.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface ResolvedCdnUrl { url: URL; expiresAtMs?: number }
export interface RangeDownloadOptions {
  artifactId: number;
  expectedBytes: number;
  expectedSha256: string;
  stagingDir: string;
  resolveCdnUrl: () => Promise<ResolvedCdnUrl>;
  concurrency?: number;
  chunkBytes?: number;
  chunkTimeoutMs?: number;
  downloadTimeoutMs?: number;
  maxRetries?: number;
  retryDelaysMs?: number[];
  onProgress?: (info: Record<string, unknown>) => void;
}
export interface RangeDownloadResult { path: string; bytes: number; sha256: string; reused: boolean }
interface RangeLedger {
  schema: "awai.operator.range-download.v1";
  artifactId: number;
  expectedBytes: number;
  expectedSha256: string;
  chunkBytes: number;
  completed: Record<string, { bytes: number; sha256: string }>;
}

const DEFAULT_CHUNK = 32 * 1024 * 1024;
const DEFAULT_DELAYS = [2000, 4000, 8000, 16000, 30000];
const MAX_ARTIFACT = 32 * 1024 ** 3;
const MAX_COLD = 2 * 1024 ** 3;
const sha256Hex = (b: crypto.BinaryLike): string => crypto.createHash("sha256").update(b).digest("hex");
const check = (v: unknown, m: string): asserts v => { if (!v) throw Error(m); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function atomicWrite(file: string, value: unknown): void {
  const tmp = `${file}.pending-${crypto.randomUUID()}`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

function fsyncDir(dir: string): void {
  const d = fs.openSync(dir, "r");
  try { fs.fsyncSync(d); } finally { fs.closeSync(d); }
}

function unlinkIfExists(file: string): void {
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

async function verifyWholeFile(filePath: string, expectedBytes: number, expectedSha256: string): Promise<boolean> {
  const st = fs.lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink() || st.size !== expectedBytes) return false;
  const h = crypto.createHash("sha256");
  let bytes = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length;
    h.update(buf);
  }
  return bytes === expectedBytes && h.digest("hex") === expectedSha256;
}

async function singleStreamFallback(
  url: URL, pendingPath: string, stagedPath: string, stagingDir: string,
  expectedBytes: number, expectedSha256: string, downloadTimeoutMs: number,
): Promise<RangeDownloadResult> {
  unlinkIfExists(pendingPath);
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(downloadTimeoutMs) });
  check(res.ok && res.body, "artifact CDN response");
  const fd = fs.openSync(pendingPath, "wx", 0o600);
  const whole = crypto.createHash("sha256");
  let bytes = 0;
  try {
    for await (const rawChunk of res.body) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      bytes += chunk.length;
      check(bytes <= MAX_ARTIFACT, "artifact streaming bound");
      whole.update(chunk);
      for (let off = 0; off < chunk.length; ) off += fs.writeSync(fd, chunk, off, chunk.length - off);
    }
    check(bytes === expectedBytes && whole.digest("hex") === expectedSha256, "staged archive bytes/SHA256 differ");
    fs.fsyncSync(fd);
  } catch (err) {
    fs.closeSync(fd); unlinkIfExists(pendingPath); throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(pendingPath, stagedPath);
  fsyncDir(stagingDir);
  return { path: stagedPath, bytes, sha256: expectedSha256, reused: false };
}

export async function downloadArtifactRangeResumable(opts: RangeDownloadOptions): Promise<RangeDownloadResult> {
  const {
    artifactId, expectedBytes, expectedSha256, stagingDir, resolveCdnUrl,
    concurrency = 4, chunkBytes = DEFAULT_CHUNK, chunkTimeoutMs = 180_000,
    downloadTimeoutMs = 3_600_000, maxRetries = 5, retryDelaysMs = DEFAULT_DELAYS, onProgress = () => {},
  } = opts;
  check(Number.isSafeInteger(artifactId) && artifactId > 0, "invalid artifactId");
  check(Number.isSafeInteger(expectedBytes) && expectedBytes >= 0 && expectedBytes <= MAX_ARTIFACT, "expectedBytes bound");
  check(/^[a-f0-9]{64}$/.test(expectedSha256), "expectedSha256 invalid");
  check(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 8, "downloadConcurrency bound");
  check(Number.isInteger(chunkBytes) && chunkBytes >= 1024 * 1024 && chunkBytes <= 64 * 1024 * 1024, "downloadChunkBytes bound");
  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  check(!fs.lstatSync(stagingDir).isSymbolicLink(), "no symlink staging dir");

  const stagedPath = path.join(stagingDir, `artifact-${artifactId}.zip`);
  const pendingPath = `${stagedPath}.pending`;
  const sidecarPath = `${stagedPath}.ranges.json`;

  if (fs.existsSync(stagedPath)) {
    if (await verifyWholeFile(stagedPath, expectedBytes, expectedSha256)) {
      unlinkIfExists(sidecarPath);
      return { path: stagedPath, bytes: expectedBytes, sha256: expectedSha256, reused: true };
    }
    fs.unlinkSync(stagedPath);
  }

  let existingPendingBytes = 0;
  if (fs.existsSync(pendingPath)) {
    const st = fs.lstatSync(pendingPath);
    if (st.isFile() && !st.isSymbolicLink()) existingPendingBytes = st.size;
  }
  const space = fs.statfsSync(stagingDir);
  check(space.bavail * space.bsize + existingPendingBytes > expectedBytes + MAX_COLD + 4 * 1024 ** 3, "staging disk reserve");

  let current: ResolvedCdnUrl | undefined = await resolveCdnUrl();
  let refreshing: Promise<ResolvedCdnUrl> | undefined;
  async function getUrl(force = false, failedHref?: string): Promise<ResolvedCdnUrl> {
    const stale = !current || (current.expiresAtMs !== undefined && Date.now() >= current.expiresAtMs - 90_000);
    const sameFailed = failedHref !== undefined && current?.url.href === failedHref;
    if (!force && !stale) return current!;
    if (force && !sameFailed && !stale && current) return current;
    if (!refreshing) {
      refreshing = resolveCdnUrl().then((next) => { current = next; return next; }).finally(() => { refreshing = undefined; });
    }
    return refreshing;
  }

  const head = await fetch(current.url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(30_000) });
  check(head.status === 200, "artifact CDN HEAD refused");
  check(head.headers.get("content-length") === String(expectedBytes), "artifact CDN content-length differs");
  if (head.headers.get("accept-ranges") !== "bytes" || expectedBytes === 0) {
    unlinkIfExists(sidecarPath);
    return singleStreamFallback(current.url, pendingPath, stagedPath, stagingDir, expectedBytes, expectedSha256, downloadTimeoutMs);
  }

  const totalChunks = Math.ceil(expectedBytes / chunkBytes);
  let ledger: RangeLedger | undefined;
  if (fs.existsSync(pendingPath) && fs.existsSync(sidecarPath)) {
    const pst = fs.lstatSync(pendingPath);
    const sst = fs.lstatSync(sidecarPath);
    if (pst.isFile() && !pst.isSymbolicLink() && sst.isFile() && !sst.isSymbolicLink()) {
      try {
        const parsed = JSON.parse(fs.readFileSync(sidecarPath, "utf8")) as RangeLedger;
        if (
          parsed.schema === "awai.operator.range-download.v1" && parsed.artifactId === artifactId &&
          parsed.expectedBytes === expectedBytes && parsed.expectedSha256 === expectedSha256 &&
          parsed.chunkBytes === chunkBytes && parsed.completed && typeof parsed.completed === "object" && !Array.isArray(parsed.completed)
        ) {
          ledger = parsed;
        }
      } catch { ledger = undefined; }
    }
  }
  const reusing = ledger !== undefined;
  if (!ledger) {
    unlinkIfExists(pendingPath); unlinkIfExists(sidecarPath);
    ledger = { schema: "awai.operator.range-download.v1", artifactId, expectedBytes, expectedSha256, chunkBytes, completed: {} };
  }

  const fd = fs.openSync(pendingPath, reusing ? "r+" : "w+", 0o600);
  const pendingSize = fs.fstatSync(fd).size;
  const remaining: number[] = [];
  let completedChunks = 0;
  let downloadedBytes = 0;
  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * chunkBytes;
    const len = Math.min(chunkBytes, expectedBytes - start);
    const rec = ledger.completed[String(idx)];
    if (rec && rec.bytes === len && /^[a-f0-9]{64}$/.test(rec.sha256) && pendingSize >= start + len) {
      completedChunks++; downloadedBytes += len;
    } else {
      delete ledger.completed[String(idx)];
      remaining.push(idx);
    }
  }
  atomicWrite(sidecarPath, ledger);

  let cursor = 0;
  let fatal: unknown;
  async function worker(): Promise<void> {
    while (fatal === undefined) {
      const pos = cursor++;
      if (pos >= remaining.length) return;
      const idx = remaining[pos]!;
      const start = idx * chunkBytes;
      const len = Math.min(chunkBytes, expectedBytes - start);
      const end = start + len - 1;
      let lastErr: unknown;
      let ok = false;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        let forceRefresh = false;
        let usedHref = "";
        try {
          const target = await getUrl(attempt > 0 && lastErr === "expired", undefined);
          usedHref = target.url.href;
          const res = await fetch(target.url, {
            headers: { Range: `bytes=${start}-${end}` }, redirect: "error", signal: AbortSignal.timeout(chunkTimeoutMs),
          });
          if (res.status === 401 || res.status === 403) {
            forceRefresh = true;
            await res.body?.cancel();
            await getUrl(true, usedHref);
            lastErr = "expired";
            if (attempt < maxRetries) { await sleep(retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)]!); continue; }
            throw Error(`artifact CDN range auth failed (${res.status})`);
          }
          if (res.status >= 500 || res.status === 429) {
            await res.body?.cancel();
            throw Error(`artifact CDN transient status ${res.status}`);
          }
          check(res.status === 206, `artifact CDN expected 206 got ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          check(buf.length === len, `artifact CDN range length mismatch ${buf.length} != ${len}`);
          for (let off = 0; off < buf.length; ) off += fs.writeSync(fd, buf, off, buf.length - off, start + off);
          ledger!.completed[String(idx)] = { bytes: len, sha256: sha256Hex(buf) };
          completedChunks++; downloadedBytes += len;
          atomicWrite(sidecarPath, ledger);
          if (completedChunks % 16 === 0 || completedChunks === totalChunks) {
            onProgress({ id: artifactId, completedChunks, totalChunks, downloadedBytes, expectedBytes });
          }
          ok = true;
          break;
        } catch (err) {
          if (!forceRefresh) lastErr = err;
          if (attempt < maxRetries) await sleep(retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)]!);
        }
      }
      if (!ok) {
        fatal = lastErr instanceof Error ? lastErr : Error(String(lastErr ?? "range chunk failed"));
        return;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, remaining.length)) }, () => worker()));
    if (fatal !== undefined) throw fatal;
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  // Full sequential SHA-256 verification before atomic publication; unlink corrupt state on mismatch.
  if (!(await verifyWholeFile(pendingPath, expectedBytes, expectedSha256))) {
    unlinkIfExists(pendingPath); unlinkIfExists(sidecarPath);
    throw Error("staged archive bytes/SHA256 differ");
  }
  fs.renameSync(pendingPath, stagedPath);
  fsyncDir(stagingDir);
  unlinkIfExists(sidecarPath);
  return { path: stagedPath, bytes: expectedBytes, sha256: expectedSha256, reused: false };
}
