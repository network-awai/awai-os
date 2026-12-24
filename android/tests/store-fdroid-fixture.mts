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
if (!existsSync(join(out, "store.apk"))) {
  // android/build.py runs only through its sign-publish Action; store.build-vm-trust is the subset for throwaway trust.
  const publish = (...a: string[]) => JSON.parse(run("node", ["--no-warnings", "android/desktop/pc-ab-device/osdk/sign-publish.mts", ...a, "--audit", join(work, "audit.jsonl")]));
  const checked = publish("validate", "--action", "script", "--spec", "store.build-vm-trust", "--build", "1796450148", "--args", JSON.stringify(["--store-only", "--skip-cljs", "--in-repo-yotei", "--version", String(STORE_VERSION),
    "--sdk", sdk, "--java", join(process.env.JAVA_HOME!, "bin"), "--out", join(work, "store"), "--fdroid-update-config", join(work, "fdroid-update.json"), "--vm-tls-ca", pem("ca.pem"), "--key-list", join(keys, "list"),
    "--catalog-keystore", p12("catalog"), "--catalog-key-alias", "test", "--catalog-pass-env", "AWAI_TEST_PASS", "--keystore", p12("store-apk"), "--key-alias", "test", "--keystore-pass-env", "AWAI_TEST_PASS"]));
  publish("execute", "--run", checked.runId, "--receipt", checked.receipt);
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

// The Store asks Home whether a reviewed age rule covers this exact app, version and digest. Home has no such rule for any app
// of the repository (AccountEligibility.REVIEWED_TARGETS is empty), so the real answer is always a refusal; the case
// "no-reviewed-rule" shows it. This stand-in answers for the test apps only, so that the checks behind that gate can be reached.
{
  const at = join(work, "eligibility");
  mkdirSync(at, { recursive: true });
  const allowed = [[v2, 2], [v3, 3]].map(([file, version]) => `"${APP}/INSTALL/${version}/${fileSha(String(file))}"`).join(", ");
  writeFileSync(join(at, "Rules.java"), `package test.awai.eligibility;
public final class Rules extends android.content.ContentProvider {
  private static final java.util.List<String> ALLOWED = java.util.Arrays.asList(${allowed});
  @Override public boolean onCreate() { return true; }
  @Override public android.os.Bundle call(String method, String id, android.os.Bundle t) {
    android.os.Bundle b = new android.os.Bundle();
    b.putString("decision", ALLOWED.contains(id + "/" + t.getString("action") + "/" + t.getLong("version") + "/" + t.getString("digest")) ? "ALLOW" : "UNCLASSIFIED");
    return b;
  }
  @Override public String getType(android.net.Uri u) { return null; }
  @Override public android.database.Cursor query(android.net.Uri u, String[] p, String s, String[] a, String o) { return null; }
  @Override public android.net.Uri insert(android.net.Uri u, android.content.ContentValues v) { return null; }
  @Override public int update(android.net.Uri u, android.content.ContentValues v, String s, String[] a) { return 0; }
  @Override public int delete(android.net.Uri u, String s, String[] a) { return 0; }
}
`);
  writeFileSync(join(at, "m.xml"), `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="test.awai.eligibility" android:versionCode="1" android:versionName="1.0">
<uses-sdk android:minSdkVersion="33" android:targetSdkVersion="37"/><application android:label="AWAI-4261 test rules"><provider android:name=".Rules" android:authorities="network.awai.home.eligibility" android:exported="true"/></application></manifest>`);
  run("javac", ["-source", "17", "-target", "17", "-classpath", jar, "-d", at, join(at, "Rules.java")]);
  run(join(tools, "d8"), ["--min-api", "33", "--lib", jar, "--output", at, join(at, "test/awai/eligibility/Rules.class")]);
  run(join(tools, "aapt2"), ["link", "-I", jar, "--manifest", join(at, "m.xml"), "-o", join(at, "raw.apk")]);
  run("jar", ["--update", "--no-manifest", "--file", join(at, "raw.apk"), "-C", at, "classes.dex"]);
  run(join(tools, "zipalign"), ["-f", "4", join(at, "raw.apk"), join(at, "aligned.apk")]);
  run(join(tools, "apksigner"), ["sign", "--ks", p12("app-apk"), "--ks-key-alias", "test", "--ks-pass", "env:AWAI_TEST_PASS", "--key-pass", "env:AWAI_TEST_PASS", "--out", join(out, "eligibility.apk"), join(at, "aligned.apk")]);
}

/** A signed catalog in the published form (raw text and signature). */
function catalog(revision: number, app: { file: string; version: number; signer: string }, signer = "catalog"): string {
  const entry = (id: string, file: string, versionCode: number, signedBy: string) => ({ id, name: id, description: "AWAI-4261 test", publisher: "Awai Network LLC", versionCode, versionName: `${versionCode}.0`,
    artifacts: [{ platform: "android", runtime: "android", kind: "apk", asset: `packages/${ASSET[id]}.apk`, bytes: statSync(file).size, sha256: fileSha(file), signerSha256: certSha(signedBy) }] });
  const raw = JSON.stringify({ schema: "itonami.store.bundled.v1", revision, expiresAt: Math.floor((earliest + 30 * DAY) / 1000),
    apps: [entry("network.awai.store", join(out, "store.apk"), STORE_VERSION, "store-apk"), entry(APP, app.file, app.version, app.signer), ...OTHERS.map((p) => entry(p, others[p], 1, "app-apk"))] });
  const base = join(work, `catalog-${revision}-${signer}`);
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

add("catalog-other-key", { step: "catalog", refused: "catalog-signature" }, catalog(REV + 1, { file: v2, version: 2, signer: "app-apk" }, "other-catalog"), good);
add("catalog-admitted", { step: "catalog", admitted: true }, goodCatalog, good);
add("catalog-older", { step: "catalog", refused: "catalog-rollback" }, catalog(REV, { file: v2, version: 2, signer: "app-apk" }), good);
add("no-reviewed-rule", { step: "install", refusedBeforeDownload: "store_catalog_or_publisher_invalid" }, goodCatalog, good);
add("repository-other-key", { step: "install", refused: "wrong F-Droid repository signer" }, goodCatalog, good, (d) => resign(d, "other-repo"));
add("index-older-than-allowed", { step: "install", refused: "repository timestamp outside allowed window" }, goodCatalog, good, (d) => {
  const index = JSON.parse(readFileSync(join(d, "index-v2.json"), "utf8"));
  index.repo.timestamp = earliest - DAY;
  writeFileSync(join(d, "index-v2.json"), JSON.stringify(index));
  resign(d, "repo", (e) => { e.timestamp = earliest - DAY; e.index.size = statSync(join(d, "index-v2.json")).size; e.index.sha256 = fileSha(join(d, "index-v2.json")); });
});
add("index-before-this-version", { step: "install", refused: "No value for" }, goodCatalog, before, (d) => copyFileSync(v2, join(d, `${APP}_2.apk`)));
add("index-changed", { step: "install", refused: "index digest differs" }, goodCatalog, good, (d) => {
  const text = readFileSync(join(d, "index-v2.json"), "utf8");
  writeFileSync(join(d, "index-v2.json"), text.replace("Throwaway", "Throwawax"));
});
add("apk-changed", { step: "install", refused: "APK digest differs" }, goodCatalog, good, (d) => flip(join(d, `${APP}_2.apk`)));
add("good", { step: "install", updatesTo: 2 }, goodCatalog, good);
add("catalog-names-other-signer", { step: "catalog", admitted: true }, catalog(REV + 2, { file: v3, version: 3, signer: "other-app-apk" }), swapped);
add("apk-other-signer", { step: "install", refused: "fdroid-update-identity" }, catalog(REV + 2, { file: v3, version: 3, signer: "other-app-apk" }), swapped);

writeFileSync(join(out, "fixture.json"), JSON.stringify({ app: APP, host: HOST, config, storeSha256: fileSha(join(out, "store.apk")), apk: { v1: fileSha(v1), v2: fileSha(v2), v3: fileSha(v3) }, cases }, null, 2));
console.log(`fixture ready: ${cases.length} cases`);
