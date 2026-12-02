// AWAI-3600 (#425): the desktop Native Finish must never leave the user on the
// bare wallpaper. After the reveal animation the HOME start runs from an
// animator callback; if that callback stops (state guard, stalled animator),
// FinishActivity must return to the Finish screen with its visible error,
// without rolling back a completed setup.
//
// Host-only: reads scripts/operator/same-build/inputs/setupwizard-awai.patch.
// Set SETUPWIZARD_SRC to a LineageOS android_packages_apps_SetupWizard clone to
// also apply the patch at the pinned revision used by each Android build script.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const patchPath = join(here, "same-build/inputs/setupwizard-awai.patch");
const FINISH = "app/src/main/java/org/lineageos/setupwizard/FinishActivity.kt";
const BASE = "app/src/main/java/org/lineageos/setupwizard/base/BaseSetupWizardActivity.kt";
const DEVICE_INFO = "app/src/main/java/org/lineageos/setupwizard/system/DeviceInfoActivity.kt";

const patch = readFileSync(patchPath, "utf8");

// New side (context + added lines) of one file's hunks, in order.
function newSide(text, path) {
  const out = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) inside = line.endsWith(` b/${path}`);
    else if (!inside || line.startsWith("+++ ") || line.startsWith("--- ")) continue;
    else if (line.startsWith("@@")) out.push("// @@");
    else if (line.startsWith("+")) out.push(line.slice(1));
    else if (line.startsWith(" ")) out.push(line.slice(1));
    else if (line === "") out.push("");
  }
  return out.join("\n");
}

// Body of `fun name(...)`, by brace matching. A body that runs into the next
// hunk is cut at the hunk marker: only lines present in the patch are checked.
function body(src, name) {
  const start = src.search(new RegExp(`fun ${name}\\(`));
  assert.ok(start >= 0, `fun ${name} is in the patch`);
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src.startsWith("// @@", i)) return src.slice(open + 1, i);
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

function order(text, needles) {
  const at = needles.map((n) => text.indexOf(n));
  at.forEach((i, k) => assert.ok(i >= 0, `missing: ${needles[k]}`));
  return at;
}

// Returns the list of violated invariants; empty means the patch is safe.
function nativeFinishViolations(text) {
  const v = [];
  const src = newSide(text, FINISH);
  const check = (ok, msg) => { if (!ok) v.push(msg); };
  let finishAfter, recover, restore, commit, destroy;
  try {
    finishAfter = body(src, "finishAfterAnimation");
    restore = body(src, "restoreFinish");
    commit = body(src, "commitReveal");
    destroy = body(src, "onDestroy");
    recover = body(src, "recoverNativeFinish");
  } catch (e) {
    v.push(e.message);
    return v;
  }

  // 1. The state guard does not return silently in native mode.
  const guard = finishAfter.match(/if \(!ownsTransition \|\| finishState != FinishState\.ANIMATING[^{]*\{([\s\S]*?)\n        \}/);
  check(guard, "finishAfterAnimation keeps its ownership/state guard");
  if (guard) {
    check(/if \(usesNativeDesktopFinish\) \{\s*recoverNativeFinish\(/.test(guard[1]),
      "native guard recovers the Finish screen instead of returning silently");
  }
  // Every native early return goes through restore/recover; the non-native path is upstream's.
  const nativePart = finishAfter.slice(finishAfter.indexOf("if (!usesNativeDesktopFinish)"));
  check(/if \(!usesNativeDesktopFinish\) \{\s*SetupWizardUtils\.finishSetupWizard\(this\)\s*finishState = FinishState\.FINISHED\s*return\s*\}/.test(nativePart),
    "non-native path still calls finishSetupWizard and marks FINISHED");
  const afterNonNative = nativePart.slice(nativePart.indexOf("}") + 1);
  for (const m of afterNonNative.matchAll(/\n([^\n]*)\n\s*return\n/g)) {
    check(/restoreFinish\(\)|recoverNativeFinish\(/.test(m[1]), `native early return without recovery after: ${m[1].trim()}`);
  }

  // 2. A watchdog covers the asynchronous animator -> HOME hop, native only.
  check(/handler\.removeCallbacks\(revealWatchdog\)/.test(finishAfter.split("\n").slice(0, 3).join("\n")),
    "finishAfterAnimation cancels the watchdog first");
  check(/private val revealWatchdog = Runnable \{ recoverNativeFinish\(/.test(src), "watchdog recovers the Finish screen");
  const post = commit.match(/if \(usesNativeDesktopFinish\) \{[\s\S]*?getDurationScale\(\)[\s\S]*?handler\.postDelayed\(\s*revealWatchdog,/);
  check(post, "commitReveal arms the watchdog only for the native finish, scaled by animator duration scale");
  if (post) check(commit.indexOf("handler.postDelayed") < commit.indexOf("ValueAnimator.ofFloat"), "watchdog is armed before the reveal animator starts");
  check(/REVEAL_WATCHDOG_GRACE_MS = \d{4,}L/.test(src), "watchdog grace is at least one second");
  check(/handler\.removeCallbacks\(revealWatchdog\)/.test(restore), "restoreFinish cancels the watchdog");
  check(/revealAnimator\?\.removeAllListeners\(\)\s*revealAnimator\?\.cancel\(\)/.test(restore),
    "restoreFinish stops the reveal animator without a late HOME callback");
  check(/handler\.removeCallbacksAndMessages\(null\)/.test(destroy), "onDestroy still drops pending callbacks");

  // 3. Recovery is visible, owned, and never rolls back a completed setup.
  check(/if \(!ownsTransition \|\| isFinishing \|\| isDestroyed\) \{\s*return\s*\}/.test(recover),
    "recovery acts only for the owning, live activity");
  const fin = recover.indexOf("FinishState.FINISHED");
  const rest = recover.indexOf("restoreFinish()");
  check(fin >= 0 && rest > fin && /FinishState\.FINISHED\) \{\s*finish\(\)\s*return\s*\}/.test(recover),
    "a FINISHED setup is closed, not restored to NONE");
  check(/showHomeHandoffError\(\)/.test(recover) &&
    /finishError\.visibility = View\.VISIBLE/.test(body(src, "showHomeHandoffError")),
    "recovery shows the visible error");
  check(/finishState = FinishState\.NONE/.test(restore) && /finishButton\.requestFocus\(\)/.test(restore) &&
    /swipeHint\.visibility = View\.VISIBLE/.test(restore), "restoreFinish returns a focused, usable Finish screen");

  // 4. Irreversible order: setup bit and HOME component, then HOME start, then FINISHED.
  const [c, s, f, e, a] = order(afterNonNative, [
    "SetupWizardUtils.completeNativeSetup(this)",
    "super.startActivity(home, null)",
    "finishState = FinishState.FINISHED",
    "SetupWizardUtils.enableStatusBar()",
    "finishAffinity()",
  ]);
  check(c < s && s < f && f < e && e < a, "completion order is setup -> HOME -> FINISHED -> status bar -> finishAffinity");
  check(/\} finally \{\s*finishAffinity\(\)\s*\}/.test(finishAfter), "finishAffinity stays in finally");
  check(/FLAG_ACTIVITY_REQUIRE_DEFAULT/.test(finishAfter), "HOME start still refuses a chooser");
  check(/if \(!isResumed\) \{[^}]*restoreFinish\(\)\s*return\s*\}/.test(finishAfter), "paused activity is restored, not completed");
  check(/catch \(e: RuntimeException\) \{[\s\S]*?showHomeHandoffError\(\)\s*restoreFinish\(\)\s*return/.test(finishAfter),
    "a failed HOME start shows the error and restores");
  check(!/COMPONENT_ENABLED_STATE_ENABLED|USER_SETUP_COMPLETE, 0\)\)|DEVICE_PROVISIONED, 0\)\)/.test(text.split("\n").filter((l) => l.startsWith("+")).join("\n")),
    "no patch line re-enables the wizard HOME or clears the setup bits");
  return v;
}

test("patch is limited to the expected SetupWizard files", () => {
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\//gm)].map((m) => m[1]);
  assert.deepEqual(files, [
    "app/src/main/java/org/lineageos/setupwizard/WelcomeActivity.kt",
    "app/src/main/java/org/lineageos/setupwizard/locale/LocaleActivity.kt",
    "app/src/main/java/org/lineageos/setupwizard/settings/LineageSettingsActivity.kt",
    FINISH,
    "app/src/main/java/org/lineageos/setupwizard/util/SetupWizardUtils.kt",
    "app/src/main/java/org/lineageos/setupwizard/wizardmanager/WizardManager.kt",
    "app/src/main/res/layout/finish_activity.xml",
    "app/src/main/res/values-ja/strings.xml",
    "app/src/main/res/values/strings.xml",
    BASE,
    DEVICE_INFO,
  ]);
});

test("wide non-TV pages make their existing footer actions reachable by keyboard", () => {
  const footer = newSide(patch, BASE);
  assert.match(footer, /screenWidthDp >= 600 && !SetupWizardUtils\.hasLeanback\(this\)/);
  assert.match(footer, /primary\?\.isFocusable = true/);
  assert.match(footer, /secondary\?\.isFocusable = true/);
  assert.match(footer, /firstAction = secondary \?: primary/);
  assert.match(footer, /sud_floating_back_button\s*\)\?\.nextFocusDownId = firstAction\.id/);
  assert.doesNotMatch(footer, /nextFocusForwardId/);
});

test("native finish recovers instead of leaving the wallpaper", () => {
  assert.deepEqual(nativeFinishViolations(patch), []);
});

test("HOME diagnostics distinguish resolution, request and failure", () => {
  const finish = body(newSide(patch, FINISH), "finishAfterAnimation");
  const locations = order(finish, [
    "SetupWizardUtils.completeNativeSetup(this)",
    "homeHandoffTarget(this, home)",
    '"resolved", target',
    "super.startActivity(home, null)",
    '"launch_requested", target',
  ]);
  assert.deepEqual(locations, [...locations].sort((a, b) => a - b));
  assert.match(finish, /recordHomeHandoff\(this, failureStage, target, e\)/);
  const details = newSide(patch, DEVICE_INFO);
  assert.match(details, /lastHomeHandoff\(this\)/);
  assert.match(details, /awai_home_handoff_status/);
});

// Failure paths: each regression must be caught by the checker.
const mutants = {
  "silent guard return (the shipped 1796108160 shape)": ["native guard recovers", (t) =>
    t.replace(/\+            if \(usesNativeDesktopFinish\) \{\n\+                recoverNativeFinish\("unexpected state \$finishState after reveal"\)\n\+            \}\n/, "")],
  "no watchdog": ["arms the watchdog", (t) => t.replace(/\+            handler\.postDelayed\(\n\+                revealWatchdog,/, "+            handler.post(\n+                revealWatchdog,")],
  "watchdog not cancelled on restore": ["restoreFinish cancels the watchdog", (t) => t.replace(/(private fun restoreFinish\(\) \{\n)\+        handler\.removeCallbacks\(revealWatchdog\)\n/, "$1")],
  "FINISHED rolled back to NONE": ["not restored to NONE", (t) => t.replace(/\+        if \(finishState == FinishState\.FINISHED\) \{\n\+            finish\(\)\n\+            return\n\+        \}\n/, "")],
  "recovery without visible error": ["shows the visible error", (t) =>
    t.replace(/("reveal_interrupted"\)\n)\+        showHomeHandoffError\(\)\n/, "$1")],
  "FINISHED before HOME start": ["completion order", (t) => t.replace("+            SetupWizardUtils.completeNativeSetup(this)\n", "+            finishState = FinishState.FINISHED\n+            SetupWizardUtils.completeNativeSetup(this)\n")],
  "wizard HOME re-enabled": ["re-enables the wizard HOME", (t) => t.replace("COMPONENT_ENABLED_STATE_DISABLED)\n+        }", "COMPONENT_ENABLED_STATE_ENABLED)\n+        }")],
};
for (const [name, [expected, mutate]] of Object.entries(mutants)) {
  test(`checker rejects: ${name}`, () => {
    const mutated = mutate(patch);
    assert.notEqual(mutated, patch, "mutation applied");
    const v = nativeFinishViolations(mutated);
    assert.ok(v.some((m) => m.includes(expected)), `expected "${expected}" in ${JSON.stringify(v)}`);
  });
}

const buildScripts = [
  ["same-build/build-inside.sh", /git -C "\$wizard" checkout ([0-9a-f]{40})/],
  ["virtio-dryrun/build-inside.sh", /git -C "\$SRC\/packages\/apps\/SetupWizard" checkout ([0-9a-f]{40})/],
];
for (const [script, checkout] of buildScripts) {
  test(`patch applies at the ${script} SetupWizard pin`, { skip: !process.env.SETUPWIZARD_SRC && "SETUPWIZARD_SRC not set" }, () => {
    const pinnedCheckout = readFileSync(join(here, script), "utf8").match(checkout);
    assert.ok(pinnedCheckout, `SetupWizard checkout pin is present in ${script}`);
    const dir = mkdtempSync(join(tmpdir(), "swpin-"));
    const wt = join(dir, "wt");
    const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    try {
      git("-C", process.env.SETUPWIZARD_SRC, "worktree", "add", "--detach", wt, pinnedCheckout[1]);
      git("-C", wt, "apply", "--check", patchPath);
      git("-C", wt, "apply", patchPath);
      const applied = readFileSync(join(wt, FINISH), "utf8");
      assert.match(applied, /recoverNativeFinish\("unexpected state \$finishState after reveal"\)/);
      git("-C", wt, "apply", "-R", patchPath);
    } finally {
      try { git("-C", process.env.SETUPWIZARD_SRC, "worktree", "remove", "--force", wt); } catch {}
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
