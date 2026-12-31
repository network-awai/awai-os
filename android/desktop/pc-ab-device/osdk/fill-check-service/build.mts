#!/usr/bin/env node
// Builds the form filler of the app check (AWAI-5004) with the installed Android SDK and signs it with a throwaway key:
//   node fill-check-service/build.mts --out DIR      writes DIR/<sha256>.apk and prints its SHA-256
// The key is made for this one build and deleted with the work directory; the check pins the APK by its SHA-256.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { out } = parseArgs({ options: { out: { type: "string" } } }).values;
if (!out) throw new Error("--out DIR is required");
const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const newest = (dir: string): string => join(dir, readdirSync(dir).filter((n) => /\d+(\.\d+)*$/.test(n)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1)!);
const tools = newest(join(sdk, "build-tools")), jar = join(newest(join(sdk, "platforms")), "android.jar");
const work = mkdtempSync(join(tmpdir(), "fill-check-service-"));
try {
  const run = (cmd: string, ...args: string[]): void => { execFileSync(cmd, args, { cwd: work, stdio: ["ignore", "ignore", "inherit"] }); };
  mkdirSync(join(work, "cls"));
  run("javac", "--release", "17", "-cp", jar, "-d", "cls", ...["Main", "Filler"].map((c) => join(import.meta.dirname, `src/network/awai/fillcheck/${c}.java`)));
  run(join(tools, "d8"), "--lib", jar, "--min-api", "33", "--output", ".", ...(readdirSync(join(work, "cls"), { recursive: true }) as string[]).filter((f) => f.endsWith(".class")).map((f) => join("cls", f)));
  run(join(tools, "aapt2"), "link", "-I", jar, "--manifest", join(import.meta.dirname, "AndroidManifest.xml"), "-o", "raw.apk");
  run("jar", "--update", "--file", "raw.apk", "--no-manifest", "classes.dex");
  run(join(tools, "zipalign"), "-f", "4", "raw.apk", "filler.apk");
  run("keytool", "-genkeypair", "-keystore", "k.p12", "-storetype", "PKCS12", "-storepass", "throwaway", "-alias", "a", "-keyalg", "RSA", "-dname", "CN=fill-check-service", "-validity", "30");
  run(join(tools, "apksigner"), "sign", "--ks", "k.p12", "--ks-pass", "pass:throwaway", "filler.apk");
  const sha256 = createHash("sha256").update(readFileSync(join(work, "filler.apk"))).digest("hex");
  mkdirSync(out, { recursive: true });
  copyFileSync(join(work, "filler.apk"), join(out, `${sha256}.apk`));
  console.log(JSON.stringify({ package: "network.awai.fillcheck", sha256, file: join(out, `${sha256}.apk`) }));
} finally { rmSync(work, { recursive: true, force: true }); }
