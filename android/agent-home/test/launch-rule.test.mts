// AWAI-181: one rule decides whether an app opens from Home, whichever way it is started.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const read = (name: string) => fs.readFileSync(file(name), "utf8");
const shared = "../../shared/src/network/awai/platform/";
const home = "../../home/src/network/awai/home/";

test("the three age groups, not declared and unreadable, for each kind of app", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "launch-rule-"));
  try {
    execFileSync("javac", ["--release", "17", "-encoding", "UTF-8", "-d", dir, file(shared + "LaunchRule.java"), file("java/LaunchRuleCases.java")]);
    assert.equal(execFileSync("java", ["-cp", dir, "network.awai.platform.LaunchRuleCases"], { encoding: "utf8" }).trim(), "OK");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every place in Home that opens another app's launcher screen asks the rule first", () => {
  const host = read(shared + "HostActivity.java");
  const launch = host.slice(host.indexOf("private void launchPackage("), host.indexOf("private void recordInstalled("));
  assert.ok(launch.indexOf("AccountGate.launch(this,id)") > 0 && launch.indexOf("AccountGate.launch(this,id)") < launch.indexOf("startActivity("));
  // The only launcher intents of the shared host are the one above and the icon lookup, which starts nothing.
  assert.equal(host.split("getLaunchIntentForPackage(").length - 1, 2);
  const session = read(shared + "SessionLaunch.java");
  assert.ok(session.indexOf("!AccountGate.canLaunch(home, pkg)) { reply") < session.indexOf("home.startActivity("));
  const bridge = read(home + "SessionBridge.java");
  assert.ok(bridge.indexOf("AccountGate.launch(owner, pkg)") > 0 && bridge.indexOf("AccountGate.launch(owner, pkg)") < bridge.indexOf("SessionLaunch.start("));
});

test("the browser button of Home opens a browser with a field for the address or the one the person chose, and the rule is asked", () => {
  const host = read(shared + "HostActivity.java"), dock = read(shared + "DockApps.java");
  const button = host.slice(host.indexOf("public void launchCategory("), host.indexOf("public void chooseHome("));
  assert.match(button, /String app=DockApps\.target\(HostActivity\.this,category\);\s*try\{if\(app==null\)throw new SecurityException\(\);launchPackage\(app\);\}catch/);
  // A browser's start screen does not declare the default category, so a search for CATEGORY_APP_BROWSER with MATCH_DEFAULT_ONLY finds nothing.
  assert.match(dock, /"browser"\.equals\(category\) \? new Intent\(Intent\.ACTION_VIEW, Uri\.fromParts\("http", "", null\)\)\.addCategory\(Intent\.CATEGORY_BROWSABLE\)/);
  assert.ok(!dock.includes("CATEGORY_APP_BROWSER"));
  const target = dock.slice(dock.indexOf("static String target("), dock.indexOf("private static boolean app("));
  assert.match(target, /resolveActivity\(question, PackageManager\.MATCH_DEFAULT_ONLY\)/);
  // A browser that is missing or switched off has no start screen for this question.
  assert.match(target, /LaunchRule\.browser\(app, packages\.getLaunchIntentForPackage\(LaunchRule\.BASE_BROWSER\) != null\)/);
  assert.ok(!button.includes("startActivity("), "only launchPackage starts the app, after the rule");
});

test("a changed age group or account never leaves the old answer behind", () => {
  const preferences = read(home + "AccountPreferences.java");
  assert.ok(preferences.indexOf("LaunchAge.forget();") > 0 && preferences.indexOf("LaunchAge.forget();") < preferences.indexOf("change.apply()"));
  const setup = read(home + "SetupPlatform.java");
  // The PC and the phone each have their own record of the linked account, and each its own way to unlink.
  assert.equal([...setup.matchAll(/"relink"\.equals\(action\)[^\n]*\n\s*LaunchAge\.forget\(\);/g)].length, 2);
  const linked = setup.slice(setup.indexOf("static boolean linked("), setup.indexOf("public static JSONObject pcSnapshot("));
  for (const record of ["pc-setup-v1", "android-setup-v1"]) assert.ok(linked.includes(record), record);
});

test("the system's bar asks the same rule, and only the platform and the recents component may ask", () => {
  assert.match(read("../../build.py"), /home\.LaunchRuleProvider" android:authorities="network\.awai\.home\.launch" android:exported="true" android:permission="android\.permission\.MANAGE_ACTIVITY_TASKS"/);
  const provider = read(home + "LaunchRuleProvider.java");
  assert.match(provider, /AccountGate\.launch\(context, id\)/);
  assert.deepEqual([...provider.matchAll(/answer\.put\w+\("(\w+)"/g)].map((m) => m[1]), ["open", "message"]);
});

test("a person without an account is led to the account step of the setup, and no accountless age path exists", () => {
  assert.match(read("../../client/client.js"), /window\.awaiLinkAccount=\(\)=>\{if\(mode!=='home'\|\|!setup\.canLinkAccount\(\)\)return false;setup\.openAccountLink\(\);return true;\};/);
  assert.match(read(home + "HomeActivity.java"), /if \(LaunchAge\.settled\(this\)\) \{ showAccountPreferences\(null\); return; \}/);
  assert.match(read(home + "HomeActivity.java"), /evaluateJavascript\("window\.awaiRefresh\?\.\(\);window\.awaiLinkAccount\?\.\(\)"/);
  assert.match(read(home + "ClosedApp.java"), /!LaunchAge\.linked\(context\) \? "home_closed_link"/);
  assert.doesNotMatch(read(home + "AccountProfile.java"), /\bDEVICE\b|counted\(|state\(/);
  assert.doesNotMatch(read(home + "AccountPreferences.java"), /openDevice|DEVICE_ONLY|DEVICE_REMOVE/);
  assert.match(read(home + "AccountEligibilityProvider.java"), /AccountProfile\.load\(context, key\)/);
  assert.match(read(shared + "AccountGate.java"), /LaunchRule\.decide\(listed, inSystemImage\(context, id\), approvedMinimum\(context, id\), declaredAge\.now\(context\)\)/);
  for (const values of ["values", "values-ja"]) {
    const xml = read(["..", "..", "home", "res", values, "strings.xml"].join("/"));
    for (const name of ["home_closed_link", "home_closed_ended", "home_link_ended_title", "home_link_ended"])
      assert.match(xml, new RegExp(`<string name="${name}">[^<]+</string>`), `${values} ${name}`);
    assert.doesNotMatch(xml, /home_closed_age|home_closed_lock/, `${values} must not offer accountless age selection`);
  }
});

test("each closed app is explained in one sentence, in Japanese and English", () => {
  const names = [...read(home + "ClosedApp.java").matchAll(/"(home_closed_\w+)"/g)].map((m) => m[1]);
  assert.equal(new Set(names).size, 13);
  for (const values of ["values", "values-ja"]) {
    const xml = read(`../../home/res/${values}/strings.xml`);
    for (const name of names) assert.match(xml, new RegExp(`<string name="${name}">[^<]+</string>`), `${values} ${name}`);
  }
});

test("the age group during a slow, an overtaken and a failed read, and after the end of a link", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "launch-age-"));
  const stubs = file("java/launch-age/");
  try {
    execFileSync("javac", ["--release", "17", "-encoding", "UTF-8", "-d", dir, "-sourcepath", stubs, file(shared + "LaunchRule.java"), file(home + "LaunchAge.java"),
      path.join(stubs, "network", "awai", "home", "LaunchAgeCases.java")]);
    assert.equal(execFileSync("java", ["-cp", dir, "network.awai.home.LaunchAgeCases"], { encoding: "utf8", timeout: 60_000 }).trim(), "OK");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the calendar added from the Store opens from Home and from the Store, and only the reviewed file does", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calendar-"));
  const stubs = file("java/calendar/");
  try {
    execFileSync("javac", ["--release", "17", "-encoding", "UTF-8", "-d", dir, "-sourcepath", stubs,
      ...["AccountGate", "AgeClasses", "Integrity", "LaunchRule"].map((name) => file(`${shared}${name}.java`)),
      path.join(stubs, "network", "awai", "platform", "CalendarCases.java")]);
    assert.equal(execFileSync("java", ["-cp", dir, "network.awai.platform.CalendarCases"], { encoding: "utf8", timeout: 60_000 }).trim(), "OK");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a tap during the first read says that Home is reading, and opens the app only through the rule", () => {
  const provider = read(home + "LaunchRuleProvider.java");
  assert.match(provider, /reading \? ClosedApp\.READING : ClosedApp\.sentence\(context, why\)/);
  const late = provider.slice(provider.indexOf("void open(Context context)"));
  assert.ok(late.indexOf("AccountGate.launch(context, id)") > 0 && late.indexOf("AccountGate.launch(context, id)") < late.indexOf("startActivity("));
  assert.match(late, /LATE_LIMIT_MS \|\| !HostAccountProvider\.unlocked\(context\)\) return;/);
  assert.match(provider, /new IntentFilter\(Intent\.ACTION_USER_PRESENT\), Context\.RECEIVER_EXPORTED/);
});

test("a person waits longer for the account than an app may, and a failed check keeps the choices", () => {
  const host = read(home + "HostAccountProvider.java");
  assert.match(host, /CALLER_WAIT_SECONDS = 5, PATIENT_WAIT_SECONDS = 20/);
  const preferences = read(home + "AccountPreferences.java");
  assert.equal(preferences.split("HostAccountProvider.patientProfileKey(activity)").length - 1, 2);
  assert.doesNotMatch(preferences, /HostAccountProvider\.profileKey/);
  assert.match(preferences, /status\.setText\(t\(Text\.CHECK_FAILED\)\);\s*enable\.accept\(true\);/);
});

test("linking in the setup of a PC asks for the age group at once", () => {
  assert.match(read(shared + "HostActivity.java"), /moved && \("link-after-setup"\.equals\(action\) \|\| \(pc && "linked"\.equals\(action\)\)\)\)[^\n]*\s*runOnUiThread\(\(\) -> showAccountPreferences\(null\)\);/);
});
