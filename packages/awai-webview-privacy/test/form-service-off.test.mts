// Needs a JDK (JAVA_HOME or PATH). No device, no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const pkg = join(import.meta.dirname, "..");
const root = join(pkg, "../..");
const source = join(pkg, "android/network/awai/webview/FormServiceOff.java");
const bin = (name: string) => (process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", name) : name);

function inTemp(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "awai-webview-privacy-"));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the rule sends only the form service to a closed port, and does nothing where WebView cannot", () => inTemp((out) => {
  const stubs = join(pkg, "test/stubs/androidx/webkit");
  execFileSync(bin("javac"), ["--release", "8", "-Xlint:-options", "-d", out, source, join(pkg, "test/FormServiceOffTest.java"), ...readdirSync(stubs).map((f) => join(stubs, f))]);
  const said = execFileSync(bin("java"), ["-cp", out, "network.awai.webview.FormServiceOffTest"], { encoding: "utf8" });
  assert.equal(said.match(/^ok /gm)?.length, 7, said);
}));

test("the source compiles against the androidx.webkit library that the Store ships", () => inTemp((out) => {
  execFileSync(bin("javac"), ["--release", "8", "-Xlint:-options", "-cp", join(root, "android/store/http-libs/webkit-1.14.0-classes.jar"), "-d", out, source], { stdio: "pipe" });
}));

// Files with a WebView that need no rule, and why. A new one is added here only with a reason.
const NO_RULE: Record<string, string> = {
  "android/shirohan/src/network/itonami/shirohan/ShirohanActivity.java": "its manifest asks for no INTERNET permission",
  "android/desktop/pc-ab-device/osdk/web-check-shell/src/network/awai/webcheck/Main.java": "a test shell for virtual devices; it reports what a page asks for",
};

test("every WebView that an app in this repository creates comes after the rule", () => {
  const files = execFileSync("git", ["ls-files", "android", "apps", "dapps", "otehon", "packages"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n").filter((f) => /\.(java|kt)$/.test(f) && !/\/tests?\//.test(f));
  const seen = new Set<string>();
  for (const f of files) {
    const code = readFileSync(join(root, f), "utf8");
    // Java: new WebView(...). Kotlin: = WebView(...).
    const at = code.search(/\bnew WebView\(|[=(,]\s*WebView\(/);
    if (at < 0) continue;
    seen.add(f);
    if (NO_RULE[f]) continue;
    const rule = code.lastIndexOf("FormServiceOff.apply();", at);
    assert.ok(rule >= 0 && !code.slice(rule, at).includes("\n    }\n"), `${f}: call FormServiceOff.apply() right before its WebView, or give a reason in NO_RULE`);
  }
  for (const f of Object.keys(NO_RULE)) assert.ok(seen.has(f), `${f}: no WebView there any more`);
  assert.ok(seen.has("android/shared/src/network/awai/platform/HostActivity.java"));
  assert.doesNotMatch(readFileSync(join(root, "android/shirohan/AndroidManifest.xml"), "utf8"), /permission\.INTERNET/);
});

test("every Tauri app in this repository with INTERNET sets the rule before Tauri creates the WebView", () => {
  // Tauri creates the WebView in the onCreate of its own activity, in generated code.
  const mains = execFileSync("git", ["ls-files", "apps", "dapps", "otehon"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n").filter((f) => f.endsWith("/src/main/AndroidManifest.xml") && /permission\.INTERNET"(?![^>]*tools:node="remove")/.test(readFileSync(join(root, f), "utf8")));
  assert.ok(mains.length >= 3, mains.join());
  for (const m of mains) {
    const app = m.slice(0, -"/src/main/AndroidManifest.xml".length);
    const kt = execFileSync("git", ["ls-files", `${app}/src/main/java`], { cwd: root, encoding: "utf8" }).split("\n").find((f) => f.endsWith("/MainActivity.kt"));
    assert.ok(kt, `${app}: no MainActivity.kt`);
    const code = readFileSync(join(root, kt), "utf8"), gradle = readFileSync(join(root, app, "build.gradle.kts"), "utf8");
    const rule = code.indexOf("FormServiceOff.apply()"), create = code.indexOf("super.onCreate(");
    assert.ok(rule >= 0 && create > rule, `${kt}: call FormServiceOff.apply() before super.onCreate()`);
    assert.match(gradle, /java\.srcDir\("[./]*\/packages\/awai-webview-privacy\/android"\)/, app);
    assert.match(gradle, /implementation\("androidx\.webkit:webkit:/, app);
  }
});

test("every app built on HostActivity carries the rule and its library", () => {
  const build = readFileSync(join(root, "android/build.py"), "utf8");
  assert.match(build, /\n {8}libraries = host_libraries\(online_store\)\n {8}sources \+= .*packages\/awai-webview-privacy\/android/);
  const names = execFileSync("python3", ["-c", [
    "import importlib.util",
    "spec=importlib.util.spec_from_file_location('build','android/build.py')",
    "b=importlib.util.module_from_spec(spec); spec.loader.exec_module(b)",
    "print([p.name for p in b.host_libraries()], len(b.host_libraries(True)))",
  ].join("\n")], { cwd: root, encoding: "utf8" });
  assert.equal(names.trim(), "['webkit-1.14.0-classes.jar'] 5");
});

// The next Home reaches images through these files. Home 26 was in them before the device check existed.
const HOME_BEFORE_CHECK = "f0110423fc70ddb353ba5f1729a17e67bd191a4e15845d968b81a4bda996b3b4";
type Checked = { id?: string; sha256?: string; complete?: boolean; webLog?: unknown[]; network?: { expected?: string; packetsLeft?: number | null } };
const quiet = (apps: Checked[], sha256: string) => apps.some((a) => a.id === "network.awai.home/contacts-nobody" && a.sha256 === sha256 && a.complete === true
  && !!a.webLog?.length && a.network?.expected === "none" && a.network.packetsLeft === 0);

test("a Home that goes into an image was seen on a device to contact nobody", () => {
  for (const lock of ["lock-7735hs.json", "lock-vm-arm64.json"]) {
    const { sha256 } = JSON.parse(readFileSync(join(root, "android/desktop/mainline-standard-apps", lock), "utf8")).home as { sha256: string };
    if (sha256 === HOME_BEFORE_CHECK) continue;
    const record = `docs/evidence/home-contacts-nobody/${sha256}.json`;
    assert.ok(existsSync(join(root, record)), `${lock}: run home-check-plan.json for this AwaiHome.apk with cuttlefish-app-check and commit its results.json as ${record}`);
    assert.ok(quiet(JSON.parse(readFileSync(join(root, record), "utf8")).apps, sha256), `${record}: no passing result for this APK`);
  }
  const good: Checked = { id: "network.awai.home/contacts-nobody", sha256: "a", complete: true, webLog: [{}], network: { expected: "none", packetsLeft: 0 } };
  assert.equal(quiet([good], "a"), true);
  for (const bad of [{ sha256: "b" }, { complete: false }, { webLog: [] }, { network: { expected: "none", packetsLeft: 2 } }, { network: { expected: "none", packetsLeft: null } }]) assert.equal(quiet([{ ...good, ...bad }], "a"), false, JSON.stringify(bad));
});
