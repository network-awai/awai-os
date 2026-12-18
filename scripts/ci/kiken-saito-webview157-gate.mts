// AWAI-4447 Phase 1B: Zero-.sh / Zero-.mjs CI gate for Awai OS WebView 157 Kiken-Saito Guard.
// Executed inside .github/workflows/cicscd-toc-osdk.yml (requires Node 22.18+ / 24+ and JDK 8+).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { requireDevicePreflight } from "./kiken-saito-device-preflight.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

export function runKikenSaitoWebView157Gate(repoRoot = REPO_ROOT): void {
  execFileSync(
    process.execPath,
    ["--test", "android/tests/kiken-saito/kiken-saito-webview157.test.mts"],
    { cwd: repoRoot, stdio: "inherit" },
  );
  console.log("kiken-saito-webview157 gate passed");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Real-device run: --device <serial> runs the Cuttlefish preflight first (fail-closed).
  // Offline unit tests must pass --offline explicitly; no flag is an error, never a silent skip.
  requireDevicePreflight("kiken-saito-webview157", process.argv.slice(2)).then(
    () => runKikenSaitoWebView157Gate(),
    (err) => {
      console.error((err as Error).message);
      process.exit(1);
    },
  );
}
