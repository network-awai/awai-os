// The rules of the agent server app, held to the ontology's own records (vectors.json), and the decision where it lives (AWAI-4961).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AWAI_4961_DECISION, AWAI_4961_NAME_DECISION, AWAI_4961_NETWORK_DECISION, AWAI_5011_DECISION, AWAI_5014_DECISION } from "../../desktop/pc-ab-device/osdk/agent-server-decision.mts";
import { computeInputsDigest, computeTotals } from "../../desktop/pc-ab-device/osdk/shipping-agent-ops-decisions.mts";

const here = import.meta.dirname, bin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin/") : "", core = join(here, "../src/network/awai/hataraku/core");

test("the app signs, checks and reads the ontology's records byte for byte", () => {
  const out = mkdtempSync(join(tmpdir(), "hataraku-"));
  try {
    execFileSync(`${bin}javac`, ["--release", "17", "-Xlint:all,-serial", "-Werror", "-d", out, ...readdirSync(core).map((f) => join(core, f)), join(here, "CoreTest.java"), join(here, "Host.java")], { stdio: "inherit" });
    const said = execFileSync(`${bin}java`, ["-cp", out, "CoreTest", join(here, "vectors.json")], { encoding: "utf8" });
    assert.match(said, /^\d{3} checks, 0 failed$/m, said);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test("the guide names the program for the other computer by its digest", () => { const read = (f: string): string => readFileSync(join(here, "..", f), "utf8"); assert.ok(read("GUIDE.ja.md").includes(createHash("sha256").update(read("connect/connect.mts")).digest("hex")), "write the new SHA-256 of connect.mts into GUIDE.ja.md"); });

test("every text of the screen is there in both languages, with the same places to fill", () => {
  const read = (f: string): string => readFileSync(join(here, "..", f), "utf8"), texts = (dir: string): Map<string, string> => new Map([...read(`res/${dir}/strings.xml`).matchAll(/<string name="(\w+)">([^<]*)</g)].map((m) => [m[1]!, [...m[2]!.matchAll(/%\d\$[sd]/g)].map((x) => x[0]).sort().join()]));
  const en = texts("values"), used = [...read("src/network/awai/hataraku/core/Show.java").matchAll(/"([a-z]_[a-z_]+)"/g)].map((m) => m[1]!);
  assert.deepEqual([...en].sort(), [...texts("values-ja")].sort());
  // How long the asker has to confirm stands in the text as a word. The fee is filled in from Records.
  assert.equal((JSON.parse(read("test/vectors.json")) as { policy: { answerSec: number } }).policy.answerSec, 86_400); assert.match(read("res/values-ja/strings.xml"), /t_earn_v">[^<]*1 日以内/); assert.match(read("res/values/strings.xml"), /t_earn_v">[^<]*within a day/);
  assert.ok(used.length > 40); assert.deepEqual(used.filter((k) => !en.has(k)), []);
});

for (const d of [AWAI_4961_DECISION, AWAI_4961_NAME_DECISION, AWAI_4961_NETWORK_DECISION, AWAI_5011_DECISION, AWAI_5014_DECISION]) test(`${d.input.decisionId} recomputes to its recorded totals, digest and single winner`, () => {
  const totals = computeTotals(d.input), [first, second] = Object.entries(totals).sort((x, y) => y[1] - x[1]);
  assert.equal(computeInputsDigest(d.input), d.expectedInputsDigest);
  assert.deepEqual(totals, d.expectedTotals);
  assert.equal(first![0], d.expectedWinner);
  assert.ok(first![1] > second![1]);
});
