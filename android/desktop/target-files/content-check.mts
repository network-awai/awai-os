#!/usr/bin/env -S node
/**
 * Checks what a finished image or app really contains, before it is signed. Opens target-files, APK, APEX, erofs and ext4
 * images, boot images with their ramdisks and kernel, gzip, lz4, zstd and xz data, and the pages Tauri compresses into its library.
 *
 *   node content-check.mts --rules - [--host-bin DIR] [--work DIR] [--json FILE] [--only RE] [--skip RE] <target-files.zip, app, image or folder>...
 *
 * The rules are a private ES module on stdin (or a path); this file only opens containers. The module exports `rules`
 * ({ id, pattern, accept?, only?: "text" }) and may export `accepted` ({ rule, path: RegExp, reason }). The report names the rule,
 * the file and the count, never the value. Exit code 1: something was found, or something could not be opened.
 *
 * --only and --skip choose files of the outermost zip, so that parts of a large image can be checked at the same time.
 * --context FILE writes the found texts themselves with their surroundings, for sorting. Keep it on the machine and delete it.
 * Nothing is sent anywhere. Images are unpacked into a new folder below --work, one at a time, and removed again.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync, gunzipSync, inflateRawSync } from "node:zlib";

export interface Rule { readonly id: string; readonly pattern: RegExp; readonly accept?: (match: string, text: string, at: number) => boolean; readonly only?: "text"; readonly files?: RegExp }
export interface Accepted { readonly rule: string; readonly path: RegExp; readonly reason: string }
export interface Finding { readonly rule: string; readonly file: string; readonly count: number }
export interface Source { readonly size: number; read(at: number, length: number): Buffer }
export interface Options { readonly only?: RegExp; readonly skip?: RegExp; readonly hostBin?: string; readonly work?: string; readonly context?: (rule: string, file: string, value: string, around: string) => void }

const MAX = 1_500_000_000, LARGE = 512 * 1024 * 1024;
const fromBuffer = (b: Buffer): Source => ({ size: b.length, read: (at, n) => b.subarray(at, at + n) });
const fromFile = (fd: number): Source => ({
  size: fstatSync(fd).size,
  read: (at, n) => { const b = Buffer.alloc(Math.max(0, Math.min(n, fstatSync(fd).size - at))); let got = 0; while (got < b.length) { const k = readSync(fd, b, got, b.length - got, at + got); if (k <= 0) break; got += k; } return b.subarray(0, got); },
});

export interface Entry { readonly name: string; readonly size: number; data(): Buffer }

/** Reads the central directory, so nothing that only a local header names is missed or invented. Knows Zip64. */
export function zipEntries(zip: Source): Entry[] {
  const tail = zip.read(Math.max(0, zip.size - 66_000), 66_000);
  const end = tail.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("no zip directory");
  let count = tail.readUInt16LE(end + 10), size = tail.readUInt32LE(end + 12), at = tail.readUInt32LE(end + 16);
  const locator = end - 20;
  if (locator >= 0 && tail.readUInt32LE(locator) === 0x07064b50) {
    const z = zip.read(Number(tail.readBigUInt64LE(locator + 8)), 56);
    count = Number(z.readBigUInt64LE(32)); size = Number(z.readBigUInt64LE(40)); at = Number(z.readBigUInt64LE(48));
  }
  const dir = zip.read(at, size), out: Entry[] = [];
  for (let p = 0, i = 0; i < count; i++) {
    if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error("damaged zip directory");
    const method = dir.readUInt16LE(p + 10), n = dir.readUInt16LE(p + 28), x = dir.readUInt16LE(p + 30), c = dir.readUInt16LE(p + 32);
    let packed = dir.readUInt32LE(p + 20), full = dir.readUInt32LE(p + 24), start = dir.readUInt32LE(p + 42);
    const name = dir.toString("utf8", p + 46, p + 46 + n), extra = dir.subarray(p + 46 + n, p + 46 + n + x);
    for (let e = 0; e + 4 <= extra.length; e += 4 + extra.readUInt16LE(e + 2)) {
      if (extra.readUInt16LE(e) !== 1) continue;
      let q = e + 4; const next = () => { const v = Number(extra.readBigUInt64LE(q)); q += 8; return v; };
      if (full === 0xffffffff) full = next(); if (packed === 0xffffffff) packed = next(); if (start === 0xffffffff) start = next();
    }
    const offset = () => { const h = zip.read(start, 30); return start + 30 + h.readUInt16LE(26) + h.readUInt16LE(28); };
    const data = () => { const raw = zip.read(offset(), packed); if (method === 0) return raw; if (method === 8) return inflateRawSync(raw, { maxOutputLength: MAX }); throw new Error(`zip method ${method}`); };
    if (!name.endsWith("/")) out.push({ name, size: full, data });
    p += 46 + n + x + c;
  }
  return out;
}

export function cpioEntries(b: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [], up = (n: number) => (n + 3) & ~3;
  for (let p = 0; p + 110 <= b.length;) {
    if (b.toString("latin1", p, p + 5) !== "07070") { p += 4; continue; }
    const f = (i: number) => parseInt(b.toString("latin1", p + 6 + i * 8, p + 14 + i * 8), 16), size = f(6), n = f(11);
    const name = b.toString("utf8", p + 110, p + 109 + n), at = up(p + 110 + n);
    if (name !== "TRAILER!!!" && size > 0) out.push({ name, data: b.subarray(at, at + size) });
    p = up(at + size);
  }
  return out;
}

/** The address a relocation writes at each place of a 64-bit little-endian ELF library, for plain, packed and RELR tables. */
export function elfPointers(b: Buffer): { pointers: Map<number, number>; offsetOf: (vm: number) => number } {
  const n64 = (at: number) => Number(b.readBigUInt64LE(at));
  const machine = b.readUInt16LE(18), relative = machine === 183 ? 1027 : machine === 62 ? 8 : -1;
  const phoff = n64(32), phs = b.readUInt16LE(54), phn = b.readUInt16LE(56);
  const loads: { vm: number; at: number; size: number }[] = []; let dyn = -1, dynSize = 0;
  for (let i = 0; i < phn; i++) {
    const p = phoff + i * phs, type = b.readUInt32LE(p);
    if (type === 1) loads.push({ at: n64(p + 8), vm: n64(p + 16), size: n64(p + 32) });
    if (type === 2) { dyn = n64(p + 8); dynSize = n64(p + 32); }
  }
  const offsetOf = (vm: number) => { const s = loads.find((x) => vm >= x.vm && vm < x.vm + x.size); return s ? s.at + vm - s.vm : -1; };
  const pointers = new Map<number, number>(), tag = new Map<number, number>();
  for (let p = dyn; dyn >= 0 && p < dyn + dynSize; p += 16) tag.set(n64(p), n64(p + 8));
  const table = (address: number, length: number) => { const a = tag.get(address), n = tag.get(length); return a === undefined || n === undefined ? null : b.subarray(offsetOf(a), offsetOf(a) + n); };
  const rela = table(7, 8);
  for (let p = 0; rela && p + 24 <= rela.length; p += 24) if (rela.readUInt32LE(p + 8) === relative) pointers.set(Number(rela.readBigUInt64LE(p)), Number(rela.readBigInt64LE(p + 16)));
  const packed = table(0x60000011, 0x60000012);
  if (packed?.toString("latin1", 0, 4) === "APS2") {
    let p = 4; const next = () => { let v = 0n, s = 0n, x; do { x = packed[p++]!; v |= BigInt(x & 127) << s; s += 7n; } while (x & 128); return Number(x & 64 ? v - (1n << s) : v); };
    let left = next(), at = next(), addend = 0;
    while (left > 0) {
      const size = next(), flags = next(), step = flags & 2 ? next() : 0; let info = flags & 1 ? next() : 0;
      if ((flags & 12) === 12) addend += next(); else if (!(flags & 8)) addend = 0;
      for (let i = 0; i < size; i++) { at += flags & 2 ? step : next(); if (!(flags & 1)) info = next(); if ((flags & 8) && !(flags & 4)) addend += next(); if (info % 2 ** 32 === relative) pointers.set(at, addend); }
      left -= size;
    }
  }
  const relr = table(36, 35) ?? table(0x6fffe000, 0x6fffe001); let where = 0;
  const own = (vm: number) => { const o = offsetOf(vm); if (o >= 0 && o + 8 <= b.length) pointers.set(vm, n64(o)); };
  for (let p = 0; relr && p + 8 <= relr.length; p += 8) {
    const v = relr.readBigUInt64LE(p);
    if ((v & 1n) === 0n) { own(Number(v)); where = Number(v) + 8; } else { for (let i = 0; i < 63; i++) if ((v >> BigInt(i + 1)) & 1n) own(where + i * 8); where += 63 * 8; }
  }
  return { pointers, offsetOf };
}

/** The pages of a Tauri app: brotli data behind a table of (path, length, data, length) in its native library. */
export function embeddedPages(b: Buffer): Map<string, Buffer> {
  const { pointers, offsetOf } = elfPointers(b), out = new Map<string, Buffer>();
  for (const [vm, target] of pointers) {
    const at = offsetOf(vm), start = offsetOf(target), data = pointers.get(vm + 16);
    if (at < 0 || start < 0 || data === undefined || b[start] !== 0x2f || at + 32 > b.length) continue;
    const n = Number(b.readBigUInt64LE(at + 8)), size = Number(b.readBigUInt64LE(at + 24)), from = offsetOf(data);
    if (n < 2 || n > 400 || size < 1 || size > 1e8 || from < 0) continue;
    const name = b.toString("utf8", start, start + n);
    if (!/^\/[^\0\n]+\.\w+$/.test(name)) continue;
    const raw = b.subarray(from, from + size);
    try { out.set(name, brotliDecompressSync(raw)); } catch { out.set(name, raw); }
  }
  return out;
}

const run = (tool: string, args: string[], input?: Buffer) => execFileSync(tool, args, { input, maxBuffer: MAX, stdio: ["pipe", "pipe", "ignore"] });
/** A kernel or ramdisk in an image is padded, or a signature follows it: the unpacker writes all of the data, and then complains. */
const unpacked = (tool: string, args: string[], input: Buffer): Buffer => {
  try { return run(tool, args, input); } catch (e) { const out = (e as { stdout?: Buffer }).stdout; if (out && out.length > 0) return out; throw e; }
};
const magic = (b: Buffer, hex: string, at = 0) => b.length >= at + hex.length / 2 && b.toString("hex", at, at + hex.length / 2) === hex;
/** xz, lz4, zstd and gzip need no name ending: many of the compressed parts of an image have none. */
export function decompressed(b: Buffer): Buffer | null {
  if (magic(b, "1f8b08")) return gunzipSync(b, { maxOutputLength: MAX });
  if (magic(b, "fd377a585a00")) return unpacked("xz", ["-dc", "--single-stream"], b);
  if (magic(b, "5d0000") && b[5] === 255 && b[12] === 255) return unpacked("xz", ["-dc", "--format=lzma"], b);
  if (magic(b, "28b52ffd")) return unpacked("zstd", ["-dcq"], b);
  if (magic(b, "02214c18") || magic(b, "04224d18")) return unpacked("lz4", ["-dcq"], b);
  return null;
}

/** The parts of an Android boot or vendor_boot image, header version 3 and 4. */
export function bootParts(b: Buffer): { name: string; data: Buffer }[] {
  const u = (at: number) => b.readUInt32LE(at), up = (n: number, page: number) => Math.ceil(n / page) * page, out: { name: string; data: Buffer }[] = [];
  if (b.toString("latin1", 0, 8) === "ANDROID!") {
    if (u(40) < 3) throw new Error(`boot header version ${u(40)}`);
    const kernel = u(8), ramdisk = u(12), at = 4096 + up(kernel, 4096);
    out.push({ name: "header", data: b.subarray(0, 4096) }, { name: "kernel", data: b.subarray(4096, 4096 + kernel) }, { name: "ramdisk", data: b.subarray(at, at + ramdisk) }, { name: "rest", data: b.subarray(at + up(ramdisk, 4096)) });
  } else {
    const page = u(12), ramdisk = u(24), at = up(u(2096), page), rest = at + up(ramdisk, page);
    out.push({ name: "header", data: b.subarray(0, at) });
    const dtb = u(2100), table = u(2112), count = u(2116), each = u(2120), from = rest + up(dtb, page);
    if (u(8) >= 4 && count > 0) for (let i = 0; i < count; i++) { const p = from + i * each; out.push({ name: `ramdisk-${i}`, data: b.subarray(at + u(p + 4), at + u(p + 4) + u(p)) }); }
    else out.push({ name: "ramdisk", data: b.subarray(at, rest) });
    out.push({ name: "rest", data: b.subarray(rest) });
    void table;
  }
  return out.filter((x) => x.data.length > 0);
}

/** The kernel inside a bzImage; an arm64 kernel has no such wrapper. */
const kernelPayload = (b: Buffer) => { if (b.toString("latin1", 0x202, 0x206) !== "HdrS") return null; const at = ((b[0x1f1] || 4) + 1) * 512 + b.readUInt32LE(0x248); return b.subarray(at, at + b.readUInt32LE(0x24c)); };

const CHUNK = 16 * 1024 * 1024, OVERLAP = 4096;
const asText = (b: Buffer) => { for (let i = 0, n = Math.min(b.length, 8192); i < n; i++) if (b[i] === 0) return false; return true; };
/** Resources, binary XML and Windows programs hold text with two bytes for each letter. */
const wide = (b: Buffer, at: number) => Buffer.from((b.length - at) % 2 ? b.subarray(at, b.length - 1) : b.subarray(at)).toString("utf16le");

export class Check {
  readonly found = new Map<string, Finding>();
  readonly unopened: { file: string; why: string }[] = [];
  readonly opened = { files: 0, bytes: 0, pages: 0 };
  readonly #seen = new Map<string, string>();
  readonly #rules: readonly Rule[];
  readonly #o: Options;
  constructor(rules: readonly Rule[], o: Options = {}) { this.#rules = rules; this.#o = o; }

  #match(file: string, text: string, isText: boolean, from: number, until: number) {
    for (const r of this.#rules) {
      if ((r.only === "text" && !isText) || (r.files && !r.files.test(file))) continue;
      let n = 0;
      for (const m of text.matchAll(r.pattern)) {
        if (m.index < from || m.index >= until || (r.accept && !r.accept(m[0], text, m.index))) continue;
        n++; this.#o.context?.(r.id, file, m[0], text.slice(Math.max(0, m.index - 100), m.index + m[0].length + 100));
      }
      if (n > 0) { const key = `${r.id}\0${file}`; this.found.set(key, { rule: r.id, file, count: n + (this.found.get(key)?.count ?? 0) }); }
    }
  }

  /** The bytes of one file, as they are and read as two-byte text. */
  text(file: string, s: Source) {
    this.opened.files++; this.opened.bytes += s.size;
    this.#match(file, basename(file), true, 0, Infinity);
    const isText = asText(s.read(0, 8192));
    for (let at = 0; at < s.size; at += CHUNK) {
      const lead = at === 0 ? 0 : OVERLAP, b = s.read(at - lead, CHUNK + lead + OVERLAP);
      this.#match(file, b.toString("latin1"), isText, lead, at + CHUNK >= s.size ? Infinity : lead + CHUNK);
      if (isText && !magic(b, "fffe")) continue;
      const parts: string[] = [];
      if (/\.(?:arsc|xml)$/.test(file)) for (const k of [0, 1]) parts.push(Buffer.from(wide(b, k)).toString("latin1"));
      else for (const m of b.toString("latin1").matchAll(/(?:[\x20-\x7e]\0){6,}/g)) parts.push(m[0].replaceAll("\0", ""));
      if (parts.length > 0) this.#match(file, parts.join("\n"), isText, 0, Infinity);
    }
  }

  data(file: string, b: Buffer) {
    // The same file is in the image many times over; the report names the first place.
    if (b.length > 65536) { const id = createHash("sha256").update(b).digest("hex"), first = this.#seen.get(id); if (first) return; this.#seen.set(id, file); }
    try {
      if (magic(b, "504b0304") || magic(b, "504b0506")) return this.zip(file, fromBuffer(b));
      if (magic(b, "e2e1f5e0", 1024) || magic(b, "53ef", 1080)) return this.image(file, b);
      if (b.toString("latin1", 0, 8) === "ANDROID!" || b.toString("latin1", 0, 8) === "VNDRBOOT") { for (const p of bootParts(b)) if (p.name === "header" || p.name === "rest") this.text(`${file}!${p.name}`, fromBuffer(p.data)); else this.data(`${file}!${p.name}`, p.data); return; }
      if (magic(b, "3037303730")) { for (const e of cpioEntries(b)) this.data(`${file}!${e.name}`, e.data); return; }
      if (magic(b, "7573746172", 257)) return this.tar(file, b);
      const inner = decompressed(b);
      if (inner) return this.data(`${file}!data`, inner);
      const kernel = b.length > 1e6 ? kernelPayload(b) : null;
      if (kernel) { const inside = decompressed(kernel); if (inside) this.data(`${file}!vmlinux`, inside); else this.unopened.push({ file: `${file}!vmlinux`, why: `unknown compression ${kernel.toString("hex", 0, 8)}` }); }
      if (/\.br$/.test(file)) this.data(`${file}!data`, brotliDecompressSync(b));
      // The configuration and the headers of the kernel, inside a module or the kernel itself.
      const config = b.indexOf("IKCFG_ST"); if (config >= 0 && magic(b, "1f8b08", config + 8)) this.data(`${file}!config`, gunzipSync(b.subarray(config + 8, b.indexOf("IKCFG_ED", config))));
      if (/\bkheaders\b/.test(file) && magic(b, "7f454c460201")) { const xz = b.indexOf(Buffer.from("fd377a585a0000", "hex")); if (xz > 0) this.data(`${file}!xz`, unpacked("xz", ["-dc", "--single-stream"], b.subarray(xz))); }
      if (magic(b, "7f454c460201")) for (const [name, page] of embeddedPages(b)) { this.opened.pages++; this.data(`${file}!${name.slice(1)}`, page); }
    } catch (e) { this.unopened.push({ file, why: String((e as Error).message).split("\n")[0]!.slice(0, 160) }); }
    this.text(file, fromBuffer(b));
  }

  tar(file: string, b: Buffer) {
    for (let p = 0; p + 512 <= b.length;) {
      const size = parseInt(b.toString("latin1", p + 124, p + 136), 8) || 0, name = b.toString("utf8", p, p + 100).replace(/\0.*/s, "");
      if (name === "" && size === 0) { p += 512; continue; }
      this.text(`${file}!${name}(header)`, fromBuffer(b.subarray(p, p + 512)));
      if (size > 0) this.data(`${file}!${name}`, b.subarray(p + 512, p + 512 + size));
      p += 512 + Math.ceil(size / 512) * 512;
    }
  }

  zip(file: string, s: Source, top = false, path?: string) {
    const entries = zipEntries(s), images = new Set(entries.flatMap((e) => /^IMAGES\/(\w+)\.img$/.exec(e.name)?.[1]?.toUpperCase() ?? []));
    // What is between the entries: the signing block of an APK, and comments.
    const end = s.size - Math.min(s.size, 262_144); this.text(`${file}!(directory)`, { size: s.size - end, read: (a, n) => s.read(end + a, n) });
    for (const e of entries) {
      // Target-files hold each partition twice, as a folder and as the image that ships. The image counts.
      const folder = e.name.split("/")[0]!; if (folder !== e.name && images.has(folder) && folder !== "BOOT" && folder !== "VENDOR_BOOT") continue;
      const name = `${file}!${e.name}`;
      if (top && ((this.#o.only && !this.#o.only.test(e.name)) || this.#o.skip?.test(e.name))) continue;
      try { if (path && e.size > LARGE) this.large(name, path, e.name); else this.data(name, e.data()); }
      catch (x) { this.unopened.push({ file: name, why: String((x as Error).message).split("\n")[0]!.slice(0, 160) }); }
    }
  }

  /** An image too large for memory goes to the disk first. */
  large(name: string, zip: string, entry: string) {
    const work = mkdtempSync(join(this.#o.work ?? tmpdir(), "content-")), image = join(work, "image");
    try {
      const fd = openSync(image, "wx", 0o600);
      try { execFileSync("unzip", ["-p", zip, entry.replace(/[[\]*?\\]/g, "\\$&")], { stdio: ["ignore", fd, "ignore"] }); } finally { closeSync(fd); }
      this.path(name, image);
    } finally { rmSync(work, { recursive: true, force: true }); }
  }

  stream(file: string, s: Source) {
    const head = s.read(0, 4096), work = mkdtempSync(join(this.#o.work ?? tmpdir(), "content-"));
    try {
      if (!magic(head, "e2e1f5e0", 1024) && !magic(head, "53ef", 1080)) return this.text(file, s);
      const path = join(work, "image"), fd = openSync(path, "wx", 0o600);
      try { for (let at = 0; at < s.size; at += CHUNK) writeFileSync(fd, s.read(at, CHUNK)); } finally { closeSync(fd); }
      this.unpack(file, path, work, magic(head, "e2e1f5e0", 1024));
    } finally { rmSync(work, { recursive: true, force: true }); }
  }
  image(file: string, b: Buffer) { this.stream(file, fromBuffer(b)); }

  unpack(file: string, path: string, work: string, erofs: boolean) {
    const out = join(work, "out"), tool = (n: string) => (this.#o.hostBin ? join(this.#o.hostBin, n) : n);
    try {
      if (erofs) run(tool("fsck.erofs"), [`--extract=${out}`, "--no-preserve", path]);
      else { run("mkdir", [out]); run(existsSync(tool("debugfs_static")) ? tool("debugfs_static") : "debugfs", ["-R", `rdump / ${out}`, path]); }
      const n = this.folder(file, out);
      if (n === 0 && lstatSync(path).size > 65_536) throw new Error("the image came out empty");
    } catch (e) { this.unopened.push({ file, why: String((e as Error).message).split("\n")[0]!.slice(0, 160) }); const fd = openSync(path, "r"); try { this.text(file, fromFile(fd)); } finally { closeSync(fd); } }
  }

  folder(file: string, dir: string): number {
    let n = 0;
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(dir, e.name), name = `${file}/${e.name}`;
      if (e.isDirectory()) n += this.folder(name, p); else if (e.isSymbolicLink()) { n++; this.#match(name, readlinkSync(p), true, 0, Infinity); } else if (e.isFile()) { n++; this.path(name, p); }
    }
    return n;
  }

  path(name: string, path: string, top = false) {
    if (lstatSync(path).isDirectory()) { if (this.folder(name, path) === 0) this.unopened.push({ file: name, why: "empty folder" }); return; }
    const fd = openSync(path, "r");
    try {
      const s = fromFile(fd);
      if (s.read(0, 4).toString("latin1") === "PK\x03\x04") this.zip(name, s, top, path); else if (s.size <= LARGE) this.data(name, s.read(0, s.size)); else this.stream(name, s);
    } catch (e) { this.unopened.push({ file: name, why: String((e as Error).message).split("\n")[0]!.slice(0, 160) }); } finally { closeSync(fd); }
  }

  report(accepted: readonly Accepted[] = []) {
    const all = [...this.found.values()], reason = (f: Finding) => accepted.find((a) => a.rule === f.rule && a.path.test(f.file));
    return { opened: this.opened, findings: all.filter((f) => !reason(f)), accepted: all.filter(reason).length, unopened: this.unopened };
  }
}

if (import.meta.main ?? import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  const args = process.argv.slice(2), option = (n: string) => { const i = args.indexOf(n); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const from = option("--rules"), hostBin = option("--host-bin"), work = option("--work"), json = option("--json"), only = option("--only"), skip = option("--skip"), context = option("--context");
  if (!from || args.length === 0 || args.some((a) => a.startsWith("--"))) { console.error("usage: content-check.mts --rules <-|module> [--host-bin DIR] [--work DIR] [--json FILE] <file or folder>..."); process.exit(2); }
  const own = await import(from === "-" ? `data:text/javascript;base64,${readFileSync(0).toString("base64")}` : pathToFileURL(resolve(from)).href) as { rules: Rule[]; accepted?: Accepted[] };
  if (!Array.isArray(own.rules) || own.rules.length === 0) throw new Error("the module has no rules");
  const lines: string[] = [];
  const check = new Check(own.rules, { hostBin, work, ...(only ? { only: new RegExp(only) } : {}), ...(skip ? { skip: new RegExp(skip) } : {}), ...(context ? { context: (rule, file, value, around) => { if (lines.length < 2e6) lines.push(JSON.stringify([rule, file, value, around])); } } : {}) });
  for (const p of args) check.path(basename(p), resolve(p), true);
  const report = check.report(own.accepted);
  if (context) writeFileSync(context, lines.join("\n"), { mode: 0o600 });
  if (json) writeFileSync(json, JSON.stringify(report, null, 1), { mode: 0o600 });
  for (const f of report.findings) console.log(`${f.rule}\t${f.count}\t${f.file}`);
  for (const u of report.unopened) console.log(`not-opened\t-\t${u.file}\t${u.why}`);
  console.log(JSON.stringify({ ok: report.findings.length + report.unopened.length === 0, ...report.opened, findings: report.findings.length, accepted: report.accepted, unopened: report.unopened.length }));
  process.exitCode = report.findings.length + report.unopened.length === 0 ? 0 : 1;
}
