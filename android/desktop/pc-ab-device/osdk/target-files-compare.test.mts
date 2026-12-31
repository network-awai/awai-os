import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BUILD_ACTIONS, BUILD_RECORD_STEP } from "./build-ops.mts";

const { impl } = BUILD_ACTIONS["compare-target-files"];
const program = impl.kind === "hosted" ? impl.step : "";

/** Two builds of a small product and a third one, made with the same tools as the step reads. */
const MAKE = String.raw`
import hashlib, io, os, struct, sys, zipfile
d = sys.argv[1]
def zipped(entries):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for k, v in entries.items(): z.writestr(zipfile.ZipInfo(k), v)
    return b.getvalue()
def elf(**sections):
    names = [""] + ["." + k.replace("_", ".") if k != "build_id" else ".note.gnu.build-id" for k in sections] + [".shstrtab"]
    table = b"".join(n.encode() + b"\0" for n in names); body, heads, at = b"", [bytes(64)], 64
    for n, data in zip(names[1:], [*sections.values(), table]):
        heads.append(struct.pack("<IIQQQQIIQQ", table.index(n.encode() + b"\0"), 1, 0, 0, at + len(body), len(data), 0, 0, 1, 0)); body += data
    return b"\x7fELF\x02\x01\x01" + bytes(33) + struct.pack("<Q", at + len(body)) + bytes(10) + struct.pack("<HHH", 64, len(heads), len(heads) - 1) + body + b"".join(heads)
def module(code, sig): return code + sig + bytes(8) + struct.pack(">I", len(sig)) + b"~Module signature appended~\n"
def boot(body, footer): return body + footer + struct.pack(">4sIIQQQ28x", b"AVBf", 1, 0, len(body), len(body), len(footer))
def build(name, number, out, key, **o):
    props = "ro.build.version.incremental=%s\nro.build.date=Day %s\n" % (number, number)
    files = {"SYSTEM/build.prop": props, "SYSTEM/same.txt": "same", "SYSTEM/etc/a.xml": "<!-- %s/soong/x --><a>%s</a>" % (out, number),
             "SYSTEM/app/A/A.apk": zipped({"classes.dex": b"dex", "META-INF/CERT.RSA": key}), "SYSTEM/app/B/B.apk": zipped({"classes.dex": o.get("dex", b"one"), "META-INF/CERT.RSA": key}),
             "SYSTEM/lib64/id.so": elf(text=b"code", build_id=number.encode()), "SYSTEM/lib64/code.so": elf(text=o.get("code", b"code"), build_id=number.encode()),
             "VENDOR_DLKM/lib/modules/m.ko": module(elf(text=b"mod"), key), "SYSTEM/etc/list": o.get("list", "a\nb\n"), "SYSTEM/etc/order": o.get("order", "a\nb\n"),
             "SYSTEM/etc/random": o.get("random", b"\xff\x01"), "IMAGES/system.img": number,
             "IMAGES/vendor_boot.img": boot(b"ramdisk", number.encode()), "IMAGES/boot.img": boot(b"kernel " + number.encode(), b"digest")}
    files.update(o.get("extra", {}))
    with zipfile.ZipFile(os.path.join(d, name), "w") as z:
        for k, v in files.items(): z.writestr(k, v)
build("ref.zip", "1000000001", "out_a", b"K1", extra={"SYSTEM/only.txt": "x"})
build("new.zip", "1000000002", "out", b"K2", dex=b"two", code=b"cope", list="a\nc\n", order="b\na\n", random=b"\xff\x02", extra={"SYSTEM/more.txt": "x"})
build("third.zip", "1000000003", "out", b"K2", dex=b"two", random=b"\xff\x03")
`;

test("compare-target-files says for every file what is different inside it", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tf-compare-")), at = (n: string) => path.join(dir, n);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("python3", ["-I", "-c", MAKE, dir]);
  const digest = (n: string) => createHash("sha256").update(readFileSync(at(n))).digest("hex");
  writeFileSync(at("step.py"), program);
  const run = (out: string, over = {}) => {
    writeFileSync(at("in.json"), JSON.stringify({ workdir: dir, testMode: true, reference: at("ref.zip"), referenceSha256: digest("ref.zip"), candidate: at("new.zip"), candidateSha256: digest("new.zip"),
      third: at("third.zip"), scratch: dir, out: at(out), jobs: 2, fsckErofs: "/nonexistent", ...over }));
    execFileSync("python3", ["-I", at("step.py"), at("in.json"), at("result.json")], { timeout: 300_000 });
    return JSON.parse(readFileSync(at("result.json"), "utf8")) as Record<string, unknown>;
  };
  const r = run("r.json");
  assert.equal(r.ok, true, JSON.stringify(r));
  const record = JSON.parse(readFileSync(at("r.json"), "utf8")) as { equal: number; onlyInReference: string[]; onlyInCandidate: string[]; onlyInCandidateSha256: Record<string, string>; different: { path: string; kind: string; causes: { shown: string[] }[]; detail: string[]; third?: Record<string, string> }[] };
  assert.deepEqual([record.equal, record.onlyInReference, record.onlyInCandidate], [1, ["SYSTEM/only.txt"], ["SYSTEM/more.txt"]]);
  const kind = Object.fromEntries(record.different.map((f) => [f.path, f.kind]));
  assert.deepEqual(kind, {
    "SYSTEM/app/A/A.apk": "signature", "VENDOR_DLKM/lib/modules/m.ko": "signature", "SYSTEM/app/B/B.apk": "content", "SYSTEM/build.prop": "build-number", "SYSTEM/etc/a.xml": "build-number",
    "SYSTEM/lib64/id.so": "build-id", "SYSTEM/lib64/code.so": "code", "SYSTEM/etc/list": "content", "SYSTEM/etc/order": "layout", "SYSTEM/etc/random": "content", "IMAGES/system.img": "image", "IMAGES/vendor_boot.img": "image", "IMAGES/boot.img": "image",
  });
  const shown = (p: string) => record.different.find((f) => f.path === p)!.causes[0].shown[0];
  assert.deepEqual(["system", "vendor_boot", "boot"].map((n) => shown(`IMAGES/${n}.img`)), ["partition image", "only the AVB footer", "content"]);
  assert.deepEqual(record.onlyInCandidateSha256, { "SYSTEM/more.txt": createHash("sha256").update("x").digest("hex") });
  const of = (p: string) => record.different.find((f) => f.path === p)!;
  assert.deepEqual(of("SYSTEM/etc/list").detail, ["- b", "+ c"]);
  // The third build tells a file that no two builds agree on from one that only the reference has otherwise.
  assert.deepEqual(of("SYSTEM/etc/random").third, { toReference: "content", toCandidate: "content" });
  assert.deepEqual(of("SYSTEM/app/B/B.apk").third, { toReference: "content", toCandidate: "same" });
  assert.match(String(run("r2.json", { candidateSha256: "0".repeat(64) }).error), /candidate digest/);
  assert.equal(existsSync(at("r2.json")), false);
});

test("build-record of a full build: derived from nothing, and every patch is taken or has a reason", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "full-record-")), at = (n: string) => path.join(dir, n), pin = "1".repeat(40);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = `<manifest><project name="p" path="p" revision="${pin}"/></manifest>`;
  execFileSync("python3", ["-I", "-c", String.raw`
import gzip, os, struct, sys, zipfile
d, manifest = sys.argv[1:]
payload = gzip.compress(b"Linux version 7.3.0-x (y)\0IKCFG_ST" + gzip.compress(b"CONFIG_A=y\n") + b"IKCFG_ED")
with zipfile.ZipFile(os.path.join(d, "full.zip"), "w") as z:
    z.writestr("SYSTEM/build.prop", "ro.build.version.incremental=100\n"); z.writestr("SYSTEM/product/etc/build-manifest.xml", manifest)
    z.writestr("BOOT/kernel", b"MZ\0\0zimg" + struct.pack("<II", 64, len(payload)) + bytes(48) + payload)
os.makedirs(os.path.join(d, "upper/p")); open(os.path.join(d, "upper/p/a.txt"), "w").write("one\nTWO\n")
`, dir, manifest]);
  writeFileSync(at("step.py"), BUILD_RECORD_STEP);
  const patches = { "1.patch": "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n one\n+TWO\n", "2.patch": "--- a/b.txt\n+++ b/b.txt\n@@ -1 +1,2 @@\n x\n+y\n" };
  const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
  const run = (out: string, sourceRecord: object) => {
    writeFileSync(at("in.json"), JSON.stringify({ workdir: dir, testMode: true, targetFiles: at("full.zip"), targetSha256: sha(readFileSync(at("full.zip"))), derivedFrom: [], componentSources: [],
      sourceUpper: at("upper"), source: at("lower"), aapt2: "/nonexistent", out: at(out), rev: pin, pinnedManifest: manifest, patches, sourceRecord, sourceRecordSha256: "x" }));
    execFileSync("python3", ["-I", at("step.py"), at("in.json"), at("result.json")], { timeout: 300_000 });
    return JSON.parse(readFileSync(at("result.json"), "utf8")) as Record<string, unknown>;
  };
  const projects = { p: { patches: [{ patch: "1.patch", sha256: sha(patches["1.patch"]) }] } };
  const good = run("a.json", { projects, notUsed: { "2.patch": "another product" } });
  assert.deepEqual([good.ok, good.recordedPatches, good.patchesNotUsed], [true, 1, 1], JSON.stringify(good));
  const record = JSON.parse(readFileSync(at("a.json"), "utf8"));
  assert.deepEqual([record.derivation.length, record.derivation[0].base], [1, true]);
  assert.deepEqual(record.patches.map((p: { state: string; sourceRecord: object }) => [p.state, p.sourceRecord]), [["applied", { project: "p" }], ["not found", { notUsed: "another product" }]]);
  assert.match(String(run("b.json", { projects }).error), /2\.patch: neither taken nor given a reason/);
  assert.match(String(run("c.json", { projects: { p: { patches: [{ patch: "1.patch", sha256: "0" }] } }, notUsed: { "2.patch": "another product" } }).error), /1\.patch: recorded with another SHA-256/);
});

/** Pairs of files whose cause is known: name -> [reference, candidate, cause, what the record has to say]. */
const CAUSES = String.raw`
import gzip, hashlib, io, json, lzma, os, struct, sys, tarfile, zipfile, zlib
d = sys.argv[1]
def zipped(entries):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for k, v in entries.items(): z.writestr(zipfile.ZipInfo(k), v)
    return b.getvalue()
def elf(sections):
    """sections: [(name, flags, bytes)]"""
    table = b"\0" + b"".join(n.encode() + b"\0" for n, _, _ in sections) + b".shstrtab\0"; body, heads, at = b"", [bytes(64)], 64
    for n, flags, data in [*sections, (".shstrtab", 0, table)]:
        heads.append(struct.pack("<IIQQQQIIQQ", table.index(b"\0" + n.encode() + b"\0") + 1, 1, flags, 0, at + len(body), len(data), 0, 0, 1, 0)); body += data
    return b"\x7fELF\x02\x01\x01" + bytes(33) + struct.pack("<Q", at + len(body)) + bytes(10) + struct.pack("<HHH", 64, len(heads), len(heads) - 1) + body + b"".join(heads)
def png(day, pixel):
    c = lambda k, v: struct.pack(">I", len(v)) + k + v + struct.pack(">I", zlib.crc32(k + v)); return b"\x89PNG\r\n\x1a\n" + c(b"IDAT", pixel) + c(b"tIME", day) + c(b"tEXt", b"date:create\0" + day)
def erofs(mode, crc, data=b"x"):
    b = bytearray(4096); b[1024:1028] = b"\xe2\xe1\xf5\xe0"; b[1028:1032] = crc; b[1036] = 12; struct.pack_into("<H", b, 1038, 36); struct.pack_into("<H", b, 1156, 0o40000 | mode); b[2000:2001] = data; return bytes(b)
def module(where, code=b"code", data=b"\1"): return elf([(".text", 6, code), (".rodata.str", 2, b"/home/" + where + b"/kernel/mainline/android-mainline/a.c\0msg\0"), (".data", 3, data), (".BTF", 0, where)])
def props(number, day, keys, more=""): return "ro.vendor.build.date=%s\nro.vendor.build.version.incremental=%s\nro.vendor.build.tags=%s\nro.vendor.build.fingerprint=A/x:17/CP2A/%s:user/%s\nro.lineage.version=24.0-%s-UNOFFICIAL-x\nro.build.display.id=CP2A%s\n" % (day, number, keys, number, keys, day, "" if keys == "release-keys" else " " + keys) + more
def linked(where, order, code=b"code", point=0, data=b"DD"):
    """A module as the linker writes it: data, then strings in the order of their hashes, reached by relocations; order moves them."""
    strings = [b"/home/" + where + b"/kernel/mainline/android-mainline/a.c", b"first", b"second"]; ro = data; at = {}
    for k in order: at[k] = len(ro); ro += strings[k] + b"\0"
    names = b"\0"; sym = bytes(24) + struct.pack("<IBBHQQ", 0, 3, 0, 2, 0, 0)
    rela = b"".join(struct.pack("<QQq", 8 * i, 1 << 32 | 1, at[k]) for i, k in enumerate((0, 1 + point, 2 - point)))
    secs = [(".text", 1, 6, 0, code), (".rodata", 1, 2, 0, ro), (".data", 1, 3, 0, bytes(24)), (".rela.data", 4, 0, 5, rela), (".symtab", 2, 0, 6, sym), (".strtab", 3, 0, 0, names)]
    table = b"\0" + b"".join(n.encode() + b"\0" for n, *_ in secs) + b".shstrtab\0"; body, heads = b"", [bytes(64)]
    for n, kind, flags, link, b in [*secs, (".shstrtab", 3, 0, 0, table)]:
        heads.append(struct.pack("<IIQQQQIIQQ", table.index(b"\0" + n.encode() + b"\0") + 1, kind, flags, 0, 64 + len(body), len(b), link, 0, 1, 0)); body += b
    return b"\x7fELF\x02\x01\x01" + bytes(33) + struct.pack("<Q", 64 + len(body)) + bytes(10) + struct.pack("<HHH", 64, len(heads), len(heads) - 1) + body + b"".join(heads)
def headers(when, text):
    b = io.BytesIO(); t = tarfile.open(fileobj=b, mode="w"); i = tarfile.TarInfo("a.h"); i.mtime = when; i.size = len(text); t.addfile(i, io.BytesIO(text)); t.close()
    return elf([(".text", 6, b"c"), (".rodata", 2, b"\0\0" + lzma.compress(b.getvalue()))])
def field(n, b): return bytes([n << 3 | 2, len(b)]) + b
def care(name, blocks, number): return field(1, field(1, name) + field(2, blocks) + field(3, b"ro.x.fingerprint") + field(4, b"A/" + number + b":user/test-keys"))
def with_uuid(b, uuid): b = bytearray(b + bytes(4096)); struct.pack_into("<I", b, 1060, 1); b[1072:1088] = uuid * 16; b[-9:] = uuid * 9; return bytes(b)
def vbmeta(value):
    body = struct.pack(">QQ", 3, len(value)) + b"key\0" + value + b"\0"; body += bytes(-len(body) % 8); d = struct.pack(">QQ", 0, len(body)) + body
    h = bytearray(256); h[:4] = b"AVB0"; struct.pack_into(">QQ", h, 96, 0, len(d)); return bytes(h) + d
def notice(*names): return gzip.compress(("<licenses>\n" + "".join('<file-name contentId="%s">%s</file-name>\n' % n for n in names) + "</licenses>\n").encode())
def arm(where, target=b"second", word=0xd2800020, constant=b"\1\2\3\4"):
    """An arm64 library: a function loads the address of a string (adrp, add); the source path before the string moves it."""
    ro = where + b"/soong/.intermediates/a/b.cpp\0first\0" + b"second\0"; ro += bytes(-len(ro) % 4) + constant; at = 0x2000 + ro.index(target); four = 0x2000 + len(ro) - 4
    ref = lambda a, reg, use: struct.pack("<II", 0x90000000 | (1 & 3) << 29 | reg, use(a & 0xfff))
    text = ref(at, 0, lambda n: 0x91000000 | n << 10) + ref(four, 1, lambda n: 0xb9400000 | (n // 4) << 10 | 1 << 5 | 1) + struct.pack("<II", word, 0xd65f03c0)
    secs = [(".text", 1, 6, 0x1000, text), (".rodata", 1, 2, 0x2000, ro)]; table = b"\0.text\0.rodata\0.shstrtab\0"; body, heads = b"", [bytes(64)]
    for n, kind, flags, addr, b in [*secs, (".shstrtab", 3, 0, 0, table)]:
        heads.append(struct.pack("<IIQQQQIIQQ", table.index(b"\0" + n.encode() + b"\0") + 1, kind, flags, addr, 64 + len(body), len(b), 0, 0, 1, 0)); body += b
    return b"\x7fELF\x02\x01\x01" + bytes(11) + b"\xb7\0" + bytes(20) + struct.pack("<Q", 64 + len(body)) + bytes(10) + struct.pack("<HHH", 64, len(heads), len(heads) - 1) + body + b"".join(heads)
def cpio(files):
    out = b""
    for n, b in [*files.items(), ("TRAILER!!!", b"")]:
        head = b"070701" + b"".join(b"%08X" % v for v in (0, 0o100755, 0, 0, 1, 0, len(b), 0, 0, 0, 0, len(n) + 1, 0)) + n.encode() + b"\0"; out += head + bytes(-len(head) % 4) + b + bytes(-len(b) % 4)
    return out
P, Q = ("1000000001", "20261203", "release-keys"), ("1000000002", "20261230", "test-keys")
A, B = "a" * 64, "b" * 64
app = lambda dex: zipped({"classes.dex": dex, "META-INF/CERT.RSA": b"K"})
odex = lambda code, id: elf([(".text", 6, code), (".rodata", 2, id), (".note.gnu.build-id", 2, id)])
C = {
 "VENDOR/build.prop": [props(*P), props(*Q), "build number or date", ""],
 "VENDOR/odm/etc/build.prop": [props(*P, "ro.surface_flinger.enable_frame_rate_override=false\n"), props(*Q), "source difference", "- ro.surface_flinger.enable_frame_rate_override=false"],
 "SYSTEM/product/etc/build.prop": [props(*P), props(*Q, "remote_provisioning.hostname=\n"), "source difference", "+ remote_provisioning.hostname="],
 "SYSTEM/system_ext/etc/build.prop": [props(*P, "ro.build.type=user\n"), props(*Q, "ro.build.type=userdebug\n"), "source difference", "ro.build.type=userdebug"],
 "SYSTEM_DLKM/etc/build.prop": [props(*P, "ro.build.version.security_patch=2026-06-05\n"), props(*Q, "ro.build.version.security_patch=2026-07-05\n"), "source difference", "security_patch=2026-07-05"],
 "VENDOR_DLKM/etc/build.prop": [props(*P, "ro.vendor.mybuild.date=1\n"), props(*Q, "ro.vendor.mybuild.date=2\n"), "source difference", "mybuild"],
 "VENDOR/odm_dlkm/etc/build.prop": [props(*P).replace("CP2A/", "CP2A/"), props(*Q).replace("/CP2A/", "/CP3A/"), "source difference", "CP3A"],
 "META/vbmeta_digest.txt": [A, B, "made from other files compared here", ""],
 "META/misc_info.txt": ["avb_x_args=--prop f:A/1000000009:user/release-keys\navb_vbmeta_key_path=/a.pem\n", "avb_x_args=--prop f:A/1000000002:user/test-keys\navb_vbmeta_key_path=/b.pem\n", "signing key", "avb_vbmeta_key_path"],
 "META/filesystem_config.txt": ["system/a 0 0 644\n", "system/a 0 0 755\n", "source difference", "+ system/a 0 0 755"],
 "META/vendor_filesystem_config.txt": ["vendor/a 0 0 644\n", "vendor/a 0 0 644\nvendor/b 0 0 644\n", "list of files or projects", "1 new"],
 "SYSTEM/etc/apexd/empty_erofs.img": [erofs(0o700, b"1234"), erofs(0o755, b"5678"), "build environment", "700 and 755"],
 "SYSTEM/media/a.zip": [zipped({"0.png": png(b"day1", b"p")}), zipped({"0.png": png(b"day2", b"p")}), "build number or date", "0.png"],
 "SYSTEM/media/b.zip": [zipped({"0.png": png(b"day1", b"p")}), zipped({"0.png": png(b"day2", b"q")}), "source difference", "picture"],
 "VENDOR_DLKM/lib/modules/path.ko": [module(b"one"), module(b"other/two"), "kernel build path and date", ""],
 "VENDOR_DLKM/lib/modules/code.ko": [module(b"one"), module(b"two", b"cope"), "source difference", ".text"],
 "VENDOR_DLKM/lib/modules/data.ko": [module(b"one"), module(b"two", data=b"\2"), "source difference", ".data"],
 "VENDOR_DLKM/lib/modules/moved.ko": [linked(b"one", (0, 1, 2)), linked(b"other/two", (2, 0, 1)), "kernel build path and date", ""],
 "VENDOR_DLKM/lib/modules/pointer.ko": [linked(b"one", (0, 1, 2)), linked(b"other/two", (2, 0, 1), point=1), "source difference", ".rela.data"],
 "VENDOR_DLKM/lib/modules/table.ko": [linked(b"one", (0, 1, 2)), linked(b"other/two", (2, 0, 1), data=b"DE"), "source difference", ".rodata"],
 "VENDOR_DLKM/lib/modules/kheaders.ko": [headers(1, b"int a;"), headers(2, b"int a;"), "kernel build path and date", ""],
 "VENDOR_DLKM/lib/modules/kheaders2.ko": [headers(1, b"int a;"), headers(2, b"int b;"), "source difference", ".rodata"],
 "SYSTEM/lib64/moved.so": [arm(b"out"), arm(b"out_awai_release"), "build number or date", "same code"],
 "SYSTEM/lib64/other-string.so": [arm(b"out"), arm(b"out_awai_release", target=b"first"), "source difference", ".text: 1 instructions"],
 "SYSTEM/lib64/other-code.so": [arm(b"out"), arm(b"out_awai_release", word=0xd2800040), "source difference", ".text: 1 instructions"],
 "SYSTEM/lib64/other-constant.so": [arm(b"out"), arm(b"out_awai_release", constant=b"\1\2\3\5"), "source difference", ".rodata: 2 characters"],
 "SYSTEM/etc/initrd.img": [cpio({"init": odex(b"c", b"1")}), cpio({"init": odex(b"c", b"2")}), "source difference", "init: "],
 "SYSTEM/etc/initrd-same.img": [cpio({"init": elf([(".text", 6, b"c"), (".note.gnu.build-id", 2, b"1")])}), cpio({"init": elf([(".text", 6, b"c"), (".note.gnu.build-id", 2, b"2")])}), "not reproducible", "init: only the build ID"],
 "META/care_map.pb": [care(b"system", b"2,0,9", b"1000000001"), care(b"system", b"2,0,12", b"1000000002"), "made from other files compared here", "block ranges"],
 "SYSTEM/etc/care_map.pb": [care(b"system", b"2,0,9", b"1000000001"), care(b"vendor", b"2,0,9", b"1000000001"), "source difference", "other partitions"],
 "SYSTEM/etc/fs/uuid.img": [with_uuid(erofs(0o755, b"1234"), b"a"), with_uuid(erofs(0o755, b"5678"), b"b"), "not reproducible", "only UUID"],
 "SYSTEM/etc/fs/vbmeta.img": [vbmeta(b"eng.gad"), vbmeta(b"1000000002"), "signing key", "same properties"],
 "SYSTEM/etc/fs/vbmeta2.img": [vbmeta(b"on"), vbmeta(b"off"), "source difference", "AVB properties"],
 "VENDOR/etc/NOTICE.xml.gz": [notice(("1", "/vendor/a")), notice(("1", "/vendor/a"), ("2", "/vendor/b")), "list of files or projects", "1 new"],
 "SYSTEM/etc/NOTICE.xml.gz": [notice(("1", "/system/a")), notice(("2", "/system/a")), "source difference", ""],
 "SYSTEM/app/A/A.apk": [app(b"one"), app(b"two"), "source difference", "classes.dex"],
 "SYSTEM/app/A/oat/arm64/A.odex": [odex(b"c1", b"1"), odex(b"c2", b"2"), "made from other files compared here", "dex files differ"],
 "SYSTEM/framework/oat/arm64/s.odex": [odex(b"c", b"1"), odex(b"c", b"2"), "not reproducible", "same code"],
 "SYSTEM/framework/oat/arm64/s.vdex": ["v", "v", None, ""],
 "SYSTEM/framework/oat/arm64/s.art": [b"\xff1", b"\xff2", "not reproducible", "same dex files"],
 "SYSTEM/framework/oat/arm64/s.art.fsv_meta": [b"\xff1", b"\xff2", "made from other files compared here", ""],
 "SYSTEM/framework/oat/arm64/t.odex": [odex(b"c1", b"1"), odex(b"c2", b"2"), "source difference", "other code"],
 "SYSTEM/framework/oat/arm64/t.vdex": ["v", "v", None, ""],
 "SYSTEM/framework/oat/arm64/u.art": [b"\xff1", b"\xff2", "not classified", ""],
 "SYSTEM/etc/selinux/a.cil": [";; one\n(allow a b (file (read write)))\n(type x)\n", "(type x)\n(allow a b (file (write read)))\n", "order or comments only", ""],
 "SYSTEM/etc/selinux/b.cil": ["(allow a b (file (read)))\n", "(allow a b (file (read write)))\n", "source difference", "write"],
 "VENDOR/etc/selinux/vendor_file_contexts": ["/a u:r:a:s0\n", "# c\n/a\t\tu:r:a:s0\n", "order or comments only", ""],
 "VENDOR/etc/selinux/precompiled_sepolicy": [b"\xff1", b"\xff2", "source difference", ".cil"],
 "VENDOR_BOOT/vendor_cmdline": ["a=1 b=2\n", "b=2 a=1\n", "order or comments only", ""],
 "BOOT/cmdline": ["a=1 b=2\n", "b=3 a=1\n", "source difference", "b=3"],
 "SYSTEM/etc/random": [b"\xff\1", b"\xff\2", "not classified", "binary"],
}
for i, name in enumerate(("ref.zip", "new.zip")):
    with zipfile.ZipFile(os.path.join(d, name), "w") as z:
        for k, v in C.items(): z.writestr(k, v[i])
json.dump({k: v[2:] for k, v in C.items() if v[2]}, open(os.path.join(d, "expected.json"), "w"))
`;

test("a cause is read from the content; what no rule shows is not classified (AWAI-4878)", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tf-causes-")), at = (n: string) => path.join(dir, n);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("python3", ["-I", "-c", CAUSES, dir]);
  const digest = (n: string) => createHash("sha256").update(readFileSync(at(n))).digest("hex");
  writeFileSync(at("step.py"), program);
  writeFileSync(at("in.json"), JSON.stringify({ workdir: dir, testMode: true, reference: at("ref.zip"), referenceSha256: digest("ref.zip"), candidate: at("new.zip"), candidateSha256: digest("new.zip"),
    scratch: dir, out: at("out.json"), jobs: 2, fsckErofs: "/nonexistent" }));
  execFileSync("python3", ["-I", at("step.py"), at("in.json"), at("result.json")], { timeout: 300_000 });
  const result = JSON.parse(readFileSync(at("result.json"), "utf8")) as { ok: boolean; causes: Record<string, number> };
  assert.equal(result.ok, true, JSON.stringify(result));
  const expected = JSON.parse(readFileSync(at("expected.json"), "utf8")) as Record<string, [string, string]>;
  const files = (JSON.parse(readFileSync(at("out.json"), "utf8")) as { different: { path: string; cause: string; causes: { cause: string; shown: string[] }[] }[] }).different;
  assert.deepEqual(Object.fromEntries(files.map((f) => [f.path, f.cause])), Object.fromEntries(Object.entries(expected).map(([k, [c]]) => [k, c])));
  for (const f of files) assert.ok(f.causes[0].shown.join("\n").includes(expected[f.path][1]), `${f.path}: ${JSON.stringify(f.causes)}`);
  // A property file with a source difference lists only that line; its number and date lines are counted beside it.
  const vendor = files.find((f) => f.path === "VENDOR/odm/etc/build.prop")!;
  assert.deepEqual([vendor.causes[0].shown, vendor.causes[1].cause], [["- ro.surface_flinger.enable_frame_rate_override=false"], "build number or date"]);
  assert.equal(Object.values(result.causes).reduce((a, b) => a + b, 0), files.length);
});
