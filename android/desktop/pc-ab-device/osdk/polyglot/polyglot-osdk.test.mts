// codex:awaios-polyglot-osdk: the generated Java / Python ontology clients match the compiled ontologies, behave the
// same way in both languages, and the Java Home objects equal the page's @osdk/client rows for the same snapshot.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REPO, TARGETS, camel, check, emitJava, emitPython, generateAll, readModel, snake } from "./generate.mts";
import { rowsFromSnapshot } from "../../../../agent-home/src/engine.ts";
import routes from "../../../../agent-home/web-routes.json" with { type: "json" };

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

  // Fail-closed link validation: refuse unsupported link definitions rather than dropping them.
  const withLink = (link: Record<string, unknown>, id = "l1") => Buffer.from(JSON.stringify({ ontology: {
    objectTypes: {
      A: { objectType: { apiName: "A", primaryKeys: ["aId"], displayMetadata: {}, propertyTypes: { aId: { type: { type: "string" } } } } },
      B: { objectType: { apiName: "B", primaryKeys: ["bId"], displayMetadata: {}, propertyTypes: { bId: { type: { type: "string" } }, aId: { type: { type: "string" } } } } },
    },
    actionTypes: {},
    linkTypes: { [id]: { linkType: link } },
  } }));
  assert.throws(() => readModel(target, withLink({ id: "l1", status: { type: "active" }, definition: { type: "manyToMany" } })), /manyToMany is not supported/);
  assert.throws(() => readModel(target, withLink({ id: "l1", redacted: true, status: { type: "active" }, definition: { type: "oneToMany" } })), /redacted links/);
  assert.throws(() => readModel(target, withLink({ id: "l1", status: { type: "deprecated" }, definition: { type: "oneToMany" } })), /deprecated is not supported/);
  assert.throws(() => readModel(target, withLink({ id: "l1", status: { type: "active" }, definition: { type: "oneToMany", oneToMany: {
    cardinalityHint: "ONE_TO_MANY", objectTypeRidOneSide: "A", objectTypeRidManySide: "B",
    oneToManyLinkMetadata: { apiName: "bs" }, manyToOneLinkMetadata: { apiName: "a" },
    oneSidePrimaryKeyToManySidePropertyMapping: [],
  } } })), /composite foreign keys/);
  assert.throws(() => readModel(target, withLink({ id: "l1", status: { type: "active" }, definition: { type: "oneToMany", oneToMany: {
    cardinalityHint: "ONE_TO_MANY", objectTypeRidOneSide: "A", objectTypeRidManySide: "B",
    oneToManyLinkMetadata: { apiName: "bs" }, manyToOneLinkMetadata: { apiName: "a" },
    oneSidePrimaryKeyToManySidePropertyMapping: [{ from: { object: "A", apiName: "aId" }, to: { object: "B", apiName: "missingFk" } }],
  } } })), /not found/);
});

test("all 52 oneToMany linkTypes across the 8 ontologies compile without loss or collision", () => {
  const expected: Record<string, number> = {
    fleet: 8, decision: 7, device_inventory: 0, disk: 2, emulator: 0,
    maturity: 2, ownership: 6, pipeline: 11, home: 0, agent_os: 5, dapp_package: 11,
  };
  let total = 0;
  for (const target of TARGETS) {
    const model = readModel(target);
    assert.equal(model.links.length, expected[target.python], target.python);
    total += model.links.length;
  }
  assert.equal(total, 52);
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
  for (const file of [...generateAll().keys()].filter((f) => f.endsWith(".py")).concat(
    "android/desktop/pc-ab-device/osdk/polyglot/python/awai_osdk/_query.py",
    "android/desktop/pc-ab-device/osdk/polyglot/python/awai_osdk/_links.py",
    "android/desktop/pc-ab-device/osdk/polyglot/python/awai_osdk/_runtime.py",
  )) {
    const imports = readFileSync(path.join(REPO, file), "utf8").match(/^(?:from|import) [\w.]+/gm) ?? [];
    for (const line of imports) assert.match(line, /^(from|import) (__future__|dataclasses|datetime|enum|json|math|os|re|typing|urllib\.\w+|\.|\._query|\._links|\._runtime)$/, `${file}: ${line}`);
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
  const sources = ["android/desktop/pc-ab-device/osdk/polyglot/java", "android/desktop/pc-ab-device/osdk/polyglot/jvm", "android/shared/src/network/awai/osdk"]
    .flatMap((dir) => (readdirSync(path.join(REPO, dir), { recursive: true }) as string[]).filter((f) => f.endsWith(".java")).map((f) => path.join(REPO, dir, f)))
    .sort();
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
    // The APK builds the four home-ontology types. The local session engine
    // adds three object sets. Check the complete result for both inputs.
    assert.deepEqual(Object.keys(java).sort(), ["HomeAgendaEvent", "HomeAgent", "HomeApp", "HomeDevice"]);
    const expected = {
      ...java,
      HomeWebSource: routes.map(site => ({ ...site, consent: "each-operation" })),
      // No native provider probes here. A package alone can never prove screen support.
      HomeAppTool: (snapshot.apps ? ["network.itonami.app", "org.example"] : []).map(appId => ({
        appId, toolId: "open." + appId, name: "open." + appId, effect: "open", asksUser: "true", screenLaunch: "unknown"
      })),
      HomePage: [
        ["itonami", "compact", 0, "営", false],
        ["manimani", "compact", 1, "会話", true],
        ["classic", "compact", 2, "アプリ", false],
        ["chat", "expanded", 0, "会話", true],
        ["apps", "expanded", 1, "アプリ", false],
      ].map(([pageId, layout, position, title, chat]) => ({
        pageId, layout, position, title, isDefault: String(chat),
        providerAppId: chat ? "network.itonami.app" : "network.awai.home",
        surface: chat ? "embedded" : "home-drawn", status: chat ? "not-connected" : "ready",
      })),
    };
    assert.deepEqual(rowsFromSnapshot(snapshot as never), expected);
    // The host's own snapshot (device fields and agenda through the generated types) reads back as the same rows.
    const wire = JSON.parse(execFileSync(path.join(bin, "java"), ["-cp", out, "PolyglotJavaCheck", "--home-wire", file], { encoding: "utf8" }));
    assert.deepEqual(rowsFromSnapshot(wire), expected);
    for (const e of wire.agenda) assert.deepEqual(Object.keys(e), ["id", "title", "at"]);
  }
});

test("host programs get the generated package with their input, pinned by SHA-256 (polyglot/host-bundle.mts)", async () => {
  const { BUNDLE_KEY, attachOsdkBundle, osdkBundle, pinnedBundle, withOsdk } = await import("./host-bundle.mts");
  const body = String.raw`
import json, sys
import awai_osdk.fleet as osdk
a = json.load(sys.stdin) if len(sys.argv) < 2 else json.load(open(sys.argv[1]))
u = osdk.FleetUnit(unit_id=a["unitId"], pxe_state="ignore")
out = {"ok": True, "unit": u.to_dict(), "keys": sorted(a)}
print(json.dumps(out)) if len(sys.argv) < 2 else json.dump(out, open(sys.argv[2], "w"))
`;
  const stdin = withOsdk(body, ["fleet"], "stdin");
  assert.deepEqual(pinnedBundle(stdin), { ontologies: ["fleet"], sha256: osdkBundle(["fleet"]).sha256 });
  assert.equal(pinnedBundle(body), undefined);
  const run = (input: unknown) => JSON.parse(execFileSync("python3", ["-I", "-c", stdin], { input: JSON.stringify(input), encoding: "utf8" }));
  assert.deepEqual(run(attachOsdkBundle(stdin, { unitId: "u1" })), { ok: true, unit: { unitId: "u1", pxeState: "ignore" }, keys: ["unitId"] });
  assert.deepEqual(run({ unitId: "u1" }), { ok: false, error: "AWAI_OSDK_BUNDLE_REFUSED" });
  const altered = attachOsdkBundle(stdin, { unitId: "u1" }) as Record<string, { modules: Record<string, string> }>;
  altered[BUNDLE_KEY].modules["awai_osdk.fleet"] += "\nimport os\n";
  assert.deepEqual(run(altered), { ok: false, error: "AWAI_OSDK_BUNDLE_REFUSED" });
  assert.throws(() => attachOsdkBundle(stdin.replace(/sha256=[0-9a-f]{64}/, `sha256=${"0".repeat(64)}`), {}), /AWAI_OSDK_BUNDLE_STALE/);

  // A hosted step: the bundle rides in the step's own input, and the step's prelude rewrites input.json without it.
  const step = withOsdk(body, ["fleet"], "file");
  const hosted = attachOsdkBundle("print(1)", { program: step, input: { unitId: "u2" } }) as { input: Record<string, unknown> };
  assert.ok(hosted.input[BUNDLE_KEY]);
  const dir = mkdtempSync(path.join(tmpdir(), "polyglot-step-"));
  writeFileSync(path.join(dir, "step.py"), step);
  writeFileSync(path.join(dir, "input.json"), JSON.stringify(hosted.input));
  execFileSync("python3", ["-I", path.join(dir, "step.py"), path.join(dir, "input.json"), path.join(dir, "result.json")]);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8")), { ok: true, unit: { unitId: "u2", pxeState: "ignore" }, keys: ["unitId"] });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(dir, "input.json"), "utf8"))), ["unitId"]);

  // Bundled runtime includes _query.py, _links.py, and *_links.py so order_by, aggregations, and links work under python3 -I.
  assert.ok(osdkBundle(["fleet"]).modules["awai_osdk._links"]);
  assert.ok(osdkBundle(["fleet"]).modules["awai_osdk.fleet_links"]);
  assert.ok(osdkBundle(["disk"]).modules["awai_osdk.disk_links"]);
  const queryProgram = withOsdk(String.raw`
import json, sys
import awai_osdk.fleet as osdk
_ = json.load(sys.stdin)
c = osdk.FoundryClient(osdk.MemoryBackend())
c.ontology.actions.register_fleet_unit(unit_id="u1")
c.ontology.actions.plan_fleet_operation(operation_id="op1", unit_id="u1", state="done")
c.ontology.actions.record_boot_observation(observation_id="o1", boot_index=3, avb_color="green")
c.ontology.actions.record_boot_observation(observation_id="o2", boot_index=1, avb_color="yellow")
c.ontology.actions.record_boot_observation(observation_id="o3")
B = osdk.BootObservation.object_type
order = [o.observation_id for o in c.ontology.objects.BootObservation.order_by(B.boot_index.desc()).iterate()]
linked = [o.operation_id for o in c.ontology.links.FleetUnit("u1").operations().iterate()]
rev = c.ontology.links.FleetOperation("op1").unit().unit_id
print(json.dumps({"order": order, "sum": c.ontology.objects.BootObservation.sum(B.boot_index).compute(), "distinct": c.ontology.objects.BootObservation.exact_distinct(B.avb_color).compute(), "linked": linked, "rev": rev}))
`, ["fleet"], "stdin");
  assert.deepEqual(
    JSON.parse(execFileSync("python3", ["-I", "-c", queryProgram], { input: JSON.stringify(attachOsdkBundle(queryProgram, {})), encoding: "utf8" })),
    { order: ["o1", "o2", "o3"], sum: 4, distinct: 2, linked: ["op1"], rev: "u1" },
  );
});

test("ValidateOnlyBackend checks parameters without a store and never executes", () => {
  const out = execFileSync("python3", ["-I", "-c", `
import sys; sys.path.insert(0, ${JSON.stringify(path.join(HERE, "python"))})
import json, awai_osdk.fleet as f
c = f.FoundryClient(f.ValidateOnlyBackend())
cfg = f.ActionConfig(mode=f.ActionMode.VALIDATE_ONLY)
ok = c.ontology.actions.update_fleet_unit(object_to_modify_parameter="u1", pxe_state="ignore", action_config=cfg).validation.result.name
bad = c.ontology.actions.record_fleet_install_step(step_id="s", at="yesterday", action_config=cfg).validation
try: c.ontology.actions.update_fleet_unit(object_to_modify_parameter="u1"); ran = "executed"
except f.OsdkError as e: ran = e.code
print(json.dumps([ok, bad.result.name, bad.parameters["at"].evaluated_constraints[0], ran]))
`], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(out), ["VALID", "INVALID", "expected an ISO-8601 timestamp with a zone", "VALIDATE_ONLY"]);
});
