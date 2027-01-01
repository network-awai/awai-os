import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { SPEC_CLAUSES } from "./spec-clauses.mts";

const ROOT = new URL("../../", import.meta.url);
const read = (p: string): string => readFileSync(new URL(p, ROOT), "utf8");
/** Every Java source and manifest of the Android apps, without tests and build output. */
const androidSources = ["android", "apps"].flatMap((top) => readdirSync(new URL(top, ROOT), { recursive: true, encoding: "utf8" }).map((p) => `${top}/${p}`))
  .filter((p) => /\.(java|kt)$|AndroidManifest\.xml$/.test(p) && !/(^|\/)(tests?|node_modules|build|target)\//.test(p));

for (const c of SPEC_CLAUSES) test(`spec clause ${c.id}`, () => {
  assert.ok(read(c.spec).includes(c.says), `${c.spec} no longer says: ${c.says}`);
  for (const { path, has = [], lacks = [] } of c.code) {
    const code = read(path);
    for (const t of has) assert.ok(code.includes(t), `${path} no longer has: ${t}`);
    for (const t of lacks) assert.ok(!code.includes(t), `${path} now has: ${t}; correct ${c.spec}`);
  }
});

test("setup: PC and mobile have the same titles, and only the Welcome subtitle differs", () => {
  assert.match(read("docs/otehon/pc-setup-4072.md"), /same titles\/subtitles \(only the Welcome subtitle names the PC\)/);
  const lists = (name: string) => [...read("android/client/setup.js").matchAll(new RegExp(`const ${name}=english\\?(\\[.*?\\]):(\\[.*?\\]);`, "g"))].map((m) => [m[1]!, m[2]!]);
  const [pcTitles, titles] = lists("titles"), [pc, mobile] = lists("subtitles");
  assert.deepEqual(pcTitles, titles);
  for (const i of [0, 1]) {
    const [a, b] = [pc![i]!.split("','"), mobile![i]!.split("','")];
    assert.equal(a.length, 8);
    assert.deepEqual(a.flatMap((s, n) => (s === b[n] ? [] : [n])), [0]);
  }
});

test("app-ontology-kit: the apps in app-ontologies.mts use it, and other apps do not", () => {
  const osdk = "android/desktop/pc-ab-device/osdk";
  assert.match(read(`${osdk}/app-ontology-kit.mts`), /ontologies of the apps listed in app-ontologies\.mts \(AWAI-4687\)\. The other apps in this\n\/\/ repository have ontologies that do not use it\./);
  const listed = [...read(`${osdk}/app-ontologies.mts`).split("export const APPS = [")[1]!.split("]")[0]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).sort();
  const using = ["android", "apps"].flatMap((top) => readdirSync(new URL(top, ROOT)).map((d) => `${top}/${d}`))
    .filter((d) => existsSync(new URL(`${d}/osdk/ontology.mts`, ROOT)) && read(`${d}/osdk/ontology.mts`).includes("app-ontology-kit.mts")).sort();
  assert.deepEqual(using, listed);
});

test("sagi-bougyo contract: the SMS and APK hooks are not connected yet (AWAI-5151)", () => {
  const { androidHooks } = JSON.parse(read("docs/contracts/awai-os-sagi-bougyo-v2-contract.json"));
  assert.match(androidHooks.smsGuard.androidHook, /; not built yet, AwaiSmsGuard has no Android entry point \(2027-01-01, AWAI-5151\)$/);
  assert.match(androidHooks.apkPreInstallGuard.androidHook, /; not connected yet, no app or service registers it \(2027-01-01, AWAI-5151\)$/);
  for (const p of androidSources) {
    const s = read(p);
    if (!p.endsWith("/AwaiSmsGuard.java")) assert.doesNotMatch(s, /AwaiSmsGuard\b|AwaiSmsGuardReceiver|NotificationListenerService/, `${p} uses the SMS guard: correct the contract`);
    if (!p.endsWith("/AwaiApkPreInstallHook.java")) assert.doesNotMatch(s, /AwaiApkPreInstallHook/, `${p} uses the APK hook: correct the contract`);
  }
});

test("standard app executor: exactly the apps that its comment names carry a copy", () => {
  const files = readdirSync(new URL("apps", ROOT), { withFileTypes: true }).filter((d) => d.isDirectory())
    .flatMap((d) => [`apps/${d.name}/osdk/ontology-runtime.mts`, `apps/${d.name}/ui/src/awai-osdk/ontology-runtime.mts`])
    .filter((p) => existsSync(new URL(p, ROOT)) && read(p).includes("In-process executor for the compiled Maker IR"));
  const apps = [...new Set(files.map((p) => p.split("/")[1]!))].sort();
  assert.deepEqual(apps, ["bunsho", "memo", "ongaku", "yoro", "yotei"]);
  for (const p of files) assert.ok(read(p).includes(`// The standard apps ${apps.slice(0, -1).join(", ")} and ${apps.at(-1)} each carry a copy of this executor`), p);
});

test("yoro and otegami: the action descriptions name what the parameters can hold", () => {
  const actions = (app: string) => JSON.parse(read(`apps/${app}/osdk/ontology-metadata.json`)).actionTypes as Record<string, { description: string; parameters: Record<string, { dataType: { type: string } }> }>;
  const post = actions("yoro")["post-message"]!, start = actions("yoro")["start-thread"]!, rule = actions("otegami")["create-mail-route-rule"]!;
  assert.match(post.description, /optionally in a space\. Its author, mentions and thread are not stored yet/);
  assert.ok("spaceId" in post.parameters);
  assert.deepEqual(Object.keys(post.parameters).filter((p) => /author|mention|thread/i.test(p)), []);
  assert.match(start.description, /names its root message\. It is not checked yet that this message exists, and the space is not stored/);
  assert.ok("rootMessageId" in start.parameters && !("spaceId" in start.parameters));
  assert.match(rule.description, /The failClosed parameter says whether the rule is fail-closed\./);
  assert.equal(rule.parameters.failClosed?.dataType.type, "boolean");
});
