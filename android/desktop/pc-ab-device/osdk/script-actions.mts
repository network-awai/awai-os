// script-actions.mts: the signing, release-check and OTA-publish scripts as OSDK Action / Function specs
// (codex:osdk-sign-publish, item 1336). sign-publish.mts runs them as the `script` Action (VALIDATE_ONLY ->
// VALIDATE_AND_EXECUTE with the receipt) or the `script` Function (read-only checks).
//
// A spec fixes the program, its subcommand and what may be passed: only the flags the script itself declares in
// `--help` (or the fixed list below), the files that must exist, the files whose SHA-256 must equal a stated value,
// the outputs that must not exist yet, values that must stay on the pilot feed, and whether the owner approves the
// step. Nothing else reaches the script. Key material never appears in an argument: a value holding a private key
// or a 1Password reference is refused (the owner-approved 1Password reads stay inside the scripts themselves).
//
//   node sign-publish.mts validate --action script --spec ID [--stdout FILE] [--env NAME=VALUE ...] -- ARGS...
//   node sign-publish.mts execute --run RUN_ID --receipt DIGEST [--approval REF]
//   node sign-publish.mts function script --spec ID [--stdout FILE] -- ARGS...
import { pilot143 } from "../../../agent-home/design/session-versions.mts";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A reference to one argument: `--flag` (its value), `#N` (the N-th positional) or `env:NAME`. */
export type Ref = string;
export type ScriptSpec = {
  id: string;
  /** Repository path of the implementation. */
  script: string;
  run: "python3" | "bash" | "node" | "exec" | "python-unittest";
  /** For run "exec": the program (an absolute path is given with --binary when this is undefined). */
  program?: string;
  sub?: string[];
  effect: "action" | "function";
  requiresOwner?: boolean;
  /** "help": the flags the script's own `--help` lists. Otherwise the allowed flags; `--x=` takes one value. */
  flags: "help" | string[];
  forbid?: string[];
  require?: string[];
  positional?: [number, number];
  inputs?: Ref[];
  hashes?: [Ref, Ref][];
  outputs?: Ref[];
  values?: Record<Ref, RegExp>;
  env?: string[];
  stdout?: boolean;
  cwd?: "repo" | "script";
  note: string;
  /** The program carries the run-guard.mts check: the Action records a guard binding and starts it with the run receipt. */
  guarded?: boolean;
  /** Repository programs the script starts itself; their SHA-256 goes into the receipt with the script's. */
  runs?: string[];
};

/** The pilot feed URL template the Updater is built with (deploy/ota-feed). Customer feeds are refused. */
export const PILOT_FEED_TEMPLATE = /^https:\/\/ota\.awai\.network\/v1\/pc\/pilot\/\{device\}\/\{incr\}\/builds\.json$/;
const FDROID_REPO_URL = /^https:\/\/ota\.awai\.network\/v1\/pc\/standard-apps\/fdroid\/repo\/?$/;
const HEX256 = /^[0-9a-f]{64}$/;
const RELEASE_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PILOT_DEVICE = /^Generic_x86_64$/;
const VM_CATALOG = /^https:\/\/ota\.awai\.network\/v1\/vm\/arm64\/builds\.json$/;
const UF = "android/desktop/pc-ab-device/updater-feed.py";
const RS = "android/release-signing";
const PS = `${RS}/product`;
const PS_RUNS = ["vault.py", "remote_signer.py", "signer_check.py", "roles.json"].map((f) => `${PS}/${f}`);
const UK = "android/desktop/pc-ab-device/uefi-keys";

const VM_TRUST = ["--version", "--sdk", "--java", "--out", "--fdroid-update-config", "--vm-tls-ca", "--key-list", "--catalog-keystore", "--catalog-key-alias", "--catalog-pass-env",
  "--keystore", "--key-alias", "--keystore-pass-env"];
const VM_HOME = VM_TRUST.filter((f) => f !== "--fdroid-update-config" && f !== "--vm-tls-ca");

export const SCRIPT_SPECS: ScriptSpec[] = [
  // ---- Updater feed and A/B OTA (pc-ab-device README "Updater feed in the release build"). stage-build-candidate,
  // check-ota-source, make-tf-disk and pc-firmware are build-ops.mts Actions (codex:osdk-build).
  { id: "updater-feed.configure-release", script: UF, run: "python3", sub: ["configure-release"], effect: "action", flags: "help", positional: [2, 2], inputs: ["#0"], values: { "#1": PILOT_FEED_TEMPLATE }, note: "Point the Updater source at the pilot feed" },
  { id: "updater-feed.verify-target-files", script: UF, run: "python3", sub: ["verify-target-files"], effect: "function", flags: "help", positional: [2, 2], inputs: ["#0"], hashes: [["#0", "--sha256"]], values: { "#1": PILOT_FEED_TEMPLATE, "--device": PILOT_DEVICE }, note: "Check signed target-files carry the pilot feed and the expected APKs" },
  { id: "updater-feed.check-privapp", script: UF, run: "python3", sub: ["check-privapp"], effect: "function", flags: "help", positional: [1, 1], inputs: ["#0"], stdout: true, note: "Check every priv-app privileged permission against the allowlists in target-files (AWAI-4332)" },
  { id: "updater-feed.generate-ota", script: UF, run: "python3", sub: ["generate-ota"], effect: "action", flags: "help", positional: [2, 2], inputs: ["#0"], hashes: [["#0", "--target-sha256"]], outputs: ["#1"], stdout: true, note: "Generate the full A/B OTA from signed target-files" },
  { id: "updater-feed.verify-ota", script: UF, run: "python3", sub: ["verify-ota"], effect: "function", flags: "help", positional: [3, 3], inputs: ["#0", "#1", "#2"], hashes: [["#2", "--target-sha256"]], stdout: true, note: "Verify the OTA package and payload signatures" },
  { id: "updater-feed.make-index", script: UF, run: "python3", sub: ["make-index"], effect: "action", flags: "help", positional: [2, 2], inputs: ["#0"], hashes: [["#0", "--sha256"]], values: { "--device": PILOT_DEVICE }, stdout: true, note: "Make a pilot feed index entry for a verified OTA" },
  { id: "ota-cycle", script: "android/desktop/pc-ab-device/lab/ota_cycle.py", run: "python3", effect: "action", flags: "help", inputs: ["--zip"], require: ["--zip", "--expect-build"], cwd: "script", note: "One unattended OTA cycle on a lab device (signs nothing)" },

  // ---- release signing checks and preparation (android/release-signing)
  { id: "prepare-target-files", script: `${RS}/prepare-target-files.py`, run: "python3", effect: "action", flags: "help", positional: [1, 2], inputs: ["#0"], hashes: [["#0", "--source-sha256"]], outputs: ["#1"], note: "Keyless preparation of unsigned target-files for signing" },
  { id: "reuse-lz4-ramdisk", script: `${RS}/reuse-lz4-ramdisk.py`, run: "python3", effect: "action", flags: [], positional: [0, 8], env: ["AWAI_LZ4_REAL", "AWAI_LZ4_COMPRESSED", "AWAI_LZ4_COMPRESSED_SHA256", "AWAI_LZ4_CPIO_SHA256"], inputs: ["env:AWAI_LZ4_REAL", "env:AWAI_LZ4_COMPRESSED"], hashes: [["env:AWAI_LZ4_COMPRESSED", "env:AWAI_LZ4_COMPRESSED_SHA256"]], note: "The verified-ramdisk lz4 launcher of an isolated releasetools profile" },
  { id: "delegated-sign.tests", script: `${RS}/delegated/test_delegated_sign.py`, run: "python-unittest", effect: "function", flags: [], positional: [0, 0], note: "Unit tests of the delegated signer (throwaway key, no 1Password)" },
  { id: "create-apk-key", script: `${RS}/delegated/create-apk-key.py`, run: "python3", effect: "action", requiresOwner: true, flags: "help", require: ["--cert-out"], outputs: ["--cert-out"], values: { "--vault": /^(Private|Awai Release Signing \(delegated\))$/ }, note: "Create a delegated APK key in 1Password (owner approves); writes only the certificate" },
  // ---- product signing of one target (AWAI-4885, android/release-signing/product/README.md). --rehearsal takes the stand-in for op.
  { id: "product-signing.create-target-keys", script: `${PS}/create_target_keys.py`, run: "python3", effect: "action", requiresOwner: true, flags: "help", forbid: ["--rehearsal", "--roles"], require: ["--target", "--out"], positional: [0, 0], values: { "--target": /^vm-arm64$/, "--version": /^v[1-9]\d?$/, "--only": /^(ota|avb|uefi)(,(ota|avb|uefi))*$/ }, runs: PS_RUNS, note: "Create the OTA, AVB, PK, KEK and db keys of a product in 1Password (owner approves); writes only public files" },
  { id: "product-signing.create-publisher-keys", script: `${PS}/create_publisher_keys.py`, run: "python3", effect: "action", requiresOwner: true, flags: "help", forbid: ["--rehearsal", "--roles"], require: ["--apps", "--out"], positional: [0, 0], values: { "--apps": /^(nyuryoku|yomiage|talkback)(,(nyuryoku|yomiage|talkback)){0,2}$/ }, runs: [...PS_RUNS, `${PS}/create_target_keys.py`], note: "Create the publisher keys of apps that have none in 1Password (owner decides and approves); writes only certificates" },
  { id: "product-signing.titles", script: `${PS}/signing_agent.py`, run: "python3", sub: ["titles"], effect: "function", requiresOwner: true, flags: ["--target="], require: ["--target"], positional: [0, 0], values: { "--target": /^(7735hs|vm-arm64)$/ }, runs: PS_RUNS, note: "Match the signing roles with 1Password titles (owner approves); reads no key" },
  { id: "product-signing.serve", script: `${PS}/signing_agent.py`, run: "python3", sub: ["serve"], effect: "action", requiresOwner: true, flags: ["--target=", "--scopes=", "--session=", "--log=", "--minutes=", "--limit=", "--attachment="], require: ["--target", "--scopes", "--session", "--log"], positional: [0, 0], outputs: ["--log"], values: { "--target": /^(7735hs|vm-arm64)$/, "--scopes": /^((os|ota|avb|db|apps)(,(os|ota|avb|db|apps))*|index)$/, "--minutes": /^([1-9]\d?|[12]\d\d|3[0-5]\d|360)$/, "--limit": /^[1-9]\d{0,4}$/, "--attachment": /^[\w.-]{1,80}$/ }, runs: PS_RUNS, note: "Open a signing session: read the keys once (owner approves) and keep them until stop or the time limit; the build host is connected by product-signing.open" },
  { id: "product-signing.open", script: `${PS}/signing_agent.py`, run: "python3", sub: ["open"], effect: "action", flags: ["--session="], require: ["--session"], positional: [0, 0], runs: PS_RUNS, note: "Connect the build host to the open session: it can ask for os, ota and avb signatures from now on" },
  { id: "product-signing.efi", script: `${PS}/signing_agent.py`, run: "python3", sub: ["efi"], effect: "action", flags: ["--session="], require: ["--session"], positional: [4, 4], inputs: ["#0", "#1"], hashes: [["#1", "#2"]], outputs: ["#3"], runs: PS_RUNS, note: "Sign a loader with the db key of the open session: OSSLSIGNCODE IN SHA256 OUT" },
  { id: "product-signing.apk", script: `${PS}/signing_agent.py`, run: "python3", sub: ["apk"], effect: "action", flags: ["--session="], require: ["--session"], positional: [4, 4], inputs: ["#0", "#1"], hashes: [["#1", "#2"]], outputs: ["#3"], runs: PS_RUNS, note: "Sign an app with its publisher's key of the open session (scope apps), before the build: APKSIGNER IN SHA256 OUT" },
  { id: "product-signing.index", script: `${PS}/signing_agent.py`, run: "python3", sub: ["index"], effect: "action", flags: ["--session="], require: ["--session"], positional: [4, 4], inputs: ["#0", "#1"], hashes: [["#1", "#2"]], outputs: ["#3"], runs: PS_RUNS, note: "Sign the entry of the F-Droid repository with the key of the open session (scope index, alone in its session): APKSIGNER INDEX-V2.JSON SHA256 ENTRY.JAR" },
  { id: "product-signing.stop", script: `${PS}/signing_agent.py`, run: "python3", sub: ["stop"], effect: "action", flags: ["--session="], require: ["--session"], positional: [0, 0], runs: PS_RUNS, note: "Close a signing session; its keys are gone" },
  { id: "product-signing.check", script: `${PS}/signer_check.py`, run: "python3", sub: ["check"], effect: "function", flags: [], positional: [3, 3], inputs: ["#0", "#1"], values: { "#2": /^(7735hs|vm-arm64)$/ }, note: "Check a signer reading (read-image-signers) against the role table" },
  { id: "product-signing.public", script: `${PS}/signer_check.py`, run: "python3", sub: ["public"], effect: "function", flags: [], positional: [2, 2], inputs: ["#0"], values: { "#1": /^[0-9a-f]{64}$/ }, note: "Which APKs and APEXes of a reading have a public AOSP certificate (ship criterion user-release-keys)" },
  { id: "product-signing.compare", script: `${PS}/signer_check.py`, run: "python3", sub: ["compare"], effect: "function", flags: ["--same-certificates"], positional: [6, 6], inputs: ["#0", "#1", "#3", "#4"], values: { "#2": /^(7735hs|vm-arm64)$/, "#5": /^(7735hs|vm-arm64)$/ }, note: "Compare the signers of two images by role, or by certificate" },
  { id: "product-signing.tests", script: `${PS}/test_product_signing.py`, run: "python-unittest", effect: "function", flags: [], positional: [0, 0], note: "Unit tests of the product signing tools (throw-away keys, no 1Password)" },
  { id: "manifest.make", script: `${RS}/manifest.mts`, run: "node", sub: ["make"], effect: "action", flags: [], positional: [4, 4], inputs: ["#0", "#1"], values: { "#2": /^[0-9a-f]{40}$/ }, outputs: ["#3"], note: "Release manifest of the derived development image" },
  { id: "manifest.make-pc", script: `${RS}/manifest.mts`, run: "node", sub: ["make-pc"], effect: "action", flags: [], positional: [3, 3], inputs: ["#0"], values: { "#1": /^[0-9a-f]{40}$/ }, outputs: ["#2"], note: "Release manifest of a PC image" },
  { id: "manifest.verify", script: `${RS}/manifest.mts`, run: "node", sub: ["verify"], effect: "function", flags: [], positional: [3, 4], inputs: ["#0", "#1", "#2"], note: "Verify a release manifest signature" },
  { id: "manifest.verify-pc", script: `${RS}/manifest.mts`, run: "node", sub: ["verify-pc"], effect: "function", flags: [], positional: [4, 4], inputs: ["#0", "#1", "#2", "#3"], note: "Verify a PC image bundle" },
  { id: "manifest.verify-iso", script: `${RS}/manifest.mts`, run: "node", sub: ["verify-iso"], effect: "function", flags: [], positional: [3, 4], inputs: ["#0", "#1", "#2"], note: "Verify an installer ISO manifest" },
  { id: "manifest.make-iso", script: `${RS}/manifest.mts`, run: "node", sub: ["make-iso"], effect: "action", flags: [], positional: [4, 4], inputs: ["#0"], values: { "#1": PILOT_DEVICE, "#2": /^[0-9a-f]{40}$/ }, outputs: ["#3"], note: "Release manifest of a pilot installer ISO" },
  { id: "release-signer.build", script: `${RS}/AwaiReleaseSigner.swift`, run: "exec", program: "xcrun", sub: ["swiftc", "-O"], effect: "action", flags: ["-o="], positional: [1, 1], require: ["-o"], outputs: ["-o"], note: "Build the Ed25519 release signer" },

  // ---- UEFI keys (owner approves every 1Password read)
  { id: "uefi-auth.request", script: `${UK}/uefi-auth.py`, run: "python3", sub: ["request"], effect: "action", flags: [], positional: [3, 3], values: { "#0": /^(PK|KEK|db|dbx)$/ }, inputs: ["#1"], note: "Write the signature list and the bytes to sign (no key)" },
  { id: "uefi-auth.assemble", script: `${UK}/uefi-auth.py`, run: "python3", sub: ["assemble"], effect: "action", flags: [], positional: [5, 5], values: { "#0": /^(PK|KEK|db|dbx)$/ }, inputs: ["#1", "#2", "#3"], outputs: ["#4"], note: "Check the detached signature and write the .auth file" },
  { id: "uefi-auth.check", script: `${UK}/uefi-auth.py`, run: "python3", sub: ["check"], effect: "function", flags: [], positional: [4, 4], values: { "#0": /^(PK|KEK|db|dbx)$/ }, inputs: ["#1", "#2", "#3"], note: "Re-derive and verify an .auth file" },
  { id: "sign-request", script: `${UK}/sign-request.py`, run: "python3", effect: "action", requiresOwner: true, flags: [], positional: [4, 7], values: { "#0": /^(PK|KEK)$/ }, inputs: ["#1"], hashes: [["#1", "#2"], ["#4", "#5"]], outputs: ["#3", "#6"], note: "Sign UEFI requests with PK or KEK (owner approves in 1Password)" },
  { id: "gen-db-key", script: `${UK}/gen-db-key.py`, run: "python3", effect: "action", requiresOwner: true, flags: [], positional: [1, 1], values: { "#0": /^v[3-9]$/ }, note: "Create a new db key in 1Password (owner approves); writes only the certificate" },
  { id: "vm-chain-609d34", script: `${UK}/vm-chain-609d34.sh`, run: "bash", effect: "action", flags: [], positional: [0, 0], guarded: true, note: "VM rehearsal of the 609d34 recovery chain on gad (VM-only key)" },

  // ---- EFI profile (mainline-generic/efi)
  { id: "render-product-profile", script: "android/desktop/mainline-generic/efi/render-product-profile.py", run: "python3", effect: "action", flags: "help", inputs: ["--qualification", "--nv-plan", "--vbmeta-info", "--factory-seed"], hashes: [["--qualification", "--qualification-sha256"]], outputs: ["--output"], note: "Render the product boot profile" },

  // ---- Store builds, key list, catalog and pointer
  // build.py even guards --help. This fixed unsigned Home subset never probes it outside a run.
  { id: "home.build-unsigned", script: "android/build.py", run: "python3", effect: "action",
    flags: ["--unsigned-home", "--skip-cljs", "--version=", "--burauza-signer-sha256=", "--key-list="], inputs: ["--key-list"], require: ["--unsigned-home", "--version"],
    positional: [0, 0], values: { "--version": /^[1-9][0-9]{0,8}$/, "--burauza-signer-sha256": /^[0-9a-f]{64}$/ }, guarded: true,
    runs: ["android/build-identity.mts", "android/agent-home/build.mts", "android/online-csp.mts"],
    note: "Unsigned local Home verification only. No signing, publishing or custom program paths." },
  { id: "store.build", script: "android/build.py", run: "python3", effect: "action", flags: "help", hashes: [["--unsigned-store-update", "--store-base-sha256"]], guarded: true,
    runs: ["android/build-identity.mts", "android/agent-home/build.mts", "android/online-csp.mts"], note: "Build Store / Home APKs (keystore passwords only by env name)" },
  // The Store of a disposable VM check (AWAI-4261): every trust input is given and fixed to the throwaway names of
  // android/tests/store-fdroid-fixture.mts, so this subset cannot reach a product key, the keychain or a release build.
  { id: "store.build-vm-trust", script: "android/build.py", run: "python3", effect: "action", guarded: true, positional: [0, 0],
    flags: ["--store-only", "--skip-cljs", "--in-repo-yotei", ...VM_TRUST.map((f) => `${f}=`)], require: ["--store-only", "--in-repo-yotei", ...VM_TRUST],
    values: { "--version": /^[1-9][0-9]{0,8}$/, "--java": /^\/usr\/lib\/jvm\/[A-Za-z0-9._-]+\/bin$/, "--catalog-key-alias": /^test$/, "--key-alias": /^test$/,
      "--catalog-pass-env": /^AWAI_TEST_PASS$/, "--keystore-pass-env": /^AWAI_TEST_PASS$/ },
    inputs: ["--fdroid-update-config", "--vm-tls-ca", "--key-list", "--catalog-keystore", "--keystore"], outputs: ["--out"],
    runs: ["android/build-identity.mts", "android/agent-home/build.mts", "android/online-csp.mts"],
    note: "Build a debuggable Store with throwaway trust for the app repository check on a disposable VM" },
  // The Home of the same check: same throwaway keys, and its own table of approved age classes.
  { id: "home.build-vm-trust", script: "android/build.py", run: "python3", effect: "action", guarded: true, positional: [0, 0],
    flags: ["--home-only", "--skip-cljs", "--age-classes=", ...VM_HOME.map((f) => `${f}=`)], require: ["--home-only", "--age-classes", ...VM_HOME],
    values: { "--version": /^[1-9][0-9]{0,8}$/, "--java": /^\/usr\/lib\/jvm\/[A-Za-z0-9._-]+\/bin$/, "--catalog-key-alias": /^test$/, "--key-alias": /^test$/,
      "--catalog-pass-env": /^AWAI_TEST_PASS$/, "--keystore-pass-env": /^AWAI_TEST_PASS$/ },
    inputs: ["--age-classes", "--key-list", "--catalog-keystore", "--keystore"], outputs: ["--out"],
    runs: ["android/build-identity.mts", "android/agent-home/build.mts", "android/online-csp.mts"],
    note: "Build a debuggable Home with throwaway trust for the age class check on a disposable VM" },
  { id: "store.build-tests", script: "android/build-tests.py", run: "python3", effect: "action", flags: "help", note: "Build the Store instrumentation tests" },
  { id: "key-list.export", script: "android/key-list.py", run: "python3", sub: ["export"], effect: "action", flags: "help", require: ["--out"], outputs: ["--out"], note: "Export a public key of the Store key list" },
  { id: "key-list.prepare", script: "android/key-list.py", run: "python3", sub: ["prepare"], effect: "action", flags: "help", require: ["--out"], outputs: ["--out"], note: "Prepare the Store key list text" },
  { id: "key-list.sign", script: "android/key-list.py", run: "python3", sub: ["sign"], effect: "action", requiresOwner: true, flags: "help", note: "Sign the Store key list with the root key (owner)" },
  { id: "key-list.verify", script: "android/key-list.py", run: "python3", sub: ["verify"], effect: "function", flags: "help", note: "Verify the Store key list" },
  { id: "store.catalog-envelope", script: "android/sign-catalog-envelope.py", run: "python3", effect: "action", flags: "help", require: ["--raw", "--out"], inputs: ["--raw"], outputs: ["--out"], note: "Sign a Store distribution catalog with the Keychain catalog key" },
  { id: "store.series-catalog", script: "android/series-catalog.py", run: "python3", effect: "action", flags: "help", require: ["--inputs", "--revision", "--out"], inputs: ["--inputs"], outputs: ["--out"], note: "Build a Store catalog body from series app releases" },
  { id: "store.next-catalog", script: "android/next-catalog.mts", run: "node", effect: "action", flags: ["--base=", "--revision=", "--out=", "--apk=", "--checked=", "--expires-at="], require: ["--base", "--revision", "--out"], positional: [0, 0], inputs: ["--base", "--checked"], outputs: ["--out"], values: { "--expires-at": /^[1-9][0-9]{9}$/ }, note: "Write the next Store catalog body: the previous one with the named APKs replaced, the approved age classes of reviewed-age-classes.json, and optional --expires-at up to the key list end" },
  { id: "store.next-pins", script: "android/next-catalog.mts", run: "node", sub: ["pins"], effect: "action", flags: ["--dir=", "--commit="], require: ["--dir", "--commit"], positional: [0, 0], inputs: ["--dir"], values: { "--commit": /^[0-9a-f]{40}$/ }, note: "Point android/online-pins.dev.json at the merged commit of a Store catalog" },
  { id: "store.isco-source-add", script: "android/isco-source-add.py", run: "python3", effect: "action", flags: "help", positional: [1, 1], inputs: ["#0"], note: "Add a batch of series source marks" },
  { id: "store.latest-pointer", script: "android/publish-latest-pointer.py", run: "python3", effect: "action", flags: "help", require: ["--sequence"], note: "Sign the Store latest-catalog pointer with the Keychain pointer key" },

  // ---- F-Droid standard-app repository (AWAI-4261). Explicit flag lists avoid importing fdroidserver during validate.
  { id: "fdroid.stage", script: "deploy/fdroid/stage-standard-apps.py", run: "python3", effect: "action",
    flags: ["--lock=", "--build-tools=", "--repo=", "--metadata-dir="], require: ["--lock", "--build-tools", "--repo"],
    positional: [0, 0], inputs: ["--lock", "--build-tools", "--repo", "--metadata-dir"],
    note: "Stage verified standard-app APKs and AllowedAPKSigningKeys pins into an F-Droid workspace (AWAI-4261)" },
  { id: "fdroid.verify", script: "deploy/fdroid/verify-standard-apps.py", run: "python3", effect: "function",
    flags: ["--repo=", "--repo-url=", "--lock=", "--build-tools=", "--fingerprint=", "--allow-subset",
      "--target-files=", "--target-files-sha256=", "--installer-signer-sha256=", "--verify-store-catalog"],
    require: ["--lock", "--build-tools", "--fingerprint"], positional: [0, 0],
    inputs: ["--repo", "--lock", "--build-tools", "--target-files"],
    values: { "--repo-url": FDROID_REPO_URL, "--fingerprint": HEX256, "--target-files-sha256": HEX256, "--installer-signer-sha256": HEX256 },
    stdout: true, note: "Verify a staged or published F-Droid v2 repository, catalog-envelope and target-files against the lock (AWAI-4261)" },
  { id: "fdroid.prepare-release", script: "deploy/fdroid/prepare-release-assets.py", run: "python3", effect: "action",
    flags: ["--repo=", "--lock=", "--build-tools=", "--target-files=", "--output=", "--fingerprint=",
      "--target-files-sha256=", "--installer-signer-sha256=", "--release-tag="],
    require: ["--repo", "--lock", "--build-tools", "--target-files", "--output", "--fingerprint",
      "--target-files-sha256", "--installer-signer-sha256", "--release-tag"],
    positional: [0, 0], inputs: ["--repo", "--lock", "--build-tools", "--target-files"], outputs: ["--output"],
    values: { "--fingerprint": HEX256, "--target-files-sha256": HEX256, "--installer-signer-sha256": HEX256, "--release-tag": RELEASE_TAG },
    note: "Verify and prepare content-addressed F-Droid release assets and fdroid-release.js module (AWAI-4261)" },

  // ---- Awai VM (ARM64) catalog
  { id: "avd.export-orca-catalog", script: "android/avd/export-orca-catalog.py", run: "python3", effect: "function", flags: "help", stdout: true, note: "Export the identity projection of local Orca bots" },
  { id: "awai-vm.list-catalog", script: "android/avd/mac-launcher", run: "exec", effect: "function", flags: ["--list-catalog="], require: ["--list-catalog"], values: { "--list-catalog": VM_CATALOG }, positional: [0, 0], note: "List the ARM64 VM catalog with the Awai VM app (--binary .../AwaiVM)" },
  { id: "awai-vm.prepare-catalog", script: "android/avd/mac-launcher", run: "exec", effect: "action", flags: ["--prepare-catalog=", "--version-id=", "--storage="], require: ["--prepare-catalog", "--version-id", "--storage"], values: { "--prepare-catalog": VM_CATALOG }, positional: [0, 0], note: "Download and verify one VM catalog version with the Awai VM app (--binary .../AwaiVM)" },
];

export const specById = (id: string) => SCRIPT_SPECS.find((s) => s.id === id);

/** argv of the program before the user's arguments. */
export function programArgv(spec: ScriptSpec, repo: string, binary?: string): { cmd: string; args: string[]; cwd: string } {
  const path = join(repo, spec.script);
  const cwd = spec.cwd === "script" ? dirname(path) : repo;
  switch (spec.run) {
    case "python3": return { cmd: "python3", args: [path, ...(spec.sub ?? [])], cwd };
    case "bash": return { cmd: "bash", args: [path, ...(spec.sub ?? [])], cwd };
    case "node": return { cmd: process.execPath, args: [path, ...(spec.sub ?? [])], cwd };
    case "python-unittest": return { cmd: "python3", args: ["-m", "unittest", path], cwd };
    case "exec": return spec.program ? { cmd: spec.program, args: [...(spec.sub ?? []), path], cwd } : { cmd: binary ?? "", args: [...(spec.sub ?? [])], cwd };
  }
}

/** Flags and their arity from a script's `--help` (argparse layout). */
export function flagsFromHelp(help: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of help.split("\n")) {
    const m = /^\s{1,8}(?:-\w(?: \S+)*,\s+)?(--[a-z0-9][\w-]*)((?: (?:[A-Z][A-Z0-9_=]*|\{[^}]+\}|\[[^\]]+\]))*)(?:\s{2,}|$)/.exec(line);
    if (!m) continue;
    const metas = m[2].trim() ? m[2].trim().split(/\s+/).filter((t) => !t.startsWith("[")) : [];
    if (!out.has(m[1])) out.set(m[1], metas.length);
  }
  // usage line: [--flag VALUE] forms the options block may wrap differently
  for (const m of help.matchAll(/\[?(--[a-z0-9][\w-]*)((?: (?:[A-Z][A-Z0-9_=]*|\{[^}]+\}))*)\]?/g)) if (!out.has(m[1])) out.set(m[1], m[2].trim() ? m[2].trim().split(" ").length : 0);
  return out;
}

export function fixedFlags(list: string[]): Map<string, number> {
  return new Map(list.map((f) => (f.endsWith("=") ? [f.slice(0, -1), 1] : [f, 0])));
}

export type ParsedArgs = { flags: Map<string, string[]>; positional: string[]; unknown: string[] };

/** Split the user's arguments by the allowed flags; `--flag=value` and `--flag value` both work. */
export function parseArgs(args: string[], allowed: Map<string, number>): ParsedArgs {
  const flags = new Map<string, string[]>(), positional: string[] = [], unknown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^--?[a-zA-Z]/.test(a) && (a.startsWith("--") || allowed.has(a.split("=")[0]))) {
      const [name, inline] = a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, undefined];
      if (!allowed.has(name)) { unknown.push(name); continue; }
      const arity = allowed.get(name)!;
      const vals = inline !== undefined ? [inline] : args.slice(i + 1, i + 1 + arity);
      if (inline === undefined) i += arity;
      flags.set(name, [...(flags.get(name) ?? []), vals.join(" ")]);
    } else positional.push(a);
  }
  return { flags, positional, unknown };
}

/** The value a Ref points at (first occurrence of a flag). */
export function refValue(ref: Ref, p: ParsedArgs, env: Record<string, string>): string | undefined {
  if (ref.startsWith("#")) return p.positional[Number(ref.slice(1))];
  if (ref.startsWith("env:")) return env[ref.slice(4)];
  return p.flags.get(ref)?.[0];
}

/** Key material or a vault reference in an argument is refused (keys stay in Keychain / 1Password). */
export const SECRET_MARKERS = [/op:\/\//i, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

/** The last Store with its publisher's signature. A trial names a test-signed Store in the locks, and an update is never built from that one. */
const lastSignedStore = { sha256: "dc587534b92a3a04cb8c6c5fe83b9b4c39e953b9e9b8dbe91f76513f1cdcbfe9", versionCode: 20 };
/** The signed Stores that an update may start from: the pilot's, the last signed one, and the one each product image ships. */
export const storeBases = (repo: string): { sha256: string; versionCode: number }[] => [pilot143.packages.store, lastSignedStore, ...["7735hs", "vm-arm64"].flatMap((n) =>
  JSON.parse(readFileSync(join(repo, `android/desktop/mainline-standard-apps/lock-${n}.json`), "utf8")).apps.filter((a: { package: string }) => a.package === "network.awai.store"))];
