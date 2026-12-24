// Fixture for store-fdroid-vm.e2e.mts (AWAI-4261): a Store with throwaway trust, and one signed app repository per case.
//
// Builds the Store of this checkout with a test root, a test catalog key, a test APK key and a test repository pin,
// then writes one repository per case under <out>/cases/<case>/pc/repo/. The good repository is made by fdroidserver, the
// tool of the release procedure (deploy/fdroid/README.md); the other cases change exactly one thing in it.
// Every key is created here, for this run only. No product key, account or network service is used.
//
//   node store-fdroid-fixture.mts <out> <sdk>     (Linux; needs python3, java 21, clojure, bb, fdroid on PATH)
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const out = resolve(process.argv[2]);
const sdk = resolve(process.argv[3]);
const APP = "network.awai.gaka";
const keys = join(out, "keys");
const work = join(out, "work");
for (const d of [keys, work]) mkdirSync(d, { recursive: true });
const env = { ...process.env, AWAI_TEST_PASS: randomBytes(18).toString("hex") };
const run = (cmd: string, args: string[], cwd = root) => execFileSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] });
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const fileSha = (p: string) => sha(readFileSync(p));
const tools = join(sdk, "build-tools/36.1.0");
const jar = join(sdk, "platforms/android-37.0/android.jar");

const p12 = (name: string) => join(keys, `${name}.p12`);
for (const name of ["root", "catalog", "other-catalog", "pointer", "store-apk", "app-apk", "other-app-apk", "repo", "other-repo"])
  run("keytool", ["-genkeypair", "-keystore", p12(name), "-storetype", "PKCS12", "-alias", "test", "-keyalg", "RSA", "-keysize", "3072", "-sigalg", "SHA256withRSA",
    "-validity", "365", "-dname", `CN=AWAI-4261 throwaway ${name}`, "-storepass:env", "AWAI_TEST_PASS"]);
const certSha = (name: string) => sha(execFileSync("keytool", ["-exportcert", "-keystore", p12(name), "-alias", "test", "-storepass:env", "AWAI_TEST_PASS"], { env, stdio: ["ignore", "pipe", "ignore"] }));

// Trust of the test Store: its own root, one catalog key, one pointer key.
const list = (...a: string[]) => run("python3", ["android/key-list.py", ...a]);
for (const role of ["root", "catalog", "pointer"]) list("export", "--keystore", p12(role), "--alias", "test", "--pass-env", "AWAI_TEST_PASS", "--out", join(keys, `${role}.der`));
const prepared = JSON.parse(list("prepare", "--allow-sequence", "--sequence", "1", "--catalog-key", join(keys, "catalog.der"), "--pointer-key", join(keys, "pointer.der"), "--out", join(keys, "keys.txt")));
list("sign", "--list", join(keys, "keys.txt"), "--expected-sha256", prepared.sha256, "--keystore", p12("root"), "--alias", "test", "--pass-env", "AWAI_TEST_PASS",
  "--expected-root", fileSha(join(keys, "root.der")), "--out-dir", join(keys, "list"));

// HTTPS certificate of the repository. The name exists only in the device's hosts file. It is not 127.0.0.1, because Android 17
// gives loopback addresses a trust configuration of their own, which the real repository does not get.
const HOST = "repo.awai.test";
const pem = (n: string) => join(keys, n);
run("openssl", ["req", "-x509", "-newkey", "rsa:3072", "-nodes", "-keyout", pem("ca.key"), "-out", pem("ca.pem"), "-days", "365", "-subj", "/CN=AWAI-4261 throwaway CA", "-addext", "basicConstraints=critical,CA:TRUE"]);
writeFileSync(pem("san.txt"), `subjectAltName=DNS:${HOST}\nbasicConstraints=CA:FALSE\n`);
run("openssl", ["req", "-newkey", "rsa:3072", "-nodes", "-keyout", pem("tls.key"), "-out", pem("tls.csr"), "-subj", `/CN=${HOST}`]);
run("openssl", ["x509", "-req", "-in", pem("tls.csr"), "-CA", pem("ca.pem"), "-CAkey", pem("ca.key"), "-CAcreateserial", "-days", "364", "-extfile", pem("san.txt"), "-out", pem("tls.pem")]);

const earliest = Date.now() - 60_000;
const DAY = 86_400_000;
const config = { repository: `https://${HOST}/pc/repo/`, repositorySha256: certSha("repo"), installerSha256: "0".repeat(64), earliestTimestampMs: earliest, latestTimestampMs: earliest + 180 * DAY };
writeFileSync(join(work, "fdroid-update.json"), JSON.stringify(config));

const STORE_VERSION = 1000;
/** android/build.py runs only through its sign-publish Action; the two specs used here are the subsets for throwaway trust. */
function publishBuild(spec: string, args: string[]) {
  const publish = (...a: string[]) => JSON.parse(run("node", ["--no-warnings", "android/desktop/pc-ab-device/osdk/sign-publish.mts", ...a, "--audit", join(work, "audit.jsonl")]));
  const checked = publish("validate", "--action", "script", "--spec", spec, "--build", "1796450148", "--args", JSON.stringify(args));
  publish("execute", "--run", checked.runId, "--receipt", checked.receipt);
}
if (!existsSync(join(out, "store.apk"))) {
  publishBuild("store.build-vm-trust", ["--store-only", "--skip-cljs", "--in-repo-yotei", "--version", String(STORE_VERSION),
    "--sdk", sdk, "--java", join(process.env.JAVA_HOME!, "bin"), "--out", join(work, "store"), "--fdroid-update-config", join(work, "fdroid-update.json"), "--vm-tls-ca", pem("ca.pem"), "--key-list", join(keys, "list"),
    "--catalog-keystore", p12("catalog"), "--catalog-key-alias", "test", "--catalog-pass-env", "AWAI_TEST_PASS", "--keystore", p12("store-apk"), "--key-alias", "test", "--keystore-pass-env", "AWAI_TEST_PASS"]);
  copyFileSync(join(work, "store", `store-v${STORE_VERSION}.apk`), join(out, "store.apk"));
}

// Small stand-ins that carry the product package names. Only the package, version and signer matter to the update path.
function standIn(pkg: string, version: number, signer: string): string {
  const base = join(work, `${pkg}_${version}_${signer}`);
  writeFileSync(`${base}.xml`, `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${pkg}" android:versionCode="${version}" android:versionName="${version}.0">
<uses-sdk android:minSdkVersion="33" android:targetSdkVersion="37"/><application android:label="AWAI-4261 ${version}" android:hasCode="false"/></manifest>`);
  run(join(tools, "aapt2"), ["link", "-I", jar, "--manifest", `${base}.xml`, "-o", `${base}.raw`]);
  run(join(tools, "zipalign"), ["-f", "4", `${base}.raw`, `${base}.aligned`]);
  run(join(tools, "apksigner"), ["sign", "--ks", p12(signer), "--ks-key-alias", "test", "--ks-pass", "env:AWAI_TEST_PASS", "--key-pass", "env:AWAI_TEST_PASS", "--out", `${base}.apk`, `${base}.aligned`]);
  return `${base}.apk`;
}
const OTHERS = ["network.awai.murakumo", "network.itonami.app", "network.itonami.dougaka", "network.awai.hozon"];
const ASSET: Record<string, string> = { "network.awai.store": "itonami-store", "network.awai.gaka": "gaka", "network.awai.murakumo": "awai-murakumo", "network.itonami.app": "itonami", "network.itonami.dougaka": "dougaka", "network.awai.hozon": "awai-hozon" };
const v1 = standIn(APP, 1, "app-apk");
const v2 = standIn(APP, 2, "app-apk");
const v3 = standIn(APP, 3, "other-app-apk");
const others = Object.fromEntries(OTHERS.map((p) => [p, standIn(p, 1, "app-apk")]));
copyFileSync(v1, join(out, "installed-v1.apk"));

// The classes "the owner approved" in this test. The app is for 13 and over; the class of murakumo is only proposed.
const row = (pkg: string, signer: string, minimum: string, approval: string | null) => ({ package: pkg, signerSha256: certSha(signer), minimum, region: "neutral", approval });
writeFileSync(join(work, "age-classes.json"), JSON.stringify({ schema: "awai.android.age-classes.v1", classes: [row(APP, "app-apk", "13-17", "https://repo.awai.test/approval"),
  row(APP, "other-app-apk", "13-17", "https://repo.awai.test/approval"), row(OTHERS[0], "app-apk", "under-13", null)] }));
// The Home of this checkout, with the same throwaway trust and the same signer as the Store, and that table.
if (!existsSync(join(out, "home.apk"))) {
  publishBuild("home.build-vm-trust", ["--home-only", "--skip-cljs", "--version", String(STORE_VERSION), "--sdk", sdk, "--java", join(process.env.JAVA_HOME!, "bin"), "--out", join(work, "home"),
    "--age-classes", join(work, "age-classes.json"), "--key-list", join(keys, "list"), "--catalog-keystore", p12("catalog"), "--catalog-key-alias", "test", "--catalog-pass-env", "AWAI_TEST_PASS",
    "--keystore", p12("store-apk"), "--key-alias", "test", "--keystore-pass-env", "AWAI_TEST_PASS"]);
  copyFileSync(join(work, "home", `home-v${STORE_VERSION}.apk`), join(out, "home.apk"));
}
// Runs in Home's page and links a throwaway wallet, the way a phone would: the account that an age belongs to.
writeFileSync(join(work, "link-entry.js"), `import "./buffer.js";
import { deviceDid, saveSession, loadSession } from ${JSON.stringify(join(root, "otehon/shell/src/identity/device.js"))};
import { createLinkRequest } from ${JSON.stringify(join(root, "otehon/shell/src/identity/link.js"))};
import { randomWallet, walletResponse } from ${JSON.stringify(join(root, "otehon/shell/test/signers.js"))};
globalThis.awaiTestLink = async () => { const did = await deviceDid(), now = Date.now(); const { request } = await createLinkRequest(did, now);
  await saveSession(request, walletResponse(randomWallet(), request, now)); return JSON.stringify(await loadSession(did)); };`);
writeFileSync(join(work, "buffer.js"), `globalThis.Buffer = { from: (b) => ({ toString: () => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("") }) };`);
run(join(root, "otehon/shell/node_modules/.bin/esbuild"), [join(work, "link-entry.js"), "--bundle", "--format=iife", "--target=es2022", `--outfile=${join(out, "link.js")}`], join(root, "otehon/shell"));

/** A signed catalog in the published form (raw text and signature). The class of the app travels in its entry. */
function catalog(revision: number, app: { file: string; version: number; signer: string }, signer = "catalog", minimumAge: string | null = "13-17"): string {
  const entry = (id: string, file: string, versionCode: number, signedBy: string) => ({ id, name: id, description: "AWAI-4261 test", publisher: "Awai Network LLC", versionCode, versionName: `${versionCode}.0`,
    artifacts: [{ platform: "android", runtime: "android", kind: "apk", asset: `packages/${ASSET[id]}.apk`, bytes: statSync(file).size, sha256: fileSha(file), signerSha256: certSha(signedBy) }] });
  const raw = JSON.stringify({ schema: "itonami.store.bundled.v1", revision, expiresAt: Math.floor((earliest + 30 * DAY) / 1000),
    apps: [entry("network.awai.store", join(out, "store.apk"), STORE_VERSION, "store-apk"), { ...entry(APP, app.file, app.version, app.signer), ...(minimumAge === null ? {} : { minimumAge }) }, ...OTHERS.map((p) => ({ ...entry(p, others[p], 1, "app-apk"), minimumAge: "under-13" }))] });
  const base = join(work, `catalog-${revision}-${signer}-${minimumAge}`);
  writeFileSync(`${base}.json`, raw);
  if (!existsSync(join(work, "SignCatalog.class"))) run("javac", ["-d", work, "android/SignCatalog.java"]);
  run("java", ["-cp", work, "SignCatalog", p12(signer), `${base}.json`, `${base}.der`, `${base}.sig`, "test", "AWAI_TEST_PASS"]);
  return JSON.stringify({ raw, signature: readFileSync(`${base}.sig`).toString("base64") });
}

/** The repository as the release procedure makes it: fdroid update, then fdroid signindex with the repository key. */
function repository(name: string, apks: string[]): string {
  const dir = join(work, `fdroid-${name}`);
  mkdirSync(join(dir, "repo"), { recursive: true });
  mkdirSync(join(dir, "metadata"), { recursive: true });
  writeFileSync(join(dir, "config.yml"), [`sdk_path: ${sdk}`, `repo_url: https://${HOST}/pc/repo`, "repo_name: AWAI-4261 test", "repo_description: Throwaway repository.", "repo_keyalias: test",
    `keystore: ${p12("repo")}`, "keystorepass: {env: AWAI_TEST_PASS}", "keypass: {env: AWAI_TEST_PASS}", ""].join("\n"), { mode: 0o600 });
  for (const [file, pkg, version] of apks.map((a) => a.split("|"))) {
    copyFileSync(file, join(dir, "repo", `${pkg}_${version}.apk`));
    writeFileSync(join(dir, "metadata", `${pkg}.yml`), `Name: ${pkg}\nLicense: Apache-2.0\nCategories:\n  - System\nSummary: Test\n`);
  }
  run("fdroid", ["update", "--nosign"], dir);
  run("fdroid", ["signindex"], dir);
  return join(dir, "repo");
}
const rest = OTHERS.map((p) => `${others[p]}|${p}|1`);
const good = repository("good", [`${v1}|${APP}|1`, `${v2}|${APP}|2`, ...rest]);
const before = repository("before", [`${v1}|${APP}|1`, ...rest]);
const swapped = repository("other-signer", [`${v3}|${APP}|3`, ...rest]);
const REV = 1000;
const goodCatalog = catalog(REV + 1, { file: v2, version: 2, signer: "app-apk" });

const cases: Record<string, unknown>[] = [];
function add(name: string, expect: Record<string, unknown>, envelope: string, repo: string, change?: (dir: string) => void) {
  const dir = join(out, "cases", name, "pc/repo");
  mkdirSync(dir, { recursive: true });
  cpSync(repo, dir, { recursive: true });
  writeFileSync(join(dir, "catalog-envelope.json"), envelope);
  change?.(dir);
  cases.push({ name, ...expect });
}
/** Signs entry.json again after changing it. */
function resign(dir: string, signer: string, edit: (entry: any) => void = () => {}) {
  const at = join(work, `entry-${sha(dir).slice(0, 8)}`);
  mkdirSync(at, { recursive: true });
  run("unzip", ["-o", "-q", join(dir, "entry.jar"), "entry.json", "-d", at]);
  const entry = JSON.parse(readFileSync(join(at, "entry.json"), "utf8"));
  edit(entry);
  writeFileSync(join(at, "entry.json"), JSON.stringify(entry));
  run("jar", ["--create", "--no-manifest", "--file", join(at, "entry.jar"), "-C", at, "entry.json"]);
  run("jarsigner", ["-keystore", p12(signer), "-storetype", "PKCS12", "-storepass:env", "AWAI_TEST_PASS", "-digestalg", "SHA-256", "-sigalg", "SHA256withRSA", join(at, "entry.jar"), "test"]);
  copyFileSync(join(at, "entry.jar"), join(dir, "entry.jar"));
}
const flip = (file: string) => { const b = readFileSync(file); b[b.length >> 1] ^= 1; writeFileSync(file, b); };

const V2 = { file: v2, version: 2, signer: "app-apk" };
const refusedFor = (reason: string, more: Record<string, unknown> = {}) => ({ step: "install", refusedBeforeDownload: reason, ...more });
add("catalog-other-key", { step: "catalog", refused: "catalog-signature" }, catalog(REV + 1, V2, "other-catalog"), good);
add("catalog-admitted", { step: "catalog", admitted: true }, goodCatalog, good);
add("catalog-older", { step: "catalog", refused: "catalog-rollback" }, catalog(REV, V2), good);
// Who the person is: nobody, then a child, then somebody of 13 to 17, for whom the approved class is.
add("age-not-set", refusedFor("store_age_not_set"), goodCatalog, good);
add("person-too-young", refusedFor("store_age_too_young", { person: "under-13" }), goodCatalog, good);
add("class-only-proposed", refusedFor("store_age_not_approved", { person: "13-17", app: OTHERS[0] }), goodCatalog, good);
// What the catalog says about the app.
const classes: [string, string | null][] = [["class-missing", null], ["class-lower-than-approved", "under-13"], ["class-unknown", "everyone"]];
for (const [i, [name, stated]] of classes.entries()) {
  const envelope = catalog(REV + 2 + i, V2, "catalog", stated);
  add(`catalog-${name}`, { step: "catalog", admitted: true }, envelope, good);
  add(name, refusedFor("store_age_not_approved"), envelope, good);
}
const signed = JSON.parse(catalog(REV + 5, V2, "catalog", "under-13")) as { raw: string; signature: string };
add("class-changed-after-signing", { step: "catalog", refused: "catalog-signature" }, JSON.stringify({ ...signed, raw: signed.raw.replace('"minimumAge":"under-13"', '"minimumAge":"13-17"') }), good);
add("catalog-class-higher", { step: "catalog", admitted: true }, catalog(REV + 6, V2, "catalog", "18-plus"), good);
add("class-higher-than-this-person", refusedFor("store_age_too_young"), catalog(REV + 6, V2, "catalog", "18-plus"), good);
const lastCatalog = catalog(REV + 7, V2);
add("catalog-class-approved", { step: "catalog", admitted: true }, lastCatalog, good);
add("repository-other-key", { step: "install", refused: "wrong F-Droid repository signer" }, lastCatalog, good, (d) => resign(d, "other-repo"));
add("index-older-than-allowed", { step: "install", refused: "repository timestamp outside allowed window" }, lastCatalog, good, (d) => {
  const index = JSON.parse(readFileSync(join(d, "index-v2.json"), "utf8"));
  index.repo.timestamp = earliest - DAY;
  writeFileSync(join(d, "index-v2.json"), JSON.stringify(index));
  resign(d, "repo", (e) => { e.timestamp = earliest - DAY; e.index.size = statSync(join(d, "index-v2.json")).size; e.index.sha256 = fileSha(join(d, "index-v2.json")); });
});
add("index-before-this-version", { step: "install", refused: "No value for" }, lastCatalog, before, (d) => copyFileSync(v2, join(d, `${APP}_2.apk`)));
add("index-changed", { step: "install", refused: "index digest differs" }, lastCatalog, good, (d) => {
  const text = readFileSync(join(d, "index-v2.json"), "utf8");
  writeFileSync(join(d, "index-v2.json"), text.replace("Throwaway", "Throwawax"));
});
add("apk-changed", { step: "install", refused: "APK digest differs" }, lastCatalog, good, (d) => flip(join(d, `${APP}_2.apk`)));
add("good", { step: "install", updatesTo: 2 }, lastCatalog, good);
add("approved-app-installs", { step: "install", updatesTo: 2, removeFirst: true }, lastCatalog, good);
add("catalog-names-other-signer", { step: "catalog", admitted: true }, catalog(REV + 8, { file: v3, version: 3, signer: "other-app-apk" }), swapped);
add("apk-other-signer", { step: "install", refused: "fdroid-update-identity" }, catalog(REV + 8, { file: v3, version: 3, signer: "other-app-apk" }), swapped);

// Home's own check, called directly: android/tests/account-profile/AgeClassInstrumentation.java with these catalogs as its files.
{
  const at = join(work, "age-test");
  mkdirSync(join(at, "assets"), { recursive: true });
  const put = (name: string, envelope: string) => { const e = JSON.parse(envelope); writeFileSync(join(at, "assets", `${name}.json`), e.raw); writeFileSync(join(at, "assets", `${name}.sig`), Buffer.from(e.signature, "base64")); };
  put("good", lastCatalog);
  writeFileSync(join(at, "assets/other-key.sig"), Buffer.from(JSON.parse(catalog(REV + 7, V2, "other-catalog")).signature, "base64"));
  for (const [name, stated] of [["missing", null], ["lower", "under-13"], ["unknown", "everyone"], ["higher", "18-plus"]] as [string, string | null][]) put(name, catalog(REV + 7, V2, "catalog", stated));
  const classes = join(work, "home", `home-v${STORE_VERSION}`, "classes");
  run("javac", ["--release", "8", "-Xlint:-options", "-encoding", "UTF-8", "-cp", `${jar}:${classes}`, "-d", at, "android/tests/account-profile/AgeClassInstrumentation.java"]);
  run(join(tools, "d8"), ["--min-api", "33", "--lib", jar, "--classpath", classes, "--output", at, join(at, "network/awai/home/AgeClassInstrumentation.class")]);
  writeFileSync(join(at, "m.xml"), `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="test.awai.ageclass" android:versionCode="1" android:versionName="1.0">
<uses-sdk android:minSdkVersion="33" android:targetSdkVersion="37"/><application android:label="AWAI-4261 age class test"/>
<instrumentation android:name="network.awai.home.AgeClassInstrumentation" android:targetPackage="network.awai.home"/></manifest>`);
  run(join(tools, "aapt2"), ["link", "-I", jar, "--manifest", join(at, "m.xml"), "-A", join(at, "assets"), "-o", join(at, "raw.apk")]);
  run("jar", ["--update", "--no-manifest", "--file", join(at, "raw.apk"), "-C", at, "classes.dex"]);
  run(join(tools, "zipalign"), ["-f", "4", join(at, "raw.apk"), join(at, "aligned.apk")]);
  run(join(tools, "apksigner"), ["sign", "--ks", p12("store-apk"), "--ks-key-alias", "test", "--ks-pass", "env:AWAI_TEST_PASS", "--key-pass", "env:AWAI_TEST_PASS", "--out", join(out, "age-test.apk"), join(at, "aligned.apk")]);
}

writeFileSync(join(out, "fixture.json"), JSON.stringify({ app: APP, host: HOST, config, storeSha256: fileSha(join(out, "store.apk")), homeSha256: fileSha(join(out, "home.apk")), apk: { v1: fileSha(v1), v2: fileSha(v2), v3: fileSha(v3) }, cases }, null, 2));
console.log(`fixture ready: ${cases.length} cases`);
