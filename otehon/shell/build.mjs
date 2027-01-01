import {distributeUi} from '../../packages/awai-ui/distribute.mjs';
// Build the OS shell (dist/) and the phone page (dist/link/).
// Views are ClojureScript (Reagent/Hiccup) compiled by shadow-cljs and
// stylesheets are Garden data compiled on the JVM; both need `clojure` on
// PATH (Nix provides pkgs.clojure). esbuild remains only for the optional
// Node test driver. The connect-src of each page comes from its operations,
// through the shared runtime's own derivation.
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { clientRuntimeConnectSrc, clientRuntimeProblems } from "./vendor/kotoba-client-runtime.js";

await import('./scripts/sync-vendor.mjs');

// The ClojureScript build reads the broker runtime from inside src/.
await copyFile("vendor/kotoba-client-runtime.js", "src/vendor-runtime.gen.js");
const { CANONICAL_OPERATION_RE, LEGACY_OPERATION_ALIASES, osOperations, phoneOperations, runtimeDescriptor } = await import("./src/runtime.js");
import { scriptSrc, styleSrc, imageSrc, staticReportConnectSrc } from "./src/csp.js";
import {voiceConnectSrc} from './src/voice-channel-contract.js';
import { buildDougaka } from "./dougaka-bundle.mjs";
import { restrictedGuestHashes } from "./scripts/guest-csp.mjs";

// AWAI_AGENT_ORIGIN: the owner's Agent service. Unset, the page says that this build has no address.
const { AGENT_ORIGIN } = await import("./src/agent-origin.js");
const relayOrigin = process.env.RELAY_ORIGIN ?? "https://relay.awai.network";
// EN devnet support desk (AWAI-3170). Unset in normal builds: no support operations, no CSP origin.
const supportDeskOrigin = process.env.AWAI_SUPPORT_DESK_ORIGIN || "";
// EN devnet compute desk (AWAI-3115). Unset in normal builds: no compute operations, no CSP origin.
const computeDeskOrigin = process.env.AWAI_COMPUTE_DESK_ORIGIN || "";
// EN devnet compute provider DID (AWAI-3115). Unset: the compute panel stays unavailable.
const computeProviderDid = process.env.AWAI_COMPUTE_PROVIDER_DID || "";
// OTEHON_HTTP=1 builds for the stable loopback OS origin and HTTP preview.
// File-mode remains only for legacy images; profile migration is a separate gate.
const cspMode = process.env.OTEHON_HTTP === "1" ? "http" : "file";

const mvnRepo = process.env.MVN_REPO;
// The Nix image build pins a read-only store path; Maven writes lock files
// next to cached artifacts, so resolve a writable copy once. A writable
// input (local ~/.m2 builds) is returned as-is.
import { resolveWritableRepo } from "./mvn-repo.mjs";
const activeMvnRepo = mvnRepo ? resolveWritableRepo(mvnRepo) : undefined;
const clojure = (args) => execFileSync("clojure", [
  // The Nix image build pins an offline Maven repo (desktop.nix) because its
  // sandbox has no network. Local builds omit MVN_REPO and use ~/.m2.
  ...(activeMvnRepo ? ["-Sdeps", `{:mvn/local-repo "${activeMvnRepo}"}`] : []),
  "-M", ...args,
], { stdio: "inherit" });

// Garden stylesheets first (dist CSS), then the two browser bundles.
clojure(["-m", "shell.styles.build"]);
clojure(["-m", "shadow.cljs.devtools.cli", "release", "shell"]);
clojure(["-m", "shadow.cljs.devtools.cli", "release", "link"]);
clojure(["-m", "shadow.cljs.devtools.cli", "release", "reliability"]);
await mkdir("dist/fs-reliability", { recursive: true });
await copyFile("fs-reliability/index.html", "dist/fs-reliability/index.html");
clojure(["-m", "shadow.cljs.devtools.cli", "release", "soshiki-runtime"]);
await mkdir("dist/soshiki-runtime", { recursive: true });
const chatConnect = clientRuntimeConnectSrc(runtimeDescriptor("soshiki-runtime/index.html", osOperations(relayOrigin, supportDeskOrigin, computeDeskOrigin)), [...new Set(osOperations(relayOrigin, supportDeskOrigin, computeDeskOrigin).map(o => o.capability))], [], []);
await writeFile("dist/soshiki-runtime/index.html", (await readFile("soshiki-runtime/index.html", "utf8")).replace("__CONNECT_SRC__", `${chatConnect} 'self'`).replace("__AGENT_ORIGIN__", AGENT_ORIGIN));

const guestHashes = restrictedGuestHashes({
  guestHtml: await readFile("vendor/egov/gyosei.html", "utf8"),
  runtimeSource: await readFile("vendor/kotoba-client-runtime.js", "utf8"),
});

async function page({ html, outdir, operations, appOrigins, guests = null }) {
  await mkdir(`${outdir}/assets`, { recursive: true });
  await copyFile("vendor/kotoba-client-consent.css", `${outdir}/assets/consent.css`);
  await copyFile("assets/awai-logo.png", `${outdir}/assets/awai-logo.png`);
  const capabilities = [...new Set(operations.map((operation) => operation.capability))];
  const descriptor = runtimeDescriptor("index.html", operations);
  const problems = clientRuntimeProblems(descriptor, capabilities, appOrigins);
  if (problems.length) throw new Error(`invalid runtime descriptor for ${outdir}: ${JSON.stringify(problems)}`);
  const legacyNames = new Set(Object.keys(LEGACY_OPERATION_ALIASES).map((k) => k.split("/")[2]));
  for (const op of descriptor.operations) {
    if (!CANONICAL_OPERATION_RE.test(op.operation) || op.operation.includes("-") || legacyNames.has(op.operation)) {
      throw new Error(`non-canonical operation in descriptor for ${outdir}: ${op.operation}`);
    }
  }
  await writeFile(`${outdir}/app-descriptor.json`, JSON.stringify(descriptor, null, 2) + "\n");
  const connect = staticReportConnectSrc(
    voiceConnectSrc(clientRuntimeConnectSrc(descriptor, capabilities, [], appOrigins),operations),
    cspMode, outdir === "dist",
  );
  const template = await readFile(html, "utf8");
  // The dapp catalog cannot be required by shadow-cljs, so it is embedded as
  // JSON for the shell to parse. dapps.json stays the source of truth (Nix
  // reads it too). Only the shell page carries the placeholder.
  const catalog = JSON.stringify(JSON.parse(await readFile("src/dapps.json", "utf8")));
  await writeFile(
    `${outdir}/index.html`,
    template
      .replace("__CONNECT_SRC__", connect)
      .replace("__SCRIPT_SRC__", [scriptSrc(cspMode), ...(guests?.script ?? [])].join(" "))
      .replace("__STYLE_SRC__", [styleSrc(cspMode), ...(guests?.style ?? [])].join(" "))
      .replace("__IMAGE_SRC__", imageSrc(cspMode))
      .replace("__DAPPS_JSON__", catalog)
      .replace("__AGENT_ORIGIN__", AGENT_ORIGIN)
      .replace("__RELAY_ORIGIN__", relayOrigin)
      .replace("__SUPPORT_DESK_ORIGIN__", supportDeskOrigin)
      .replace("__COMPUTE_DESK_ORIGIN__", computeDeskOrigin)
      .replace("__COMPUTE_PROVIDER_DID__", computeProviderDid),
  );
}

await page({
  html: "index.html",
  outdir: "dist",
  operations: osOperations(relayOrigin, supportDeskOrigin, computeDeskOrigin),
  appOrigins: [],
  guests: guestHashes,
});
await page({
  html: "link/index.html",
  outdir: "dist/link",
  operations: phoneOperations(relayOrigin),
  appOrigins: ["https://awai.network"],
});

// Dougaka Studio: the vendored static bundle re-laid for file://
// (bundled host, inlined scittle, file: CSP). The page carries its own
// descriptor and per-operation consent; no shell broker changes.
await buildDougaka({ vendorDir: "vendor-dougaka", outDir: "dist/dougaka" });

if (process.env.OTEHON_E2E === "1") {
  await build({
    entryPoints: ["test/e2e-driver.mjs"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: "dist/e2e-driver.mjs",
    define: {
      "process.env.NODE_ENV": '"production"',
      RELAY_ORIGIN: JSON.stringify(relayOrigin),
    },
    logLevel: "warning",
  });
}

await distributeUi("dist");
await copyFile("awai-controls.js","dist/awai-controls.js");
await copyFile("awai-controls.css","dist/awai-controls.css");
