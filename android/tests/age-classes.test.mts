// The table of approved age classes that ships in Home (AWAI-4261, AWAI-181). Only the owner approves a class; a row that
// waits for the owner has `approval: null`, and Home treats it like no row at all.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("every row of the table can be read by Home, and an approval names where the owner gave it", () => {
  const table = JSON.parse(read("home/reviewed-age-classes.json")) as { schema: string; classes: Array<Record<string, unknown>> };
  const reader = read("shared/src/network/awai/platform/AgeClasses.java");
  assert.equal(table.schema, /SCHEMA = "([^"]+)"/.exec(reader)![1]);
  const codes = [...reader.matchAll(/"([\w-]+)"\.equals\(code\)/g)].map((m) => m[1]);
  assert.deepEqual(codes, ["under-13", "13-17", "18-plus"]);
  const seen = new Set<string>(), byPackage = new Map<unknown, unknown>();
  for (const row of table.classes) {
    const key = `${row.package}/${row.signerSha256}`;
    assert.match(key, /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+\/[0-9a-f]{64}$/);
    assert.ok(!seen.has(key), `${key} is there twice`);
    seen.add(key);
    assert.ok(codes.includes(row.minimum as string), key);
    assert.equal(row.region, "neutral", key);
    const same = JSON.stringify([row.minimum, row.approval]), first = byPackage.get(row.package) ?? same;
    assert.equal(same, first, `${row.package}: one app has one class and one approval, whoever signed it`);
    byPackage.set(row.package, first);
    assert.ok(row.approval === null || /^https:\/\/linear\.app\/kotobalabs\/issue\//.test(row.approval as string), `${key}: approval`);
  }
});

test("Home carries what it reads of the table: yes or no for each row, and neither the link nor the reason", () => {
  const rows = [{ package: "a.b", signerSha256: "0".repeat(64), minimum: "13-17", region: "neutral", approval: "https://linear.app/kotobalabs/issue/X", reason: "why" },
    { package: "a.c", signerSha256: "0".repeat(64), minimum: "18-plus", region: "neutral", approval: null, reason: "why" }];
  const r = spawnSync("python3", ["-B", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import age_classes; print(age_classes.shipped(sys.stdin.read()))", fileURLToPath(new URL("..", import.meta.url))],
    { input: JSON.stringify({ schema: "s", classes: rows }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const keys = { signerSha256: "0".repeat(64), region: "neutral" };
  assert.deepEqual(JSON.parse(r.stdout), { schema: "s", classes: [{ package: "a.b", ...keys, minimum: "13-17", approved: true }, { package: "a.c", ...keys, minimum: "18-plus", approved: false }] });
  // A row without the answer throws in Home, and then nothing is approved.
  assert.match(read("shared/src/network/awai/platform/AgeClasses.java"), /if \(row\.getBoolean\("approved"\)\) approved\.put\(/);
  assert.match(read("build.py"), /age_classes\.shipped\(\(args\.age_classes or ROOT\/'android\/home\/reviewed-age-classes\.json'\)\.read_text\(\)\)/);
});

test("the three refusals have a sentence of their own in both languages", () => {
  const names = [...read("shared/src/network/awai/platform/HostActivity.java").matchAll(/"(store_age_\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(names, ["store_age_not_approved", "store_age_not_set", "store_age_too_young"]);
  for (const lang of ["values", "values-ja"]) {
    const texts = names.map((n) => new RegExp(`name="${n}">([^<]{15,})<`).exec(read(`shared/res/${lang}/shared_strings.xml`))?.[1]);
    assert.equal(new Set(texts).size, 3, lang);
    assert.ok(!texts.includes(undefined), lang);
  }
});

test("opening an app uses the class approved for this app of this publisher, and none when it cannot be read", () => {
  const gate = read("shared/src/network/awai/platform/AccountGate.java");
  assert.match(gate, /LaunchRule\.decide\(LaunchRule\.judges\(id, listed\), inSystemImage\(context, id\), approvedMinimum\(context, id\), declaredAge\.now\(context\)\)/);
  const body = gate.slice(gate.indexOf("private static Integer approvedMinimum"));
  assert.match(body, /AgeClasses\.load\(context\)\.approvedMinimum\(id, signer\(/);
  assert.match(body, /minimum < 0 \? null : minimum;\s*\} catch \(Exception unknown\) \{\s*return null;/);
});

test("Home and the Store carry the reviewed calendars under the name they read, so the Yotei added from the Store can be opened", () => {
  const list = JSON.parse(read("home/reviewed-calendar-approvals.json")) as { schema: string; apks: Array<Record<string, unknown>> };
  const gate = read("shared/src/network/awai/platform/AccountGate.java");
  const asset = /getAssets\(\)\.open\("([\w-]+\.json)"\)/.exec(gate)![1];
  const copy = `        if kind in ('home','store'): #[^\\n]*\\n            shutil.copyfile(ROOT/'android'/'home'/'reviewed-calendar-approvals.json',staged_assets/'${asset}')\n`;
  assert.match(read("build.py"), new RegExp(copy.replace(/[()]/g, "\\$&")), asset);
  assert.ok(gate.includes(`"${list.schema}".equals(`));
  assert.ok(list.apks.length > 0);
  for (const apk of list.apks) {
    assert.ok(Number.isInteger(apk.versionCode) && Number.isInteger(apk.bytes));
    for (const digest of [apk.sha256, apk.signerSha256]) assert.match(digest as string, /^[0-9a-f]{64}$/);
  }
});
