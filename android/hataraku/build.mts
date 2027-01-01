/**
 * Builds the app Hataraku from this folder with the tools of the Android SDK (AWAI-4961). Debug signing only: the key every
 * SDK makes for itself. It installs nothing and speaks to no device.
 *
 *   node android/hataraku/build.mts --engine <out of engine/build-engine.mts> --out <file.apk> [--network <network.json>] [--debug]
 *
 * Without --network the app knows no desk: it serves the programs of its own computer and never offers to lend. --debug makes
 * a build for virtual devices: it takes commands through dumpsys and may use a mailbox at 127.0.0.1.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { engine: { type: "string" }, out: { type: "string" }, network: { type: "string" }, debug: { type: "boolean", default: false }, sdk: { type: "string", default: process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk") }, java: { type: "string", default: process.env.JAVA_HOME ?? "/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home" }, key: { type: "string", default: join(homedir(), ".android/debug.keystore") } } });
if (!a.engine || !a.out) throw new Error("--engine and --out are needed");
const here = import.meta.dirname, tools = join(a.sdk!, "build-tools/36.1.0"), jar = join(a.sdk!, "platforms/android-37.0/android.jar"), out = resolve(a.out), stage = mkdtempSync(join(tmpdir(), "hataraku-apk-"));
const run = (program: string, ...args: string[]): void => { execFileSync(program, args, { stdio: ["ignore", "ignore", "inherit"] }); };
const files = (dir: string, end: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(end)).sort().map((f) => join(dir, f));
const sha = (f: string): string => createHash("sha256").update(readFileSync(f)).digest("hex");

try {
  const assets = join(stage, "assets"), res = join(stage, "res"), apk = join(stage, "apk"), lib = join(apk, "lib/x86_64"), classes = join(stage, "classes"), gen = join(stage, "gen"), bare = join(stage, "bare.apk");
  for (const d of [assets, lib, classes, gen]) mkdirSync(d, { recursive: true });
  const engine = JSON.parse(readFileSync(join(a.engine, "engine.json"), "utf8")) as { llamaCpp: string; libraries: Record<string, string> };
  const pinned = (JSON.parse(readFileSync(join(here, "../../apps/murakumo/pins.json"), "utf8")) as { engine: { revision: string } }).engine.revision;
  if (engine.llamaCpp !== pinned) throw new Error("the engine was not built from the pinned revision");
  for (const [name, digest] of Object.entries(engine.libraries)) { if (sha(join(a.engine, name)) !== digest) throw new Error(`${name} is not the file engine.json names`); copyFileSync(join(a.engine, name), join(lib, name)); }
  copyFileSync(join(a.engine, "engine.json"), join(assets, "engine.json"));
  copyFileSync(join(here, "machines.json"), join(assets, "machines.json"));
  copyFileSync(join(here, "../../apps/murakumo/catalog.json"), join(assets, "catalog.json"));
  if (a.network) {
    const { origin, loop, desk, box, buyers } = JSON.parse(readFileSync(a.network, "utf8"));
    if (!a.debug && !String(origin).startsWith("https://")) throw new Error("only a build with --debug may use a mailbox without TLS");
    writeFileSync(join(assets, "network.json"), JSON.stringify({ origin, loop, desk, box, buyers }));
  }
  cpSync(join(here, "res"), res, { recursive: true });
  if (a.debug) writeFileSync(join(res, "xml/network.xml"), '<network-security-config><base-config cleartextTrafficPermitted="false" /><domain-config cleartextTrafficPermitted="true"><domain>127.0.0.1</domain></domain-config></network-security-config>\n');
  run(join(tools, "aapt2"), "compile", "--dir", res, "-o", join(stage, "res.zip"));
  run(join(tools, "aapt2"), "link", "-o", bare, "--manifest", join(here, "AndroidManifest.xml"), "-I", jar, "-A", assets, "--java", gen, ...(a.debug ? ["--debug-mode"] : []), join(stage, "res.zip"));
  run(join(a.java!, "bin/javac"), "--release", "17", "-Xlint:all,-serial,-options,-classfile", "-Werror", "-encoding", "UTF-8", "-cp", jar, "-d", classes, ...files(join(here, "src"), ".java"), ...files(gen, ".java"));
  run(join(tools, "d8"), "--min-api", "35", "--lib", jar, "--output", apk, ...files(classes, ".class"));
  run(join(a.java!, "bin/jar"), "--update", "--file", bare, "--date", "2026-01-01T00:00:00Z", "-C", apk, ".");
  run(join(tools, "zipalign"), "-f", "4", bare, join(stage, "aligned.apk"));
  mkdirSync(dirname(out), { recursive: true });
  run(join(tools, "apksigner"), "sign", "--ks", a.key!, "--ks-key-alias", "androiddebugkey", "--ks-pass", "pass:android", "--key-pass", "pass:android", "--v4-signing-enabled", "false", "--out", out, join(stage, "aligned.apk"));
  run(join(tools, "apksigner"), "verify", out);
  if (!existsSync(out)) throw new Error("no apk came out");
  console.log(JSON.stringify({ apk: out, bytes: statSync(out).size, sha256: sha(out), debug: a.debug, desk: Boolean(a.network) }));
} finally { rmSync(stage, { recursive: true, force: true }); }
