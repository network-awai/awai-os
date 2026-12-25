// A Store without the update job must not offer or schedule automatic updates (AWAI-4412).
// On a device the product Store crashed when a person turned them on, and again at every later start.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const root = join(import.meta.dirname, "../.."), text = (p: string) => readFileSync(join(root, p), "utf8");
const manifest = (online: boolean) => execFileSync("python3", ["-c", `
import importlib.util
spec = importlib.util.spec_from_file_location('build', 'android/build.py'); b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)
print(b.manifest('network.awai.store', 'network.awai.store.StoreActivity', 1, 'store', online=${online ? "True" : "False"}, fdroid=True))`], { cwd: root, encoding: "utf8" });

test("the product Store has INTERNET but no update job, so INTERNET alone does not mean that a job can be scheduled", () => {
  const product = manifest(false), online = manifest(true);
  assert.match(product, /android\.permission\.INTERNET/); assert.doesNotMatch(product, /AutoUpdateJob/);
  assert.match(online, /AutoUpdateJob/);
});

test("the job is scheduled and the approval is asked for only when the build has the job", () => {
  const updater = text("android/shared/src/network/awai/platform/AutoUpdater.java"), host = text("android/shared/src/network/awai/platform/HostActivity.java");
  const sync = updater.slice(updater.indexOf("public static void sync("), updater.indexOf("js.schedule(info)"));
  assert.match(sync, /if \(!supported\(c\) \|\|[^{]*\{\s*js\.cancel\(JOB_ID\);\s*return;/);
  assert.match(host, /private void confirmAutoUpdate\(boolean unmeteredOnly\)\{\s*if\(!AutoUpdater\.supported\(this\)\)return;/);
  assert.match(host, /o\.put\("supported",AutoUpdater\.supported\(HostActivity\.this\)\)/);
});

test("the updates page shows the switch only when the host supports it", () => {
  const client = text("android/client/client.js"), from = client.indexOf("function autoUpdateCard(p)");
  const source = client.slice(from, client.indexOf("\nfunction ", from + 1));
  const shown = (state: object) => {
    const page: unknown[] = [], node = () => ({ append() {} });
    const context = vm.createContext({ host: { autoUpdateState: () => JSON.stringify(state) }, page: { append: (x: unknown) => page.push(x) },
      copy: () => new Proxy({}, { get: () => "" }), el: node, button: node, storeApps: () => [], Intl, JSON, Array });
    vm.runInContext(`${source}\nautoUpdateCard(page)`, context);
    return page.length > 0;
  };
  assert.equal(shown({ supported: false, enabled: false }), false);
  assert.equal(shown({ supported: true, enabled: false }), true);
  assert.equal(shown({ enabled: false }), true);
});
