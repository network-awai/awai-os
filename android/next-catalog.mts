#!/usr/bin/env node
/**
 * The next Store catalog: carries the previous one forward and replaces the APKs of the named apps (AWAI-4687).
 *
 *   node android/next-catalog.mts --base store/distribution/<previous>/catalog-revN-raw.json --revision N+1 \
 *        --out store/distribution/<new directory> [--apk network.awai.yotei=FILE ...] [--checked results.json ...] [--expires-at UNIX_SECONDS]
 *   node android/next-catalog.mts pins --dir store/distribution/<new directory> --commit SHA
 *   node android/next-catalog.mts key-list --out DIR
 *   node android/next-catalog.mts expiry
 *
 * The first form writes catalog-revN-raw.json and the APKs under their catalog names. An app that the previous catalog
 * does not list is refused: installed Stores reject a whole catalog that names an app they do not know (Catalog.java).
 * Every new APK must have the entry's package, a higher versionCode, the same signer, code for arm64-v8a and x86_64, and
 * must not be debuggable. An app in KEEPS_FILES holds a person's files: its new APK is refused without the results.json of a
 * cuttlefish-app-check that installed that very APK over the published one and found the files again (AWAI-4697). Each app's "minimumAge" is copied from android/home/reviewed-age-classes.json, the one table that
 * Home reads too: an approved class is stated, a waiting one is left out (the Store then refuses the app), and an app
 * without a row stops the run. After an approval the first form runs without --apk.
 * Every entry gets the one publisher name of store/catalog-source/series-apps.json (AWAI-3882). The second form rewrites android/online-pins.dev.json for the commit that holds the directory.
 * The third writes the published key list and root (public data) as the files that sign-catalog-envelope.py --key-list reads.
 * The fourth prints the days left on what store/latest publishes and fails when something has to be renewed.
 * Nothing is signed or published here. Run it, and the signing that follows, through sign-publish.mts: the specs
 * store.next-catalog, store.catalog-envelope, store.next-pins and store.latest-pointer.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

export interface Artifact { platform: string; runtime: string; kind: string; asset: string; bytes: number; sha256: string; signerSha256?: string }
export interface Entry { id: string; name: string; versionCode: number; versionName: string; artifacts: Artifact[]; [k: string]: unknown }
export interface Catalog { schema: string; revision: number; expiresAt: number; apps: Entry[] }
export interface ApkFacts { package: string; versionCode: number; versionName: string; abis: string[]; signers: string[]; debuggable: boolean; bytes: number; sha256: string }
export interface AgeClass { package: string; signerSha256: string; minimum: string; approval: string | null; reason?: string }
export interface Pins { revision: string; catalog: { url: string; sha256: string; maxBytes: number }; apks: Record<string, { url: string; sha256: string; maxBytes: number }> }

/** One app of an `awai.app-check.v1` result (cuttlefish-app-check), as far as it is read here. */
export interface Checked { package: string; sha256: string; complete?: boolean; carriedOver?: boolean; dataFoundAgain?: boolean; over?: { package: string; sha256: string; ok: boolean }[] }

/** Apps that hold a person's files, and the published packages whose files each new build has to show. Hozon also takes over the files of its old ID. */
export const KEEPS_FILES: Readonly<Record<string, readonly string[]>> = {
  "network.awai.hozon": ["network.awai.hozon", "network.awai.drive"],
  "network.awai.drive": ["network.awai.drive"],
};

export const CHECK_SCHEMA = "awai.app-check.v1", CHECKED_FILE = "checked.json";
const ROOT = resolve(import.meta.dirname, "..");
const LIFETIME_DAYS = 30;
const KEYS_EXPIRE = /^expires (\d+)$/m;
export const ABIS = ["arm64-v8a", "x86_64"] as const;
const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const apkOf = (e: Entry): Artifact => {
  const all = e.artifacts.filter((a) => a.platform === "android" && a.kind === "apk");
  if (all.length !== 1) throw new Error(`${e.id}: ${all.length} Android APKs in its entry`);
  return all[0]!;
};

/** The published packages whose files no passing check found again after the update to the APK `sha`. */
export function unprovenUpdates(id: string, sha: string, base: Catalog, checked: readonly Checked[]): string[] {
  return (KEEPS_FILES[id] ?? []).filter((from) => {
    const published = base.apps.find((e) => e.id === from);
    return published && !checked.some((c) => c.package === id && c.sha256 === sha && c.complete === true && c.carriedOver === true && c.dataFoundAgain === true
      && c.over?.some((o) => o.package === from && o.sha256 === apkOf(published).sha256 && o.ok === true));
  });
}

/** The entry with the class the owner approved for this app of this publisher (AWAI-181, AWAI-4261), or with none. */
export function withAgeClass(e: Entry, classes: readonly AgeClass[]): Entry {
  const { minimumAge: _, ...rest } = e, signer = apkOf(e).signerSha256;
  const row = classes.find((c) => c.package === e.id && c.signerSha256 === signer);
  if (!row) throw new Error(`${e.id}: no row for signer ${signer} in android/home/reviewed-age-classes.json; propose a class there`);
  return { ...rest, ...(row.approval ? { minimumAge: row.minimum } : {}) } as Entry;
}

export function nextCatalog(base: Catalog, revision: number, apks: ReadonlyMap<string, ApkFacts>, classes: readonly AgeClass[], now: number, checked: readonly Checked[] = [], expiresAt?: number, maxExpiresAt?: number): Catalog {
  if (revision !== base.revision + 1) throw new Error(`revision must be ${base.revision + 1}`);
  const end = expiresAt ?? now + LIFETIME_DAYS * 86_400;
  if (!Number.isSafeInteger(end) || end <= now || (maxExpiresAt !== undefined && end > maxExpiresAt))
    throw new Error(`expiresAt ${end} must be in the future${maxExpiresAt !== undefined ? ` and not after the key list (${maxExpiresAt})` : ""}`);
  for (const id of apks.keys()) if (!base.apps.some((e) => e.id === id)) throw new Error(`${id}: not in catalog ${base.revision}; installed Stores would refuse the whole catalog`);
  const replaced = base.apps.map((e): Entry => {
    const f = apks.get(e.id);
    if (!f) return e;
    const old = apkOf(e);
    if (f.package !== e.id) throw new Error(`${e.id}: the APK is ${f.package}`);
    if (f.versionCode <= e.versionCode) throw new Error(`${e.id}: versionCode ${f.versionCode} is not above ${e.versionCode}`);
    if (f.signers.length !== 1 || f.signers[0] !== old.signerSha256) throw new Error(`${e.id}: signer ${f.signers.join(",")} is not the published ${old.signerSha256}`);
    if (f.debuggable) throw new Error(`${e.id}: the APK is debuggable`);
    const missing = ABIS.filter((a) => !f.abis.includes(a));
    if (missing.length) throw new Error(`${e.id}: no code for ${missing.join(", ")}`);
    const unproven = unprovenUpdates(e.id, f.sha256, base, checked);
    if (unproven.length) throw new Error(`${e.id}: no passing app check of this APK over the published ${unproven.join(", ")}; a person's files could be out of sight after the update (AWAI-4697)`);
    return { ...e, versionCode: f.versionCode, versionName: f.versionName, artifacts: e.artifacts.map((a) => (a === old ? { ...a, bytes: f.bytes, sha256: f.sha256 } : a)) };
  });
  const apps = replaced.map((e) => withAgeClass(e, classes));
  if (apks.size === 0 && apps.every((e, i) => e.minimumAge === base.apps[i]!.minimumAge) && (expiresAt === undefined || end <= base.expiresAt)) throw new Error("no APK to replace and no age class that changed");
  return { ...base, revision, expiresAt: end, apps };
}

/** The catalog with one publisher name for every app (AWAI-3882); entries carried forward kept the name they once had. */
export function withPublisher(catalog: Catalog, publisher: unknown): Catalog {
  if (typeof publisher !== "string" || !publisher.trim()) throw new Error("no publisher name");
  return { ...catalog, apps: catalog.apps.map((e) => ({ ...e, publisher })) };
}

/** Pins of the new catalog: replaced APKs at `commit`, every other APK as it was pinned before. */
export function nextPins(old: Pins, catalog: Catalog, envelope: Uint8Array, dir: string, commit: string, present: ReadonlySet<string>): Pins {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("--commit is a full SHA");
  const at = (file: string): string => `https://raw.githubusercontent.com/network-awai/awai-os/${commit}/${dir}/${file}`;
  const apks: Pins["apks"] = {};
  for (const e of catalog.apps) {
    const a = apkOf(e), file = basename(a.asset);
    const before = old.apks[e.id];
    if (present.has(file)) apks[e.id] = { url: at(file), sha256: a.sha256, maxBytes: a.bytes };
    // The Store requires every URL of a pointer to name one commit; the files of earlier catalogs are in this commit too.
    else if (before && before.sha256 === a.sha256) apks[e.id] = { ...before, url: before.url.replace(/\/awai-os\/[0-9a-f]{40}\//, `/awai-os/${commit}/`) };
    else throw new Error(`${e.id}: neither in ${dir} nor pinned before with this digest`);
  }
  return { revision: commit, catalog: { url: at("catalog-envelope.json"), sha256: sha256(envelope), maxBytes: envelope.length }, apks };
}

/** Days left on the published key list, catalog and pointer, and which of them has to be renewed now (store/keys/README.md). */
export function expiry(ends: { keys: number; catalog: number; pointer: number }, now: number): { days: Record<string, number>; renew: string[] } {
  const limit = { keys: 30, catalog: 7, pointer: 7 } as const;
  const days = Object.fromEntries(Object.entries(ends).map(([k, at]) => [k, Math.floor((at - now) / 86_400)]));
  return { days, renew: (Object.keys(limit) as (keyof typeof limit)[]).filter((k) => !(days[k]! >= limit[k])) };
}

export const ageClasses = (): AgeClass[] => JSON.parse(readFileSync(join(ROOT, "android/home/reviewed-age-classes.json"), "utf8")).classes;

export function readChecked(file: string): Checked[] {
  const r = JSON.parse(readFileSync(file, "utf8")) as { schema?: string; apps?: Checked[] };
  if (r.schema !== CHECK_SCHEMA || !Array.isArray(r.apps)) throw new Error(`${file}: not the results.json of an app check`);
  return r.apps;
}

export function apkFacts(file: string): ApkFacts {
  const dir = join(process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk"), "build-tools");
  const tools = join(dir, readdirSync(dir).filter((n) => /^\d+\.\d+\.\d+$/.test(n)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1)!);
  const badging = execFileSync(join(tools, "aapt2"), ["dump", "badging", file], { encoding: "utf8", maxBuffer: 1 << 26 });
  const certs = execFileSync(join(tools, "apksigner"), ["verify", "--print-certs", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const m = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/.exec(badging);
  if (!m) throw new Error(`${file}: no package line`);
  const code = [/^native-code: (.*)$/m, /^alt-native-code: (.*)$/m].flatMap((re) => re.exec(badging)?.[1]?.match(/[a-z0-9_-]+/g) ?? []);
  const b = readFileSync(file);
  return { package: m[1]!, versionCode: Number(m[2]), versionName: m[3]!, abis: code, debuggable: /^application-debuggable/m.test(badging), bytes: b.length, sha256: sha256(b),
    signers: [...certs.matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/g)].map((x) => x[1]!) };
}

function main(): void {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
    base: { type: "string" }, revision: { type: "string" }, out: { type: "string" }, apk: { type: "string", multiple: true }, checked: { type: "string", multiple: true }, "expires-at": { type: "string" }, dir: { type: "string" }, commit: { type: "string" } } });
  if (positionals[0] === "pins") {
    const dir = resolve(v.dir ?? ""), rel = relative(ROOT, dir), files = new Set(readdirSync(dir));
    const raw = [...files].filter((f) => /^catalog-rev\d+-raw\.json$/.test(f));
    if (raw.length !== 1 || !/^store\/distribution\/[a-z0-9-]+$/.test(rel)) throw new Error("--dir is one directory under store/distribution with one raw catalog");
    const envelope = readFileSync(join(dir, "catalog-envelope.json")), text = readFileSync(join(dir, raw[0]!), "utf8");
    if (JSON.parse(envelope.toString("utf8")).raw !== text) throw new Error("the envelope holds another catalog");
    const path = join(ROOT, "android/online-pins.dev.json");
    const pins = nextPins(JSON.parse(readFileSync(path, "utf8")), JSON.parse(text), envelope, rel, v.commit ?? "", files);
    writeFileSync(path, JSON.stringify(pins, null, 2) + "\n");
    console.log(JSON.stringify({ pins: relative(ROOT, path), apps: Object.keys(pins.apks).length, commit: v.commit }));
    return;
  }
  if (positionals[0] === "key-list") {
    if (!v.out) throw new Error("--out is required");
    const list = JSON.parse(readFileSync(join(ROOT, "store/latest/keys-envelope.json"), "utf8")) as { raw: string; signature: string };
    mkdirSync(v.out, { recursive: true });
    writeFileSync(join(v.out, "keys.txt"), list.raw);
    writeFileSync(join(v.out, "keys.sig"), Buffer.from(list.signature, "base64"));
    copyFileSync(join(ROOT, "store/keys/store-root.der"), join(v.out, "store-root.der"));
    console.log(JSON.stringify({ keyList: v.out, sha256: sha256(Buffer.from(list.raw)) }));
    return;
  }
  if (positionals[0] === "expiry") {
    const raw = (f: string): string => JSON.parse(readFileSync(join(ROOT, f), "utf8")).raw;
    const pointer = JSON.parse(raw("store/latest/pointer-envelope.json")), at = /\/[0-9a-f]{40}\/(store\/distribution\/[a-z0-9-]+\/catalog-envelope\.json)$/.exec(pointer.pins.catalog.url);
    const keys = KEYS_EXPIRE.exec(raw("store/latest/keys-envelope.json"));
    if (!at || !keys) throw new Error("store/latest is not readable");
    const r = expiry({ keys: Number(keys[1]), catalog: JSON.parse(raw(at[1]!)).expiresAt, pointer: pointer.expiresAt }, Math.floor(Date.now() / 1000));
    console.log(JSON.stringify(r));
    process.exitCode = r.renew.length ? 1 : 0;
    return;
  }
  if (!v.base || !v.out || !v.revision) throw new Error("--base, --revision and --out are required");
  let chosenExpiresAt: number | undefined;
  let keyListExpiresAt: number | undefined;
  if (v["expires-at"] !== undefined) {
    if (!/^[1-9][0-9]{9}$/.test(v["expires-at"])) throw new Error("--expires-at must be Unix seconds");
    chosenExpiresAt = Number(v["expires-at"]);
    const keysRaw = JSON.parse(readFileSync(join(ROOT, "store/latest/keys-envelope.json"), "utf8")).raw as string;
    const keysMatch = KEYS_EXPIRE.exec(keysRaw);
    if (!keysMatch) throw new Error("store/latest/keys-envelope.json has no expires line");
    keyListExpiresAt = Number(keysMatch[1]);
  }
  const files = new Map((v.apk ?? []).map((x) => { const i = x.indexOf("="); return [x.slice(0, i), resolve(x.slice(i + 1))] as const; }));
  const facts = new Map([...files].map(([id, f]) => [id, apkFacts(f)] as const));
  const checked = (v.checked ?? []).flatMap(readChecked);
  const next = withPublisher(nextCatalog(JSON.parse(readFileSync(v.base, "utf8")), Number(v.revision), facts, ageClasses(), Math.floor(Date.now() / 1000), checked, chosenExpiresAt, keyListExpiresAt),
    JSON.parse(readFileSync(join(ROOT, "store/catalog-source/series-apps.json"), "utf8")).publisher);
  const raw = join(v.out, `catalog-rev${next.revision}-raw.json`);
  if (existsSync(raw)) throw new Error(`${raw} exists; a distribution directory is never rewritten`);
  mkdirSync(v.out, { recursive: true });
  for (const [id, f] of files) copyFileSync(f, join(v.out, basename(apkOf(next.apps.find((e) => e.id === id)!).asset)));
  writeFileSync(raw, JSON.stringify(next));
  // The proof travels with the release: store-release.test.mts reads it again, whatever made the catalog.
  const proof = checked.filter((c) => KEEPS_FILES[c.package] && facts.get(c.package)?.sha256 === c.sha256);
  if (proof.length) writeFileSync(join(v.out, CHECKED_FILE), JSON.stringify({ schema: CHECK_SCHEMA, apps: proof }, null, 1) + "\n");
  console.log(JSON.stringify({ raw, revision: next.revision, apps: next.apps.length, replaced: Object.fromEntries(facts) }, null, 1));
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) main();
