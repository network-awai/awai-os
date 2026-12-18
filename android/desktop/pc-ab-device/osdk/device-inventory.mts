// Owned device inventory (AWAI-3379): which device can be used through which route.
//
//   node device-inventory.mts check     # the data is complete and holds no raw serials
//   node device-inventory.mts usable    # devices whose identity is complete enough for device acceptance
//   node device-inventory.mts objects   # OSDK rows (device-inventory-ontology.mts)
//
// Fail-closed: a device is "eligible" only when it was reachable and its serial hash, ABI and image hash
// (Android vbmeta digest) were all read. Anything else is "host", "kvm" or "unidentified" and is never
// used as an acceptance target.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Device = {
  deviceId: string; kind: "android" | "android-virtual" | "host" | "kvm" | "unidentified"; model: string;
  serialSha256: string; abi: string; os: string; build: string; imageSha256: string; pageSize: number;
  route: string; address: string; reachable: boolean; issueKey: string; note: string; lastSeenAt: string;
};
export type Doc = { schema: string; issueKey: string; recordedAt: string; scope: string; devices: Device[] };

const HEX = /^[a-f0-9]{64}$/;
const ABIS = ["arm64-v8a", "x86_64", "x86_64,arm64-v8a", "aarch64", "x86_64-linux", ""];
const OWNED = [/^10\.10\.10\.\d+$/, /^192\.168\.1\.\d+$/, /^100\.\d+\.\d+\.\d+$/, /^127\.0\.0\.1:\d+$/];

export function acceptance(d: Device): "eligible" | "not-eligible" {
  const android = d.kind === "android" || d.kind === "android-virtual";
  return android && d.reachable && HEX.test(d.serialSha256) && HEX.test(d.imageSha256) && d.abi !== "" && d.pageSize > 0 ? "eligible" : "not-eligible";
}

export function check(doc: Doc): string[] {
  const e: string[] = [], ids = new Set<string>();
  for (const d of doc.devices) {
    if (ids.has(d.deviceId)) e.push(`${d.deviceId}: listed twice`);
    ids.add(d.deviceId);
    if (d.serialSha256 && !HEX.test(d.serialSha256)) e.push(`${d.deviceId}: serial must be stored as sha256`);
    if (d.imageSha256 && !HEX.test(d.imageSha256)) e.push(`${d.deviceId}: image hash is not sha256`);
    if (!ABIS.includes(d.abi)) e.push(`${d.deviceId}: unknown abi ${d.abi}`);
    if (!OWNED.some((r) => r.test(d.address.split(" ")[0]))) e.push(`${d.deviceId}: address outside the owned networks`);
    if (!d.route || !d.note || !d.issueKey) e.push(`${d.deviceId}: needs a route, a note and an issue`);
    if (Number.isNaN(Date.parse(d.lastSeenAt))) e.push(`${d.deviceId}: lastSeenAt is not a timestamp`);
  }
  return e;
}

export const usable = (doc: Doc) => doc.devices.filter((d) => acceptance(d) === "eligible");
export const objects = (doc: Doc) => doc.devices.map((d) => ({ ...d, acceptance: acceptance(d) }));

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const doc = JSON.parse(readFileSync(new URL("./device-inventory.json", import.meta.url), "utf8")) as Doc;
  const cmd = process.argv[2] ?? "check";
  if (cmd === "check") { const e = check(doc); console.log(e.length ? e.join("\n") : "ok"); process.exitCode = e.length ? 1 : 0; }
  else if (cmd === "usable") console.log(JSON.stringify(usable(doc).map((d) => ({ deviceId: d.deviceId, abi: d.abi, route: d.route })), null, 1));
  else if (cmd === "objects") console.log(JSON.stringify(objects(doc), null, 1));
  else { console.error("use check | usable | objects"); process.exitCode = 2; }
}
