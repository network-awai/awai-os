import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { brotliCompressSync, deflateRawSync, gzipSync } from "node:zlib";
import { Check, type Rule } from "./content-check.mts";

const dir = mkdtempSync(join(tmpdir(), "content-check-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const SECRET = "planted-sample-4711", rules: Rule[] = [{ id: "sample", pattern: /planted-sample-\d+/g }];
const planted = Buffer.from(`text ${SECRET} text`), clean = Buffer.from("nothing of interest");
const files = (c: Check) => [...c.found.values()].map((f) => f.file).sort();
const has = (tool: string) => spawnSync(tool, ["--version"]).error === undefined;

/** A zip as the tools write it: deflated entries and a central directory. */
function zip(entries: Record<string, Buffer>): Buffer {
  const parts: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  for (const [name, data] of Object.entries(entries)) {
    const n = Buffer.from(name), packed = deflateRawSync(data), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(at, 42);
    parts.push(local, n, packed); dir.push(central, n); at += 30 + n.length + packed.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(dir.length / 2, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}
function cpio(entries: Record<string, Buffer>): Buffer {
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  return Buffer.concat([...Object.entries(entries), ["TRAILER!!!", Buffer.alloc(0)] as const].map(([name, data]) => {
    const f = [0, 0o100644, 0, 0, 1, 0, data.length, 0, 0, 0, 0, name.length + 1, 0].map((n) => n.toString(16).padStart(8, "0")).join("");
    return Buffer.concat([pad(Buffer.from(`070701${f}${name}\0`)), pad(data)]);
  }));
}
/** boot.img with header version 4. */
function boot(kernel: Buffer, ramdisk: Buffer): Buffer {
  const page = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4096 - (b.length % 4096)) % 4096)]), h = Buffer.alloc(4096);
  h.write("ANDROID!", 0, "latin1"); h.writeUInt32LE(kernel.length, 8); h.writeUInt32LE(ramdisk.length, 12); h.writeUInt32LE(4, 40);
  return Buffer.concat([h, page(kernel), page(ramdisk)]);
}
/** A 64-bit x86 library with one page behind the table Tauri writes, and its relocations. */
function tauriLibrary(name: string, page: Buffer): Buffer {
  const b = Buffer.alloc(8192), data = brotliCompressSync(page), q = (v: number, at: number) => b.writeBigUInt64LE(BigInt(v), at);
  Buffer.from("7f454c4602010100", "hex").copy(b); b.writeUInt16LE(3, 16); b.writeUInt16LE(62, 18); q(64, 32); b.writeUInt16LE(56, 54); b.writeUInt16LE(2, 56);
  b.writeUInt32LE(1, 64); q(0, 72); q(0, 80); q(b.length, 96); q(b.length, 104);
  b.writeUInt32LE(2, 120); q(512, 128); q(512, 136); q(48, 152);
  [[7, 1024], [8, 48], [0, 0]].forEach(([tag, value], i) => { q(tag!, 512 + i * 16); q(value!, 520 + i * 16); });
  [[2048, 3000], [2064, 4096]].forEach(([at, to], i) => { q(at!, 1024 + i * 24); q(8, 1032 + i * 24); q(to!, 1040 + i * 24); });
  b.write(name, 3000); data.copy(b, 4096); q(name.length, 2056); q(data.length, 2072);
  return b;
}

test("a sample is found wherever it is packed, and the report names the place, not the value", () => {
  const cases: Record<string, Buffer> = {
    "plain.txt": planted,
    "app.apk": zip({ "assets/a.js": planted, "b.txt": clean }),
    "apk-in-zip": zip({ "SYSTEM/app/X/X.apk": zip({ "classes.dex": planted }) }),
    "ramdisk": gzipSync(cpio({ "init.rc": planted })),
    "boot.img": boot(clean, gzipSync(cpio({ "init.rc": planted }))),
    "two-byte.bin": Buffer.concat([Buffer.alloc(9), Buffer.from(SECRET, "utf16le")]),
    "libx.so": tauriLibrary("/index.html", planted),
  };
  for (const [name, data] of Object.entries(cases)) {
    const c = new Check(rules); c.data(name, data);
    if (name === "libx.so") assert.ok(files(c).includes("libx.so!index.html")); else assert.equal(c.found.size, 1, name);
    assert.deepEqual(c.unopened, [], name);
    assert.ok(!JSON.stringify(c.report()).includes(SECRET), name);
  }
  const c = new Check(rules); c.data("clean.apk", zip({ "a.txt": clean })); assert.equal(c.found.size, 0);
});

test("a sample across the border of two read blocks is counted once", () => {
  const b = Buffer.alloc(40 * 1024 * 1024, 32); for (const at of [16 * 1024 * 1024 - 5, 32 * 1024 * 1024 - 1]) b.write(SECRET, at);
  const c = new Check(rules); c.data("large", b); assert.equal([...c.found.values()][0]!.count, 2);
});

test("what cannot be opened is reported, never passed over", () => {
  const kernel = Buffer.alloc(1_100_000); kernel.write("HdrS", 0x202); kernel[0x1f1] = 1; kernel.writeUInt32LE(0, 0x248); kernel.writeUInt32LE(4096, 0x24c);
  const damaged = zip({ "a.txt": planted }); damaged.fill(255, 35, 40);
  for (const [name, data] of Object.entries({ kernel, "damaged.zip": damaged })) { const c = new Check(rules); c.data(name, data); assert.equal(c.unopened.length, 1, name); }
});

test("the kernel inside a bzImage is opened, also when it is packed with LZMA", { skip: !has("xz") && "no xz" }, () => {
  const inside = execFileSync("xz", ["--format=lzma", "-c"], { input: Buffer.concat([planted, Buffer.alloc(2_000_000)]) }), size = Buffer.alloc(4);
  const k = Buffer.alloc(1_100_000); k.write("HdrS", 0x202); k[0x1f1] = 1; k.writeUInt32LE(0, 0x248); k.writeUInt32LE(inside.length + 4, 0x24c); Buffer.concat([inside, size]).copy(k, 1024);
  const c = new Check(rules); c.data("kernel", k); assert.deepEqual(files(c), ["kernel!vmlinux"]); assert.deepEqual(c.unopened, []);
});

test("an erofs image is opened", { skip: (!has("mkfs.erofs") || !has("fsck.erofs")) && "no erofs tools" }, () => {
  const tree = join(dir, "tree"), image = join(dir, "x.img"); mkdirSync(join(tree, "etc"), { recursive: true }); writeFileSync(join(tree, "etc/a"), planted);
  execFileSync("mkfs.erofs", ["-zlz4hc", image, tree], { stdio: "ignore" });
  const c = new Check(rules); c.path("x.img", image); assert.deepEqual(files(c), ["x.img/etc/a"]);
});

test("the image of a partition counts, not its folder, and --only chooses files of the outer zip alone", () => {
  const target = join(dir, "target.zip"); writeFileSync(target, zip({ "IMAGES/system.img": clean, "SYSTEM/a": planted, "META/b.apk": zip({ "x": planted }), "OTHER/c": planted }));
  const all = new Check(rules); all.path("t", target, true); assert.deepEqual(files(all), ["t!META/b.apk!x", "t!OTHER/c"]);
  const only = new Check(rules, { only: /^META\// }); only.path("t", target, true); assert.deepEqual(files(only), ["t!META/b.apk!x"]);
});

test("an accepted finding needs its rule and its place", () => {
  const c = new Check(rules); c.data("a/x", planted); c.data("b/x", planted);
  const r = c.report([{ rule: "sample", path: /^a\//, reason: "compared with upstream" }]);
  assert.equal(r.accepted, 1); assert.deepEqual(r.findings.map((f) => f.file), ["b/x"]);
});

test("the command takes the rules on stdin, ends with 1 for a finding and 2 without rules", () => {
  const file = join(dir, "f"); writeFileSync(file, planted);
  const run = (args: string[], input = "") => spawnSync(process.execPath, ["--no-warnings", new URL("./content-check.mts", import.meta.url).pathname, ...args], { input, encoding: "utf8" });
  const module = `export const rules = [{ id: "sample", pattern: ${rules[0]!.pattern} }];`, found = run(["--rules", "-", file], module);
  assert.equal(found.status, 1); assert.match(found.stdout, /^sample\t1\tf$/m); assert.ok(!found.stdout.includes(SECRET));
  writeFileSync(file, clean); assert.equal(run(["--rules", "-", file], module).status, 0);
  assert.equal(run([file]).status, 2);
});

