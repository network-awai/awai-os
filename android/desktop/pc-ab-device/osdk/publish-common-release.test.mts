// Tests of publish-common-release (AWAI-4808). GitHub is an in-memory stand-in and origin is a temporary git
// repository with the real products.json, ship profiles and programs. No network and no real tag or release.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { buildSourcePath, gitHistory, sourceInputs } from "./build-source.mts";
import { EXECUTOR_FILES, commonReleaseAgreement, isTargetFiles } from "./publish-common-release.mts";
import { repoContext, type ReleaseRecord } from "./release-record.mts";
import { Audit, PILOT, REPO_ROOT, execute, realSys, validate, type Sys } from "./sign-publish.mts";

const OSDK = "android/desktop/pc-ab-device/osdk", BUILD = "1796450147", TAG = `awai-meiji-${BUILD}`, SECOND = "second-target";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const base = repoContext(), profile = base.profile("7735hs");
const FILES = ["release.json", "android/desktop/products.json", `${OSDK}/ship-common.json`, `${OSDK}/ship-os-7735hs.json`, ...EXECUTOR_FILES.map((f) => `${OSDK}/${f}`)];
type Release = { id: number; tag: string; draft: boolean; prerelease: boolean; target: string; assets: { name: string; size: number; digest: string | null; state: string }[] };

function setup() {
  const root = mkdtempSync(join(tmpdir(), "common-release-")), repo = join(root, "work"), origin = join(root, "origin.git"), dir = join(root, "files");
  const git = (...a: string[]) => { const r = realSys.run("git", a, { cwd: repo }); assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
  mkdirSync(repo); mkdirSync(dir);
  assert.equal(realSys.run("git", ["init", "-q", "--bare", "-b", "main", origin]).status, 0);
  git("init", "-q", "-b", "main"); git("config", "user.name", "test"); git("config", "user.email", "test@example.com"); git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", origin);
  const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  for (const f of FILES) { mkdirSync(dirname(join(repo, f)), { recursive: true }); copyFileSync(join(REPO_ROOT, f), join(repo, f)); }
  const land = (message: string) => { git("add", "-A"); git("commit", "-q", "-m", message); git("push", "-q", "origin", "HEAD:main"); };
  const edit = (path: string, change: (v: any) => void) => { const v = JSON.parse(readFileSync(join(repo, path), "utf8")); change(v); put(path, `${JSON.stringify(v, null, 2)}\n`); };

  // Two targets, so that the gate is proved for a release that covers more than the 7735HS.
  edit("android/desktop/products.json", (p) => p.targets.push({ ...p.targets[0], id: SECOND, arch: "arm64", abi: "arm64-v8a", pcHardware: false, product: "second", shipProfile: "ship-os-second.json" }));
  // 1796450147 as if no package in it had a public AOSP key (AWAI-4890); the real one cannot be published.
  edit(`${OSDK}/ship-os-7735hs.json`, (p) => {
    const k = p.candidates.find((c: { build: string }) => c.build === BUILD);
    delete k.later;
    k.measurements["user-release-keys"].signers = { targetFilesSha256: "a".repeat(64), packages: 200, publicAosp: [], unread: [] };
  });
  put(`${OSDK}/ship-os-second.json`, readFileSync(join(repo, OSDK, "ship-os-7735hs.json"), "utf8"));
  edit(`${OSDK}/ship-os-second.json`, (p) => { p.targetId = SECOND; });
  const target = (id: string) => {
    const zip = Buffer.from(`ota of ${id}`), manifest = JSON.stringify({ files: { [`${sha(zip)}.zip`]: {} } });
    const add = (role: string, name: string, data: Buffer | string) => { writeFileSync(join(dir, `${id}-${name}`), data); return { role, name: `${id}-${name}`, bytes: Buffer.byteLength(data), sha256: sha(data) }; };
    return { id, build: BUILD, artifacts: [add("ota-full", `${sha(zip)}.zip`, zip), add("ota-manifest", "ota-manifest.json", manifest), add("ota-manifest-signature", "ota-manifest.json.sig", `sig ${id}`)], criteria: Object.fromEntries(profile.criteria.map((c) => [c.id, "pass" as const])) };
  };
  const record = { schema: "awai.os.release-record.v1", tag: TAG, codename: "Meiji", issueKey: "AWAI-4808", state: "draft", note: "test", targets: [target("7735hs"), target(SECOND)] } as ReleaseRecord;
  const recordPath = `releases/${TAG}.json`;
  put("releases/.keep", ""); put("android/desktop/manifest/pinned-manifest.xml", "<manifest/>\n"); put("android/desktop/mainline-generic/ab/kernel-manifest.xml", "<manifest/>\n");
  for (const t of record.targets) put(`android/desktop/manifest/source-record-${t.id}.json`, `${JSON.stringify({ projects: {} })}\n`);
  land("base");
  // Both images were built from that commit, and main says so.
  for (const t of record.targets) {
    t.awaiOs = git("rev-parse", "HEAD~0");
    put(buildSourcePath(t.id, t.build), `${JSON.stringify({ schema: "awai.build-source.v1", target: t.id, build: t.build, awaiOs: t.awaiOs, inputsSha256: sourceInputs(t.id, t.awaiOs, gitHistory((a) => git(...a))),
      targetFilesSha256: "b".repeat(64), signing: { signedTargetFilesSha256: "c".repeat(64), otaFullSha256: t.artifacts.find((a) => a.role === "ota-full")!.sha256 } })}\n`);
  }
  land("builds");

  // ---- the GitHub stand-in
  const releases: Release[] = [], tags = new Map<string, string>(), prs: { head: string; url: string }[] = [], calls: string[][] = [], fail = new Set<string>();
  /** Called after each gh write; a test changes the world here, as another person or an outage would. */
  const hook: { after?: (verb: string, r: Release) => void } = {};
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" }), no = (stderr: string) => ({ status: 1, stdout: "", stderr });
  const flag = (a: string[], k: string) => a[a.indexOf(k) + 1];
  const gh = (a: string[]) => {
    const key = a[0] === "release" ? a[1] : a.join(" ");
    for (const f of fail) if (key.includes(f)) return no(`simulated failure: ${f}`);
    if (a[0] === "api" && a[1] === "-X") { assert.equal(a[2], "DELETE"); tags.delete(basename(a[3])); return ok(); }
    if (a[0] === "api" && a[1].endsWith("/commits/main")) return ok(`${realSys.run("git", ["rev-parse", "main"], { cwd: origin }).stdout}`);
    if (a[0] === "api" && a[1].includes("/git/matching-refs/tags/")) return ok(JSON.stringify([...tags].filter(([t]) => t.startsWith(basename(a[1]))).map(([t, s]) => ({ ref: `refs/tags/${t}`, object: { sha: s } }))));
    if (a[0] === "api" && a[1] === "--paginate") return ok(releases.map((r) => JSON.stringify(r)).join("\n"));
    if (a[0] === "pr" && a[1] === "list") return ok(prs.filter((p) => p.head === flag(a, "--head")).map((p) => p.url).join("\n"));
    if (a[0] === "pr" && a[1] === "create") { prs.push({ head: flag(a, "--head"), url: `https://github.com/x/pull/${prs.length + 1}` }); return ok(prs.at(-1)!.url); }
    if (a[0] === "release") {
      assert.equal(flag(a, "--repo"), PILOT.repo);
      let r = releases.find((x) => x.tag === a[2]);
      if (a[1] === "create") {
        assert.ok(a.includes("--draft"), "a release is only ever made as a draft");
        releases.push(r = { id: releases.length + 1, tag: a[2], draft: true, prerelease: false, target: flag(a, "--target"), assets: [] });
      } else if (a[1] === "upload") {
        const data = readFileSync(a[5]), name = basename(a[5]);
        r!.assets = [...r!.assets.filter((x) => x.name !== name), { name, size: data.length, digest: `sha256:${sha(data)}`, state: "uploaded" }];
      } else if (a.includes("--draft=true")) r!.draft = true;
      else { r!.draft = false; r!.target = flag(a, "--target"); if (!tags.has(r!.tag)) tags.set(r!.tag, r!.target); }
      hook.after?.(a[1], r!);
      return ok();
    }
    return no(`unexpected gh ${a.join(" ")}`);
  };
  const sys: Sys = {
    run(cmd, a, o) {
      calls.push([cmd, ...a]);
      if (cmd === "gh") return gh(a);
      if (cmd === "git") return realSys.run(cmd, a, o);
      if (cmd === "sleep") return ok();
      // manifest.mts verify-ota: the signature check has its own tests; here a signature that starts with "sig" is good
      if (cmd === process.execPath && a[1] === "verify-ota") return readFileSync(a[3], "utf8").startsWith("sig") ? ok(JSON.stringify({ ...JSON.parse(readFileSync(a[2], "utf8")), signature: "x" })) : no("bad signature");
      return no(`unexpected ${cmd}`);
    },
    async fetch() { throw new Error("no network"); }, now: () => new Date().toISOString(), readManifestKey: () => { throw new Error("no key"); },
  };
  const ctx = { sys, audit: new Audit(join(root, "audit")), repo };
  const putRecord = (r: ReleaseRecord = record) => put(recordPath, `${JSON.stringify(r, null, 2)}\n`);
  return {
    ctx, git, origin, edit, land, put, putRecord, record, recordPath, dir, releases, tags, prs, calls, fail, hook,
    landRecord(r: ReleaseRecord = record) { putRecord(r); land("record"); },
    check: () => validate(ctx, "publish-common-release", { tag: TAG, dir }, { issueKey: "AWAI-4808" }),
    go: (v: { runId: string; receipt: string }) => execute(ctx, v.runId, v.receipt, "owner approval in a test"),
    /** What anybody can see: a release that is not a draft, or a tag. */
    visible: () => releases.some((r) => !r.draft) || tags.size > 0,
    /** Whether it was ever made visible, even if it was taken back. */
    shown: () => calls.some((c) => c[0] === "gh" && c[2] === "edit" && c.includes("--draft=false")),
    wrote: () => calls.some((c) => c[0] === "gh" && c[1] === "release"),
  };
}
type World = ReturnType<typeof setup>;
async function refused(w: World, reason: RegExp) {
  const v = await w.check();
  assert.equal(v.decision, "fail-closed-block");
  assert.match(v.reasons.join("; "), reason);
  await assert.rejects(w.go(v), /NOT_VALIDATED/);
  assert.equal(w.wrote(), false, "nothing was sent to GitHub");
  assert.equal(w.visible(), false);
}
const setValue = (file: string, id: string, value?: string) => (w: World) => w.edit(`${OSDK}/${file}`, (p) => {
  const m = p.candidates.find((c: { build: string }) => c.build === BUILD).measurements;
  if (value) m[id] = { value, at: "2026-12-30T00:00:00Z", source: "test" }; else delete m[id];
});

test("a release with two targets: draft, assets, readback, visible, then the pull request for the record", async () => {
  const w = setup();
  w.landRecord();
  const before = w.git("rev-parse", "HEAD"), v = await w.check();
  assert.equal(v.decision, "allow-validate-only", v.reasons.join("; "));
  assert.equal(w.wrote(), false, "validate writes nothing");
  assert.equal(v.requiresOwner, true);
  const r = await w.go(v);
  assert.equal(r.state, "done", r.summary);
  assert.equal(w.releases.length, 1);
  assert.equal(w.releases[0].draft, false);
  assert.deepEqual(w.releases[0].assets.map((a) => [a.name, a.size, a.digest]), w.record.targets.flatMap((t) => t.artifacts).map((a) => [a.name, a.bytes, `sha256:${a.sha256}`]));
  assert.equal(w.tags.get(TAG), before, "the tag is the commit that brought the record to main");
  const verbs = w.calls.filter((c) => c[0] === "gh" && c[1] === "release").map((c) => c[2]);
  assert.deepEqual(verbs, ["create", ...Array(6).fill("upload"), "edit"]);

  // Until the pull request is merged the two disagree, and the Function says so.
  assert.deepEqual(commonReleaseAgreement(w.ctx).releases, [{ tag: TAG, state: "draft", reasons: ["release-is-public-but-record-is-draft"] }]);
  assert.equal(w.prs.length, 1);
  assert.equal(w.git("status", "--porcelain"), "", "the checkout is untouched");
  assert.equal(w.git("rev-parse", "HEAD"), before);
  w.git("fetch", "-q", "origin", w.prs[0].head);
  assert.equal(w.git("diff", "--name-only", "origin/main", "FETCH_HEAD"), w.recordPath);
  w.git("push", "-q", "origin", "FETCH_HEAD:main");
  const after = commonReleaseAgreement(w.ctx);
  assert.deepEqual([after.agrees, after.releases[0].state], [true, "published"]);
  w.git("merge", "-q", "--ff-only", "origin/main");
  assert.match((await w.check()).reasons.join(), /the record is published, not draft/);
});

test("execute needs the owner's approval reference", async () => {
  const w = setup();
  w.landRecord();
  const v = await w.check();
  await assert.rejects(execute(w.ctx, v.runId, v.receipt), /owner-approval-ref-required/);
  assert.equal(w.wrote(), false);
});

test("one unknown, failed or missing criterion in either target stops it, for every required criterion", async () => {
  const w = setup();
  for (const [file, id] of [["ship-os-7735hs.json", "7735hs"], ["ship-os-second.json", SECOND]]) {
    const good = readFileSync(join(w.ctx.repo, OSDK, file), "utf8");
    for (const [n, c] of profile.criteria.filter((x) => x.required).entries()) {
      // every criterion in every target; the kind of result rotates, so each kind meets both targets
      const value = ["unknown", "fail", undefined][n % 3];
      setValue(file, c.id, value)(w);
      // the record repeats the profile, so only the verdict itself can refuse
      const r = structuredClone(w.record);
      r.targets.find((t) => t.id === id)!.criteria[c.id] = (value ?? "unknown") as "unknown";
      w.landRecord(r);
      await refused(w, new RegExp(`${id}: ${c.id} ${value === "fail" ? "failed" : "is unknown"}`));
      w.put(`${OSDK}/${file}`, good);
    }
  }
});

test("a criterion that stops passing after validate stops execute", async () => {
  const w = setup();
  w.landRecord();
  const v = await w.check();
  setValue("ship-os-second.json", "avb-ab", "unknown")(w);
  w.land("profile");
  await assert.rejects(w.go(v), /second-target: avb-ab is unknown/);
  assert.equal(w.wrote(), false);
});

test("a criterion that stops passing during the upload keeps the release hidden", async () => {
  const w = setup();
  w.landRecord();
  const v = await w.check();
  let once = false;
  w.hook.after = (verb) => { if (verb === "upload" && !once) { once = true; setValue("ship-os-7735hs.json", "avb-ab", "fail")(w); w.land("profile"); } };
  const r = await w.go(v);
  assert.equal(r.state, "failed");
  assert.match(r.summary, /7735hs: avb-ab failed/);
  assert.equal(w.shown(), false);
  assert.equal(w.prs.length, 0);
});

test("a changed digest or size stops it: in the file, in the record, and between validate and execute", async () => {
  const w = setup();
  w.landRecord();
  const v = await w.check(), first = w.record.targets[1].artifacts[0], file = join(w.dir, first.name), good = readFileSync(file);
  writeFileSync(file, Buffer.from(good).fill(0x41, 0, 1)); // same size, other bytes
  await assert.rejects(w.go(v), new RegExp(`file-sha256-differs-from-record:${first.name}`));
  await refused(w, /file-sha256-differs-from-record/);
  writeFileSync(file, `${good}x`);
  await refused(w, /file-size-differs-from-record/);
  writeFileSync(file, good);
  const r = structuredClone(w.record);
  r.targets[0].artifacts[1].sha256 = "a".repeat(64);
  w.landRecord(r);
  await refused(w, /file-sha256-differs-from-record:7735hs-ota-manifest.json/);
});

test("a record that is not on main stops it", async () => {
  const w = setup();
  w.putRecord();
  await refused(w, /is not on merged main/); // only in the working tree
  w.git("add", "-A"); w.git("commit", "-q", "-m", "record on a branch");
  await refused(w, /is not on merged main/); // committed, not merged
  w.git("push", "-q", "origin", "HEAD:refs/heads/topic");
  await refused(w, /is not on merged main/); // pushed to a branch
  w.git("push", "-q", "origin", "HEAD:main");
  const v = await w.check();
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  w.git("rm", "-q", w.recordPath); w.land("record removed");
  await assert.rejects(w.go(v), /is not on merged main/);
  assert.equal(w.wrote(), false);
});

test("a local edit of the record or a profile counts for nothing, and other programs than the merged ones are refused", async () => {
  const w = setup();
  const r = structuredClone(w.record);
  r.targets[0].criteria["avb-ab"] = "unknown";
  setValue("ship-os-7735hs.json", "avb-ab", "unknown")(w);
  w.landRecord(r);
  setValue("ship-os-7735hs.json", "avb-ab", "pass")(w); w.putRecord(); // only in the checkout
  await refused(w, /7735hs: avb-ab is unknown/);
  w.put(`${OSDK}/release-record.mts`, "// other\n"); w.land("another gate on main");
  await refused(w, /release-record.mts differs from merged main/);
});

test("main as GitHub reports it must be readable and the same commit", async () => {
  const w = setup();
  w.landRecord();
  w.fail.add("commits/main");
  await refused(w, /simulated failure/);
  w.fail.clear(); w.fail.add("--paginate");
  await refused(w, /simulated failure/); // an unreadable list is not "no release"
});

test("an interrupted upload leaves a hidden draft, and the next run finishes it", async () => {
  const w = setup();
  w.landRecord();
  let n = 0;
  w.hook.after = (verb, r) => { if (verb === "upload" && ++n === 3) { r.assets.at(-1)!.state = "starter"; r.assets.at(-1)!.digest = null; w.fail.add("upload"); } };
  const r1 = await w.go(await w.check());
  assert.equal(r1.state, "failed");
  assert.match(r1.summary, /the draft stays hidden/);
  assert.equal(w.visible(), false);
  assert.equal(commonReleaseAgreement(w.ctx).agrees, true, "a hidden draft and a draft record agree");
  w.fail.clear();
  const r2 = await w.go(await w.check());
  assert.equal(r2.state, "done", r2.summary);
  assert.equal(w.releases.length, 1);
  assert.equal(n, 7, "the two whole assets are kept; the broken one and the other three are sent");
});

test("wrong, missing-digest or extra assets on the draft keep it hidden", async () => {
  for (const [change, reason] of [
    [(r: Release) => { r.assets[0].digest = `sha256:${"b".repeat(64)}`; }, /asset-differs-on-github/],
    [(r: Release) => { r.assets[0].digest = null; }, /asset-differs-on-github/],
    [(r: Release) => { r.assets[0].size += 1; }, /asset-differs-on-github/],
    [(r: Release) => { r.assets = r.assets.filter((a) => a.name !== "extra.zip").concat({ name: "extra.zip", size: 1, digest: null, state: "uploaded" }); }, /asset-not-in-record:extra.zip/],
  ] as const) {
    const w = setup();
    w.landRecord();
    w.hook.after = (verb, r) => { if (verb === "upload") change(r); };
    const r = await w.go(await w.check());
    assert.equal(r.state, "failed");
    assert.match(r.summary, reason);
    assert.equal(w.shown(), false);
    assert.equal(w.prs.length, 0);
  }
});

test("a visible release that differs from the record is taken back, with its tag", async () => {
  const w = setup();
  w.landRecord();
  w.hook.after = (verb, r) => { if (verb === "edit" && !r.draft) r.assets.pop(); };
  const r = await w.go(await w.check());
  assert.equal(r.state, "failed");
  assert.match(r.summary, /asset-missing-on-github.*taken back to a draft, tag removed/);
  assert.equal(w.visible(), false);
  assert.equal(w.prs.length, 0);
});

test("stopped after the release became visible: reported, and the next run only adds the pull request", async () => {
  const w = setup();
  w.landRecord();
  w.fail.add("pr create");
  const r1 = await w.go(await w.check());
  assert.equal(r1.state, "failed");
  assert.equal(commonReleaseAgreement(w.ctx).agrees, false);
  w.fail.clear();
  const sent = w.calls.length, v = await w.check();
  assert.equal(v.decision, "allow-validate-only", v.reasons.join());
  const r2 = await w.go(v);
  assert.equal(r2.state, "done", r2.summary);
  assert.equal(w.calls.slice(sent).some((c) => c[0] === "gh" && c[1] === "release"), false, "the release is not touched again");
  assert.equal(w.prs.length, 1);
});

test("pilot tags, a tag on another commit and an unsigned manifest are refused", async () => {
  const w = setup();
  w.landRecord();
  for (const tag of [`awai-meiji-7735hs-${BUILD}-os-ota`, "v1.0", "awai-meiji-1"]) {
    const v = await validate(w.ctx, "publish-common-release", { tag, dir: w.dir });
    assert.deepEqual(v.reasons, ["tag-not-a-common-release"]);
  }
  w.tags.set(TAG, "0".repeat(40));
  assert.match((await w.check()).reasons.join(), /tag-exists-on-another-commit/);
  w.tags.clear();
  const sig = w.record.targets[0].artifacts[2], bad = "not signed", r = structuredClone(w.record);
  writeFileSync(join(w.dir, sig.name), bad);
  Object.assign(r.targets[0].artifacts[2], { bytes: bad.length, sha256: sha(bad) });
  w.landRecord(r);
  await refused(w, /7735hs: ota-manifest-not-verified/);
});

test("the agreement Function reports a published record without a release and a release without a record", () => {
  const w = setup();
  const r = structuredClone(w.record);
  r.state = "published";
  w.landRecord(r);
  w.releases.push({ id: 9, tag: "awai-meiji-1796450199", draft: false, prerelease: false, target: "", assets: [] });
  assert.deepEqual(commonReleaseAgreement(w.ctx).releases.map((x) => [x.tag, x.reasons]), [[TAG, ["published-record-without-release"]], ["awai-meiji-1796450199", ["release-without-record"]]]);
});

test("a target whose source commit is not shown, is not published", async () => {
  const w = setup(), id = w.record.targets[1].id, file = buildSourcePath(id, BUILD);
  w.landRecord();
  assert.equal((await w.check()).decision, "allow-validate-only");
  w.edit(file, (b) => { b.awaiOs = null; b.why = "incremental build"; }); w.land("not shown");
  await refused(w, /second-target: the awai-os commit of build 1796450147 is not shown: incremental build/);
});

test("an archive of target-files is found by what is in it, not by its name", () => {
  const dir = mkdtempSync(join(tmpdir(), "target-files-")), zip = (name: string, ...entries: string[]) => {
    const r = realSys.run("python3", ["-I", "-c", "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n for n in sys.argv[2:]: z.writestr(n, 'x' * 1000)", join(dir, name), ...entries]);
    assert.equal(r.status, 0, r.stderr); return join(dir, name);
  };
  assert.equal(isTargetFiles(zip("7735hs-ota.zip", "SYSTEM/build.prop", "META/apkcerts.txt")), true);
  assert.equal(isTargetFiles(zip("7735hs-ota2.zip", "payload.bin", "META-INF/com/android/metadata")), false);
});
