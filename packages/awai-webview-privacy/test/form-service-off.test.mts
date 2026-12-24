// Needs a JDK (JAVA_HOME or PATH). No device, no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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

test("the online Store applies the rule before its page is created", () => {
  const app = readFileSync(join(root, "android/store/online-src/network/awai/platform/StoreOnlineApplication.java"), "utf8");
  assert.match(app, /onActivityPreCreated\([^)]*\) \{\s*if \(activity instanceof HostActivity\) FormServiceOff\.apply\(\);/);
  const build = readFileSync(join(root, "android/build.py"), "utf8");
  assert.match(build, /if online_store:\n(?: {12}.*\n)*? {12}.*packages\/awai-webview-privacy\/android/);
});
