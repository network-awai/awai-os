// Tests for sign-publish.mts (codex:osdk-sign-publish, item 1336). No key, no 1Password, no network, no gh/wrangler:
// those calls go to a fake port; the ledger and audit live in temp directories.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign as edSignSync } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  Audit, CUSTOMER, CUSTOMER_NEGATIVE_PROBES, DELEGATED_KEYS, PILOT, bootGateReasons, customerFeedReadback, fleetBootObservations, unshippableReasons, validateCustomerIndex, validateOtaPolicy, manifestVerify, WORKER_PROBES, workerProbe, isCustomerKey, isPilotKey, isRehearsalBuild, PATHS, REHEARSAL, REPO_ROOT, SPECS, SIGN_PUBLISH_ACTIONS, diffKeys, execute, ledgerStatus,
  parseFlags, parseVbmeta, pilotAssetUrl, readLedger, realSys, validate, wholeFileDigest, type Sys,
} from "./sign-publish.mts";
import { flagsFromHelp } from "./script-actions.mts";
import { pilot143 } from "../../../agent-home/design/session-versions.mts";
import { publishers } from "../../../agent-home/design/session-publishers.mts";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const tmp = () => mkdtempSync(join(tmpdir(), "sign-publish-"));

function ledgerLine(state: string, fields: Record<string, unknown>) {
  const path = join(state, "ledger.jsonl");
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
  const previous = lines.length ? sha(lines.at(-1)!) : "0".repeat(64);
  const entry = { n: lines.length + 1, previous, ...fields };
  appendFileSync(path, JSON.stringify(entry) + "\n");
  return entry;
}

/** A port: real git/node for the repository, fakes for python (signer), gh, wrangler and the Keychain. */
function fakeSys(opts: { now?: () => string; python?: (args: string[]) => { status: number; stdout: string; stderr: string }; keyPem?: string; keychain?: boolean } = {}): Sys & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    run(cmd, args, o) {
      calls.push([cmd, ...args]);
      if (cmd === "python3" || cmd.startsWith("python")) return opts.python ? opts.python(args) : { status: 1, stdout: "", stderr: "no python in tests" };
      if (cmd === "/usr/bin/security") return { status: opts.keychain === false ? 44 : 0, stdout: "", stderr: "" };
      if (cmd === "gh") return { status: 1, stdout: "", stderr: "release not found" };
      if (cmd === "git" || cmd === process.execPath) return realSys.run(cmd, args, o);
      return { status: 127, stdout: "", stderr: `unexpected ${cmd}` };
    },
    async fetch() { return { status: 200, headers: { "cache-control": "no-store" }, body: "[]" }; },
    now: opts.now ?? (() => new Date().toISOString()),
    readManifestKey: () => opts.keyPem ?? "",
  };
}

test("the delegated key table matches delegated-sign.py check", () => {
  const state = tmp();
  const r = realSys.run("python3", ["-I", join(REPO_ROOT, PATHS.delegatedSign), "check", "--state", state]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).delegatedKeys, DELEGATED_KEYS);
});

test("ledger reading follows delegated-sign.py: chain, 24 h window, newest build, STOP", () => {
  const state = tmp(), now = "2026-12-19T12:00:00.000Z";
  ledgerLine(state, { key: "ota-release", kind: "ota-payload", build: 10, issue: "AWAI-1", digest: "aa", time: "2026-12-18T00:00:00+00:00" });
  ledgerLine(state, { key: "avb-release", kind: "vbmeta", build: 11, issue: "AWAI-1", digest: "bb", time: "2026-12-19T11:00:00+00:00" });
  const s = ledgerStatus(state, now);
  assert.equal(s.chainOk, true);
  assert.equal(s.entries, 2);
  assert.equal(s.signedInLast24h, 1);
  assert.equal(s.newestBuild["ota-release"], 10);
  assert.equal(s.stopped, false);
  // python agrees on the same ledger
  const py = JSON.parse(realSys.run("python3", ["-I", join(REPO_ROOT, PATHS.delegatedSign), "check", "--state", state]).stdout);
  assert.equal(py.ledgerEntries, 2);
  // an edited line breaks the chain
  const path = join(state, "ledger.jsonl");
  writeFileSync(path, readFileSync(path, "utf8").replace('"bb"', '"bc"'));
  ledgerLine(state, { key: "ota-release", kind: "ota-payload", build: 12, issue: "AWAI-1", digest: "cc", time: "2026-12-19T11:30:00+00:00" });
  writeFileSync(path, readFileSync(path, "utf8").replace('"aa"', '"ab"'));
  assert.equal(readLedger(state).chainOk, false);
});

test("sign-build admits only a new build with room in the limit", async () => {
  const state = tmp(), audit = new Audit(tmp()), sys = fakeSys();
  ledgerLine(state, { key: "ota-release", kind: "ota-whole-file", build: 1796450141, issue: "AWAI-4296", digest: "dd", time: new Date().toISOString() });
  const ctx = { sys, audit, repo: REPO_ROOT };
  const old = await validate(ctx, "sign-build", { build: "1796450141", state }, { issueKey: "AWAI-4296" });
  assert.equal(old.decision, "fail-closed-block");
  assert.ok(old.reasons.some((r) => r.startsWith("build-not-new:ota-release")));
  const ok = await validate(ctx, "sign-build", { build: "1796450142", state }, { issueKey: "AWAI-4296" });
  assert.equal(ok.decision, "allow-validate-only", ok.reasons.join());
  writeFileSync(join(state, "STOP"), "");
  const stopped = await validate(ctx, "sign-build", { build: "1796450142", state }, { issueKey: "AWAI-4296" });
  assert.ok(stopped.reasons.includes("ledger-stopped"));
  // the first, unstopped receipt is now stale: the STOP file changed the bound facts
  await assert.rejects(execute(ctx, ok.runId, ok.receipt), /ledger-stopped|validate-receipt-missing-or-stale/);
});

test("delegated-sign: execute needs the validate receipt, runs the signer once and reads its ledger line back", async () => {
  const state = tmp(), work = tmp(), audit = new Audit(tmp());
  const digest = Buffer.alloc(32, 7), digestPath = join(work, "0.digest"), out = join(work, "0.sig");
  writeFileSync(digestPath, digest);
  const python = (args: string[]) => {
    // the stand-in signer appends the ledger line first, then the signature, as delegated-sign.py does
    const g = (k: string) => args[args.indexOf(k) + 1];
    ledgerLine(state, { key: g("--key"), kind: g("--kind"), build: Number(g("--build")), issue: g("--issue"), digest: readFileSync(g("--digest")).toString("hex"), time: new Date().toISOString(), signature_sha256: "ee".repeat(32) });
    writeFileSync(g("--out"), Buffer.alloc(512, 1));
    return { status: 0, stdout: "signed", stderr: "" };
  };
  const sys = fakeSys({ python });
  const ctx = { sys, audit, repo: REPO_ROOT };
  const params = { key: "ota-release", kind: "ota-payload", build: "1796450142", cert: join(REPO_ROOT, "android/release-signing/delegated/platform-apk.x509.pem"), digest: digestPath, out, state };
  const v = await validate(ctx, "delegated-sign", params, { issueKey: "AWAI-4296" });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  await assert.rejects(execute(ctx, v.runId, "0".repeat(64)), /validate-receipt-missing-or-stale/);
  const v2 = await validate(ctx, "delegated-sign", params, { issueKey: "AWAI-4296", runId: "delegated-sign.second" });
  const r = await execute(ctx, v2.runId, v2.receipt);
  assert.equal(r.state, "done", r.summary);
  assert.equal((r.result as { ledgerLine: number }).ledgerLine, 1);
  assert.ok(sys.calls.some((c) => c[0] === "python3" && c.includes("sign") && c.includes("--state")));
  // a second signature of the same digest is refused before the signer runs
  const again = await validate(ctx, "delegated-sign", { ...params, out: join(work, "1.sig") }, { issueKey: "AWAI-4296" });
  assert.ok(again.reasons.includes("digest-already-signed"));
  // the audit chain holds and records the artifact
  const lines = audit.lines();
  assert.ok(lines.some((l) => l.action === "record-signed-artifact" && l.object.kind === "payload-sig"));
  assert.equal(audit.run(v2.runId)?.state, "done");
});

test("a receipt older than 30 minutes is refused", async () => {
  let t = Date.parse("2026-12-19T00:00:00Z");
  const state = tmp(), audit = new Audit(tmp());
  const sys = fakeSys({ now: () => new Date(t).toISOString() });
  ledgerLine(state, { key: "ota-release", kind: "ota-payload", build: 1, issue: "AWAI-1", digest: "aa", time: new Date(t).toISOString() });
  const ctx = { sys, audit, repo: REPO_ROOT };
  const v = await validate(ctx, "sign-build", { build: "2", state }, { issueKey: "AWAI-1" });
  t += 31 * 60_000;
  await assert.rejects(execute(ctx, v.runId, v.receipt), /receipt-older-than-30-minutes/);
});

test("whole-file digest equals SHA-256 of the ZIP without its comment length", () => {
  const dir = tmp(), zip = join(dir, "a.zip");
  const body = Buffer.from("payload bytes");
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0);
  const all = Buffer.concat([body, eocd]);
  writeFileSync(zip, all);
  assert.equal(wholeFileDigest(zip), sha(all.subarray(0, all.length - 2)));
});

test("sign-ota-manifest refuses a Keychain key that is not release-2026-12 and writes no signature", async () => {
  const dir = tmp(), audit = new Audit(tmp());
  const name = "a".repeat(64) + ".zip";
  const manifest = join(dir, "ota-manifest.json");
  writeFileSync(manifest, JSON.stringify({ schema: "awai.os.release-manifest.v1", kind: "pc-ab-ota", keyId: "release-2026-12", files: { [name]: { bytes: 1, sha256: "a".repeat(64) } } }));
  const { privateKey } = generateKeyPairSync("ed25519");
  const sys = fakeSys({ keyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString() });
  const ctx = { sys, audit, repo: REPO_ROOT };
  const v = await validate(ctx, "sign-ota-manifest", { manifest, build: "1796450143" });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  const r = await execute(ctx, v.runId, v.receipt);
  assert.equal(r.state, "failed");
  assert.match(r.summary, /does not match release-2026-12/);
  assert.equal(existsSync(manifest + ".sig"), false);
  const missing = await validate({ ...ctx, sys: fakeSys({ keychain: false }) }, "sign-ota-manifest", { manifest, build: "1796450143" });
  assert.ok(missing.reasons.includes("manifest-key-not-in-keychain"));
});

test("sign-efi is owner-gated: execute without an approval reference is refused", async () => {
  const dir = tmp(), audit = new Audit(tmp());
  const efi = join(dir, "in.efi"); writeFileSync(efi, "efi");
  const signer = join(dir, "osslsigncode"); writeFileSync(signer, "");
  const ctx = { sys: fakeSys(), audit, repo: REPO_ROOT };
  const v = await validate(ctx, "sign-efi", { osslsigncode: signer, input: efi, inputSha256: sha("efi"), out: join(dir, "out.efi"), build: "1796450143" }, { issueKey: "AWAI-4316" });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  assert.equal(v.requiresOwner, true);
  assert.equal(v.humanSteps[0].completionSignal.kind, "file-appears");
  await assert.rejects(execute(ctx, v.runId, v.receipt), /owner-approval-ref-required/);
});

test("pilot only: devices, URLs, tags", async () => {
  assert.deepEqual(pilotAssetUrl(`https://github.com/network-awai/awai-os/releases/download/awai-meiji-7735hs-1796450140-os-ota/${"d".repeat(64)}.zip`), { tag: "awai-meiji-7735hs-1796450140-os-ota", name: `${"d".repeat(64)}.zip` });
  assert.equal(pilotAssetUrl(`https://github.com/other/awai-os/releases/download/awai-meiji-7735hs-1796450140-os-ota/${"d".repeat(64)}.zip`), undefined);
  assert.equal(pilotAssetUrl(`https://github.com/network-awai/awai-os/releases/download/v1.0/${"d".repeat(64)}.zip`), undefined);
  const ctx = { sys: fakeSys(), audit: new Audit(tmp()), repo: REPO_ROOT };
  const v = await validate(ctx, "publish-index", { device: "customer_x86_64", incr: "1796450140", build: "1796450142", withdraw: "true" });
  assert.ok(v.reasons.includes("device-not-pilot:customer_x86_64"));
  // The recipe pins the programs the run executes: publish-index.py and the updater-feed.py module it loads.
  const programs = v.facts.programs as Record<string, string>;
  for (const f of ["deploy/ota-feed/scripts/publish-index.py", "android/desktop/pc-ab-device/updater-feed.py", "android/release-signing/manifest.mts"]) {
    assert.equal(programs[f], createHash("sha256").update(readFileSync(join(REPO_ROOT, f))).digest("hex"), f);
  }
  // publish-index.py runs only inside this run: the receipt binds its path, SHA-256 and exact arguments.
  assert.deepEqual(v.facts.guard, { program: "deploy/ota-feed/scripts/publish-index.py", programSha256: programs["deploy/ota-feed/scripts/publish-index.py"], argv: ["--withdraw", "--device", "customer_x86_64", "--incr", "1796450140"] });
  const dir = tmp(); const asset = join(dir, "x.zip"); writeFileSync(asset, "x");
  const u = await validate(ctx, "upload-release-asset", { tag: "awai-stable-1796450142", asset, build: "1796450142" });
  assert.ok(u.reasons.includes("tag-not-pilot-os-ota"));
});

test("pilot index keys", () => {
  assert.equal(isPilotKey("Generic_x86_64/1796450141"), true);
  assert.equal(isPilotKey("iso:Generic_x86_64"), true);
  assert.equal(isPilotKey("virtio_x86_64/1"), false);
  assert.equal(isPilotKey("iso:other"), false);
});

test("diffKeys names the changed index keys", () => {
  assert.deepEqual(diffKeys({ a: [1], b: [2] }, { a: [1], b: [3], c: [] }), ["b", "c"]);
});

test("every action has a spec; flags parse to camelCase", () => {
  for (const a of SIGN_PUBLISH_ACTIONS) assert.ok(SPECS[a], a);
  assert.deepEqual(parseFlags(["--artifact-url", "u", "--withdraw", "--incr", "5"]), { artifactUrl: "u", withdraw: "true", incr: "5" });
});

test("script specs: declared flags only, pilot feed only, hashes, new outputs, no key material", async () => {
  const dir = tmp(), audit = new Audit(tmp()), sys = fakeSysWithPython();
  const ctx = { sys, audit, repo: REPO_ROOT };
  const tf = join(dir, "tf.zip"); writeFileSync(tf, "target-files");
  const v = (spec: string, args: string[], extra: Record<string, string> = {}) => validate(ctx, "script", { spec, build: "1796450142", args: JSON.stringify(args), ...extra });
  const customer = await v("updater-feed.configure-release", [dir, "https://ota.awai.network/v1/pc/customer/{device}/{incr}/builds.json"]);
  assert.ok(customer.reasons.includes("value-not-allowed:#1"), customer.reasons.join());
  const pilot = await v("updater-feed.configure-release", [dir, "https://ota.awai.network/v1/pc/pilot/{device}/{incr}/builds.json"]);
  assert.equal(pilot.decision, "allow-validate-only", pilot.reasons.join());
  const bad = await v("updater-feed.generate-ota", [tf, join(dir, "ota.zip"), "--key", "k", "--target-sha256", "0".repeat(64), "--bogus"]);
  assert.ok(bad.reasons.includes("flag-not-declared:--bogus"));
  assert.ok(bad.reasons.includes("sha256-mismatch:#0"));
  const exists = await v("updater-feed.generate-ota", [tf, tf, "--key", "k", "--target-sha256", sha("target-files")]);
  assert.ok(exists.reasons.includes("output-exists:#1"));
  const vault = await v("sign-request", ["PK", "op://Private/item", "0".repeat(64), join(dir, "o.p7")]);
  assert.ok(vault.reasons.includes("key-material-or-vault-reference-in-argument"));
  assert.equal(vault.requiresOwner, true);
  const fn = await v("manifest.verify", [dir]);
  assert.ok(fn.reasons.some((r) => r.startsWith("spec-is-a-function")));
  const unknown = await v("no-such-spec", []);
  assert.ok(unknown.reasons.includes("unknown-script-spec:no-such-spec"));
});

test("store.build: android/build.py runs only inside the run; the receipt pins the programs it starts", async () => {
  const ctx = { sys: fakeSysWithPython(), audit: new Audit(tmp()), repo: REPO_ROOT };
  const v = await validate(ctx, "script", { spec: "store.build", build: "1796450142", args: JSON.stringify([]) });
  const file = (f: string) => createHash("sha256").update(readFileSync(join(REPO_ROOT, f))).digest("hex");
  assert.deepEqual(v.facts.guard, { program: "android/build.py", programSha256: file("android/build.py"), argv: [] });
  assert.deepEqual(v.facts.runs, Object.fromEntries(["android/build-identity.mts", "android/agent-home/build.mts", "android/online-csp.mts"].map((f) => [f, file(f)])));
});

test("store.build checks the guarded pilot update without a help probe or a signing path", async () => {
  const sys = fakeSys(), dir = tmp(), ctx = { sys, audit: new Audit(tmp()), repo: REPO_ROOT };
  const file = join(dir, "Store.apk"), out = join(dir, "update");
  writeFileSync(file, "substitute");
  const check = (args: string[]) => validate(ctx, "script", {
    spec: "store.build", build: "1796450143", args: JSON.stringify(args),
  });
  const args = ["--version", "19", "--out", out, "--unsigned-store-update", file,
    "--store-base-sha256", pilot143.packages.store.sha256, "--store-base-signer-sha256", publishers.store[2]];
  // This fixture is deliberately not the signed APK. Its hash must be the
  // only failure, including when the base pin uses the inline flag form.
  for (const flags of [args, [...args.slice(0, 6), args[6]+"="+args[7], ...args.slice(8), "--skip-cljs", "--refresh-catalog-keychain"]]) {
    const result = await check(flags);
    assert.equal(result.decision, "fail-closed-block");
    assert.deepEqual(result.reasons, ["sha256-mismatch:--unsigned-store-update"]);
    assert.deepEqual((result.facts.guard as {argv:string[]}).argv, flags);
  }
  for (const [flags, reason] of [
    [args.slice(0, -2), "flag-required:--store-base-signer-sha256"],
    [[...args.slice(0,-1), publishers.home[2]], "value-not-allowed:--store-base-signer-sha256"],
    [[...args, "--unsigned-store-update", file], "duplicate-flag:--unsigned-store-update"],
    [[...args, "--out", join(dir,"other")], "duplicate-flag:--out"],
    [[...args, "--refresh-catalog-keychain=yes"], "unexpected-value:--refresh-catalog-keychain"],
    [[...args, "--release"], "flag-not-declared:--release"],
    [[...args, "--java", dir], "flag-not-declared:--java"],
    [args.map(a => a === "19" ? "18" : a), "store-version-not-newer"],
    [args.map(a => a === out ? dir : a), "output-exists:--out"],
  ] as [string[],string][]) {
    const result = await check(flags);
    assert.ok(result.reasons.includes(reason), result.reasons.join(","));
  }
  assert.equal(sys.calls.some(call => call.includes("--help")), false);
  assert.equal(existsSync(out), false);
});

test("store.build updates the Store that a product image ships, with a higher version", async () => {
  const dir = tmp(), ctx = { sys: fakeSys(), audit: new Audit(tmp()), repo: REPO_ROOT }, file = join(dir, "Store.apk");
  writeFileSync(file, "substitute");
  for (const name of ["7735hs", "vm-arm64"]) {
    const lock = JSON.parse(readFileSync(join(REPO_ROOT, `android/desktop/mainline-standard-apps/lock-${name}.json`), "utf8"));
    const base = lock.apps.find((a: { package: string }) => a.package === "network.awai.store");
    const check = async (version: number, sha: string) => (await validate(ctx, "script", { spec: "store.build", build: "1796450143", args: JSON.stringify(["--version", String(version),
      "--out", join(dir, "update"), "--unsigned-store-update", file, "--store-base-sha256", sha, "--store-base-signer-sha256", base.signerSha256]) })).reasons;
    assert.deepEqual(await check(base.versionCode + 1, base.sha256), ["sha256-mismatch:--unsigned-store-update"]);
    assert.ok((await check(base.versionCode, base.sha256)).includes("store-version-not-newer"));
    assert.ok((await check(base.versionCode + 1, "0".repeat(64))).includes("script-help-unreadable"));
  }
});

test("script Action: execute runs the fixed program with the validated arguments once", async () => {
  const dir = tmp(), audit = new Audit(tmp()), sys = fakeSysWithPython();
  const ctx = { sys, audit, repo: REPO_ROOT };
  const v = await validate(ctx, "script", { spec: "updater-feed.configure-release", build: "1796450142", args: JSON.stringify([dir, "https://ota.awai.network/v1/pc/pilot/{device}/{incr}/builds.json"]) });
  const r = await execute(ctx, v.runId, v.receipt);
  assert.equal(r.state, "done", r.summary);
  const call = sys.calls.find((c) => c[0] === "python3" && c.includes("configure-release") && !c.includes("--help"))!;
  assert.deepEqual(call.slice(-2), [dir, "https://ota.awai.network/v1/pc/pilot/{device}/{incr}/builds.json"]);
});

test("flagsFromHelp reads argparse arity", () => {
  const help = "usage: x [-h] --sha256 SHA256 [--expect-apk ZIP_ENTRY SHA256] [--json]\n\noptions:\n  -h, --help            show\n  --sha256 SHA256       SHA-256 from the record\n  --expect-apk ZIP_ENTRY SHA256\n  --json                Print JSON\n";
  assert.deepEqual([...flagsFromHelp(help)].filter(([k]) => k !== "--help"), [["--sha256", 1], ["--expect-apk", 2], ["--json", 0]]);
});

/** python3 runs for real only for `--help`; any other python call succeeds without running. */
function fakeSysWithPython() {
  return fakeSys({ python: (args) => (args.includes("--help") ? realSys.run("python3", args) : { status: 0, stdout: "", stderr: "" }) });
}

// ------------------------------------------------------------------ codex:rehearsal-signing (item 1341)

/** A SHA256_RSA4096 vbmeta image as avbtool lays it out (header, 576-byte authentication block, auxiliary block). */
function vbmeta(rollbackIndex: number, opts: { key?: Buffer; desc?: string; location?: number } = {}): Buffer {
  const key = opts.key ?? Buffer.alloc(1032, 0x4b), desc = Buffer.from(opts.desc ?? "D".repeat(64));
  let aux = Buffer.concat([key, desc]);
  aux = Buffer.concat([aux, Buffer.alloc((64 - (aux.length % 64)) % 64)]);
  const h = Buffer.alloc(256);
  h.write("AVB0", 0, "latin1");
  h.writeBigUInt64BE(576n, 12); h.writeBigUInt64BE(BigInt(aux.length), 20); h.writeUInt32BE(2, 28);
  [0, 32, 32, 512, 0, key.length].forEach((v, i) => h.writeBigUInt64BE(BigInt(v), 32 + 8 * i));
  h.writeBigUInt64BE(BigInt(rollbackIndex), 112); h.writeUInt32BE(opts.location ?? 0, 124);
  return Buffer.concat([h, Buffer.alloc(576), aux]);
}
const avbDigest = (img: Buffer) => sha(Buffer.concat([img.subarray(0, 256), img.subarray(256 + 576)]));

function rehearsalFixture() {
  const state = tmp(), work = tmp(), audit = new Audit(tmp());
  const reference = join(work, "production-vbmeta.img"), image = join(work, "rehearsal-vbmeta.img");
  writeFileSync(reference, vbmeta(5, { desc: "P".repeat(64) }));
  writeFileSync(image, vbmeta(5, { desc: "R".repeat(64) }));
  // the production stream: RC 1796450141's vbmeta (the reference) and its OTA
  ledgerLine(state, { key: "avb-release", kind: "vbmeta", build: 1796450141, issue: "AWAI-4296", digest: avbDigest(readFileSync(reference)), time: "2026-12-18T00:00:00+00:00" });
  ledgerLine(state, { key: "ota-release", kind: "ota-payload", build: 1796450141, issue: "AWAI-4296", digest: "ab".repeat(32), time: "2026-12-18T00:00:00+00:00" });
  const cert = join(REPO_ROOT, "android/release-signing/delegated/platform-apk.x509.pem");
  const params = { key: "avb-release", kind: "vbmeta-image", stream: "rehearsal", build: "1796450901", artifact: image, reference, cert, out: join(work, "signed.img"), state };
  return { state, work, audit, reference, image, params };
}

test("rehearsal: the reserved range is the signer's (python check agrees)", () => {
  const r = realSys.run("python3", ["-I", join(REPO_ROOT, PATHS.delegatedSign), "check", "--state", tmp()]);
  const py = JSON.parse(r.stdout).rehearsal;
  assert.deepEqual(py.builds, [...REHEARSAL.builds]);
  assert.deepEqual(py.uses, REHEARSAL.uses);
  assert.equal(isRehearsalBuild("1796450901"), true);
  assert.equal(isRehearsalBuild("1796450142"), false);
  assert.equal(isRehearsalBuild("1796451000"), false);
});

test("rehearsal: parseVbmeta reads the rollback index and the signed digest", () => {
  const img = vbmeta(7);
  const v = parseVbmeta(img);
  assert.ok(!("error" in v));
  if (!("error" in v)) { assert.equal(v.rollbackIndex, 7); assert.equal(v.digest, avbDigest(img)); }
  assert.deepEqual(parseVbmeta(Buffer.alloc(300)), { error: "not-a-vbmeta-image" });
});

test("rehearsal: a vbmeta-image in range, at the production rollback index, validates; the production stream refuses the range", async () => {
  const f = rehearsalFixture();
  const ctx = { sys: fakeSys(), audit: f.audit, repo: REPO_ROOT };
  const v = await validate(ctx, "delegated-sign", f.params, { issueKey: "AWAI-1336" });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  assert.equal(v.facts.rollbackIndex, 5);
  assert.equal(v.facts.referenceBuild, 1796450141);
  // out of range, or the production stream asked to sign the range
  const out = await validate(ctx, "delegated-sign", { ...f.params, build: "1796450142" }, { issueKey: "AWAI-1336" });
  assert.ok(out.reasons.some((r) => r.startsWith("rehearsal-build-out-of-range")));
  const prod = await validate(ctx, "delegated-sign", { key: "avb-release", kind: "vbmeta", build: "1796450901", digest: f.image, cert: f.params.cert, out: join(f.work, "p.sig"), state: f.state }, { issueKey: "AWAI-1336" });
  assert.ok(prod.reasons.includes("production-build-in-rehearsal-range"));
  const sb = await validate(ctx, "sign-build", { build: "1796450901", state: f.state }, { issueKey: "AWAI-1336" });
  assert.ok(sb.reasons.includes("production-build-in-rehearsal-range"));
  const rsb = await validate(ctx, "sign-build", { build: "1796450901", state: f.state, stream: "rehearsal" }, { issueKey: "AWAI-1336" });
  assert.equal(rsb.decision, "allow-validate-only", rsb.reasons.join());
  const rsbOta = await validate(ctx, "sign-build", { build: "1796450901", state: f.state, stream: "rehearsal", keys: "avb-release,ota-release" }, { issueKey: "AWAI-1336" });
  assert.ok(rsbOta.reasons.includes("not-delegated:ota-release:rehearsal"));
});

test("rehearsal: the rollback index never rises above the production value, and the reference must be a production signature", async () => {
  const f = rehearsalFixture();
  const ctx = { sys: fakeSys(), audit: f.audit, repo: REPO_ROOT };
  writeFileSync(f.image, vbmeta(6, { desc: "R".repeat(64) }));
  const high = await validate(ctx, "delegated-sign", f.params, { issueKey: "AWAI-1336" });
  assert.ok(high.reasons.includes("rollback-index-above-production:6>5"));
  writeFileSync(f.image, vbmeta(5, { desc: "R".repeat(64), key: Buffer.alloc(1032, 0x4c) }));
  const otherKey = await validate(ctx, "delegated-sign", f.params, { issueKey: "AWAI-1336" });
  assert.ok(otherKey.reasons.includes("public-key-differs-from-reference"));
  writeFileSync(f.image, vbmeta(5, { desc: "R".repeat(64) }));
  writeFileSync(f.reference, vbmeta(5, { desc: "Q".repeat(64) }));
  const unknownRef = await validate(ctx, "delegated-sign", f.params, { issueKey: "AWAI-1336" });
  assert.ok(unknownRef.reasons.includes("reference-not-signed-by-production-stream"));
  const ota = await validate(ctx, "delegated-sign", { ...f.params, key: "ota-release", kind: "ota-payload" }, { issueKey: "AWAI-1336" });
  assert.ok(ota.reasons.includes("not-a-rehearsal-use:ota-release/ota-payload"));
});

test("rehearsal: STOP and the shared 24 h limit still refuse", async () => {
  const f = rehearsalFixture();
  const ctx = { sys: fakeSys(), audit: f.audit, repo: REPO_ROOT };
  writeFileSync(join(f.state, "STOP"), "");
  const stopped = await validate(ctx, "delegated-sign", f.params, { issueKey: "AWAI-1336" });
  assert.ok(stopped.reasons.includes("ledger-stopped"));
  const g = rehearsalFixture();
  for (let i = 0; i < 100; i++) ledgerLine(g.state, { key: "ota-release", kind: "ota-payload", build: 1796450141, issue: "AWAI-1", digest: i.toString(16).padStart(64, "0"), time: new Date().toISOString() });
  const full = await validate({ ...ctx, audit: g.audit }, "delegated-sign", g.params, { issueKey: "AWAI-1336" });
  assert.ok(full.reasons.some((r) => r.startsWith("limit:")));
});

test("rehearsal: execute signs in its own stream; the production counter does not move and real RCs stay newer", async () => {
  const f = rehearsalFixture();
  const python = (args: string[]) => {
    const g = (k: string) => args[args.indexOf(k) + 1];
    assert.equal(g("--stream"), "rehearsal");
    assert.equal(g("--reference"), f.reference);
    ledgerLine(f.state, { key: "avb-release", kind: "vbmeta-image", build: Number(g("--build")), issue: g("--issue"), digest: avbDigest(readFileSync(g("--artifact"))), stream: "rehearsal", rollback_index: 5, time: new Date().toISOString(), signature_sha256: "ee".repeat(32) });
    writeFileSync(g("--out"), readFileSync(g("--artifact")));
    return { status: 0, stdout: "signed", stderr: "" };
  };
  const sys = fakeSys({ python });
  const ctx = { sys, audit: f.audit, repo: REPO_ROOT };
  const v = await validate(ctx, "delegated-sign", f.params, { issueKey: "AWAI-1336" });
  const r = await execute(ctx, v.runId, v.receipt);
  assert.equal(r.state, "done", r.summary);
  const s = ledgerStatus(f.state, new Date().toISOString());
  assert.equal(s.newestBuild["avb-release"], 1796450141);
  assert.equal(s.newestRehearsalBuild["avb-release"], 1796450901);
  // a real RC after the rehearsal is admitted in the production stream
  const next = await validate(ctx, "sign-build", { build: "1796450142", state: f.state }, { issueKey: "AWAI-4296" });
  assert.equal(next.decision, "allow-validate-only", next.reasons.join());
  // the artifact is recorded as a rehearsal artifact, and nothing may publish its bytes
  const art = f.audit.lines().find((l) => l.action === "record-signed-artifact");
  assert.equal(art?.object.rehearsal, true);
  assert.equal(art?.object.kind, "vbmeta-image");
});

test("rehearsal: publish Actions refuse rehearsal builds, marked manifests and rehearsal bytes", async () => {
  const f = rehearsalFixture(), audit = f.audit;
  const ctx = { sys: fakeSys(), audit, repo: REPO_ROOT };
  const dir = tmp();
  const zipBytes = Buffer.from("rehearsal ota"), zipSha = sha(zipBytes), asset = join(dir, `${zipSha}.zip`);
  writeFileSync(asset, zipBytes);
  audit.append("record-signed-artifact", { sha256: zipSha, name: `${zipSha}.zip`, size: zipBytes.length, kind: "ota-zip", build: "1796450901", producedByRunId: "x", pilotOnly: true, at: "t", rehearsal: true });
  const up = await validate(ctx, "upload-release-asset", { tag: "awai-meiji-7735hs-1796450901-os-ota", asset, build: "1796450901" });
  assert.ok(up.reasons.includes("rehearsal-build-never-published:1796450901"));
  assert.ok(up.reasons.some((r) => r.startsWith("rehearsal-artifact-never-published:")));
  const manifest = join(dir, "ota-manifest.json");
  writeFileSync(manifest, JSON.stringify({ kind: "pc-ab-ota", keyId: "release-2026-12", rehearsal: true, files: {} }));
  const upM = await validate(ctx, "upload-release-asset", { tag: "awai-meiji-7735hs-1796450142-os-ota", asset: manifest, build: "1796450142" });
  assert.ok(upM.reasons.includes("manifest-marked-rehearsal"));
  const pub = await validate(ctx, "publish-index", {
    device: "Generic_x86_64", incr: "1796450901", build: "1796450901", asset, sha256: zipSha, manifest, manifestSignature: manifest,
    artifactUrl: `https://github.com/network-awai/awai-os/releases/download/awai-meiji-7735hs-1796450901-os-ota/${zipSha}.zip`,
  });
  for (const r of ["rehearsal-build-never-published:1796450901", "manifest-marked-rehearsal"]) assert.ok(pub.reasons.includes(r), r);
  assert.ok(pub.reasons.some((r) => r.startsWith("rehearsal-artifact-never-published:")));
  const pr = await validate(ctx, "feed-pr", { build: "1796450901", incr: "1796450901", branch: "x/rehearsal", title: "t", issue: "AWAI-1336" });
  assert.ok(pr.reasons.includes("rehearsal-build-never-published:1796450901"));
  const dep = await validate(ctx, "deploy-feed-worker", { build: "1796450901", since: "0".repeat(40) });
  assert.ok(dep.reasons.includes("rehearsal-build-never-published:1796450901"));
});

test("rehearsal: make-ota-manifest marks a rehearsal build's manifest and verify-ota reports it", async () => {
  const dir = tmp(), audit = new Audit(tmp());
  const bytes = Buffer.from("ota"), name = `${sha(bytes)}.zip`, asset = join(dir, name);
  writeFileSync(asset, bytes);
  const rev = realSys.run("git", ["rev-parse", "origin/main"], { cwd: REPO_ROOT }).stdout.trim();
  const ctx = { sys: fakeSys(), audit, repo: REPO_ROOT };
  const out = join(dir, "ota-manifest.json");
  const v = await validate(ctx, "make-ota-manifest", { asset, revision: rev, out, build: "1796450901" });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  assert.equal(v.facts.rehearsal, true);
  const r = await execute(ctx, v.runId, v.receipt);
  assert.equal(r.state, "done", r.summary);
  assert.equal(JSON.parse(readFileSync(out, "utf8")).rehearsal, true);
  const wrong = await validate(ctx, "make-ota-manifest", { asset, revision: rev, out: join(dir, "b.json"), build: "1796450142", rehearsal: "true" });
  assert.ok(wrong.reasons.includes("rehearsal-build-out-of-range"));
  // a signed rehearsal manifest verifies, and says it is one
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const { sign } = await import("node:crypto");
  writeFileSync(join(dir, "m.sig"), sign(null, readFileSync(out), privateKey).toString("base64"));
  writeFileSync(join(dir, "k.pub"), publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"));
  const ver = realSys.run(process.execPath, [join(REPO_ROOT, PATHS.manifest), "verify-ota", out, join(dir, "m.sig"), join(dir, "k.pub")]);
  assert.equal(ver.status, 0, ver.stderr);
  assert.equal(JSON.parse(ver.stdout).rehearsal, true);
});

test("dirtyPaths keeps the first path whole when its status starts with a space", async () => {
  const { dirtyPaths } = await import("./sign-publish.mts");
  const sys = { run: () => ({ status: 0, stdout: " M deploy/ota-feed/indexes/indexes.json\n M deploy/ota-feed/src/indexes.js\nR  a -> b\n?? new.txt\n", stderr: "" }) } as never;
  assert.deepEqual(dirtyPaths(sys, "."), ["deploy/ota-feed/indexes/indexes.json", "deploy/ota-feed/src/indexes.js", "b", "new.txt"]);
});

test("deploy gate counts only Worker bundle files outside the pilot index", async () => {
  const { bundleChangesOutsidePilotIndex } = await import("./sign-publish.mts");
  // 2026-12-19: docs, a script and a test changed since the last deploy; none of them is deployed
  assert.deepEqual(bundleChangesOutsidePilotIndex([
    "deploy/ota-feed/README.md", "deploy/ota-feed/scripts/publish-index.py", "deploy/ota-feed/test/test_publish_index.py",
    "deploy/ota-feed/indexes/indexes.json", "deploy/ota-feed/src/indexes.js",
  ]), []);
  assert.deepEqual(bundleChangesOutsidePilotIndex([
    "deploy/ota-feed/src/worker.js", "deploy/ota-feed/src/report.js", "deploy/ota-feed/wrangler.jsonc", "deploy/ota-feed/src/indexes.js",
  ]), ["deploy/ota-feed/src/worker.js", "deploy/ota-feed/src/report.js", "deploy/ota-feed/wrangler.jsonc"]);
});

test("boot gate: an OTA offer needs a VM boot of its target-files that reached boot_completed (AWAI-4332)", async () => {
  const target = "a".repeat(64), other = "b".repeat(64);
  const base = { sys: fakeSys(), audit: new Audit(tmp()), repo: REPO_ROOT };
  assert.deepEqual(bootGateReasons(base, target).reasons, ["boot-test-history-unavailable"]);
  const looped = { observationId: "op1.boot1", subject: "vm", targetFilesSha256: target, bootCompleted: false, bootFailure: "SCHEDULE_EXACT_ALARM" };
  const otherBuild = { observationId: "op2.boot1", subject: "vm", targetFilesSha256: other, bootCompleted: true };
  assert.deepEqual(bootGateReasons({ ...base, bootObservations: [looped, otherBuild] }, target).reasons, ["no-vm-boot-completed-for-target-files"]);
  const booted = { observationId: "op3.boot1", subject: "vm", targetFilesSha256: target, bootCompleted: true };
  assert.deepEqual(bootGateReasons({ ...base, bootObservations: [looped, booted] }, target), { reasons: [], observationId: "op3.boot1" });
  // A unit observation does not count: the gate is the VM boot of exactly these target-files.
  assert.deepEqual(bootGateReasons({ ...base, bootObservations: [{ ...booted, subject: "unit" }] }, target).reasons, ["no-vm-boot-completed-for-target-files"]);
  // The rows come from the fleet journal; a later row of the same observation wins.
  const dir = tmp();
  writeFileSync(join(dir, "actions.jsonl"), [
    { seq: 1, action: "record-boot-observation", params: looped },
    { seq: 2, action: "record-fleet-operation", params: { operationId: "x" } },
    { seq: 3, action: "record-boot-observation", params: { observationId: "op1.boot1", bootCompleted: true } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  assert.deepEqual(fleetBootObservations(dir), [{ ...looped, bootCompleted: true }]);
  // publish-index refuses the offer; a withdrawal needs no boot.
  const ctx = { ...base, bootObservations: [looped] };
  const offer = await validate(ctx, "publish-index", { device: "Generic_x86_64", incr: "1796450143", build: "1796450143", targetSha256: target });
  assert.ok(offer.reasons.includes("no-vm-boot-completed-for-target-files"), offer.reasons.join());
  const withdraw = await validate(ctx, "publish-index", { device: "Generic_x86_64", incr: "1796450143", build: "1796450143", withdraw: "true" });
  assert.ok(!withdraw.reasons.some((r) => r.includes("boot")), withdraw.reasons.join());
});

test("unshippable builds: 1796450140-1796450142 and 1796450144 get no manifest, asset or offer (AWAI-4332)", () => {
  for (const b of ["1796450140", "1796450141", "1796450142", "1796450144"]) assert.deepEqual(unshippableReasons(b), [`build-unshippable:${b}`]);
  assert.deepEqual(unshippableReasons("1796450138"), []);
  assert.deepEqual(unshippableReasons("1796450143"), []);
  assert.deepEqual(unshippableReasons("1796450145"), []);
  assert.deepEqual(unshippableReasons(undefined), []);
});

test("deploy-feed-worker: a Worker code change ships only with workerChange=true, the full suite and route probes (AWAI-4332)", async () => {
  const ctx = { sys: fakeSys(), audit: new Audit(tmp()), repo: REPO_ROOT };
  // bf548549 is the last deploy before the boot report Worker code (src/report.js, worker.js, wrangler.jsonc).
  const since = "bf548549e53023d120c6bcd53ec22cb24b2d790b";
  const plain = await validate(ctx, "deploy-feed-worker", { build: "1796450143", since });
  assert.ok(plain.reasons.some((r) => r.startsWith("deploy-changes-outside-pilot-index:")), plain.reasons.join());
  const code = await validate(ctx, "deploy-feed-worker", { build: "1796450143", since, workerChange: "true" });
  assert.ok(!code.reasons.some((r) => r.startsWith("deploy-changes-outside-pilot-index:")), code.reasons.join());
  assert.ok(!code.reasons.includes("deploy-gate:worker-tests"), code.reasons.join());
  assert.ok((code.facts.suite as string[]).includes("deploy/ota-feed/test/report.test.js"));
  const bad = await validate(ctx, "deploy-feed-worker", { build: "1796450143", since, workerChange: "yes" });
  assert.ok(bad.reasons.includes("worker-change-takes-true"));
});

test("workerProbe: the boot report route must answer a GET with 405 and allow: POST", async () => {
  const probe = WORKER_PROBES[0];
  assert.equal(probe.path, "/v1/report");
  const live = { sys: { ...fakeSys(), async fetch() { return { status: 405, headers: { allow: "POST", "cache-control": "no-store" }, body: "{}" }; } } } as never;
  assert.equal((await workerProbe(live, probe)).matches, true);
  const old = { sys: { ...fakeSys(), async fetch() { return { status: 404, headers: { "cache-control": "no-store" }, body: "" }; } } } as never;
  assert.equal((await workerProbe(old, probe)).matches, false);
  assert.equal((await workerProbe(live, probe)).url, "https://ota.awai.network/v1/report");
});

test("home.build-unsigned fixes the guarded Home arguments without invoking help outside the action", async () => {
  const sys = fakeSys();
  const ctx = {sys, audit:new Audit(tmp()), repo:REPO_ROOT};
  const check = (args:string[])=>validate(ctx,"script",{spec:"home.build-unsigned",build:"1796450143",args:JSON.stringify(args)});
  const args=["--unsigned-home","--skip-cljs","--version","26"];
  const valid=await check(args);
  assert.equal(valid.decision,"allow-validate-only",valid.reasons.join(","));
  assert.deepEqual((valid.facts.guard as {argv:string[]}).argv,args);
  const pinnedArgs=[...args,"--burauza-signer-sha256","a".repeat(64)];
  const pinned=await check(pinnedArgs);
  assert.equal(pinned.decision,"allow-validate-only",pinned.reasons.join(","));
  assert.deepEqual((pinned.facts.guard as {argv:string[]}).argv,pinnedArgs);
  for(const bad of [args.slice(1),[...args,"--release"],[...args,"--java","/tmp"],[...args,"--out","/tmp"],[...args,"extra"],[...args.slice(0,-1),"-1"],[...args,"--burauza-signer-sha256","nothex"]]){
    assert.equal((await check(bad)).decision,"fail-closed-block");
  }
  assert.equal(sys.calls.some(c=>c.includes("--help")),false);
});

test("store.build-vm-trust takes only the throwaway trust of the VM check (AWAI-4261)", async () => {
  const sys = fakeSys(), dir = tmp(), ctx = { sys, audit: new Audit(tmp()), repo: REPO_ROOT };
  const file = (name: string) => { const f = join(dir, name); writeFileSync(f, name); return f; };
  const args = ["--store-only", "--skip-cljs", "--in-repo-yotei", "--version", "1000", "--sdk", dir, "--java", "/usr/lib/jvm/java-21/bin", "--out", join(dir, "store"),
    "--fdroid-update-config", file("fdroid-update.json"), "--vm-tls-ca", file("ca.pem"), "--key-list", dir, "--catalog-keystore", file("catalog.p12"), "--catalog-key-alias", "test", "--catalog-pass-env", "AWAI_TEST_PASS",
    "--keystore", file("apk.p12"), "--key-alias", "test", "--keystore-pass-env", "AWAI_TEST_PASS"];
  const check = (a: string[]) => validate(ctx, "script", { spec: "store.build-vm-trust", build: "1796450148", args: JSON.stringify(a) });
  const good = await check(args);
  assert.equal(good.decision, "allow-validate-only", good.reasons.join(","));
  const without = (flag: string) => args.filter((_, i) => args[i] !== flag && args[i - 1] !== flag);
  for (const bad of [[...args, "--release"], [...args, "--catalog-keychain", "x"], [...args, "--online-pins", "x"], without("--key-list"), without("--vm-tls-ca"), without("--catalog-keystore"), without("--keystore"),
    args.map((a) => a === "AWAI_TEST_PASS" ? "STORE_PASS" : a), args.map((a) => a === "test" ? "release" : a), args.map((a) => a === "/usr/lib/jvm/java-21/bin" ? "/tmp" : a)])
    assert.equal((await check(bad)).decision, "fail-closed-block");
  assert.equal(sys.calls.some((c) => c.includes("--help")), false);
});

test("home.build-vm-trust builds only a Home with throwaway trust and its own table of age classes (AWAI-4261)", async () => {
  const sys = fakeSys(), dir = tmp(), ctx = { sys, audit: new Audit(tmp()), repo: REPO_ROOT };
  const file = (name: string) => { const f = join(dir, name); writeFileSync(f, name); return f; };
  const args = ["--home-only", "--skip-cljs", "--version", "1000", "--sdk", dir, "--java", "/usr/lib/jvm/java-21/bin", "--out", join(dir, "home"), "--age-classes", file("age-classes.json"),
    "--key-list", dir, "--catalog-keystore", file("catalog.p12"), "--catalog-key-alias", "test", "--catalog-pass-env", "AWAI_TEST_PASS", "--keystore", file("apk.p12"), "--key-alias", "test", "--keystore-pass-env", "AWAI_TEST_PASS"];
  const check = (a: string[]) => validate(ctx, "script", { spec: "home.build-vm-trust", build: "1796450148", args: JSON.stringify(a) });
  const good = await check(args);
  assert.equal(good.decision, "allow-validate-only", good.reasons.join(","));
  const without = (flag: string) => args.filter((_, i) => args[i] !== flag && args[i - 1] !== flag);
  for (const bad of [[...args, "--release"], [...args, "--catalog-keychain", "x"], without("--age-classes"), without("--key-list"), without("--keystore"), args.filter((a) => a !== "--home-only"),
    args.map((a) => a === "AWAI_TEST_PASS" ? "HOME_PASS" : a), args.map((a) => a === "test" ? "release" : a)])
    assert.equal((await check(bad)).decision, "fail-closed-block");
});

test("validateOtaPolicy and make-ota-manifest enforce policy schema and minimumBuild <= build (AWAI-4294)", async () => {
  const dir = tmp(), audit = new Audit(tmp());
  const bytes = Buffer.from("ota-policy-test"), name = `${sha(bytes)}.zip`, asset = join(dir, name);
  writeFileSync(asset, bytes);
  const rev = realSys.run("git", ["rev-parse", "origin/main"], { cwd: REPO_ROOT }).stdout.trim();
  const ctx = { sys: fakeSys(), audit, repo: REPO_ROOT };

  const okPolicy = join(dir, "ok.json");
  writeFileSync(okPolicy, JSON.stringify({ minimumBuild: "1796450140", deadline: "2027-01-31T00:00:00Z", mandatory: true, deferHours: 48 }));
  assert.deepEqual(validateOtaPolicy(okPolicy, "1796450145"), {
    reasons: [],
    policy: { minimumBuild: "1796450140", deadline: "2027-01-31T00:00:00Z", mandatory: true, deferHours: 48 },
  });

  const out = join(dir, "ota-manifest.json");
  const v = await validate(ctx, "make-ota-manifest", { asset, revision: rev, out, build: "1796450145", policy: okPolicy });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  const r = await execute(ctx, v.runId, v.receipt);
  assert.equal(r.state, "done", r.summary);
  assert.deepEqual((r.result as { policy: unknown }).policy, {
    minimumBuild: "1796450140", deadline: "2027-01-31T00:00:00Z", mandatory: true, deferHours: 48,
  });

  const badCases: Array<[string, string, RegExp]> = [
    ["{not json", "1796450145", /policy-not-json/],
    [JSON.stringify([]), "1796450145", /policy-not-object/],
    [JSON.stringify({}), "1796450145", /policy-empty/],
    [JSON.stringify({ forceReboot: true }), "1796450145", /policy-unknown-field:forceReboot/],
    [JSON.stringify({ minimumBuild: 123 }), "1796450145", /policy-minimum-build-invalid/],
    [JSON.stringify({ minimumBuild: "1796450146" }), "1796450145", /policy-minimum-build-above-target:1796450146>1796450145/],
    [JSON.stringify({ deadline: "2027-02-30T00:00:00Z" }), "1796450145", /policy-deadline-invalid/],
    [JSON.stringify({ mandatory: "yes" }), "1796450145", /policy-mandatory-invalid/],
    [JSON.stringify({ deferHours: 0 }), "1796450145", /policy-defer-hours-invalid/],
    [JSON.stringify({ deferHours: 721 }), "1796450145", /policy-defer-hours-invalid/],
  ];
  for (const [i, [raw, build, pattern]] of badCases.entries()) {
    const f = join(dir, `bad-${i}.json`);
    writeFileSync(f, raw);
    const bad = await validate(ctx, "make-ota-manifest", { asset, revision: rev, out: join(dir, `out-${i}.json`), build, policy: f });
    assert.equal(bad.decision, "fail-closed-block", raw);
    assert.ok(bad.reasons.some((reason) => pattern.test(reason)), `${raw}: ${bad.reasons.join()}`);
  }
});

test("manifestVerify and publish-index bind policy and reject minimumBuild > build (AWAI-4294)", async () => {
  const dir = tmp();
  const zipSha = "a".repeat(64);
  const asset = join(dir, `${zipSha}.zip`);
  const manifest = join(dir, "ota-manifest.json");
  const sig = join(dir, "ota-manifest.json.sig");
  const stub = join(dir, "stub.bin");
  for (const f of [asset, manifest, sig, stub]) writeFileSync(f, "x");
  const policy = { minimumBuild: "1796450145", mandatory: true, deferHours: 72 };
  const sysWithPolicy = (p: Record<string, unknown> | null): Sys => ({
    run(cmd, args, o) {
      if (cmd === process.execPath && args.includes("verify-ota")) {
        return { status: 0, stdout: JSON.stringify({ files: { [`${zipSha}.zip`]: { bytes: 1, sha256: zipSha } }, policy: p, rehearsal: false, manifest: "bQ==", signature: "cw==" }), stderr: "" };
      }
      if (cmd === "git" || cmd === process.execPath) return realSys.run(cmd, args, o);
      return { status: 1, stdout: "", stderr: "" };
    },
    async fetch() { return { status: 200, headers: { "cache-control": "no-store" }, body: "[]" }; },
    now: () => new Date().toISOString(),
    readManifestKey: () => "",
  });

  const mv = manifestVerify(sysWithPolicy(policy), manifest, sig);
  assert.equal(mv.ok, true);
  assert.deepEqual(mv.policy, policy);
  assert.equal(mv.rehearsal, false);

  const baseParams = {
    device: "Generic_x86_64", asset, sha256: zipSha, manifest, manifestSignature: sig,
    otaCertificate: stub, otaCertificateSha256: "b".repeat(64),
    targetFiles: stub, targetSha256: "c".repeat(64),
    sourceTargetFiles: stub, sourceSha256: "d".repeat(64),
    releaseType: "RELEASE", version: "24.0", verifyInputs: "false",
    artifactUrl: `https://github.com/network-awai/awai-os/releases/download/awai-meiji-7735hs-1796450145-os-ota/${zipSha}.zip`,
  };
  const ctx = {
    sys: sysWithPolicy(policy), audit: new Audit(tmp()), repo: REPO_ROOT,
    bootObservations: [{ observationId: "op1.boot1", subject: "vm", targetFilesSha256: "c".repeat(64), bootCompleted: true }],
  };
  const below = await validate(ctx, "publish-index", { ...baseParams, build: "1796450145", incr: "1796450143" });
  assert.deepEqual(below.facts.policy, policy);
  assert.equal(below.facts.enforcesMinimumBuild, true);
  assert.ok(!below.reasons.some((reason) => reason.startsWith("policy-minimum-build")));

  const atMin = await validate(ctx, "publish-index", { ...baseParams, build: "1796450145", incr: "1796450145" });
  assert.equal(atMin.facts.enforcesMinimumBuild, false);

  const badTarget = await validate(
    { ...ctx, sys: sysWithPolicy({ minimumBuild: "1796450146", deferHours: 168 }) },
    "publish-index",
    { ...baseParams, build: "1796450145", incr: "1796450143" },
  );
  assert.ok(badTarget.reasons.includes("policy-minimum-build-above-target:1796450146>1796450145"), badTarget.reasons.join());
});

test("updater-feed.check-privapp script spec is a read-only Function taking one existing file (AWAI-4332)", async () => {
  const dir = tmp(), audit = new Audit(tmp()), sys = fakeSysWithPython();
  const ctx = { sys, audit, repo: REPO_ROOT };
  const tf = join(dir, "tf.zip");
  writeFileSync(tf, "zip");
  const asAction = await validate(ctx, "script", { spec: "updater-feed.check-privapp", build: "1796450144", args: JSON.stringify([tf]) });
  assert.equal(asAction.decision, "fail-closed-block");
  assert.ok(asAction.reasons.some((r) => r.startsWith("spec-is-a-function")));
  const { scriptFunction } = await import("./sign-publish.mts");
  const ok = scriptFunction(ctx, { spec: "updater-feed.check-privapp", args: JSON.stringify([tf]) });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const missing = scriptFunction(ctx, { spec: "updater-feed.check-privapp", args: JSON.stringify([join(dir, "missing.zip")]) });
  assert.equal(missing.ok, false);
  assert.ok(missing.reasons?.includes("input-missing:#0"));
});

function writeCustomerFixture(
  idx: Record<string, unknown>,
  opts: { jsObj?: Record<string, unknown>; pubKey?: string } = {},
): string {
  const dir = tmp();
  const put = (rel: string, content: string) => {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  put(CUSTOMER.files[0], JSON.stringify(idx, null, 2) + "\n");
  put(CUSTOMER.files[1], `export const CUSTOMER_INDEXES = ${JSON.stringify(opts.jsObj ?? idx, null, 2)};\n`);
  for (const f of [CUSTOMER.shipProfile, CUSTOMER.shipCommon]) put(f, readFileSync(join(REPO_ROOT, f), "utf8"));
  put(PATHS.releasePub, opts.pubKey ?? readFileSync(join(REPO_ROOT, PATHS.releasePub), "utf8"));
  return dir;
}

test("customer feed: validateCustomerIndex passes on committed index and fails closed on unsafe offers", () => {
  assert.equal(isCustomerKey("Generic_x86_64/1796450143"), true);
  assert.equal(isCustomerKey("Generic_x86_64/iso"), false);
  assert.equal(isCustomerKey("virtio_x86_64/1796450143"), false);

  const ok = validateCustomerIndex(REPO_ROOT);
  assert.deepEqual(ok.reasons, []);
  assert.deepEqual(ok.keys, ["Generic_x86_64/1796450143", "Generic_x86_64/1796450145", "Generic_x86_64/1796450146", "Generic_x86_64/1796450147"]);
  assert.deepEqual(ok.offeredBuilds, ["1796450145", "1796450146", "1796450147"]);

  const baseIdx = JSON.parse(readFileSync(join(REPO_ROOT, CUSTOMER.files[0]), "utf8")) as Record<string, Record<string, unknown>[]>;
  const validOffer = baseIdx["Generic_x86_64/1796450143"][0];

  // UNSHIPPABLE build (1796450144)
  const unshippable = validateCustomerIndex(writeCustomerFixture({
    "Generic_x86_64/1796450143": [{ ...validOffer, datetime: 1796450144 }],
  }));
  assert.ok(unshippable.reasons.includes("build-unshippable:1796450144"), unshippable.reasons.join());
  assert.ok(unshippable.reasons.includes("customer-build-not-ship:1796450144:not-ship"), unshippable.reasons.join());

  // Non-ship build (1796450143 is 7/8 unknown)
  const nonShip = validateCustomerIndex(writeCustomerFixture({
    "Generic_x86_64/1796450138": [{ ...validOffer, datetime: 1796450143 }],
  }));
  assert.ok(nonShip.reasons.includes("customer-build-not-ship:1796450143:unknown"), nonShip.reasons.join());

  // Rehearsal build (1796450906)
  const rehearsal = validateCustomerIndex(writeCustomerFixture({
    "Generic_x86_64/1796450143": [{ ...validOffer, datetime: 1796450906 }],
  }));
  assert.ok(rehearsal.reasons.includes("rehearsal-build-never-published:1796450906"), rehearsal.reasons.join());

  // Tampered manifest signature
  const tampered = validateCustomerIndex(writeCustomerFixture({
    "Generic_x86_64/1796450143": [{ ...validOffer, awai_manifest_signature: Buffer.alloc(64, 1).toString("base64") }],
  }));
  assert.ok(tampered.reasons.includes("customer-manifest-signature-invalid:Generic_x86_64/1796450143"), tampered.reasons.join());

  // Rehearsal-marked manifest signed by test key
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const mBytes = Buffer.from(JSON.stringify({
    schema: "awai.os.release-manifest.v1", kind: "pc-ab-ota", target: "pc-x86_64", keyId: "release-2026-12", rehearsal: true,
    files: { [(validOffer.files as { filename: string }[])[0].filename]: { bytes: 1318897820, sha256: "c369078cd9f7d64b589daf3aae2c5657cbf26a1ee5291ac81b024e5e77523b5f" } },
  }));
  const mSig = edSignSync(null, mBytes, privateKey).toString("base64");
  const pubB64 = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  const marked = validateCustomerIndex(writeCustomerFixture({
    "Generic_x86_64/1796450143": [{ ...validOffer, awai_manifest: mBytes.toString("base64"), awai_manifest_signature: mSig }],
  }, { pubKey: pubB64 }));
  assert.ok(marked.reasons.includes("manifest-marked-rehearsal"), marked.reasons.join());

  // Unknown device key and JS/JSON drift
  const badDev = validateCustomerIndex(writeCustomerFixture({ "other_x86_64/1796450143": [] }));
  assert.ok(badDev.reasons.includes("customer-key-invalid:other_x86_64/1796450143"), badDev.reasons.join());
  const drift = validateCustomerIndex(writeCustomerFixture(
    { "Generic_x86_64/1796450145": [] },
    { jsObj: { "Generic_x86_64/1796450143": [] } },
  ));
  assert.ok(drift.reasons.includes("customer-index-js-drift"), drift.reasons.join());
});

test("deploy-feed-worker: customer feed change requires customerChange=true and owner approval (AWAI-4332)", async () => {
  const ctx = { sys: fakeSys(), audit: new Audit(tmp()), repo: REPO_ROOT };
  const badFlag = await validate(ctx, "deploy-feed-worker", { build: "1796450145", since: "90b9c7980fcd92ada822514672ba50ebb013b9d8", customerChange: "yes" });
  assert.ok(badFlag.reasons.includes("customer-change-takes-true"), badFlag.reasons.join());

  // Build an isolated temp git repo simulating a merged customer-feed + worker.js change.
  const repo = tmp();
  const gitRun = (...args: string[]) => {
    const r = realSys.run("git", args, { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const put = (rel: string, content: string) => {
    const abs = join(repo, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  gitRun("init", "-b", "main");
  gitRun("config", "user.email", "test@awai.network");
  gitRun("config", "user.name", "Test");
  put(PATHS.wrangler, readFileSync(join(REPO_ROOT, PATHS.wrangler), "utf8"));
  put("deploy/ota-feed/src/worker.js", "export default { fetch() { return new Response('old'); } };\n");
  put("deploy/ota-feed/test/customer.test.js", "import test from 'node:test'; test('ok', () => {});\n");
  put(PILOT.files[0], JSON.stringify({ "Generic_x86_64/1796450143": [] }, null, 2) + "\n");
  put(PILOT.files[1], "export const INDEXES = {};\n");
  for (const f of [CUSTOMER.shipProfile, CUSTOMER.shipCommon]) put(f, readFileSync(join(REPO_ROOT, f), "utf8"));
  put(PATHS.releasePub, readFileSync(join(REPO_ROOT, PATHS.releasePub), "utf8"));
  gitRun("add", ".");
  gitRun("commit", "-m", "base");
  const baseRev = gitRun("rev-parse", "HEAD");
  put("deploy/ota-feed/src/worker.js", "export default { fetch() { return new Response('new'); } };\n");
  put(CUSTOMER.files[0], readFileSync(join(REPO_ROOT, CUSTOMER.files[0]), "utf8"));
  put(CUSTOMER.files[1], readFileSync(join(REPO_ROOT, CUSTOMER.files[1]), "utf8"));
  gitRun("add", ".");
  gitRun("commit", "-m", "customer");
  const headRev = gitRun("rev-parse", "HEAD");
  gitRun("update-ref", "refs/remotes/origin/main", headRev);

  const repoCtx = { sys: fakeSys(), audit: new Audit(tmp()), repo };
  const withoutFlag = await validate(repoCtx, "deploy-feed-worker", { build: "1796450145", since: baseRev, workerChange: "true" });
  assert.ok(withoutFlag.reasons.includes("customer-feed-change-requires-customer-change-and-owner-approval"), withoutFlag.reasons.join());

  const withFlag = await validate(repoCtx, "deploy-feed-worker", { build: "1796450145", since: baseRev, workerChange: "true", customerChange: "true" });
  assert.equal(withFlag.decision, "allow-validate-only", withFlag.reasons.join());
  assert.equal(withFlag.requiresOwner, true);
  assert.deepEqual(withFlag.facts.customerKeys, ["Generic_x86_64/1796450143", "Generic_x86_64/1796450145", "Generic_x86_64/1796450146", "Generic_x86_64/1796450147"]);
  await assert.rejects(execute(repoCtx, withFlag.runId, withFlag.receipt), /owner-approval-ref-required/);
});

test("customerFeedReadback checks 200, no-store, nosniff, and exact JSON match; negative probe checks 404", async () => {
  const expected = JSON.parse(readFileSync(join(REPO_ROOT, CUSTOMER.files[0]), "utf8"))["Generic_x86_64/1796450143"];
  const okCtx = {
    repo: REPO_ROOT,
    sys: { ...fakeSys(), async fetch() { return { status: 200, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }, body: JSON.stringify(expected) }; } },
  } as never;
  const ok = await customerFeedReadback(okCtx, "Generic_x86_64", "1796450143");
  assert.equal(ok.matches, true);
  assert.equal(ok.url, "https://ota.awai.network/v1/pc/Generic_x86_64/1796450143/builds.json");

  const noNosniff = {
    repo: REPO_ROOT,
    sys: { ...fakeSys(), async fetch() { return { status: 200, headers: { "cache-control": "no-store" }, body: JSON.stringify(expected) }; } },
  } as never;
  assert.equal((await customerFeedReadback(noNosniff, "Generic_x86_64", "1796450143")).matches, false);
  await assert.rejects(customerFeedReadback(okCtx, "other_device", "1796450143"), /NOT_CUSTOMER/);
  await assert.rejects(customerFeedReadback(okCtx, "Generic_x86_64", "1796450144"), /NOT_CUSTOMER_KEY/);

  const negProbe = CUSTOMER_NEGATIVE_PROBES[0];
  assert.equal(negProbe.path, "/v1/pc/unknown_device/1796450143/builds.json");
  const negOk = {
    sys: { ...fakeSys(), async fetch() { return { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }, body: '{"error":"not-found"}' }; } },
  } as never;
  assert.equal((await workerProbe(negOk, negProbe)).matches, true);
});

test("diffKeys ignores JSON property order while still detecting value changes and deletions", () => {
  const before = {
    "Generic_x86_64/1796450146": [{ files: [{ filename: "a.zip", sha256: "0" }] }],
  };
  const reorderedPlusNew = {
    "Generic_x86_64/1796450146": [{ files: [{ sha256: "0", filename: "a.zip" }] }],
    "Generic_x86_64/1796450147": [{ datetime: 1796450148 }],
  };
  assert.deepEqual(diffKeys(before, reorderedPlusNew), ["Generic_x86_64/1796450147"]);
  assert.deepEqual(
    diffKeys(before, { "Generic_x86_64/1796450146": [{ files: [{ sha256: "1", filename: "a.zip" }] }] }),
    ["Generic_x86_64/1796450146"],
  );
  assert.deepEqual(diffKeys(before, {}), ["Generic_x86_64/1796450146"]);
});
