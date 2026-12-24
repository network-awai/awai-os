// Record how much of each ledger has a known origin (record-provenance-reading, AWAI-4392).
//   node scripts/provenance.mts             VALIDATE_ONLY: print the readings, write nothing
//   node scripts/provenance.mts --execute   VALIDATE_AND_EXECUTE: append the readings that are not recorded yet
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { call, home } from "../operations/tanaoroshi.mts";

const file = join(home(), "provenance-readings.jsonl");
const known = new Set(existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).provenanceReadingId) : []);
const { readings } = call("provenance", {}).structured, fresh = readings.filter((r: any) => !known.has(r.provenanceReadingId));
const execute = process.argv.includes("--execute");
if (execute && fresh.length) appendFileSync(file, fresh.map((r: any) => JSON.stringify(r) + "\n").join(""));
console.log(JSON.stringify({ action: "record-provenance-reading", mode: execute ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY", recorded: execute ? fresh.length : 0, readings }, null, 1));
