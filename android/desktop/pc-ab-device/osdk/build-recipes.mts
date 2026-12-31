// build-recipes.mts: the README command blocks of the build and RC area as build-ops Actions and Functions
// (codex:osdk-build, Orca item 1336). Imported by build-ops.mts; it runs nothing by itself.
//
// A recipe is a fixed list of argv steps. A step token may hold {name} placeholders for validated parameters;
// "{...args}" expands the `args` parameter (a JSON array of plain arguments, each checked). A group
// { if: "name", argv: [...] } is used only when that parameter is set. Steps run with execFileSync: no shell,
// no pipes, no globbing; a step that needs a pipe is written as a fixed Python program instead. Nothing here
// signs, publishes or reads a key: a parameter naming key material or a block device is refused by build-ops,
// and Store / Home APK builds (android/build.py) are the sign-publish.mts script specs store.build*.
//
// Read-only recipes are Functions (`build-ops.mts function NAME`); the rest are Actions (`validate` then
// `execute` with the receipt). `run-tests` runs one named suite of TEST_SUITES.

import {fileURLToPath} from "node:url";
const apkInspector="android/agent-home/design/session-apk.mts";
const modelInputs=["apps/murakumo/scripts/verify-native-pins.py","apps/murakumo/native-pins.json",
  "apps/murakumo/released-pins/69cde32b417f2867387094dd8c7392f92519b12754de493e1236a724c31018b5.json",
  "apps/murakumo/released-pins/a8e055be9e79d3f5422c3b64a0da11a90b32a6546a633c7a4ff1d5d4a13fcaed.json"];
const inspectorSources=["android/agent-home/design/session-publishers.mts","android/agent-home/design/session-versions.mts",...modelInputs];
const abi={re:/^(x86_64|arm64-v8a)$/,required:true};

export type RecipeParam = { re: RegExp; required?: boolean; default?: string; doc?: string };
export type Token = string | { if: string; argv: string[] };
/** `guarded`: the step runs a repository program (argv[1], after its interpreter) that refuses a direct run;
 * the Action records its guard binding and passes the run receipt (run-guard.mts). */
export type Step = { inputs?: string[]; argv: Token[]; cwd?: string; env?: Record<string, string>; guarded?: true };
export type Recipe = {
  kind: "action" | "function";
  stage: "source" | "target-files" | "image" | "boot-check" | "installer" | "app" | "vm" | "test";
  params: Record<string, RecipeParam>;
  steps: Step[];
  replaces: string[];
};

/** One plain argument: no shell metacharacters, no newline. */
export const SAFE_ARG = /^[A-Za-z0-9_@%+=:,./ -]{0,400}$/;
const ARGS: RecipeParam = { re: /^\[.{0,4000}\]$/, default: "[]", doc: "JSON array of plain arguments" };
const abs = (doc = "", required = true): RecipeParam => ({ re: /^\/[A-Za-z0-9._/ -]{1,400}$/, required, doc });
const sha = (doc = ""): RecipeParam => ({ re: /^[0-9a-f]{64}$/, required: true, doc });
const https = (doc = ""): RecipeParam => ({ re: /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/[A-Za-z0-9._~%/+-]*$/, required: true, doc });

const EFI = "android/desktop/mainline-generic/efi";
const TCG2 = ["tcg2-probe.c", "tpm-nv-rollback.c", "tpm-nv-tcg2.c"];

/** Prints {sha256, bytes, lines} of one target-files entry (lines: those starting with `prefix`, for a .prop). */
export const TARGET_FILES_ENTRY_PY = String.raw`
import hashlib, json, sys, zipfile
path, entry, prefix = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(path) as z:
    data = z.read(entry)
lines = [l for l in data.decode("utf-8", "replace").splitlines() if prefix and l.startswith(prefix)] if entry.endswith(".prop") else []
print(json.dumps({"entry": entry, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "lines": lines}))
`;

/** SignatureOwner of the product certificates, as in uefi-keys/uefi-auth.py. */
const PRODUCT_OWNER = "be14fb36-7fbf-4c56-8b75-98bc1e7a0001";
/** Owner GUID of the test certificate in the UEFI variables of the arm64 VM; it names nobody. */
const VM_OWNER = "a4098a64-0000-4000-8000-000000000001";

export const RECIPES: Record<string, Recipe> = {
  // ------------------------------------------------------------------ app builds (android/build.py is sign-publish store.build)
  "store-client-cljs": {
    kind: "action", stage: "app", params: {},
    steps: [{ argv: ["clojure", "-M:build"], cwd: "android/client" }],
    replaces: ["cd android/client && clojure -M:build"],
  },
  "provider-host-build": {
    kind: "action", stage: "app",
    params: { brokerSignerSha256: sha("current network.awai.inference.broker certificate SHA-256") },
    steps: [{ argv: ["python3", "android/provider-host/build.py", "--broker-signer-sha256", "{brokerSignerSha256}"] }],
    replaces: ["python3 android/provider-host/build.py --broker-signer-sha256 <64-hex-current-broker-cert>"],
  },
  "sanka-build": {
    kind: "action", stage: "app", params: {},
    steps: [{ argv: ["python3", "android/sanka/build.py"] }],
    replaces: ["python3 android/sanka/build.py"],
  },
  "sanka-live-test": {
    kind: "action", stage: "test", params: { args: ARGS },
    steps: [{ argv: ["python3", "android/sanka/test/live_v4.py", "{...args}"] }],
    replaces: ["python3 android/sanka/test/live_v4.py"],
  },
  "shirohan-build": {
    kind: "action", stage: "app", params: { args: ARGS },
    steps: [{ argv: ["python3", "android/shirohan/build.py", "{...args}"] }],
    replaces: ["python3 android/shirohan/build.py"],
  },
  "systemui-pin-build": {
    kind: "action", stage: "app", params: { args: ARGS },
    steps: [{ argv: ["python3", "android/systemui-pin/build.py", "{...args}"] }],
    replaces: ["python3 android/systemui-pin/build.py"],
  },
  "systemui-pin-probe-build": {
    kind: "action", stage: "app", params: {},
    steps: [{ argv: ["python3", "android/systemui-pin/probe/build.py"] }],
    replaces: ["python3 android/systemui-pin/probe/build.py"],
  },
  "build-store-keychain": {
    kind: "action", stage: "app", params: { out: abs("output binary") },
    steps: [{ argv: ["swiftc", "-O", "-o", "{out}", "android/store-keychain/AwaiStoreKeychain.swift"] }],
    replaces: ["swiftc -O -o ... android/store-keychain/AwaiStoreKeychain.swift (compiles only; reads no key)"],
  },
  "prepare-qa": {
    kind: "action", stage: "test", params: { target: { re: /^(aarch64|x86_64)$/, required: true } },
    steps: [{ argv: ["node", "android/test/prepare-qa.mjs", "--target={target}"] }],
    replaces: ["node android/test/prepare-qa.mjs"],
  },
  "auth-emulator-run": {
    kind: "action", stage: "test", params: { args: ARGS },
    steps: [{ argv: ["node", "android/test/run-auth-emulator.mjs", "{...args}"] }],
    replaces: ["node android/test/run-auth-emulator.mjs"],
  },
  "android-lane-run": {
    kind: "action", stage: "test",
    params: { revision: { re: /^[0-9a-f]{40}$/, required: true }, model: abs("GGUF model"), javaHome: abs(), androidHome: abs(), ndkHome: abs() },
    steps: [{ argv: ["node", "ci/android/run.mjs", "--revision={revision}", "--model={model}"], env: { JAVA_HOME: "{javaHome}", ANDROID_HOME: "{androidHome}", ANDROID_NDK_HOME: "{ndkHome}" } }],
    replaces: ["JAVA_HOME=... ANDROID_HOME=... node ci/android/run.mjs"],
  },

  // ------------------------------------------------------------------ AOSP source and desktop image pieces
  "lineage-source-sync": {
    kind: "action", stage: "source", params: { source: abs("new Android checkout root") },
    steps: [
      { argv: ["repo", "init", "-u", "https://github.com/LineageOS/android.git", "-b", "lineage-24.0", "--no-clone-bundle"], cwd: "{source}" },
      { argv: ["cp", "android/desktop/manifest/pinned-manifest.xml", "{source}/.repo/manifests/default.xml"] },
      { argv: ["repo", "sync", "-m", "default.xml", "--no-manifest-update", "-c", "--no-clone-bundle", "--optimized-fetch"], cwd: "{source}" },
    ],
    replaces: ["repo init / cp pinned-manifest.xml / repo sync (android/avd README)"],
  },
  "stage-kernel-manifest": {
    kind: "action", stage: "source", params: { source: abs("Lineage checkout") },
    steps: [
      { argv: ["mkdir", "-p", "{source}/.repo/local_manifests"] },
      { argv: ["cp", "android/desktop/mainline-generic/ab/kernel-manifest.xml", "{source}/.repo/local_manifests/awai-generic-kernel.xml"] },
      { argv: ["repo", "sync", "--current-branch", "--optimized-fetch", "kernel/mainline/android-mainline", "external/debian-linux"], cwd: "{source}" },
    ],
    replaces: ["cp kernel-manifest.xml + repo sync (stage-build-candidate.md)"],
  },
  "inspect-agent-apk": {
    kind:"function",stage:"app",
    params:{buildTools:abs("Android build-tools"),apk:abs("APK"),abi,role:{re:/^(home|agent|model|store)$/,required:true}},
    steps:[{argv:["node",apkInspector,"apk","{buildTools}","{abi}","{apk}","{role}"],inputs:inspectorSources}],
    replaces:["inspect one Agent Home APK without installing it"],
  },
  "inspect-agent-lock": {
    kind:"function",stage:"app",params:{buildTools:abs("Android build-tools"),lock:abs("APK lock"),abi},
    steps:[{argv:["node",apkInspector,"lock","{buildTools}","{abi}","{lock}"],inputs:inspectorSources}],
    replaces:["verify the Home, Itonami, Murakumo and Store APK routes before staging"],
  },
  "stage-standard-apps": {
    kind: "action", stage: "source", params: { source: abs("Lineage checkout"), buildTools: abs("Android build-tools"), lock: abs("APK lock") },
    steps: [
      // Before mutating Launcher3. Pure launcher locks keep their existing behavior.
      { argv: ["node", apkInspector, "stage", "{buildTools}", "x86_64", "{lock}"], inputs: inspectorSources },
      { argv: ["git", "-C", "{source}/packages/apps/Launcher3", "apply", "android/desktop/pc-ab-device/patches/launcher3-home-priority-fallback.patch"] },
      { argv: ["python3", "android/desktop/mainline-standard-apps/stage-standard-apps.py", "--source-root", "{source}", "--build-tools", "{buildTools}", "--lock", "{lock}"], guarded: true },
      { argv: ["git", "-C", "{source}/device/mainline/generic", "apply", "android/desktop/mainline-standard-apps/mainline-userdebug-standard-apps.patch"] },
    ],
    replaces: ["git apply + stage-standard-apps.py + git apply (mainline-standard-apps README)"],
  },
  // A layer made by prepare-source-layer, which has the Launcher3 patch from apply.py already. One Action per target.
  ...Object.fromEntries([["7735hs", "x86_64"], ["vm-arm64", "arm64-v8a"]].map(([target, abi]): [string, Recipe] => [`stage-standard-apps-${target}`, {
    kind: "action", stage: "source", params: { source: abs(`source layer with apply.py --target ${target} applied`), buildTools: abs("Android build-tools"), lock: abs("APK lock") },
    steps: [
      { argv: ["node", apkInspector, "stage", "{buildTools}", abi, "{lock}"], inputs: inspectorSources },
      { argv: ["python3", "android/desktop/mainline-standard-apps/stage-standard-apps.py", "--source-root", "{source}", "--build-tools", "{buildTools}", "--lock", "{lock}", "--target", target], guarded: true },
    ],
    replaces: [`stage-standard-apps.py --target ${target} (run by hand)`],
  }])),
  "avd-build": {
    kind: "action", stage: "image", params: { source: abs("LineageOS checkout"), out: abs("new build output") },
    steps: [{ argv: ["bash", "android/avd/build.sh", "{source}", "{out}"] }],
    replaces: ["android/avd/build.sh (run by hand)"],
  },
  "build-bootanimation": {
    kind: "action", stage: "image", params: { out: { re: /^android\/desktop\/mainline-bootanimation\/[A-Za-z0-9._-]+\.zip$/, default: "android/desktop/mainline-bootanimation/bootanimation.zip" } },
    steps: [{ argv: ["python3", "android/desktop/mainline-bootanimation/build-bootanimation.py", "{out}"] }],
    replaces: ["python3 android/desktop/mainline-bootanimation/build-bootanimation.py"],
  },
  "stage-pinned-gbl": {
    kind: "action", stage: "image", params: { gblCheckout: abs("GBL checkout"), profile: abs("product profile .c", false), profileSha256: { re: /^[0-9a-f]{64}$/ } },
    steps: [{ argv: ["python3", "-I", `${EFI}/stage_pinned_gbl.py`, "{gblCheckout}", { if: "profile", argv: ["{profile}", "{profileSha256}"] }] }],
    replaces: ["python3 -I stage_pinned_gbl.py (efi README)"],
  },
  "build-tcg2-probe": {
    kind: "action", stage: "image", params: { gblCheckout: abs("GBL checkout"), out: abs("task output directory") },
    steps: [
      ...[...TCG2.map((s) => `${EFI}/${s}`), "{gblCheckout}/gbl/efi/awai/gbl-efi-boot-services.c"].map((src) => ({
        argv: ["clang", "--target=x86_64-unknown-windows", "-std=c2x", "-ffreestanding", "-fno-stack-protector", "-O2", "-Wall", "-Wextra", "-Werror",
          "-I", "{gblCheckout}/gbl/libefi_types/include", "-I", "{gblCheckout}/gbl/efi/awai", "-c", src,
          "-o", `{out}/${src.split("/").pop()!.replace(/\.c$/, "")}.obj`],
      })),
      { argv: ["lld-link", "/subsystem:efi_application", "/entry:efi_main", "/nodefaultlib", "/out:{out}/BOOTX64.EFI", "{out}/tcg2-probe.obj",
        "{out}/tpm-nv-rollback.obj", "{out}/tpm-nv-tcg2.obj", "{out}/gbl-efi-boot-services.obj"] },
    ],
    replaces: ["clang / lld-link loop for the TCG2 probe EFI (efi README)"],
  },
  "seed-boot-state": {
    kind: "action", stage: "image", params: { gblCheckout: abs("GBL checkout"), out: abs("task output directory"), factoryGrubenv: abs("factory grubenv") },
    steps: [
      { argv: ["cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-I", "{gblCheckout}/gbl/efi/awai", `${EFI}/boot-state-record.c`, `${EFI}/seed-boot-state.c`, "-o", "{out}/seed-boot-state"] },
      { argv: ["{out}/seed-boot-state", "{factoryGrubenv}", "{out}/awai_boot_state.img"] },
    ],
    replaces: ["cc seed-boot-state + run (efi README)"],
  },
  // The disk of the arm64 VM (AWAI-4098), on gad. Between the two: fleet-ops gbl-build with arch=arm64 and the profile, then vm-sign.
  "vm-arm64-disk-profile": {
    kind: "action", stage: "image", params: { targetFiles: abs("arm64 target-files"), hostTools: abs("unpacked otatools of the same build"), seed: abs("boot-state seed"), out: abs("new directory") },
    steps: [{ argv: ["python3", "-I", "android/desktop/vm-arm64/vm-disk.py", "profile", "--target-files", "{targetFiles}", "--host-tools", "{hostTools}", "--seed", "{seed}", "--out", "{out}"], inputs: [`${EFI}/render-product-profile.py`, "android/desktop/pc-ab-device/awai-pc-install.py"] }],
    replaces: ["qualification, NV plan and profile of the VM disk (written by hand)"],
  },
  "vm-arm64-disk-compose": {
    kind: "action", stage: "image",
    params: { targetFiles: abs("arm64 target-files"), hostTools: abs("unpacked otatools of the same build"), seed: abs("boot-state seed"), mtools: abs("directory with mcopy and mmd"),
      loader: abs("signed arm64 loader"), loaderSha256: sha(), out: abs("new disk image") },
    steps: [{ argv: ["python3", "-I", "android/desktop/vm-arm64/vm-disk.py", "compose", "--target-files", "{targetFiles}", "--host-tools", "{hostTools}", "--seed", "{seed}", "--mtools", "{mtools}",
      "--loader", "{loader}", "--loader-sha256", "{loaderSha256}", "--out", "{out}"], inputs: ["android/desktop/pc-ab-device/awai-pc-install.py"] }],
    replaces: ["sgdisk, mke2fs, mcopy and dd of the VM disk (typed in a shell)"],
  },
  "vm-arm64-firmware-variables": {
    kind: "action", stage: "vm", params: { tool: abs("unpacked python3-virt-firmware package"), template: abs("empty AAVMF variables"), certificate: abs("VM-only certificate (PEM)"), out: abs("new variables file") },
    steps: [{ argv: ["{tool}/usr/bin/virt-fw-vars", "--input", "{template}", "--output", "{out}", "--set-pk", VM_OWNER, "{certificate}", "--add-kek", VM_OWNER, "{certificate}", "--add-db", VM_OWNER, "{certificate}", "--secure-boot"],
      env: { PYTHONPATH: "{tool}/usr/lib/python3/dist-packages" } }],
    replaces: ["virt-fw-vars for the VM's Secure Boot keys (typed in a shell)"],
  },
  // The firmware variables of a product VM (AWAI-4885): only the product's own PK, KEK and db, from public certificates. No key signs here.
  "product-firmware-variables": {
    kind: "action", stage: "vm", params: { tool: abs("unpacked python3-virt-firmware package"), template: abs("empty AAVMF variables"), pk: abs("PK certificate (PEM)"), kek: abs("KEK certificate (PEM)"), db: abs("db certificate (PEM)"), out: abs("new variables file") },
    steps: [{ argv: ["{tool}/usr/bin/virt-fw-vars", "--input", "{template}", "--output", "{out}", "--set-pk", PRODUCT_OWNER, "{pk}", "--add-kek", PRODUCT_OWNER, "{kek}", "--add-db", PRODUCT_OWNER, "{db}", "--secure-boot"],
      env: { PYTHONPATH: "{tool}/usr/lib/python3/dist-packages" } }],
    replaces: ["virt-fw-vars with the product certificates (typed in a shell)"],
  },
  "awai-pc-install-apply": {
    kind: "action", stage: "installer",
    params: { disk: abs("disk image file (never a block device)"), image: abs("verified install image"), sourceSha256: sha(), record: abs("record JSON") },
    steps: [{ argv: ["python3", "android/desktop/pc-ab-device/awai-pc-install.py", "apply", "{disk}", "{image}", "--source-sha256", "{sourceSha256}", "--record", "{record}"] }],
    replaces: ["awai-pc-install.py apply (on an image file; a unit disk is a device operation)"],
  },

  // ------------------------------------------------------------------ Awai VM launcher on the Mac (android/avd/mac-launcher)
  "awai-vm-launcher-build": {
    kind: "action", stage: "vm", params: {},
    steps: [{ argv: ["bash", "android/avd/mac-launcher/build.sh"] }],
    replaces: ["android/avd/mac-launcher/build.sh"],
  },
  "awai-vm-prepare": {
    kind: "action", stage: "vm", params: { app: abs("AwaiVM executable"), url: https("image URL"), storage: abs(), sha256: sha() },
    steps: [{ argv: ["{app}", "--prepare-url", "{url}", "--storage", "{storage}", "--sha256", "{sha256}"] }],
    replaces: ["AwaiVM --prepare-url"],
  },
  "awai-vm-headless": {
    kind: "action", stage: "vm", params: { app: abs("AwaiVM executable"), args: ARGS },
    steps: [{ argv: ["{app}", "--headless", "{...args}"] }],
    replaces: ["AwaiVM --headless"],
  },

  // ------------------------------------------------------------------ read-only Functions
  "target-files-entry": {
    kind: "function", stage: "target-files", params: { targetFiles: abs(), entry: { re: /^[A-Z_]+\/[A-Za-z0-9._/-]+$/, required: true }, prefix: { re: /^[A-Za-z0-9._=-]{0,120}$/, default: "" } },
    steps: [{ argv: ["python3", "-I", "-c", TARGET_FILES_ENTRY_PY, "{targetFiles}", "{entry}", "{prefix}"] }],
    replaces: ["unzip -p TARGET_FILES ENTRY | shasum / grep"],
  },
  "robotnix-flake-check": {
    kind: "function", stage: "source", params: {},
    steps: [{ argv: ["nix", "flake", "check", "--no-build", "./android/desktop/mainline-generic/robotnix"] }],
    replaces: ["nix flake check --no-build ./android/desktop/mainline-generic/robotnix"],
  },
  "robotnix-summary": {
    kind: "function", stage: "source", params: {},
    steps: [{ argv: ["nix", "eval", "--json", "./android/desktop/mainline-generic/robotnix#summary"] }],
    replaces: ["nix eval --json ...#summary"],
  },
  "robotnix-efi-profiles-golden": {
    kind: "function", stage: "source", params: {},
    steps: [{ argv: ["nix", "build", "--no-link", "./android/desktop/mainline-generic/robotnix#checks.x86_64-linux.efi-profiles-golden"] }],
    replaces: ["nix build ...#checks.x86_64-linux.efi-profiles-golden"],
  },
  "plan-ab-migration": {
    kind: "function", stage: "image", params: { args: ARGS },
    steps: [{ argv: ["python3", "android/desktop/mainline-generic/plan-ab-migration.py", "{...args}"] }],
    replaces: ["python3 android/desktop/mainline-generic/plan-ab-migration.py"],
  },
  "awai-pc-install-plan": {
    kind: "function", stage: "installer", params: { disk: abs("disk image file"), image: abs("disk-vda.img from the build") },
    steps: [{ argv: ["python3", "android/desktop/pc-ab-device/awai-pc-install.py", "plan", "{disk}", "{image}"] }],
    replaces: ["awai-pc-install.py plan"],
  },
  "awai-vm-check": {
    kind: "function", stage: "vm", params: { app: abs("AwaiVM executable"), mode: { re: /^(validate-image|validate-drive-storage|probe-gpu)$/, required: true }, args: ARGS },
    steps: [{ argv: ["{app}", "--{mode}", "{...args}"] }],
    replaces: ["AwaiVM --validate-image / --validate-drive-storage / --probe-gpu"],
  },
};

/** Named test suites of the run-tests Function. Tests are read-only checks, not operations. */
export const TEST_SUITES: Record<string, { params?: Record<string, RecipeParam>; steps: Step[] }> = {
  "android-domain": { steps: [
    { argv: ["bb", "-cp", "android/contracts/src:android/contracts/test", "-m", "itonami.store.domain-test"] },
    { argv: ["node", "--test", "android/tests/domain.test.mjs"] },
  ] },
  desktop: { steps: [{ argv: ["python3", "-m", "unittest", "discover", "-s", "android/desktop", "-p", "test_*.py"] }] },
  "pc-ab-device": { steps: [{ argv: ["python3", "-m", "unittest", "discover", "-s", "android/desktop/pc-ab-device", "-p", "test_*.py"] }] },
  "pc-verification-bazel": { steps: [{ argv: ["bazel", "test", "//android/desktop/pc-ab-device:pc_verification"] }] },
  installer: { steps: [{ argv: ["python3", "-m", "unittest", "discover", "-s", "android/desktop/pc-ab-device/installer/tests", "-p", "test_*.py"] }] },
  "installer-mutations": { steps: [{ argv: ["python3", "android/desktop/pc-ab-device/installer/tests/mutations.py", "--jobs", "5"] }] },
  "installer-shots": { params: { out: abs("screenshot directory") }, steps: [{ argv: ["python3", "android/desktop/pc-ab-device/installer/tests/shots.py", "{out}"] }] },
  "updater-checks": {
    params: { updater: abs("patched packages/apps/Updater checkout"), out: abs("class output directory") },
    steps: [
      { argv: ["javac", "-d", "{out}", "{updater}/app/src/main/java/org/lineageos/updater/controller/AbResumePolicy.java", "android/desktop/pc-ab-device/updater-checks/AbResumePolicyCheck.java"] },
      { argv: ["java", "-cp", "{out}", "org.lineageos.updater.controller.AbResumePolicyCheck"] },
      { argv: ["javac", "-d", "{out}", "{updater}/app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java", "android/desktop/pc-ab-device/updater-checks/ReleaseManifestVerifierCheck.java"] },
      { argv: ["java", "-cp", "{out}", "org.lineageos.updater.misc.ReleaseManifestVerifierCheck"] },
      { argv: ["javac", "-d", "{out}", "{updater}/app/src/main/java/org/lineageos/updater/controller/RebootSchedule.java", "android/desktop/pc-ab-device/updater-checks/RebootScheduleCheck.java"] },
      { argv: ["java", "-cp", "{out}", "org.lineageos.updater.controller.RebootScheduleCheck"] },
      { argv: ["javac", "-d", "{out}", "{updater}/app/src/main/java/org/lineageos/updater/controller/PcPackagePolicy.java", "deploy/ota-feed/test/PcPackagePolicyTest.java"] },
      { argv: ["java", "-cp", "{out}", "org.lineageos.updater.controller.PcPackagePolicyTest"] },
      { argv: ["javac", "-d", "{out}", "{updater}/app/src/main/java/org/lineageos/updater/misc/DirectBootPolicy.java", "android/desktop/pc-ab-device/updater-checks/DirectBootPolicyCheck.java"] },
      { argv: ["java", "-cp", "{out}", "org.lineageos.updater.misc.DirectBootPolicyCheck"] },
    ],
  },
  bootanimation: { steps: [{ argv: ["python3", "-m", "unittest", "discover", "-s", "android/desktop/mainline-bootanimation", "-v"] }] },
  "provider-host": { steps: [
    { argv: ["mkdir", "-p", ".agent-output/provider-host/test-classes"] },
    { argv: ["javac", "--release", "8", "-encoding", "UTF-8", "-d", ".agent-output/provider-host/test-classes",
      ...["BrokerJson", "BrokerTrustState", "CallerIdentity", "InferenceError", "InferenceErrorCode", "InferenceOperation", "InferenceRequest", "InferenceResponse", "SignerPinConfig", "SigningCertValidator"].map((c) => `packages/awai-inference-broker/android/src/network/awai/inference/broker/${c}.java`),
      ...["ProviderHostConfig", "ProviderHostPorts", "ProviderMailboxTransport", "MurakumoBrokerBoundary", "MurakumoLocalInference"].map((c) => `android/provider-host/src/network/awai/providerhost/${c}.java`),
      "android/provider-host/test/HostAdapterTest.java"] },
    { argv: ["java", "-cp", ".agent-output/provider-host/test-classes", "network.awai.providerhost.HostAdapterTest"] },
    { argv: ["python3", "-m", "unittest", "-v", "android/provider-host/test/contract_test.py"] },
    { argv: ["python3", "-m", "unittest", "-v", "dapps/sanka/test/android_bridge_contract_test.py"] },
    ...["host", "bridge", "provider", "adapter"].map((t) => ({ argv: ["nbb", "-cp", "src:host:test/host", `test/host/${t}_test.cljs`], cwd: "dapps/sanka" })),
  ] },
  "android-test": { steps: [
    { argv: ["node", "--test", "android/test/emulator-scope.test.mjs"] },
    { argv: ["npm", "run", "test:inference", "--prefix", "otehon/shell"] },
  ] },
  "awai-vm-launcher": {
    params: { app: abs("built Awai VM.app") },
    steps: [
      { argv: ["python3", "android/avd/mac-launcher/test-image-download.py", "{app}"] },
      { argv: ["python3", "android/avd/mac-launcher/test-inference-drive.py", "{app}"] },
    ],
  },
};

/** Expand one step: placeholders, optional groups and {...args}. Throws on a missing or unsafe value. */
export function expandStep(step: Step, params: Record<string, string>): { argv: string[]; cwd?: string; env?: Record<string, string>; guarded?: true } {
  const sub = (t: string) => t.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, k: string) => {
    if (params[k] === undefined) throw new Error(`missing-param:${k}`);
    return params[k];
  });
  const argv: string[] = [];
  const push = (tokens: Token[]) => {
    for (const t of tokens) {
      if (typeof t !== "string") { if (params[t.if] !== undefined && params[t.if] !== "") push(t.argv); continue; }
      if (t === "{...args}") {
        const extra = JSON.parse(params.args ?? "[]") as unknown[];
        if (!Array.isArray(extra) || extra.some((a) => typeof a !== "string" || !SAFE_ARG.test(a))) throw new Error("invalid-param:args");
        argv.push(...(extra as string[]));
      } else argv.push(sub(t));
    }
  };
  push(step.argv);
  // git -C changes the directory before opening its patch. Resolve only the
  // fixed repository path already covered by recipeFiles, never a parameter.
  if(argv[0]==="git" && argv[1]==="-C" && argv[3]==="apply" &&
     argv[4]===step.argv[4] && /^android\/desktop\/[a-z0-9/-]+\.patch$/.test(argv[4]))
    argv[4]=fileURLToPath(new URL("../../../../"+argv[4],import.meta.url));
  return { argv, cwd: step.cwd ? sub(step.cwd) : undefined, env: step.env ? Object.fromEntries(Object.entries(step.env).map(([k, v]) => [k, sub(v)])) : undefined, ...(step.guarded ? { guarded: true as const } : {}) };
}

/** The guard binding input of a recipe's guarded step: the program after its interpreter and its arguments. At most one per recipe. */
export function guardedStep(steps: Step[], params: Record<string, string>): { program: string; argv: string[] } | undefined {
  const g = steps.filter((s) => s.guarded);
  if (g.length > 1) throw new Error("recipe-has-more-than-one-guarded-step");
  if (!g.length) return undefined;
  const { argv } = expandStep(g[0], params);
  return { program: argv[1], argv: argv.slice(2) };
}

/** Repo files a recipe names (their digests go into the receipt). */
export function recipeFiles(steps: Step[]): string[] {
  const out = new Set<string>();
  const walk = (tokens: Token[]) => tokens.forEach((t) => (typeof t === "string" ? (modelInputs.includes(t) || /^(android|ci|dapps|otehon)\/[A-Za-z0-9._/-]+\.[a-z]+$/.test(t)) && out.add(t) : walk(t.argv)));
  steps.forEach((s) => { walk(s.argv); walk(s.inputs ?? []); });
  return [...out].sort();
}
