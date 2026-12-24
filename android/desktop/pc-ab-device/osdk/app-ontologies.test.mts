// Every app that lives in this repository has an ontology that matches its code (AWAI-4687).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { APPS, ROOT, compileApp, jsonUrl } from "./app-ontologies.mts";
import type { AppOntology } from "./app-ontology-kit.mts";

const text = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const INTERNET = "android.permission.INTERNET";

/** Comments do not count as an implementation. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/.*$/gm, "$1");

/** True when `source` declares `symbol`: a Java, Kotlin, Rust, JavaScript, TypeScript or ClojureScript definition, not a call. */
function declares(source: string, symbol: string): boolean {
  const s = symbol.replace(/[$]/g, "\\$&");
  return new RegExp(
    `(?:\\b(?:function|fun|fn|class|object)\\s+${s}\\b)` +
    `|(?:\\b(?:const|let)\\s+${s}\\s*=)` +
    `|(?::${s}\\s+\\(fn\\b)` +
    `|(?:(?<=[\\w>\\]])(?<!\\b(?:return|new|throw|await|else|case|yield))\\s+${s}\\s*\\([^;{}]*\\)\\s*(?:throws\\s+[\\w., ]+)?\\{)`,
  ).test(code(source));
}

/** Whether any build of the app can hold INTERNET. build.py writes the manifest of the generated kinds. */
function mayUseNetwork(manifest: AppOntology["manifest"]): boolean {
  if ("file" in manifest) return text(manifest.file).replace(/<!--[\s\S]*?-->/g, "").includes(`"${INTERNET}"`);
  const body = text("android/build.py").split("\ndef manifest(")[1].split("\ndef ")[0];
  const block = body.match(new RegExp(`\\n    if kind == '${manifest.buildKind}':\\n((?: {8}.*\\n|\\n)+)`));
  assert.ok(block, `android/build.py has no manifest block for ${manifest.buildKind}`);
  return block[1].includes(INTERNET);
}

const compiled = new Map<string, Awaited<ReturnType<typeof compileApp>>>();
for (const app of APPS) if (existsSync(new URL(`${app}/osdk/ontology.mts`, ROOT))) compiled.set(app, await compileApp(app));

test("the listed apps are the android/ apps and the three Tauri apps, and each has an ontology", () => {
  // An app directory under android/ has its own src and no Gradle project of its own.
  const kinds = [...text("android/build.py").matchAll(/^    if kind == '(\w+)':$/gm)].map((m) => `android/${m[1]}`);
  for (const app of new Set([...kinds, "android/shirohan", "apps/itonami", "apps/murakumo", "apps/murakumo-net"])) {
    assert.ok((APPS as readonly string[]).includes(app), `${app} is not in APPS`);
  }
  for (const app of APPS) {
    assert.ok(readdirSync(new URL(app, ROOT)).length > 0);
    assert.ok(existsSync(new URL(`${app}/osdk/ontology.mts`, ROOT)), `${app} has no osdk/ontology.mts`);
    assert.ok(existsSync(jsonUrl(app)), `${app} has no osdk/ontology.json`);
  }
});

test("ontology names, object types and package IDs are unique", () => {
  for (const pick of [(a: AppOntology) => [a.name], (a: AppOntology) => [a.packageId], (a: AppOntology) => a.objects]) {
    const all = [...compiled.values()].flatMap((c) => pick(c.app));
    assert.deepEqual(all, [...new Set(all)]);
  }
  // Home's page ontologies own these names.
  const page = ["home-ontology", "session-ontology"].flatMap((f) => Object.keys(JSON.parse(text(`android/agent-home/${f}.json`)).ontology.objectTypes));
  for (const { app } of compiled.values()) assert.deepEqual(app.objects.filter((o) => page.includes(o)), []);
});

for (const [directory, { app, json }] of compiled) {
  test(`${directory}: ontology.json is a fresh compile`, () => {
    assert.ok(text(`${directory}/osdk/ontology.json`) === json, "run `pnpm app-ontologies` in android/desktop/pc-ab-device/osdk");
    assert.equal(app.directory, directory);
    assert.ok(app.objects.length > 0 && app.actions.length > 0 && app.functions.length > 0);
    assert.deepEqual(Object.keys(JSON.parse(json).ontology.actionTypes).sort(), app.actions.map((a) => a.name).sort());
  });

  test(`${directory}: every operation is bound to code that exists`, () => {
    const problems: string[] = [];
    const bound = [...app.actions, ...app.functions, ...app.handoffs];
    for (const op of [...bound, ...app.external.map((e) => ({ ...e, name: e.operation }))]) {
      const [file, symbol] = op.source.split("#");
      if (!existsSync(new URL(file, ROOT))) { problems.push(`${op.name}: ${file} is missing`); continue; }
      const source = text(file);
      if (!declares(source, symbol)) problems.push(`${op.name}: ${file} no longer declares ${symbol}`);
      if (op.literal && !code(source).includes(op.literal)) problems.push(`${op.name}: ${file} no longer contains ${op.literal}`);
    }
    for (const e of app.external) {
      const source = text(e.source.split("#")[0]);
      for (const wanted of e.declares ?? [e.operation, e.origin]) if (!source.includes(wanted)) problems.push(`${e.operation}: ${e.source} no longer contains ${wanted}`);
    }
    for (const f of app.facts) if (!text(f.file).includes(f.text)) problems.push(`${f.statement} ${f.file} no longer contains ${f.text}`);
    for (const r of app.references) if (r.path && !existsSync(new URL(r.path, ROOT))) problems.push(`${r.what}: ${r.path} is missing`);
    assert.deepEqual(problems, []);
  });

  test(`${directory}: only an app that may use the network declares external operations`, () => {
    if (!mayUseNetwork(app.manifest)) assert.deepEqual(app.external.map((e) => e.operation), []);
    else assert.ok(app.external.length > 0, "the manifest asks for INTERNET but no external operation is declared");
    const keys = app.external.map((e) => `${e.capability} ${e.service} ${e.operation}`);
    assert.deepEqual(keys, [...new Set(keys)]);
  });
}

test("the symbol check tells a declaration from a call and from a comment", () => {
  assert.ok(declares("  @JavascriptInterface public boolean save(String a){ return true; }", "save"));
  assert.ok(declares("export async function save(a) {}", "save"));
  assert.ok(declares(" private fun save(id:String):JSONObject{", "save") && declares("fn save(a: &Path) -> bool {", "save"));
  assert.ok(!declares("return save(a);\nif (x) save(a);\nnew save(a) { }", "save"));
  assert.ok(!declares("// function save(a) {}\n/* fun save(id:String){ */", "save"));
});
