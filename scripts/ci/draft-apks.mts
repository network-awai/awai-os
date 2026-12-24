// Builds the unsigned release APKs of Payment Drafts and Securities Drafts into release-apk/ and refuses one that has
// another package ID or version, or that lacks native code for arm64 devices or x86_64 PCs (AWAI-4687).
//   node scripts/ci/draft-apks.mts
// Runs in the awai-ci-android image. Signing happens on the release host, never here.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DRAFT_APPS = [
  { dir: "apps/payment-drafts", id: "network.itonami.paymentdrafts" },
  { dir: "apps/securities-drafts", id: "network.itonami.securitiesdrafts" },
] as const;

/** What is wrong with an APK, from `aapt2 dump badging`. Tauri's versionCode is major*1000000 + minor*1000 + patch. */
export function apkProblems(badging: string, id: string, version: string): string[] {
  const [major, minor, patch] = version.split(".").map(Number);
  const code = major! * 1_000_000 + minor! * 1000 + patch!;
  const problems: string[] = [];
  if (!badging.startsWith(`package: name='${id}' versionCode='${code}' versionName='${version}'`)) problems.push(`not ${id} ${version} (${code})`);
  const native = /^native-code: (.*)$/m.exec(badging)?.[1] ?? "";
  for (const abi of ["arm64-v8a", "x86_64"]) if (!native.includes(`'${abi}'`)) problems.push(`no native code for ${abi}`);
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sdk = process.env.ANDROID_HOME;
  if (!sdk) throw new Error("ANDROID_HOME is not set");
  const out = path.join(repo, "release-apk");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  for (const { dir, id } of DRAFT_APPS) {
    const app = path.join(repo, dir);
    execFileSync("npm", ["run", "build:android"], { cwd: app, stdio: "inherit" });
    const apk = path.join(app, "src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk");
    const badging = execFileSync(path.join(sdk, "build-tools/36.0.0/aapt2"), ["dump", "badging", apk], { encoding: "utf8" });
    const problems = apkProblems(badging, id, JSON.parse(readFileSync(path.join(app, "package.json"), "utf8")).version);
    if (problems.length) throw new Error(`${id}: ${problems.join("; ")}`);
    copyFileSync(apk, path.join(out, `${id.split(".").pop()}-unsigned.apk`));
  }
}
