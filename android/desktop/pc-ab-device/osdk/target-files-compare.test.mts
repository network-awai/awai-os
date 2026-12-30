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
def build(name, number, out, key, **o):
    props = "ro.build.version.incremental=%s\nro.build.date=Day %s\n" % (number, number)
    files = {"SYSTEM/build.prop": props, "SYSTEM/same.txt": "same", "SYSTEM/etc/a.xml": "<!-- %s/soong/x --><a>%s</a>" % (out, number),
             "SYSTEM/app/A/A.apk": zipped({"classes.dex": b"dex", "META-INF/CERT.RSA": key}), "SYSTEM/app/B/B.apk": zipped({"classes.dex": o.get("dex", b"one"), "META-INF/CERT.RSA": key}),
             "SYSTEM/lib64/id.so": elf(text=b"code", build_id=number.encode()), "SYSTEM/lib64/code.so": elf(text=o.get("code", b"code"), build_id=number.encode()),
             "VENDOR_DLKM/lib/modules/m.ko": module(elf(text=b"mod"), key), "SYSTEM/etc/list": o.get("list", "a\nb\n"), "SYSTEM/etc/order": o.get("order", "a\nb\n"),
             "SYSTEM/etc/random": o.get("random", b"\xff\x01"), "IMAGES/system.img": number}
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
    execFileSync("python3", ["-I", at("step.py"), at("in.json"), at("result.json")], { timeout: 60_000 });
    return JSON.parse(readFileSync(at("result.json"), "utf8")) as Record<string, unknown>;
  };
  const r = run("r.json");
  assert.equal(r.ok, true, JSON.stringify(r));
  const record = JSON.parse(readFileSync(at("r.json"), "utf8")) as { equal: number; onlyInReference: string[]; onlyInCandidate: string[]; different: { path: string; kind: string; detail: string[]; third?: Record<string, string> }[] };
  assert.deepEqual([record.equal, record.onlyInReference, record.onlyInCandidate], [1, ["SYSTEM/only.txt"], ["SYSTEM/more.txt"]]);
  const kind = Object.fromEntries(record.different.map((f) => [f.path, f.kind]));
  assert.deepEqual(kind, {
    "SYSTEM/app/A/A.apk": "signature", "VENDOR_DLKM/lib/modules/m.ko": "signature", "SYSTEM/app/B/B.apk": "content", "SYSTEM/build.prop": "build-number", "SYSTEM/etc/a.xml": "build-number",
    "SYSTEM/lib64/id.so": "build-id", "SYSTEM/lib64/code.so": "code", "SYSTEM/etc/list": "content", "SYSTEM/etc/order": "layout", "SYSTEM/etc/random": "content", "IMAGES/system.img": "image",
  });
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
    execFileSync("python3", ["-I", at("step.py"), at("in.json"), at("result.json")], { timeout: 60_000 });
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
