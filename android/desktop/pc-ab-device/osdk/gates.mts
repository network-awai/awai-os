// Decision and gate Actions (item 1336, scope codex:osdk-coverage, area decisions-gates).
//
// Every CI gate, verifier and audit program in the repository is reached through one gate here.
// A gate is a fixed program list: the caller picks the gate and, for verifiers, passes the
// program's own arguments; it never supplies a program, a shell or an environment.
//
//   node gates.mts list                                   Function: the registry
//   node gates.mts plan <gate> [-- args...]               VALIDATE_ONLY: resolves argv, digests the programs, prints the receipt
//   node gates.mts run <gate> --receipt <digest> [-- args...]
//                                                         VALIDATE_AND_EXECUTE: re-validates, requires the matching receipt, runs
//   node gates.mts ci <gate>                              both phases in one process, for fixed gates in CI (.awai/ci.json)
//   [--install]                                           runs the gate's dependency install first (needs registry egress)
//   [--ledger FILE]                                       appends the receipts to a JSONL ledger
//
// Commands run with execFile semantics (no shell). Receipts go to stderr as one JSON line each, so a
// gate's own stdout stays intact. A payload gate (a program that runs inside a device initrd) cannot
// run on the host; plan returns its digest for the image that carries it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { guardBinding, guardEnv } from "./run-guard.mts";
import { buildRootOnlyHumanStep } from "./zero-root-host-ops.mts";

export const GATE_SCHEMA = "awai.gate-receipt.v1" as const;
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Where a gate can run. awai-ci: the .awai/ci.json container on gad (no network). */
export type RunsOn = "awai-ci" | "github-runner" | "gad" | "nix-host" | "nix-kvm-host" | "android-sdk-host" | "operator-mac" | "lab-lan-host" | "device-initrd";

export type GateStep =
  | { argv: string[]; cwd?: string; env?: Record<string, string>; stdin?: string; guardedChild?: string }
  /** Copy files inside the repository or a parameter directory; `{name}` expands from params. */
  | { copy: [string, string] }
  /** Run argv and fail if it changed the named file (generated-file drift). */
  | { drift: string; argv: string[]; cwd?: string };

export interface Gate {
  id: string;
  /** action: changes state outside the repository (serve, write an image, provision); verifier: read-only. */
  kind: "ci" | "verifier" | "action" | "payload";
  description: string;
  runsOn: RunsOn;
  /** Repository paths of the programs the gate runs; their SHA-256 goes into the receipt. */
  programs: string[];
  steps: GateStep[];
  /** Verifiers take the program's own arguments after `--`; ci gates take none. */
  passthrough?: boolean;
  /** Named parameters (`--param name=value`) with the pattern each must match. */
  params?: Record<string, string>;
  install?: { argv: string[]; cwd?: string }[];
  /** Step id in .awai/ci.json when the gate is scheduled there. */
  ciStep?: string;
  /** Where the gate used to be run directly, for the record. */
  migratedFrom?: string;
  /** The programs carry the run-guard.mts check: each step that runs one gets a run row and the guard environment. */
  guarded?: boolean;
}

const node = (...a: string[]) => ["node", ...a];
const py = (...a: string[]) => ["python3", ...a];

export const GATES: Gate[] = [
  // ---------- .awai/ci.json gates ----------
  { id: "android-qa-scope", kind: "ci", runsOn: "awai-ci", ciStep: "android-qa-scope", description: "Android QA scope check, and the table of approved age classes", programs: ["scripts/ci/android-qa-scope.mts", "android/tests/age-classes.test.mts"], steps: [{ argv: node("scripts/ci/android-qa-scope.mts") }, { argv: node("--test", "android/tests/age-classes.test.mts") }] },
  { id: "kiken-saito-webview157", kind: "ci", runsOn: "awai-ci", ciStep: "kiken-saito-webview157", description: "Kiken Saito WebView 157 gate (offline)", programs: ["scripts/ci/kiken-saito-webview157-gate.mts"], steps: [{ argv: node("scripts/ci/kiken-saito-webview157-gate.mts", "--offline") }] },
  { id: "sagi-bougyo-v2", kind: "ci", runsOn: "awai-ci", ciStep: "sagi-bougyo-v2", description: "Sagi Bougyo v2 gate (offline)", programs: ["scripts/ci/sagi-bougyo-v2-gate.mts"], steps: [{ argv: node("scripts/ci/sagi-bougyo-v2-gate.mts", "--offline") }] },
  { id: "kiken-saito-delta", kind: "ci", runsOn: "awai-ci", ciStep: "kiken-saito-delta", description: "Kiken Saito delta gate (offline)", programs: ["scripts/ci/kiken-saito-delta-gate.mts"], steps: [{ argv: node("scripts/ci/kiken-saito-delta-gate.mts", "--offline") }] },
  { id: "store-limits", kind: "ci", runsOn: "awai-ci", ciStep: "store-limits", description: "The Store's limits have one source; offline builds, refused pins and a dead network are told apart (AWAI-4156)", programs: ["android/tests/store-limits.test.mts"],
    steps: [{ argv: node("--test", "android/tests/store-limits.test.mts") }] },
  { id: "horei", kind: "ci", runsOn: "awai-ci", ciStep: "horei", description: "Horei: the shared broker accepts its one operation, a refusal sends nothing, a changed block is not shown (AWAI-3329)", programs: ["apps/horei/scripts/build.mjs", "apps/horei/test/edn.test.mjs", "apps/horei/test/fulltext.test.mjs", "apps/horei/test/model.test.mjs"],
    steps: [{ argv: node("--test", "apps/horei/test/edn.test.mjs", "apps/horei/test/fulltext.test.mjs", "apps/horei/test/model.test.mjs") }, { argv: node("apps/horei/scripts/build.mjs") }] },
  { id: "soudan", kind: "ci", runsOn: "awai-ci", ciStep: "soudan", description: "Soudan: public check, generated SDK, tests, and its screen in Japanese and English (AWAI-3505)", programs: ["apps/soudan/package.json", "apps/soudan/scripts/check-public.mts", "apps/soudan/test/screen.test.mts"],
    steps: [{ argv: ["pnpm", "run", "test"], cwd: "apps/soudan" }] },
  { id: "hataraku", kind: "ci", runsOn: "awai-ci", ciStep: "hataraku", description: "Hataraku: the app signs and checks the ontology's records byte for byte, and the decision where it lives recomputes (AWAI-4961)", programs: ["android/hataraku/test/core.test.mts", "android/hataraku/test/connect-alone.test.mts", "android/hataraku/test/connect.test.mts", "android/hataraku/test/other-side.mts", "android/hataraku/connect/connect.mts", "android/hataraku/test/make-vectors.mts", "android/hataraku/test/loop.mts", "android/hataraku/check/device.mts", "android/hataraku/check/app.mts", "android/hataraku/check/cpu.mts", "android/hataraku/check/image.mts", "android/hataraku/build.mts", "android/hataraku/engine/build-engine.mts"],
    steps: [{ argv: node("--test", "android/hataraku/test/core.test.mts", "android/hataraku/test/connect-alone.test.mts", "android/hataraku/test/connect.test.mts") }] },
  { id: "save-contract", kind: "ci", runsOn: "awai-ci", ciStep: "save-contract", description: "Saving an app's data follows one contract, and the table of apps says which pass (AWAI-4153, AWAI-4151)", programs: ["packages/awai-shell/contract.mts", "packages/awai-shell/test/save.test.mts", "packages/awai-shell/test/bridge.test.mts", "packages/awai-shell/test/host.test.mts"],
    steps: [{ argv: node("--test", "packages/awai-shell/test/save.test.mts", "packages/awai-shell/test/bridge.test.mts", "packages/awai-shell/test/host.test.mts") }, { argv: node("packages/awai-shell/contract.mts") }] },
  { id: "kiken-saito-device-preflight", kind: "ci", runsOn: "awai-ci", ciStep: "kiken-saito-device-preflight", description: "Kiken Saito device preflight and build identity", programs: ["android/tests/kiken-saito/kiken-saito-device-preflight.test.mts", "android/tests/build-identity.py"],
    steps: [{ argv: node("--test", "android/tests/kiken-saito/kiken-saito-device-preflight.test.mts") }, { argv: py("-I", "android/tests/build-identity.py") }] },
  { id: "operator-unit", kind: "ci", runsOn: "awai-ci", ciStep: "operator-unit", description: "Operator tool and Store release unit tests", programs: [],
    steps: [{ argv: node("--test", "scripts/operator/*.test.mts", "scripts/operator/virtio-dryrun/virtio-dryrun.test.mts") },
      { argv: node("--test", "android/tests/next-catalog.test.mts", "android/tests/store-release.test.mts") }] },
  { id: "awai-esim-ntn", kind: "ci", runsOn: "awai-ci", ciStep: "awai-esim-ntn", description: "eSIM NTN unit tests and Cuttlefish harness check", programs: ["packages/awai-esim-ntn/src/cuttlefish-harness.mts", "packages/awai-private-host/private-host.test.mts"],
    steps: [{ argv: node("--test", "packages/awai-esim-ntn/test/esim-ntn.test.mts", "packages/awai-private-host/private-host.test.mts") }, { argv: node("packages/awai-esim-ntn/src/cuttlefish-harness.mts", "--check") }] },
  { id: "murakumo-phi-path", kind: "ci", runsOn: "awai-ci", ciStep: "murakumo-phi-path", description: "Murakumo phi path tests and source release check", programs: ["apps/murakumo/scripts/check-release.py"],
    steps: [{ argv: node("--test", "apps/murakumo/test/phi-path.test.mts") }, { argv: py("apps/murakumo/scripts/check-release.py", "--source") }, { argv: py("-m", "unittest", "-v", "apps/murakumo/test/release_check_test.py") }] },
  { id: "otehon-yotei-fast", kind: "ci", runsOn: "awai-ci", ciStep: "otehon-yotei-fast", description: "Otehon Yotei fast check", programs: ["scripts/ci/otehon-yotei.mts"], steps: [{ argv: node("scripts/ci/otehon-yotei.mts", "--mode", "fast") }] },
  { id: "awai-storybook-unit", kind: "ci", runsOn: "awai-ci", ciStep: "awai-storybook-unit", description: "Awai Storybook type check and unit tests", programs: ["packages/awai-storybook/package.json"],
    steps: [{ argv: ["pnpm", "run", "check"], cwd: "packages/awai-storybook" }, { argv: ["pnpm", "test"], cwd: "packages/awai-storybook" }] },
  { id: "otehon-shell-unit", kind: "ci", runsOn: "awai-ci", ciStep: "otehon-shell-unit", description: "Itonami shell unit tests (externs, disclosures, screens)", programs: ["otehon/shell/package.json"],
    steps: [{ argv: ["npm", "test"], cwd: "otehon/shell" }] },
  { id: "awai-storybook-build", kind: "ci", runsOn: "awai-ci", ciStep: "awai-storybook-build", description: "Awai Storybook build, consumer check and static Storybook", programs: ["packages/awai-storybook/package.json"],
    steps: [{ argv: ["pnpm", "run", "build"], cwd: "packages/awai-storybook" }, { argv: ["pnpm", "run", "check:consumer"], cwd: "packages/awai-storybook" }, { argv: ["pnpm", "run", "build-storybook"], cwd: "packages/awai-storybook" }] },
  { id: "webview-privacy", kind: "ci", runsOn: "awai-ci", ciStep: "webview-privacy", description: "Form service rule for WebView: unit test, library compile and Store wiring", programs: [],
    steps: [{ argv: node("--test", "packages/awai-webview-privacy/test/form-service-off.test.mts") }] },
  { id: "draft-apks", kind: "ci", runsOn: "awai-ci", ciStep: "draft-apks", description: "Release APKs of Payment Drafts and Securities Drafts for arm64 and x86_64 (unsigned)", programs: ["scripts/ci/draft-apks.mts", "apps/payment-drafts/package.json", "apps/securities-drafts/package.json"],
    steps: [{ argv: node("scripts/ci/draft-apks.mts") }] },
  { id: "static-ratchets", kind: "ci", runsOn: "awai-ci", ciStep: "static-ratchets", description: "7 canonical static analysis ratchets and unit tests (AWAI-4732)", programs: ["scripts/static-ratchets.mts", "scripts/static-ratchets.test.mts", "contracts/ratchet-baseline.json"],
    steps: [{ argv: node("scripts/static-ratchets.mts", "--check") }, { argv: node("--test", "scripts/static-ratchets.test.mts") }] },
  { id: "golden-journeys-v1", kind: "ci", runsOn: "awai-ci", ciStep: "golden-journeys-v1", description: "Awai OS Golden Journey v1 (01-04) OSDK contract checks and unit tests (AWAI-4732, AWAI-4791)", programs: ["tests/golden-journeys/awai-os-golden-journeys.mts", "tests/golden-journeys/awai-os-golden-journeys-part2.mts", "tests/golden-journeys/awai-os-golden-journeys.test.mts"],
    steps: [{ argv: node("tests/golden-journeys/awai-os-golden-journeys.mts", "--check") }, { argv: node("--test", "tests/golden-journeys/awai-os-golden-journeys.test.mts") }] },
  { id: "common-ship-bar", kind: "ci", runsOn: "awai-ci", ciStep: "common-ship-bar", description: "The common ship criteria and each target's profile resolve, 7735HS keeps its verdicts, the customer feed offers only builds that pass, PC drivers and firmware stay out of other targets, and a release record passes only with every criterion of every target (AWAI-4808)", programs: ["android/desktop/pc-ab-device/osdk/ship-os.mts"],
    steps: [{ argv: node("--test", "android/desktop/pc-ab-device/osdk/ship-os.test.mts", "android/desktop/pc-ab-device/osdk/products.test.mts", "android/desktop/pc-ab-device/osdk/release-record.test.mts", "android/desktop/pc-ab-device/osdk/publish-common-release.test.mts", "android/desktop/pc-ab-device/osdk/pilot-feed-pr.test.mts", "deploy/ota-feed/test/worker.test.js") },
      { argv: node("android/desktop/pc-ab-device/osdk/release-record.mts", "check") },
      { argv: node("--test", "android/desktop/pc-ab-device/osdk/vm-arm64-actions.test.mts", "android/desktop/pc-ab-device/osdk/pc-source-compare.test.mts", "android/desktop/pc-ab-device/osdk/target-files-compare.test.mts", "android/desktop/pc-ab-device/osdk/recompile-parts.test.mts", "android/desktop/pc-ab-device/osdk/gate-error.test.mts", "android/desktop/pc-ab-device/osdk/product-signing-actions.test.mts") }, { argv: ["python3", "android/desktop/vm-arm64/test_stage_vm_arm64.py"] }, { argv: ["python3", "android/desktop/vm-arm64/test_vm_colours.py"] },
      { argv: ["python3", "android/release-signing/product/test_product_signing.py"] }, { argv: ["python3", "android/desktop/mainline-generic/test_stage_pinned_gbl.py"] },
      { argv: ["python3", "android/desktop/test_products.py"] }, { argv: ["python3", "-B", "deploy/ota-feed/test/test_publish_index.py"] }, { argv: ["python3", "-B", "deploy/ota-feed/test/test_publish_vm_builds.py"] },
      { argv: ["python3", "android/desktop/mainline-standard-apps/test_stage_standard_apps.py"] }] },
  { id: "cuttlefish-snapshot-ota-contract", kind: "ci", runsOn: "awai-ci", ciStep: "cuttlefish-snapshot-ota-contract", description: "Cuttlefish snapshot restore and A/B OTA rollback OSDK contract checks and unit tests (AWAI-4791)", programs: ["android/desktop/pc-ab-device/osdk/cuttlefish-snapshot-ota-contract.mts", "android/desktop/pc-ab-device/osdk/cuttlefish-snapshot-ota-contract.test.mts"],
    steps: [{ argv: node("android/desktop/pc-ab-device/osdk/cuttlefish-snapshot-ota-contract.mts", "--check") }, { argv: node("--test", "android/desktop/pc-ab-device/osdk/cuttlefish-snapshot-ota-contract.test.mts") }] },
  { id: "perf-awai-os-ota-webview-ipc", kind: "ci", runsOn: "awai-ci", ciStep: "perf-awai-os-ota-webview-ipc", description: "N/10N count-based performance contract for OTA delta and WebView 157 lazy mount IPC (AWAI-4791)", programs: ["tests/perf-contracts/perf-awai-os-ota-webview-ipc.mts", "tests/perf-contracts/perf-awai-os-ota-webview-ipc.test.mts"],
    steps: [{ argv: node("tests/perf-contracts/perf-awai-os-ota-webview-ipc.mts", "--check") }, { argv: node("--test", "tests/perf-contracts/perf-awai-os-ota-webview-ipc.test.mts") }] },
  { id: "adr-oac-conformance", kind: "ci", runsOn: "awai-ci", ciStep: "adr-oac-conformance", description: "No-R2 ADR (docs/adr/20261123-no-r2-yataverse-only.md) as clause records with a conformance test over the tracked tree (KOTOBA-1123); spec sentences checked against the code (KOTOBA-1131)", programs: ["docs/adr/oac/20261123-no-r2-yataverse-only.mts", "docs/adr/oac/20261123-no-r2-yataverse-only.test.mts", "docs/spec-clauses/spec-clauses.mts", "docs/spec-clauses/spec-clauses.test.mts"],
    steps: [{ argv: node("--test", "docs/adr/oac/20261123-no-r2-yataverse-only.test.mts", "docs/spec-clauses/spec-clauses.test.mts") }] },

  // ---------- gates migrated from .github/workflows (GitHub Actions is disabled for this repository) ----------
  { id: "agent-home", kind: "ci", runsOn: "awai-ci", migratedFrom: ".github/workflows/agent-home.yml", description: "Agent Home ontology drift, polyglot check, tests and build", programs: ["android/agent-home/package.json"],
    install: [{ argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "android/agent-home" }],
    steps: [
      { drift: "android/agent-home/home-ontology.json", argv: ["pnpm", "run", "compile"], cwd: "android/agent-home" },
      { drift: "android/agent-home/session-ontology.json", argv: ["pnpm", "run", "compile:sessions"], cwd: "android/agent-home" },
      { drift: "android/agent-home/design/experience-ontology.json", argv: ["pnpm", "run", "compile:experience"], cwd: "android/agent-home" },
      { argv: node("android/desktop/pc-ab-device/osdk/polyglot/generate.mts", "--check") },
      { argv: ["pnpm", "test"], cwd: "android/agent-home" },
      { argv: ["pnpm", "run", "build"], cwd: "android/agent-home" },
    ] },
  { id: "store-site", kind: "ci", runsOn: "awai-ci", ciStep: "store-site", description: "The public Store returns the published bytes, and the key-list procedure works (AWAI-4208, AWAI-3776)", programs: ["store/site/identity.test.mts", "store/site/verify-publication.test.mjs", "store/latest/key-operations.test.mts"],
    steps: [{ argv: node("--test", "store/site/identity.test.mts", "store/site/verify-publication.test.mjs", "store/latest/key-operations.test.mts") }] },
  { id: "bengoshi", kind: "ci", runsOn: "awai-ci", migratedFrom: ".github/workflows/bengoshi.yml", description: "Bengoshi web build, tests and public check", programs: ["apps/bengoshi/scripts/build.mts", "apps/bengoshi/scripts/check-public.mts"],
    steps: [{ argv: node("scripts/build.mts"), cwd: "apps/bengoshi" }, { argv: node("--test", "test/*.test.mts"), cwd: "apps/bengoshi" }, { argv: node("scripts/check-public.mts"), cwd: "apps/bengoshi" }] },
  { id: "robotnix-eval", kind: "ci", runsOn: "nix-host", migratedFrom: ".github/workflows/cicscd-toc-osdk.yml", description: "Robotnix zero-fetch flake check, summary, EFI golden and prebuilt overlay checks", programs: ["android/desktop/mainline-generic/robotnix/flake.nix"],
    steps: [
      { argv: ["nix", "flake", "check", "--no-build", "./android/desktop/mainline-generic/robotnix"] },
      { argv: ["nix", "eval", "--json", "./android/desktop/mainline-generic/robotnix#summary"] },
      { argv: ["nix", "build", "--no-link", "./android/desktop/mainline-generic/robotnix#checks.x86_64-linux.efi-profiles-golden"] },
      { argv: ["nix", "build", "--no-link", "./android/desktop/mainline-generic/robotnix#checks.x86_64-linux.prebuilt-overlay-check"] },
    ] },
  { id: "murakumo-native-pins", kind: "ci", runsOn: "android-sdk-host", migratedFrom: ".github/workflows/cicscd-toc-osdk.yml", description: "Rebuild Murakumo native engines from pinned archives and compare with native-pins.json (ANDROID_NDK_HOME must point at NDK 27.0.12077973)",
    programs: ["apps/murakumo/scripts/build-native.py", "apps/murakumo/scripts/build-image-native.py", "apps/murakumo/scripts/verify-native-pins.py"], params: { out: "^/[A-Za-z0-9._/-]+$" },
    steps: [
      { argv: py("apps/murakumo/scripts/build-native.py", "--out", "{out}", "arm64-v8a", "x86_64") },
      { argv: py("apps/murakumo/scripts/build-image-native.py", "arm64-v8a", "x86_64") },
      { copy: ["apps/murakumo/src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/libawai_diffusion.so", "{out}/arm64-v8a/libawai_diffusion.so"] },
      { copy: ["apps/murakumo/src-tauri/gen/android/app/src/main/jniLibs/x86_64/libawai_diffusion.so", "{out}/x86_64/libawai_diffusion.so"] },
      { argv: py("apps/murakumo/scripts/verify-native-pins.py", "--dir", "{out}") },
      { argv: py("-m", "unittest", "-v", "release_check_test.NativePins"), cwd: "apps/murakumo/test", env: { MURAKUMO_NATIVE_DIR: "{out}" } },
    ] },
  { id: "otehon-yotei-full", kind: "ci", runsOn: "nix-host", migratedFrom: ".github/workflows/cicscd-toc-osdk.yml", description: "Otehon Yotei full Nix build and delivery export", programs: ["scripts/ci/otehon-yotei.mts"], steps: [{ argv: node("scripts/ci/otehon-yotei.mts", "--mode", "full") }] },
  { id: "osdk-react-qa", kind: "ci", runsOn: "gad", migratedFrom: ".github/workflows/osdk-react-qa.yml", description: "OSDK React QA check, tests, build and browser tests", programs: ["tests/osdk-react-qa/package.json"],
    install: [{ argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "tests/osdk-react-qa" }],
    steps: [{ argv: ["pnpm", "run", "check"], cwd: "tests/osdk-react-qa" }, { argv: ["pnpm", "test"], cwd: "tests/osdk-react-qa" }, { argv: ["pnpm", "run", "build"], cwd: "tests/osdk-react-qa" }, { argv: ["pnpm", "run", "test:browser"], cwd: "tests/osdk-react-qa" }] },
  { id: "sanka-vm", kind: "ci", runsOn: "nix-kvm-host", migratedFrom: ".github/workflows/sanka-vm-gate.yml", description: "Sanka VM gate (Nix and /dev/kvm; writes result/evidence.json)", programs: ["scripts/ci/sanka-vm-gate.sh"], steps: [{ argv: ["bash", "scripts/ci/sanka-vm-gate.sh"] }] },
  { id: "system-bars", kind: "ci", runsOn: "awai-ci", migratedFrom: ".github/workflows/system-bars.yml", description: "System bars unit tests and duplication, wiring and theme gate", guarded: true,
    // check-system-bars.py reads these build scripts (it never runs them); they are pinned here with it.
    programs: ["packages/awai-system-bars/test/run_tests.py", "scripts/check-system-bars.py", "android/build.py", "android/sanka/build.py", "android/shirohan/build.py"],
    steps: [{ argv: py("packages/awai-system-bars/test/run_tests.py"), env: { PYTHONPATH: "" } }, { argv: py("scripts/check-system-bars.py") }] },

  // ---------- CI runner preparation (fixed host setup a gate needs on a GitHub-hosted runner) ----------
  { id: "runner-kvm-access", kind: "ci", runsOn: "github-runner", migratedFrom: ".github/workflows/sanka-vm-gate.yml", description: "Let the runner user open /dev/kvm (udev rule, reload, trigger)", programs: [],
    steps: [
      { argv: ["sudo", "tee", "/etc/udev/rules.d/99-kvm4all.rules"], stdin: 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\n' },
      { argv: ["sudo", "udevadm", "control", "--reload-rules"] },
      { argv: ["sudo", "udevadm", "trigger", "--name-match=kvm"] },
    ] },
  { id: "android-ndk-provision", kind: "ci", runsOn: "github-runner", migratedFrom: ".github/workflows/cicscd-toc-osdk.yml", description: "Install NDK 27.0.12077973 with the SDK's own sdkmanager (idempotent)", programs: [], params: { sdk: "^/[A-Za-z0-9._/-]+$" },
    steps: [{ argv: ["{sdk}/cmdline-tools/latest/bin/sdkmanager", "--install", "ndk;27.0.12077973"], stdin: "y\n".repeat(16) }] },

  // ---------- verifiers (read-only checks an operator or agent runs on demand) ----------
  { id: "verify-on-mac", kind: "verifier", runsOn: "operator-mac", passthrough: true, description: "Fresh-AVD verification of an arm64-v8a build on a Mac", programs: ["android/avd/verify-on-mac.py"], steps: [{ argv: py("android/avd/verify-on-mac.py") }] },
  { id: "check-nv-index-plan", kind: "verifier", runsOn: "gad", passthrough: true, description: "Check a proposed TPM NV index plan against the device inventory and verified vbmeta", programs: ["android/desktop/mainline-generic/efi/check-nv-index-plan.py"], steps: [{ argv: py("android/desktop/mainline-generic/efi/check-nv-index-plan.py") }] },
  { id: "efi-check-host", kind: "verifier", runsOn: "gad", passthrough: true, description: "Check the GBL build host (checkout, rustc, output directory)", programs: ["android/desktop/mainline-generic/efi/check_host.py"], steps: [{ argv: py("-I", "android/desktop/mainline-generic/efi/check_host.py") }] },
  { id: "verify-uefi-enrollment", kind: "verifier", runsOn: "lab-lan-host", passthrough: true, description: "Read back the enrolled UEFI PK, KEK and db against the expected certificate digests", programs: ["android/desktop/pc-ab-device/verify-uefi-enrollment.py"], steps: [{ argv: py("android/desktop/pc-ab-device/verify-uefi-enrollment.py") }] },
  { id: "verify-pc-image", kind: "verifier", runsOn: "gad", passthrough: true, description: "Verify a PC candidate ISO", programs: ["android/desktop/verify-pc-image.py"], steps: [{ argv: py("android/desktop/verify-pc-image.py") }] },
  { id: "verify-vm", kind: "verifier", runsOn: "gad", passthrough: true, description: "Verify a desktop build in an Android VM over adb", programs: ["android/desktop/verify-vm.py"], steps: [{ argv: py("android/desktop/verify-vm.py") }] },
  { id: "verify-selinux-policy", kind: "verifier", runsOn: "gad", passthrough: true, description: "Compare SELinux mac_permissions policies of prepared and signed target-files with the release certificates (public certificates only)", programs: ["android/release-signing/verify-selinux-policy.py"], steps: [{ argv: py("-I", "android/release-signing/verify-selinux-policy.py") }] },
  { id: "check-seinfo-certs", kind: "verifier", runsOn: "gad", passthrough: true, description: "Check that seinfo certificates in a signed tree match the platform, network_stack, media and APEX app signers", programs: ["android/release-signing/check-seinfo-certs.py"], steps: [{ argv: py("-I", "android/release-signing/check-seinfo-certs.py") }] },
  { id: "verify-wired-payload", kind: "verifier", runsOn: "gad", passthrough: true, description: "Verify the wired OTA payload route: tool selection (select) and the worker's dispatch receipt (verify-dispatch); keyless", programs: ["android/release-signing/verify-wired-payload.py"], steps: [{ argv: py("-I", "android/release-signing/verify-wired-payload.py") }] },
  { id: "device-ontology-check", kind: "verifier", runsOn: "android-sdk-host", passthrough: true, description: "Device ontology spike compile check against an android.jar", programs: ["android/spikes/device-ontology/check.sh"], steps: [{ argv: ["bash", "android/spikes/device-ontology/check.sh"] }] },
  { id: "device-ontology-fixture", kind: "verifier", runsOn: "gad", passthrough: true, description: "Device ontology spike fixture check", programs: ["android/spikes/device-ontology/check-fixture.py"], steps: [{ argv: py("-I", "android/spikes/device-ontology/check-fixture.py") }] },
  { id: "persistence-gpt-audit", kind: "verifier", runsOn: "lab-lan-host", passthrough: true, description: "Collect the read-only GPT audit from the audit initrd (payload: persistence-gpt-audit-initrd)", programs: ["android/desktop/persistence/collect-gpt-audit.py"], steps: [{ argv: py("android/desktop/persistence/collect-gpt-audit.py") }] },
  { id: "persistence-state-audit", kind: "verifier", runsOn: "lab-lan-host", passthrough: true, description: "Record mounts and image state of the persistent desktop over adb", programs: ["android/desktop/persistence/state-audit.mjs"], steps: [{ argv: node("android/desktop/persistence/state-audit.mjs") }] },
  { id: "persistence-verify-staged", kind: "verifier", runsOn: "lab-lan-host", passthrough: true, description: "Verify the staged restore root (public markers and encrypted-block hashes)", programs: ["android/desktop/persistence/verify-staged.mjs"], steps: [{ argv: node("android/desktop/persistence/verify-staged.mjs") }] },
  { id: "persistence-verify-native-peers", kind: "verifier", runsOn: "lab-lan-host", passthrough: true, description: "Operator acceptance of each restored app's native identity", programs: ["android/desktop/persistence/verify-native-peers.mjs"], steps: [{ argv: node("android/desktop/persistence/verify-native-peers.mjs") }] },

  // ---------- payloads (run inside a device initrd, never on the host) ----------
  { id: "persistence-audit-initrd", kind: "payload", runsOn: "device-initrd", description: "BusyBox /init of the read-only audit boot profile", programs: ["android/desktop/persistence/init-audit.sh"], steps: [] },
  { id: "persistence-boot-initrd", kind: "payload", runsOn: "device-initrd", description: "BusyBox /init of the persistent and recovery boot profiles; both run verify-images.sh before boot", programs: ["android/desktop/persistence/init-persistent.sh", "android/desktop/persistence/init-recovery.sh", "android/desktop/persistence/verify-images.sh"], steps: [] },
  { id: "persistence-gpt-audit-initrd", kind: "payload", runsOn: "device-initrd", description: "BusyBox /init and server of the GPT audit initrd (serve-gpt-audit.sh runs under it)", programs: ["android/desktop/persistence/init-gpt-audit.sh", "android/desktop/persistence/serve-gpt-audit.sh"], steps: [] },
];

// ---------- validation ----------
export interface GateRequest { gateId: string; args?: string[]; params?: Record<string, string>; install?: boolean }
export interface ResolvedStep { guardedChild?: string; argv?: string[]; cwd: string; env?: Record<string, string>; stdin?: string; copy?: [string, string]; drift?: string }
export interface GateReceipt {
  schema: typeof GATE_SCHEMA; phase: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE"; gateId: string; kind: Gate["kind"]; runsOn: RunsOn;
  steps: ResolvedStep[]; programDigests: Record<string, string>; receiptDigest: string; ok: boolean; reasons: string[];
  exitCode?: number; failedStep?: number;
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const ARG_RE = /^[^\0\n\r]{0,4096}$/;

function expandGlob(root: string, cwd: string, a: string): string[] {
  if (!a.includes("*")) return [a];
  const dir = path.posix.dirname(a), pat = path.posix.basename(a);
  if (dir.includes("*")) return [a];
  const re = new RegExp(`^${pat.split("*").map(s => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
  let names: string[] = [];
  try { names = readdirSync(path.join(root, cwd, dir)).filter(n => re.test(n)).sort(); } catch { /* no dir */ }
  return names.length ? names.map(n => `${dir}/${n}`) : [a];
}

/** VALIDATE_ONLY: a pure function of the registry, the request and the program bytes. */
export function validateGate(req: GateRequest, root = REPO_ROOT, gates = GATES): GateReceipt {
  const g = gates.find(x => x.id === req.gateId);
  const reasons: string[] = [];
  if (!g) return { schema: GATE_SCHEMA, phase: "VALIDATE_ONLY", gateId: req.gateId, kind: "ci", runsOn: "awai-ci", steps: [], programDigests: {}, receiptDigest: "", ok: false, reasons: [`unknown gate ${req.gateId}`] };
  const args = req.args ?? [], params = req.params ?? {};
  if (args.length && !g.passthrough) reasons.push(`${g.id} takes no program arguments`);
  for (const a of args) if (!ARG_RE.test(a)) reasons.push("an argument holds a control character or is too long");
  for (const [k, v] of Object.entries(params)) {
    const pat = g.params?.[k];
    if (!pat) reasons.push(`unknown parameter ${k}`);
    else if (!new RegExp(pat).test(v)) reasons.push(`parameter ${k} does not match ${pat}`);
  }
  for (const k of Object.keys(g.params ?? {})) if (!(k in params)) reasons.push(`missing parameter ${k}`);
  if (g.kind === "payload") reasons.push(`${g.id} runs inside a device initrd (${g.runsOn}); the host does not run it`);
  const sub = (s: string) => s.replace(/\{(\w+)\}/g, (_, k) => params[k] ?? `{${k}}`);
  const programDigests: Record<string, string> = {};
  for (const p of g.programs) {
    const f = path.join(root, p);
    if (!existsSync(f)) reasons.push(`program ${p} is missing`);
    else programDigests[p] = sha(readFileSync(f));
  }
  const steps: ResolvedStep[] = [];
  for (const i of req.install ? g.install ?? [] : []) steps.push({ argv: i.argv, cwd: i.cwd ?? "." });
  g.steps.forEach((s, n) => {
    if ("copy" in s) { steps.push({ copy: [sub(s.copy[0]), sub(s.copy[1])], cwd: "." }); return; }
    const cwd = s.cwd ?? ".";
    const argv = s.argv.map(sub).flatMap(a => expandGlob(root, cwd, a));
    const last = n === g.steps.length - 1;
    const st: ResolvedStep = { argv: g.passthrough && last ? [...argv, ...args] : argv, cwd };
    if ("env" in s && s.env) st.env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, sub(v)]));
    if ("drift" in s) st.drift = s.drift;
    if ("stdin" in s && s.stdin !== undefined) st.stdin = s.stdin;
    // A bootstrap can extract and start a guarded, zero-argument child. Pin both
    // the bootstrap argv and the registered child's path and bytes in the receipt.
    if ("guardedChild" in s && s.guardedChild !== undefined) {
      if (!g.guarded || !g.programs.includes(s.guardedChild) || argv.some(a => g.programs.includes(a)))
        reasons.push("ambiguous or unregistered guarded child");
      st.guardedChild = s.guardedChild;
    }
    steps.push(st);
  });
  const body = { gateId: g.id, kind: g.kind, runsOn: g.runsOn, steps, programDigests };
  return { schema: GATE_SCHEMA, phase: "VALIDATE_ONLY", ...body, receiptDigest: sha(JSON.stringify(body)), ok: reasons.length === 0, reasons };
}

/** VALIDATE_AND_EXECUTE: re-validates, refuses without the matching VALIDATE_ONLY receipt, then runs every step in order. */
export interface GateCapture { stdout: string; stderr: string; timeout: number }
export function executeGate(req: GateRequest, receiptDigest: string, root = REPO_ROOT, gates = GATES, now = () => new Date(), capture?: GateCapture): GateReceipt {
  const v = validateGate(req, root, gates);
  const out: GateReceipt = { ...v, phase: "VALIDATE_AND_EXECUTE" };
  if (!v.ok) return out;
  if (receiptDigest !== v.receiptDigest) return { ...out, ok: false, reasons: ["receipt does not match the VALIDATE_ONLY digest of this request"] };
  const g = gates.find(x => x.id === req.gateId)!;
  if (g.id === "runner-kvm-access" && process.env.GITHUB_ACTIONS !== "true") {
    return { ...out, ok: false, reasons: [JSON.stringify(buildRootOnlyHumanStep("runner-kvm-udev-rule", { gateId: g.id }))] };
  }
  // A guarded program checks that this run is executing: one run row per step in a private journal
  // (validateReceiptDigest = this receipt, the program's path, SHA-256 and exact arguments).
  const dir = g.guarded ? mkdtempSync(path.join(tmpdir(), "gate-run-")) : undefined;
  try { return runSteps(v, out, g, root, receiptDigest, dir, now, capture); } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
}

function runSteps(v: GateReceipt, out: GateReceipt, g: Gate, root: string, receiptDigest: string, dir: string | undefined, now: () => Date, capture?: GateCapture): GateReceipt {
  for (let i = 0; i < v.steps.length; i++) {
    const s = v.steps[i];
    const cwd = path.join(root, s.cwd);
    if (s.copy) {
      try { copyFileSync(path.resolve(root, s.copy[0]), path.resolve(root, s.copy[1])); } catch (e) { return { ...out, ok: false, failedStep: i, exitCode: 1, reasons: [`copy failed: ${(e as Error).message}`] }; }
      continue;
    }
    const before = s.drift ? sha(readFileSync(path.join(root, s.drift))) : undefined;
    let guard: Record<string, string> = {};
    const at = dir ? s.argv!.findIndex(a => g.programs.includes(a)) : -1;
    if (dir && (at >= 0 || s.guardedChild)) {
      const journal = path.join(dir, `run-${i}.jsonl`); // one row per journal: the guard matches rows by receipt
      const row = { runId: `${g.id}.${i}`, gateId: g.id, validateReceiptDigest: receiptDigest, mode: "VALIDATE_AND_EXECUTE", state: "executing", at: now().toISOString(), guard: guardBinding(s.guardedChild ?? s.argv![at], s.guardedChild ? [] : s.argv!.slice(at + 1), root) };
      appendFileSync(journal, JSON.stringify({ action: "record-gate-run", params: row }) + "\n", { mode: 0o600 });
      guard = guardEnv(receiptDigest, journal);
    }
    const r = spawnSync(s.argv![0], s.argv!.slice(1), { cwd, stdio: capture ? "pipe" : [s.stdin === undefined ? "inherit" : "pipe", "inherit", "inherit"], timeout: capture?.timeout, input: s.stdin, env: { ...process.env, ...(s.env ?? {}), ...guard } });
    if (capture) {
      capture.stdout += r.stdout?.toString() ?? "";
      capture.stderr += r.stderr?.toString() ?? "";
    }
    const code = r.status ?? 1;
    if (code !== 0) return { ...out, ok: false, failedStep: i, exitCode: code, reasons: [`step ${i} (${s.argv!.join(" ")}) exited ${code}${r.error ? `: ${r.error.message}` : ""}`] };
    if (s.drift && sha(readFileSync(path.join(root, s.drift))) !== before) return { ...out, ok: false, failedStep: i, exitCode: 1, reasons: [`${s.drift} changed: regenerate and commit it`] };
  }
  return { ...out, exitCode: 0 };
}

// ---------- CLI ----------
/** The plan / run / ci / list command line over a registry; host-ops.mts reuses it. */
export function gateCli(registry: Gate[], argv: string[], name: string): void {
  const dd = argv.indexOf("--");
  const own = dd < 0 ? argv : argv.slice(0, dd), passArgs = dd < 0 ? [] : argv.slice(dd + 1);
  const [cmd, gateId] = own;
  const one = (k: string) => { const i = own.indexOf(k); return i < 0 ? undefined : own[i + 1]; };
  const params = Object.fromEntries(own.flatMap((a, i) => (a === "--param" ? [own[i + 1].split(/=(.*)/s).slice(0, 2)] : [])));
  const ledger = one("--ledger");
  const emit = (r: GateReceipt) => {
    const line = JSON.stringify({ ...r, at: new Date().toISOString() });
    process.stderr.write(`gate-receipt ${line}\n`);
    if (ledger) appendFileSync(ledger, line + "\n");
  };
  const req: GateRequest = { gateId, args: passArgs, params, install: own.includes("--install") };
  if (cmd === "list") {
    for (const g of registry) console.log(`${g.id.padEnd(32)} ${g.kind.padEnd(9)} ${g.runsOn.padEnd(17)} ${g.ciStep ? `ci:${g.ciStep}` : ""}${g.migratedFrom ? ` from ${g.migratedFrom}` : ""}`);
  } else if (cmd === "plan") {
    const v = validateGate(req, REPO_ROOT, registry);
    process.stdout.write(JSON.stringify(v, null, 2) + "\n");
    process.exit(v.ok ? 0 : 2);
  } else if (cmd === "run") {
    const r = executeGate(req, one("--receipt") ?? "", REPO_ROOT, registry);
    emit(r);
    process.exit(r.ok ? 0 : r.exitCode || 2);
  } else if (cmd === "ci") {
    if (passArgs.length) { console.error("ci takes no program arguments; use plan and run"); process.exit(2); }
    const v = validateGate(req, REPO_ROOT, registry);
    emit(v);
    if (!v.ok) { for (const x of v.reasons) console.error(`gate: ${x}`); process.exit(2); }
    const r = executeGate(req, v.receiptDigest, REPO_ROOT, registry);
    emit(r);
    if (!r.ok) for (const x of r.reasons) console.error(`gate: ${x}`);
    process.exit(r.ok ? 0 : r.exitCode || 2);
  } else {
    console.error(`usage: ${name} list | plan <gate> [-- args] | run <gate> --receipt <digest> [-- args] | ci <gate>`); process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) gateCli(GATES, process.argv.slice(2), "gates.mts");
