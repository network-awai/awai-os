// codex:awaios-polyglot-osdk: the generated Java / Python ontology clients match the compiled ontologies, behave the
// same way in both languages, and the Java Home objects equal the page's @osdk/client rows for the same snapshot.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REPO, TARGETS, camel, check, emitJava, emitPython, generateAll, readModel, snake } from "./generate.mts";
import { rowsFromSnapshot } from "../../../../agent-home/src/engine.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("the committed sources are what the generator writes (no drift)", () => {
  assert.deepEqual(check(), []);
});

test("generation is deterministic", () => {
  assert.deepEqual([...generateAll()], [...generateAll()]);
});

test("every compiled ontology in awai-os is a target", () => {
  const sources = TARGETS.map((t) => t.source).sort();
  for (const s of sources) assert.ok(existsSync(path.join(REPO, s)), s);
  assert.equal(new Set(TARGETS.map((t) => t.python)).size, TARGETS.length);
  assert.equal(new Set(TARGETS.map((t) => t.java)).size, TARGETS.length);
});

test("names follow the Palantir OSDKs (Python snake_case, Java camelCase)", () => {
  assert.equal(snake("unitId"), "unit_id");
  assert.equal(snake("pcr4Sha256"), "pcr4_sha256");
  assert.equal(snake("isPC"), "is_pc");
  assert.equal(snake("record-boot-observation"), "record_boot_observation");
  assert.equal(snake("from"), "from_");
  assert.equal(camel("record-boot-observation"), "recordBootObservation");
  assert.equal(camel("record-boot-observation", true), "RecordBootObservation");
  assert.equal(camel("default"), "default_");
});

test("what the generators cannot express is refused, not dropped", () => {
  const target = { ...TARGETS[0], source: "synthetic.json" };
  const object = (props: Record<string, string>, pk = ["id"]) => Buffer.from(JSON.stringify({ ontology: { objectTypes: { T: { objectType: {
    apiName: "T", primaryKeys: pk, displayMetadata: {}, propertyTypes: Object.fromEntries(Object.entries(props).map(([k, t]) => [k, { type: { type: t } }])),
  } } }, actionTypes: {} } }));
  assert.equal(readModel(target, object({ id: "string" })).objects[0].pk, "id");
  assert.throws(() => readModel(target, object({ id: "string", b: "string" }, ["id", "b"])), /composite primary keys/);
  assert.throws(() => readModel(target, object({ id: "string", g: "geopoint" })), /geopoint is not supported/);
  assert.throws(() => readModel(target, Buffer.from("{}")), /not @osdk\/maker output/);
});

test("the Home ontology's Java lands in the APK source set, the host ontologies' in the host tree", () => {
  const home = readModel(TARGETS.find((t) => t.python === "home")!);
  assert.deepEqual(home.objects.map((o) => o.api), ["HomeAgent", "HomeApp", "HomeDevice", "HomeAgendaEvent"]);
  assert.ok(Object.keys(emitJava(home)).includes("network/awai/osdk/home/HomeApp.java"));
  assert.match(emitPython(home), /class HomeApp\(_rt\.OntologyObject\):/);
  const files = [...generateAll().keys()];
  assert.ok(files.includes("android/shared/src/network/awai/osdk/home/HomeApp.java"));
  assert.ok(files.includes("android/desktop/pc-ab-device/osdk/polyglot/java/network/awai/osdk/fleet/FleetUnit.java"));
  assert.ok(!files.some((f) => f.startsWith("android/shared/src/") && !f.includes("/osdk/home/")), "only Home goes into the APKs");
});

test("Python runtime and generated modules (stdlib only)", () => {
  const out = execFileSync("python3", ["-I", path.join(HERE, "python/test_awai_osdk.py")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(out, "");
  for (const file of [...generateAll().keys()].filter((f) => f.endsWith(".py")).concat(`${"android/desktop/pc-ab-device/osdk/polyglot/python/awai_osdk"}/_runtime.py`)) {
    const imports = readFileSync(path.join(REPO, file), "utf8").match(/^(?:from|import) [\w.]+/gm) ?? [];
    for (const line of imports) assert.match(line, /^(from|import) (__future__|dataclasses|datetime|enum|json|math|os|re|typing|urllib\.\w+|\.|\._runtime)$/, `${file}: ${line}`);
  }
});

function javaHome(): string | undefined {
  for (const dir of [process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, "bin"), "/opt/homebrew/opt/openjdk/bin", "/usr/bin"]) {
    if (dir && existsSync(path.join(dir, "javac"))) return dir;
  }
  return undefined;
}

test("Java runtime and generated classes (javac --release 8, -Werror) and the Home rows equal the TypeScript rows", (t) => {
  const bin = javaHome();
  if (!bin) return t.skip("no javac on this host: the Java checks need a JDK (the APK build compiles the same sources)");
  const out = mkdtempSync(path.join(tmpdir(), "polyglot-java-"));
  const sources = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--",
    "android/desktop/pc-ab-device/osdk/polyglot/java", "android/desktop/pc-ab-device/osdk/polyglot/jvm", "android/shared/src/network/awai/osdk"],
  { cwd: REPO, encoding: "utf8" }).split("\n").filter((f) => f.endsWith(".java")).map((f) => path.join(REPO, f));
  sources.push(path.join(REPO, "android/shared/src/network/awai/platform/HomeObjects.java"));
  execFileSync(path.join(bin, "javac"), ["-J-Duser.language=en", "--release", "8", "-Xlint:all,-options", "-Werror", "-encoding", "UTF-8", "-d", out, ...sources], { stdio: "inherit" });
  assert.match(execFileSync(path.join(bin, "java"), ["-cp", out, "PolyglotJavaCheck"], { encoding: "utf8" }), /^ok \d+\n$/);

  const snapshots = [
    {},
    { platform: "android", locale: "ja-JP", isPC: true, isDefaultHome: false, hasEthernet: true, storageKind: "persistent", motionReduced: false, is24Hour: true,
      apps: [
        { id: "network.itonami.app", label: "Itonami", icon: "https://awai-home.invalid/awai/app-icon/network.itonami.app/1a", paused: false },
        { id: "network.awai.home", label: "Home", icon: "x", paused: false },
        { id: "network.awai.store", label: "Store", paused: true },
        { id: "org.example", label: "Example" },
        { id: 7, label: "not a package" },
      ],
      agenda: [{ id: "e1", title: "Standup", at: 1797555600000 }, { title: "No id", at: "2026-12-16T09:00:00+09:00" }, { id: 3, title: "Day", at: "2026-12-17T00:00:00Z" }],
      message: "ignored" },
  ];
  for (const snapshot of snapshots) {
    const file = path.join(out, "snapshot.json");
    writeFileSync(file, JSON.stringify(snapshot));
    const java = JSON.parse(execFileSync(path.join(bin, "java"), ["-cp", out, "PolyglotJavaCheck", "--home-rows", file], { encoding: "utf8" }));
    assert.deepEqual(java, rowsFromSnapshot(snapshot as never));
  }
});
