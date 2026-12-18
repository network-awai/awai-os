// AWAI-4453 Phase 2B: Zero-.sh / Zero-.mjs CI gate for Awai OS 6-Domain Sagi-Bougyo v2 Guards.
// Executed inside .github/workflows/cicscd-toc-osdk.yml (requires Node 22.18+ / 24+ and JDK 8+).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { requireDevicePreflight } from "./kiken-saito-device-preflight.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

export function runSagiBougyoV2Gate(repoRoot = REPO_ROOT): void {
  execFileSync(
    process.execPath,
    ["--test", "android/tests/kiken-saito/sagi-bougyo-v2.test.mts"],
    { cwd: repoRoot, stdio: "inherit" },
  );
  console.log("sagi-bougyo-v2 gate passed");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Real-device run: --device <serial> runs the Cuttlefish preflight first (fail-closed).
  // Offline unit tests must pass --offline explicitly; no flag is an error, never a silent skip.
  requireDevicePreflight("sagi-bougyo-v2", process.argv.slice(2)).then(
    () => runSagiBougyoV2Gate(),
    (err) => {
      console.error((err as Error).message);
      process.exit(1);
    },
  );
}
