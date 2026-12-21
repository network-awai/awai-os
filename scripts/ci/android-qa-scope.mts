// JUN-1321 / AWAI-4349: Zero-.sh replacement for legacy scripts/ci/android-qa-scope.sh
// and .github/workflows/android-qa-scope.yml, executed inside .github/workflows/cicscd-toc-osdk.yml
// and .tatara/pipeline.edn (requires Node 22.18+ / 24+).
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

export function runAndroidQaScopeCheck(repoRoot = REPO_ROOT): void {
  mkdirSync(path.join(repoRoot, ".agent-output"), { recursive: true });

  execFileSync(
    process.execPath,
    ["--test", "android/test/qa-scope.test.mjs", "android/test/qa-boot-route.test.mjs"],
    { cwd: repoRoot, stdio: "inherit" },
  );

  execFileSync(
    process.execPath,
    ["--check", "android/test/run-qa-device.mjs"],
    { cwd: repoRoot, stdio: "inherit" },
  );

  console.log("android-qa-scope check passed");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runAndroidQaScopeCheck();
}
