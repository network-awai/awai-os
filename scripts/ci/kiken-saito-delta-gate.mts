// AWAI-4497 Track 2B: Zero-.sh / Zero-.mjs CI gate for kiken-saito-delta/v1, DoH/DNS RPZ guard and SIM inventory.
// Executed by .awai/ci.json job osdk-cicscd-toc (commit status awai-vm/osdk-cicscd-toc; see cicscd-toc-osdk.yml header). Node 24+ and JDK 8+.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { requireDevicePreflight } from "./kiken-saito-device-preflight.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

export function runKikenSaitoDeltaGate(repoRoot = REPO_ROOT): void {
  execFileSync(
    process.execPath,
    ["--test", "android/tests/kiken-saito/kiken-saito-delta.test.mts"],
    { cwd: repoRoot, stdio: "inherit" },
  );
  console.log("kiken-saito-delta gate passed");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Real-device run: --device <serial> runs the Cuttlefish preflight first (fail-closed).
  // Offline unit tests must pass --offline explicitly; no flag is an error, never a silent skip.
  requireDevicePreflight("kiken-saito-delta", process.argv.slice(2)).then(
    () => runKikenSaitoDeltaGate(),
    (err) => {
      console.error((err as Error).message);
      process.exit(1);
    },
  );
}
