/**
 * Makes `vectors.json` with the ontology's own functions, so that the Java code of this app is held to what the ontology
 * signs and checks, and not to itself (AWAI-4961).
 *
 *   node test/make-vectors.mts --apex <checkout of network-awai-apex> > test/vectors.json
 *
 * All keys behind these signatures are test keys of the ontology.
 */
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { apex: { type: "string" } } });
const apex = resolve(a.apex!), from = (f: string) => import(join(apex, "ontology/otehon", f));
const { canonicalJson } = await from("app-maturity.mts"), { didKeyOf } = await from("economy-units.mts"), { againstWorkingNow, recordDigest } = await from("ai-server-records.mts"), { LOOP_POLICY } = await from("ai-server-loop.mts");

const canonical = [
  { b: 1, a: [true, false, null, -5, 0], "é": "ü", "€": 1, "😀": 2, "": "" },
  { text: "Zeile\n\ttab \"quoted\" back\\slash \u0001\u001f\u007f \u2028 日本語 😀", half: "\ud83d", max: 9007199254740991, min: -9007199254740991 },
  { z: {}, y: [], x: { b: [{ d: 1, c: 2 }], a: "" }, B: 1, A: 2, aa: 3, "a b": 4, 10: 5, 9: 6 },
].map((value) => ({ json: JSON.stringify(value, null, 1), canonical: canonicalJson(value) }));

// Every record of the loop, with the bytes that were signed. The states are left out: the app does not compute them.
const loop = JSON.parse(readFileSync(join(apex, "ontology/evidence/ai-server-loop-vectors.json"), "utf8")) as { stories: { steps: { record: { kind: string }; signed: Record<string, { hex: string }> }[] }[] };
const seen = new Set<string>(), records = loop.stories.flatMap((s) => s.steps).filter((s) => s.record.kind !== "clock" && !seen.has(JSON.stringify(s.record)) && seen.add(JSON.stringify(s.record)))
  .map((s) => ({ record: s.record, digest: recordDigest(s.record), signed: Object.fromEntries(Object.entries(s.signed).map(([k, v]) => [k, v.hex])) }));
const terms = { runs: ["m"], hours: null as unknown, maxPowerW: 65, maxTempC: 85 }, reading = { at: "2027-01-04T00:00:00Z", powerW: { watt: 65, basis: "hardware-limit" } as unknown, tempC: 60 as number | null, osHeat: null as string | null, personIsUsingIt: false };
const night = { from: 1320, to: 420, utcOffsetMinutes: 540 }, day = { from: 540, to: 1080, utcOffsetMinutes: 0 };
const working = [
  [terms, "m", reading], [terms, "other", reading], [{ ...terms, hours: night }, "m", reading], [{ ...terms, hours: night }, "m", { ...reading, at: "2027-01-04T13:00:00Z" }], [{ ...terms, hours: night }, "m", { ...reading, at: "2027-01-04T22:00:00Z" }], [{ ...terms, hours: day }, "m", reading], [{ ...terms, hours: day }, "m", { ...reading, at: "2027-01-04T17:59:59Z" }], [{ ...terms, hours: day }, "m", { ...reading, at: "2027-01-04T18:00:00Z" }],
  [terms, "m", { ...reading, personIsUsingIt: true }], [terms, "m", { ...reading, powerW: null }], [terms, "m", { ...reading, powerW: { watt: 66, basis: "measured" } }], [terms, "m", { ...reading, tempC: 85 }], [terms, "m", { ...reading, tempC: null }],
  ...["none", "light", "moderate", "severe", "critical", "emergency", "shutdown"].map((osHeat) => [terms, "m", { ...reading, tempC: null, osHeat }]), [terms, "m", { ...reading, tempC: 90, osHeat: "none" }],
  // Without an agreed temperature.
  ...[{ tempC: 60 }, { tempC: null }, { tempC: 90, osHeat: "light" }, { tempC: 20, osHeat: "moderate" }, { tempC: null, osHeat: "none" }].map((x) => [{ ...terms, maxTempC: null }, "m", { ...reading, ...x }]),
].map(([t, m, r]) => ({ terms: t, model: m, reading: r, reasons: againstWorkingNow(t, m, r) }));
const raw = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32);

console.log(JSON.stringify({
  schema: "awai.agent-server.vectors.v1", apex: execFileSync("git", ["-C", apex, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  policy: LOOP_POLICY, canonical, records, working, did: { raw: raw.toString("hex"), did: didKeyOf(raw) },
  // RFC 9180 A.2.1. This app sends no additional data, so only the ciphertext before the tag is the RFC's.
  hpke: { info: "4f6465206f6e2061204772656369616e2055726e", skE: "f4ec9b33b792c372c1d2c2063507b684ef925b8c75a42dbcbf57d63ccd381600", pkE: "1afa08d3dec047a643885163f1180476fa7ddb54c6a8029ea33f95796bf2ac4a", skR: "8057991eef8f1f1af18f4a9491d16a1ce333f695d4db8e38da75975c4478e0fb", pkR: "4310ee97d88cc1f088a5576c77ab0cf5c3ac797f3d95139c6c84b5429c59662a", pt: "4265617574792069732074727574682c20747275746820626561757479", ct: "1c5250d8034ec2b784ba2cfd69dbdb8af406cfe3ff938e131f0def8c8b" },
}, null, 1));
