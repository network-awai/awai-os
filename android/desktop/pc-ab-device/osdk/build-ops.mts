// build-ops.mts: the Actions and Functions of the awai-build-ops ontology (build-ops-ontology.mts).
//
// Owner request 2026-12-19 (codex:osdk-build, Orca item 1336): Ontology SDK use in Awai OS development at 95% or
// more in every area. For the build and RC path:
//   - every operation is one of BUILD_ACTIONS: VALIDATE_ONLY first, which records a BuildActionRun and prints its
//     receipt digest; VALIDATE_AND_EXECUTE only with that receipt, within 30 minutes, on the same parameters and
//     the same implementation digests (the receipt binds them), and with an approval reference;
//   - reads are Functions; they change nothing and record nothing;
//   - the Python that does the work stays as the Action's implementation. A hosted Action sends its program (and,
//     where it needs repo files, a git tree of a pinned 40-character revision, checked by SHA-256) to the build host
//     and runs it as a transient systemd unit (fleet-ops.mts HOSTED_PROGRAM, no shell). A fleet Action plans and
//     runs the existing fleet-ops operation kind. A local Action runs one fixed repo script with python3 -I and
//     validated arguments, never a shell;
//   - nothing here signs, reads a key, publishes, or targets a device. A parameter that names key material, a feed
//     other than pilot, or a block device is refused. Signing stays with the delegated signer (its ledger, STOP
//     file and limits unchanged); device operations stay with device-ops.mts.
//
//   node build-ops.mts validate --action NAME [--param key=value ...] [--issue KEY] [--run ID]   VALIDATE_ONLY
//   node build-ops.mts execute  --run ID --receipt DIGEST --approval REF [--gate PATH]           VALIDATE_AND_EXECUTE
//   node build-ops.mts function NAME [--param key=value ...]    script-catalog | coverage | build-run-state --param run=ID
//                                                               | check-ota-source | boot-default | pc-firmware-verify | compare-pc-source
//                                                               | run-tests --param suite=NAME | the read-only recipes
//   node build-ops.mts actions                                  the Actions, their parameters and what they replace
// The README command blocks of the build and RC area (app builds, source sync, EFI pieces, the Awai VM launcher,
// test suites) are recipes in build-recipes.mts: fixed argv steps with validated parameters, run without a shell.
// History: --history DIR or AWAI_BUILD_HISTORY (actions.jsonl). Fleet Actions also need AWAI_FLEET_HISTORY.
// Build host: AWAI_FLEET_HOST (default gad), as for fleet-ops.mts.
import { BUILD_GUARD_PY, buildLimits } from "./build-guard.mts";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyActionChecked, osdkRoute, summarizeOutcome } from "./osdk-client.mts";
import {
  FleetError, HOSTED_PROGRAM, gateCli, hostedInput, main as fleetMain, sshRunner, type Gate, type HostRunner,
} from "./fleet-ops.mts";
import { RECIPES, SAFE_ARG, TEST_SUITES, expandStep, guardedStep, recipeFiles, type Step } from "./build-recipes.mts";
import { guardBinding, guardEnv } from "./run-guard.mts";
import { BUILD_RECORD_BODY } from "./build-record-step.mts"; import { vmArm64Actions } from "./vm-arm64-actions.mts"; import { targetFilesActions } from "./target-files-compare.mts"; import { productSigningActions } from "./product-signing-actions.mts"; import { appBuildActions } from "./app-build-actions.mts"; import { COMPARE_PC_SOURCE_PARAMS, compareFunction, requireRecordedSource } from "./pc-source-compare.mts";
import { makeCuttlefishRc149QaStep, makeCuttlefishStoreYoteiQaStep } from "./cuttlefish-rc149-qa.mts";
import { pilot143 } from "../../../agent-home/design/session-versions.mts";

export const BUILD_OPS_ONTOLOGY = "awai-build-ops";
export const BUILD_OPS_POLICY = { scope: "codex:osdk-build", version: "2026-12-19.1", item: 1336 } as const;
export const MAX_RECEIPT_AGE_MS = 30 * 60_000;
/** The Murakumo default model pin (apps/murakumo/pins.json): a QA run may stage only this file, never download one. */
export const MURAKUMO_PIN = (() => {
  const m = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../apps/murakumo/pins.json"), "utf8")).model;
  if (!/^[a-f0-9]{64}$/.test(m.sha256) || !/^[a-z0-9._-]{1,60}$/.test(m.id) || !Number.isInteger(m.bytes)) throw new Error("invalid Murakumo pin");
  return { id: m.id as string, sha256: m.sha256 as string, bytes: m.bytes as number };
})();
/** The only Updater feed a build may carry (pilot). The customer feed is never configured from here. */
export const PILOT_FEED_PREFIX = "https://ota.awai.network/v1/pc/pilot/";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PC_AB = path.resolve(HERE, "..");
export const REPO_ROOT = path.resolve(HERE, "../../../..");

/** The 7735HS production AVB public key (delegated-sign.py KEYS["avb-release"] pins its DER SHA-256). Public only. */
export const AVB_RELEASE_PUBLIC_KEY = { file: "android/release-signing/delegated/avb-release-v2-public.pem", derSha256: "d8fef036ae1197e2b0489e77760a292bad21f0b8ac670189bab4f968969616e8" } as const;
export function productionAvbPublicKey(): string {
  const pem = readFileSync(path.join(REPO_ROOT, AVB_RELEASE_PUBLIC_KEY.file), "utf8");
  if (sha256(createPublicKey(pem).export({ format: "der", type: "spki" })) !== AVB_RELEASE_PUBLIC_KEY.derSha256) throw new FleetError("AVB_PUBLIC_KEY", "the committed AVB public key differs from the pin");
  return pem;
}
/** add-img vbmeta=rehearsal-placeholder: writes the returned zero-signed vbmeta.img to vbmetaOut (new file only). */
export function saveVbmeta(p: Params, res: Record<string, unknown>): Record<string, unknown> {
  if (p.vbmeta !== "rehearsal-placeholder" || typeof res.vbmetaImage !== "string") return {};
  const data = Buffer.from(res.vbmetaImage, "base64");
  if (sha256(data) !== res.vbmetaSha256) return { ok: false, error: "returned vbmeta digest mismatch" };
  writeFileSync(p.vbmetaOut, data, { flag: "wx" });
  return { vbmetaOut: p.vbmetaOut };
}

const sha256 = (v: unknown) => createHash("sha256").update(typeof v === "string" || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest("hex");
const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v;

export const RE = {
  id: /^[a-z0-9][a-z0-9._-]{0,99}$/,
  sha256: /^[0-9a-f]{64}$/,
  rev: /^[0-9a-f]{40}$/,
  issue: /^[A-Z]+-\d+$/,
  text: /^[^\n\r]{1,500}$/,
  /** Build roots on the build host: the agent workspaces and the Extreme scratch mounts. */
  hostPath: /^(\/home\/gad\/github\/workspaces|\/mnt\/awai-[a-z0-9-]+)\/[A-Za-z0-9._/-]+$/,
  /** A file in this repository (relative to the repo root). */
  repoPath: /^android\/desktop\/[A-Za-z0-9._/-]+$/,
  /** An absolute local file path (no shell metacharacters). */
  localPath: /^\/[A-Za-z0-9._/ -]+$/,
  label: /^[a-z0-9-]{1,40}$/,
  int: /^\d{1,6}$/,
  bool: /^(true|false)$/,
};

/** An APK entry of a target-files tree that stage-target-files may replace. */
export const APK_ENTRY = /^(SYSTEM(?:\/(?:system_ext|product))?|SYSTEM_EXT|PRODUCT|VENDOR)\/(app|priv-app)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.apk$/;
/** An etc XML entry of a target-files tree that stage-target-files may install or replace. */
export const ETC_ENTRY = /^(SYSTEM(?:\/system_ext)?|SYSTEM_EXT|PRODUCT|VENDOR)\/etc\/(permissions|sysconfig|default-permissions)\/[A-Za-z0-9._-]+\.xml$/;
/** An RRO overlay APK entry of a target-files tree that stage-target-files may install or replace. */
export const OVERLAY_ENTRY = /^(SYSTEM\/product|PRODUCT|VENDOR)\/overlay\/[A-Za-z0-9._-]+\.apk$/;
/** Framework services.jar, profile, dexpreopt and fs-verity metadata entries that stage-target-files may replace. */
export const FRAMEWORK_ENTRY = /^SYSTEM\/framework\/(?:services\.jar(?:\.prof)?(?:\.fsv_meta)?|oat\/x86_64\/services\.(?:art|odex|vdex)(?:\.fsv_meta)?)$/;
export const SERVICES_TARGETS = "services";
export const SERVICES_ARTIFACTS = [
  "services.jar",
  "services.jar.fsv_meta",
  "services.jar.prof",
  "services.jar.prof.fsv_meta",
  "oat/x86_64/services.art",
  "oat/x86_64/services.art.fsv_meta",
  "oat/x86_64/services.odex",
  "oat/x86_64/services.odex.fsv_meta",
  "oat/x86_64/services.vdex",
  "oat/x86_64/services.vdex.fsv_meta",
] as const;
export const DOCUMENTSUI_TARGETS = "DocumentsUI";
export const LINEAGE_SETUPWIZARD_TARGETS = "LineageSetupWizard";
/**
 * AWAI-4694: system apps an RC rebuilds alone, without a full target-files build, so that it carries a repair this
 * repository keeps as a source patch (see SOURCE_REPAIRS of stage-target-files, AWAI-4687). RC 148 still had the RC 128
 * launcher, built without the AWAI-4094 single-app launch patch and the Itonami rail: taps in the taskbar and its All
 * Apps drawer did nothing while Awai Home was the home app. A build fails unless its source tree and its dex carry every
 * marker below.
 */
export const LAUNCHER3_QUICKSTEP_TARGETS = "Launcher3QuickStep";
export const LINEAGE_SETTINGS_PROVIDER_TARGETS = "LineageSettingsProvider";
export const SYSTEM_APP_TARGETS = {
  [LAUNCHER3_QUICKSTEP_TARGETS]: {
    sourceDir: "packages/apps/Launcher3",
    intermediates: "packages/apps/Launcher3/Launcher3QuickStep",
    // AWAI-4094 #554, AWAI-4244 #623, AWAI-4685 #1412, AWAI-4094 home priority.
    sourceMarkers: {
      singleAppWithoutRecents: ["quickstep/src/com/android/launcher3/taskbar/TaskbarActivityContext.java", "if (recents == null && !isPrimaryDisplay()"],
      itonamiTaskbarHook: ["quickstep/src/com/android/launcher3/taskbar/TaskbarActivityContext.java", "mItonamiTaskbar = navigationBarPanelContext != null"],
      railOverlapFix: ["quickstep/src/com/android/launcher3/taskbar/ItonamiTaskbar.java", "overlapsRailFreeform(task)"],
      homePriorityFallback: ["quickstep/AndroidManifest-launcher.xml", '<intent-filter android:priority="-1">'],
    },
    dexMarkers: ["awai-taskbar: opening without Recents", "ItonamiTaskbar", "overlapsRailFreeform"],
  },
  [LINEAGE_SETTINGS_PROVIDER_TARGETS]: {
    sourceDir: "lineage-sdk/packages/LineageSettingsProvider",
    intermediates: "lineage-sdk/packages/LineageSettingsProvider/LineageSettingsProvider",
    // AWAI-3563 #1475 lineage-sdk-no-trust-welcome.patch.
    sourceMarkers: {
      noTrustWelcome: ["src/org/lineageos/lineagesettings/LineageDatabaseHelper.java", "loadSetting(stmt, LineageSettings.System.TRUST_INTERFACE_HINTED, 1);"],
    },
    dexMarkers: ["awai: no upstream Trust welcome"],
  },
} as const;
export const REMOVABLE_ENTRY = /^SYSTEM\/(?:system_ext\/(?:priv-app\/AudioFX\/(?:AudioFX\.apk|oat\/x86_64\/AudioFX\.(?:odex|vdex))|etc\/permissions\/AudioFX\.xml|priv-app\/(Launcher3QuickStep|LineageSettingsProvider)\/oat\/x86_64\/\1\.(?:odex|vdex))|priv-app\/DocumentsUI\/oat\/x86_64\/DocumentsUI\.(?:odex|vdex))$/;
/** The precompiled code of a replaced system app, which no longer matches its APK. */
export const systemAppOatEntries = (name: keyof typeof SYSTEM_APP_TARGETS) =>
  ["odex", "vdex"].map((x) => `SYSTEM/system_ext/priv-app/${name}/oat/x86_64/${name}.${x}`);
export const LAUNCHER3_OAT_REMOVE_ENTRIES = systemAppOatEntries(LAUNCHER3_QUICKSTEP_TARGETS);
export const LINEAGE_SETTINGS_PROVIDER_OAT_REMOVE_ENTRIES = systemAppOatEntries(LINEAGE_SETTINGS_PROVIDER_TARGETS);
export const ADD_APP_ENTRY = /^SYSTEM\/product\/app\/AwaiStandard[A-Za-z0-9]+\/AwaiStandard[A-Za-z0-9]+\.apk$/;
export const AUDIOFX_REMOVE_ENTRIES = [
  "SYSTEM/system_ext/priv-app/AudioFX/AudioFX.apk",
  "SYSTEM/system_ext/priv-app/AudioFX/oat/x86_64/AudioFX.odex",
  "SYSTEM/system_ext/priv-app/AudioFX/oat/x86_64/AudioFX.vdex",
  "SYSTEM/system_ext/etc/permissions/AudioFX.xml",
] as const;
/** AWAI-3595: the 22 wagara mon launcher icon RRO modules for incremental RC 147+ builds. */
export const WAGARA_RRO_MODULES = [
  "AwaiWagaraIconOverlayAperture",
  "AwaiWagaraIconOverlayContacts",
  "AwaiWagaraIconOverlayDeskClock",
  "AwaiWagaraIconOverlayDialer",
  "AwaiWagaraIconOverlayDocumentsUI",
  "AwaiWagaraIconOverlayDougaka",
  "AwaiWagaraIconOverlayDougakaPreview",
  "AwaiWagaraIconOverlayEtar",
  "AwaiWagaraIconOverlayExactCalculator",
  "AwaiWagaraIconOverlayGaka",
  "AwaiWagaraIconOverlayGlimpse",
  "AwaiWagaraIconOverlayJelly",
  "AwaiWagaraIconOverlayKaisha",
  "AwaiWagaraIconOverlayMessaging",
  "AwaiWagaraIconOverlayMurakumo",
  "AwaiWagaraIconOverlayMurakumoNet",
  "AwaiWagaraIconOverlayRecorder",
  "AwaiWagaraIconOverlayReuse",
  "AwaiWagaraIconOverlaySettings",
  "AwaiWagaraIconOverlayThemePicker",
  "AwaiWagaraIconOverlayTwelve",
  "AwaiWagaraIconOverlayUpdater",
] as const;
export const WAGARA_RRO_TARGETS = WAGARA_RRO_MODULES.join(" ");
/** AWAI-4593 / AWAI-4683: static product RRO for framework-res CredentialManager and default browser. */
export const FRAMEWORK_DEFAULTS_RRO_MODULES = [
  "AwaiFrameworkDefaultsOverlay",
  // AWAI-3563: Awai OS names and links in the system apps a person can open.
  "AwaiBrandOverlayDialer",
  "AwaiBrandOverlayLineageParts",
  "AwaiBrandOverlayLineagePlatform",
  "AwaiBrandOverlayLineageSettingsProvider",
  "AwaiBrandOverlaySettings",
  "AwaiBrandOverlayUpdater",
] as const;
export const FRAMEWORK_DEFAULTS_RRO_TARGETS = FRAMEWORK_DEFAULTS_RRO_MODULES.join(" ");
/** Values that may never be an Action parameter: key material, vault paths, raw block devices. */
/** A signing argument (release builds with a keystore are signing Actions, not build recipes). */
const KEY_ARG = /^--?(keystore|ks|ks-key-alias|key|key-alias|storepass|keypass|store-pass(word)?|key-pass(word)?|sign|signing)(=|$)/i;
const FORBIDDEN_VALUE = /(op:\/\/|\.pk8$|\.p12$|\.jks$|\.keystore$|private[-_]?key|\/dev\/(sd|nvme|mmcblk|disk|vd|loop))/i;

// ------------------------------------------------------------------------------------------- hosted programs

/** Shared prelude of the hosted steps: input, result, path check, digests, pinned git tree. */
const PRELUDE_PY = String.raw`
import base64, glob, hashlib, io, json, os, re, shutil, socket, subprocess, sys, tarfile, time, zipfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
allow_any = bool(a.get("testMode"))
def finish(out):
    json.dump(out, open(result, "w")); sys.exit(0)
def host_path(p, name):
    if not isinstance(p, str) or not p.startswith("/") or ".." in p.split("/"):
        raise ValueError("invalid path for " + name)
    if not allow_any and not re.fullmatch(r"(/home/gad/github/workspaces|/mnt/awai-[a-z0-9-]+)/[A-Za-z0-9._/-]+", p):
        raise ValueError("path outside the build roots for " + name)
    return p
def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()
def unpack_tree(dest):
    raw = base64.b64decode(a["tree"])
    if hashlib.sha256(raw).hexdigest() != a["treeSha256"]:
        raise ValueError("tree digest mismatch")
    shutil.rmtree(dest, ignore_errors=True)
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        archive.extractall(dest, filter="data")
def logged(argv, log, **kw):
    with open(log, "w") as out:
        p = subprocess.run(argv, stdout=out, stderr=subprocess.STDOUT, **kw)
    with open(log, "rb") as f:
        f.seek(max(0, os.path.getsize(log) - 2000)); tail = f.read().decode("utf-8", "replace")
    return p.returncode, tail
`;

/**
 * source-build (as gad): Soong target-files-package and otatools for one allowlisted product in an already staged
 * Repo checkout (stage-build-candidate first). Records the target-files digest and its build properties.
 */
export const SOURCE_BUILD_STEP = PRELUDE_PY + String.raw`
try:
    src = host_path(a["source"], "source")
    product, variant, jobs = a["product"], a["variant"], int(a["jobs"])
    if product not in ("lineage_Generic_x86_64_awai_ab", "lineage_Generic_x86_64", "lineage_virtio_x86_64"):
        raise ValueError("product not allowlisted")
    if variant not in ("user", "userdebug") or not 1 <= jobs <= 64:
        raise ValueError("variant or jobs out of range")
    soong = os.path.join(src, "build/soong/soong_ui.bash")
    if not os.path.isfile(soong):
        raise ValueError("missing Soong entrypoint")
    env = dict(os.environ, TARGET_PRODUCT=product, TARGET_BUILD_VARIANT=variant, ROOMSERVICE_DRYRUN="true", USE_CCACHE="1")
    if os.path.exists("/usr/bin/ccache"):
        env["CCACHE_EXEC"] = "/usr/bin/ccache"
    for key, name in (("buildNumber", "BUILD_NUMBER"), ("targetRelease", "TARGET_RELEASE")):
        if a.get(key):
            env[name] = a[key]
    out_dir = os.path.join(src, "out")
    if a.get("outDir"):
        out_dir = env["OUT_DIR"] = host_path(a["outDir"], "outDir")
    started = time.time()
    rc, tail = logged([soong, "--make-mode", "-j%d" % jobs, "target-files-package", "otatools"], os.path.join(w, "build.log"), cwd=src, env=env)
    if rc:
        finish({"ok": False, "error": "soong exited %d" % rc, "logTail": tail})
    found = sorted(glob.glob(os.path.join(out_dir, "target/product/*/obj/PACKAGING/target_files_intermediates/" + product + "-target_files*.zip")), key=os.path.getmtime)
    if not found:
        finish({"ok": False, "error": "no target-files zip", "logTail": tail})
    tf = found[-1]
    props = {}
    with zipfile.ZipFile(tf) as z:
        for line in z.read("SYSTEM/build.prop").decode("utf-8", "replace").splitlines():
            k = line.split("=", 1)[0]
            if k in ("ro.build.fingerprint", "ro.build.version.incremental", "ro.build.type", "ro.build.date.utc"):
                props[k] = line.split("=", 1)[1]
    finish({"ok": True, "targetFiles": tf, "targetFilesSha256": sha256_file(tf), "targetFilesBytes": os.path.getsize(tf),
            "props": props, "seconds": int(time.time() - started), "logTail": tail[-600:]})
except (OSError, ValueError, KeyError, zipfile.BadZipFile) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/**
 * source-build-overlay (as root, then gad): the AWAI-4297 build arrangement. In a private mount namespace of this
 * unit only, the shared source is bound read-only and becomes the lowest layer of an overlay; earlier builds' upper
 * layers can sit above it, read-only too. This run's upper and work directories live on the scratch disk. Listed
 * directories are hidden behind empty ones, input directories are bound read-only into the tree, and an unpacked
 * host-tool root can be layered read-only over /usr/bin and two library directories (pkgconf and python3-mako for
 * Mesa). Nothing outside the namespace changes. Soong then runs as gad: target-files-package and otatools.
 */
export const SOURCE_BUILD_OVERLAY_STEP = PRELUDE_PY + BUILD_GUARD_PY + String.raw`
SHARED_SOURCE = r"/home/gad/awai-desktop-[0-9a-f]{8}/src"
HOST_DIRS = ("/usr/bin", "/usr/lib/x86_64-linux-gnu", "/usr/lib/python3/dist-packages")
LUNCH_BUILD = 'set -e; jobs="$4"; source build/envsetup.sh >/dev/null; lunch "$1" $2 "$3"; shift 4; exec build/soong/soong_ui.bash --make-mode "$jobs" "$@"'
CF_PRODUCT, CF_TARGETS = "lineage_cf_phone_x86_64", "droid hosttar"
ALLOWED_TARGETS = (
    "target-files-package otatools", "nothing",
    CF_TARGETS,
    "Updater sysconfig_awai_updater",
    "AwaiAgentAccess privapp_allowlist_network.awai.agentaccess.xml hiddenapi_allowlist_network.awai.agentaccess.xml default-permissions_network.awai.agentaccess.xml",
    "${WAGARA_RRO_TARGETS}",
    "${FRAMEWORK_DEFAULTS_RRO_TARGETS}",
    "${SERVICES_TARGETS}",
    "${DOCUMENTSUI_TARGETS}",
    "${LINEAGE_SETUPWIZARD_TARGETS}",
    "${LAUNCHER3_QUICKSTEP_TARGETS}",
    "${LINEAGE_SETTINGS_PROVIDER_TARGETS}",
)
SYSTEM_APP_TARGETS = ${JSON.stringify(SYSTEM_APP_TARGETS)}
def rel_ok(r):
    return isinstance(r, str) and re.fullmatch(r"[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*", r) and not {".", ".."} & set(r.split("/"))
def mnt(*args):
    subprocess.run(["mount", *args], check=True, capture_output=True)
try:
    src = a["lowerSource"]
    if not allow_any and not re.fullmatch(SHARED_SOURCE, src):
        raise ValueError("lowerSource is not a shared source tree")
    if not os.path.isfile(os.path.join(src, "build/soong/soong_ui.bash")):
        raise ValueError("lowerSource has no Soong entrypoint")
    lowers = [host_path(x, "lowerLayers") for x in a.get("lowerLayers", [])]
    for x in lowers:
        if not os.path.isdir(x):
            raise ValueError("lower layer missing: " + x)
        # A layer another build writes to right now (its overlay's upperdir, in any mount namespace) is never a lower.
        for mi in glob.glob("/proc/[0-9]*/mountinfo"):
            try:
                if ("upperdir=" + x.rstrip("/") + ",") in open(mi).read():
                    raise ValueError("lower layer is in use as another overlay's upper layer: " + x)
            except OSError:
                pass
    root = host_path(a["layerRoot"], "layerRoot")
    if os.path.exists(root):
        raise ValueError("layerRoot already exists")
    hide = a.get("hide", [])
    binds = a.get("binds", [])
    if not all(rel_ok(h) for h in hide) or not all(rel_ok(b.get("target")) for b in binds):
        raise ValueError("invalid hide or bind target")
    bind_src = [host_path(b["source"], "bind source") for b in binds]
    tools = host_path(a["hostTools"], "hostTools") if a.get("hostTools") else None
    product, variant, jobs = a["product"], a["variant"], int(a["jobs"])
    if product not in ("lineage_Generic_x86_64_awai_ab", "lineage_Generic_x86_64", "lineage_virtio_x86_64", "lineage_Generic_arm64_awai_ab", CF_PRODUCT):
        raise ValueError("product not allowlisted")
    if variant not in ("user", "userdebug") or not 1 <= jobs <= 64 or not re.fullmatch(r"out[a-z0-9_]{0,30}", a["outDirName"]):
        raise ValueError("variant, jobs or outDirName out of range")
    targets_str = a.get("targets") or "target-files-package otatools"
    if targets_str not in ALLOWED_TARGETS:
        raise ValueError("targets not allowlisted: " + str(targets_str))
    # The Cuttlefish development product (AWAI-4244 launcher QA) builds only its images and host package, and those
    # targets only for it: it is never a release product.
    if (product == CF_PRODUCT) != (targets_str == CF_TARGETS):
        raise ValueError("the Cuttlefish development product builds only " + CF_TARGETS)
    targets = targets_str.split()
    if targets_str == "${SERVICES_TARGETS}" and not allow_any:
        fw = os.path.join(a["outDirName"], "target/product/Generic_x86_64/system/framework")
        targets = [
            "services",
            os.path.join(fw, "services.jar.fsv_meta"),
            os.path.join(fw, "services.jar.prof.fsv_meta"),
            os.path.join(fw, "oat/x86_64/services.art.fsv_meta"),
            os.path.join(fw, "oat/x86_64/services.odex.fsv_meta"),
            os.path.join(fw, "oat/x86_64/services.vdex.fsv_meta"),
        ]
    free = shutil.disk_usage(os.path.dirname(root)).free
    if free < int(a["minFreeGiB"]) * 2**30:
        raise ValueError("only %d GiB free on the scratch disk" % (free >> 30))
    check_host()
    upper, work, merged, home, empty, tmp = (os.path.join(root, d) for d in ("upper", "work", "source", "home", "empty", "tmp"))
    for d in (upper, work, merged, home, empty, tmp):
        os.makedirs(d)
    if a.get("mergedAt"):
        # The earlier build's out/ names its tree by absolute path: mount this tree there, inside the namespace only.
        at = host_path(a["mergedAt"], "mergedAt")
        if not os.path.isdir(at) or os.listdir(at) or os.path.ismount(at):
            raise ValueError("mergedAt must be an existing, empty directory that is not a mount point")
        merged = at
    if allow_any:
        merged = src  # tests: no namespace and no mounts; the fake tree is built in place
    else:
        # Everything below happens in this unit's own mount namespace; it ends with the unit.
        os.unshare(os.CLONE_NEWNS); mnt("--make-rprivate", "/")
        mnt("--bind", src, src); mnt("-o", "remount,bind,ro", src)
        for x in lowers:
            mnt("--bind", x, x); mnt("-o", "remount,bind,ro", x)
        # lowerLayers are listed topmost first; the shared source is the bottom layer.
        # redirect_dir=on: Soong renames directories that come from a lower layer.
        mnt("-t", "overlay", "overlay", "-o", "lowerdir=%s,upperdir=%s,workdir=%s,redirect_dir=on" % (":".join([*lowers, src]), upper, work), merged)
        for h in hide:
            if os.path.isdir(os.path.join(merged, h)):
                mnt("--bind", empty, os.path.join(merged, h))
        for b, bs in zip(binds, bind_src):
            t = os.path.join(merged, b["target"]); os.makedirs(t, exist_ok=True)
            mnt("--bind", bs, t); mnt("-o", "remount,bind,ro", t)
        if tools:
            for d in HOST_DIRS:
                if os.path.isdir(tools + d):
                    mnt("-t", "overlay", "overlay", "-o", "ro,lowerdir=%s%s:%s" % (tools, d, d), d)
        gad = __import__("pwd").getpwnam("gad")
        for d in (root, upper, work, merged, home, empty, tmp, w):
            os.chown(d, gad.pw_uid, gad.pw_gid)
        # Java tools (jarjar, turbine) create temporary files in /tmp whatever TMPDIR says. The host /tmp is not this
        # build's to change, so this run's tmp directory stands in for /tmp, in the namespace only.
        mnt("--bind", tmp, "/tmp"); limit_analysis(merged, root)
    env = dict(PATH="/usr/bin:/bin", HOME=home, TMPDIR=tmp, USER="gad", TARGET_PRODUCT=product, TARGET_BUILD_VARIANT=variant, OUT_DIR=a["outDirName"],
               GOMAXPROCS="8", GOMEMLIMIT="30GiB", PYTHONDONTWRITEBYTECODE="1",
               GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="safe.directory", GIT_CONFIG_VALUE_0="*")
    env.update({name: a[key] for key, name in (("targetRelease", "TARGET_RELEASE"), ("buildNumber", "BUILD_NUMBER"), ("buildDateTime", "BUILD_DATETIME"), ("highmemJobs", "NINJA_HIGHMEM_NUM_JOBS")) if a.get(key)})
    # Reusing an earlier out/ needs the same executor and compiler wrapper it was built with, or every action reruns.
    env.update({"SOONG_NINJA": "ninja"} if a.get("soongNinja") else {})
    if a.get("ccache") and os.path.exists("/usr/bin/ccache"):
        env["USE_CCACHE"] = "1"; env["CCACHE_EXEC"] = "/usr/bin/ccache"
    as_gad = {} if allow_any else {"user": "gad", "group": "gad", "extra_groups": []}
    started = time.time()
    log = os.path.join(w, "build.log")
    with open(log, "w") as lf:
        # As AWAI-4297 did: envsetup and lunch (Lineage's product setup) before Soong. The script is fixed; the
        # validated product, release, variant and job count are its positional arguments, never interpolated.
        argv = ["bash", "-c", LUNCH_BUILD, "build", product, a.get("targetRelease") or "", variant, "-j%d" % jobs, *targets]
        if allow_any:
            argv = [os.path.join(merged, "build/soong/soong_ui.bash"), "--make-mode", "-j%d" % jobs, *targets]
        proc = subprocess.Popen(argv,
                                cwd=merged, env=env, stdout=lf, stderr=subprocess.STDOUT, start_new_session=True, **as_gad)
        # The scratch disk and the memory of the host are shared.
        seen = watch(proc, log, root, int(a.get("stopBelowGiB", 20)) * 2**30)
    rc = proc.returncode
    with open(log, "rb") as f:
        f.seek(max(0, os.path.getsize(log) - 2000)); tail = f.read().decode("utf-8", "replace")
    out = {"ok": rc == 0 and not seen["stoppedFor"], "soongRc": rc, **seen, "seconds": int(time.time() - started), "targets": targets_str, "tmpDir": tmp, "logTail": tail[-800:]}
    if rc == 0 and targets_str == "Updater sysconfig_awai_updater":
        out_dir = os.path.join(root, "out")
        os.makedirs(out_dir, exist_ok=True)
        want = [
            ("Updater-unsigned.apk", os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/Updater/app/Updater/android_common/Updater-unsigned.apk")),
            ("Updater.apk", os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/Updater/app/Updater/android_common/Updater.apk")),
        ]
        for name, rel in (
            ("Updater.xml", "target/product/*/system/system_ext/etc/permissions/Updater.xml"),
            ("sysconfig_awai_updater.xml", "target/product/*/system/system_ext/etc/sysconfig/sysconfig_awai_updater.xml"),
            ("default-permissions_org.lineageos.updater.xml", "target/product/*/system/system_ext/etc/default-permissions/default-permissions_org.lineageos.updater.xml"),
        ):
            matches = sorted(glob.glob(os.path.join(merged, a["outDirName"], rel)))
            want.append((name, matches[-1] if matches else os.path.join(merged, a["outDirName"], rel)))
        artifacts = {}
        missing = []
        gad = None if allow_any else __import__("pwd").getpwnam("gad")
        for name, src_path in want:
            if not os.path.isfile(src_path):
                missing.append(name)
                continue
            dst_path = os.path.join(out_dir, name)
            shutil.copyfile(src_path, dst_path)
            os.chmod(dst_path, 0o644)
            if gad:
                os.chown(dst_path, gad.pw_uid, gad.pw_gid)
            artifacts[name] = {"path": dst_path, "sha256": sha256_file(dst_path), "bytes": os.path.getsize(dst_path)}
        if gad:
            os.chown(out_dir, gad.pw_uid, gad.pw_gid)
        out["artifacts"] = artifacts
        if missing:
            out.update({"ok": False, "error": "missing built Updater artifacts: " + ", ".join(missing)})
    elif rc == 0 and targets_str == "AwaiAgentAccess privapp_allowlist_network.awai.agentaccess.xml hiddenapi_allowlist_network.awai.agentaccess.xml default-permissions_network.awai.agentaccess.xml":
        out_dir = os.path.join(root, "out")
        os.makedirs(out_dir, exist_ok=True)
        want = [
            ("AwaiAgentAccess-unsigned.apk", os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/AwaiAgentAccess/AwaiAgentAccess/android_common/AwaiAgentAccess-unsigned.apk")),
            ("AwaiAgentAccess.apk", os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/AwaiAgentAccess/AwaiAgentAccess/android_common/AwaiAgentAccess.apk")),
        ]
        for name, rel in (
            ("privapp_allowlist_network.awai.agentaccess.xml", "target/product/*/system/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml"),
            ("hiddenapi_allowlist_network.awai.agentaccess.xml", "target/product/*/system/system_ext/etc/sysconfig/hiddenapi_allowlist_network.awai.agentaccess.xml"),
            ("default-permissions_network.awai.agentaccess.xml", "target/product/*/system/system_ext/etc/default-permissions/default-permissions_network.awai.agentaccess.xml"),
        ):
            matches = sorted(glob.glob(os.path.join(merged, a["outDirName"], rel)))
            want.append((name, matches[-1] if matches else os.path.join(merged, a["outDirName"], rel)))
        artifacts = {}
        missing = []
        gad = None if allow_any else __import__("pwd").getpwnam("gad")
        for name, src_path in want:
            if not os.path.isfile(src_path):
                missing.append(name)
                continue
            dst_path = os.path.join(out_dir, name)
            shutil.copyfile(src_path, dst_path)
            os.chmod(dst_path, 0o644)
            if gad:
                os.chown(dst_path, gad.pw_uid, gad.pw_gid)
            artifacts[name] = {"path": dst_path, "sha256": sha256_file(dst_path), "bytes": os.path.getsize(dst_path)}
        if gad:
            os.chown(out_dir, gad.pw_uid, gad.pw_gid)
        out["artifacts"] = artifacts
        if missing:
            out.update({"ok": False, "error": "missing built AwaiAgentAccess artifacts: " + ", ".join(missing)})
    elif rc == 0 and targets_str in ("${WAGARA_RRO_TARGETS}", "${FRAMEWORK_DEFAULTS_RRO_TARGETS}"):
        out_dir = os.path.join(root, "out")
        os.makedirs(out_dir, exist_ok=True)
        artifacts = {}
        missing = []
        gad = None if allow_any else __import__("pwd").getpwnam("gad")
        for mod in targets:
            name = mod + ".apk"
            candidates = (
                sorted(glob.glob(os.path.join(merged, a["outDirName"], "target/product/*/system/product/overlay/" + name)))
                + sorted(glob.glob(os.path.join(merged, a["outDirName"], "target/product/*/product/overlay/" + name)))
                + sorted(glob.glob(os.path.join(merged, a["outDirName"], "soong/.intermediates/**/AwaiWagaraIconOverlay*/android_common/" + name), recursive=True))
                + sorted(glob.glob(os.path.join(merged, a["outDirName"], "soong/.intermediates/**/" + mod + "/android_common/" + name), recursive=True))
            )
            matches = [p for p in candidates if os.path.basename(p) == name and os.path.isfile(p)]
            if not matches:
                missing.append(name)
                continue
            dst_path = os.path.join(out_dir, name)
            shutil.copyfile(matches[0], dst_path)
            os.chmod(dst_path, 0o644)
            if gad:
                os.chown(dst_path, gad.pw_uid, gad.pw_gid)
            artifacts[name] = {"path": dst_path, "sha256": sha256_file(dst_path), "bytes": os.path.getsize(dst_path)}
        if gad:
            os.chown(out_dir, gad.pw_uid, gad.pw_gid)
        out["artifacts"] = artifacts
        if missing:
            out.update({"ok": False, "error": "missing built wagara RRO artifacts: " + ", ".join(missing)})
    elif rc == 0 and targets_str == "${SERVICES_TARGETS}":
        out_dir = os.path.join(root, "out")
        os.makedirs(out_dir, exist_ok=True)
        rels = ${JSON.stringify(SERVICES_ARTIFACTS)}
        artifacts = {}
        missing = []
        gad = None if allow_any else __import__("pwd").getpwnam("gad")
        for rel in rels:
            matches = sorted(glob.glob(os.path.join(merged, a["outDirName"], "target/product/*/system/framework", rel)))
            if not matches or not os.path.isfile(matches[-1]):
                if not allow_any or rel == "services.jar":
                    missing.append(rel)
                continue
            dst_path = os.path.join(out_dir, rel)
            os.makedirs(os.path.dirname(dst_path), exist_ok=True)
            shutil.copyfile(matches[-1], dst_path)
            os.chmod(dst_path, 0o644)
            if gad:
                os.chown(os.path.dirname(dst_path), gad.pw_uid, gad.pw_gid)
                os.chown(dst_path, gad.pw_uid, gad.pw_gid)
            artifacts[rel] = {"path": dst_path, "sha256": sha256_file(dst_path), "bytes": os.path.getsize(dst_path)}
        if gad:
            os.chown(out_dir, gad.pw_uid, gad.pw_gid)
        out["artifacts"] = artifacts
        jar_out = os.path.join(out_dir, "services.jar")
        if os.path.isfile(jar_out) and zipfile.is_zipfile(jar_out):
            with zipfile.ZipFile(jar_out) as jz:
                dex_bytes = b"".join(jz.read(n) for n in jz.namelist() if n.endswith(".dex"))
            out["servicesChecks"] = {
                "awaiEthernet": b"awai-ethernet:" in dex_bytes,
                "ensureAgentAccessOverlayOp": b"ensureAgentAccessOverlayOp" in dex_bytes,
            }
        if missing:
            out.update({"ok": False, "error": "missing built services artifacts: " + ", ".join(missing)})
    elif rc == 0 and targets_str == "${DOCUMENTSUI_TARGETS}":
        out_dir = os.path.join(root, "out")
        os.makedirs(out_dir, exist_ok=True)
        artifacts = {}
        gad = None if allow_any else __import__("pwd").getpwnam("gad")
        doc_matches = (
            sorted(glob.glob(os.path.join(merged, a["outDirName"], "target/product/*/system/priv-app/DocumentsUI/DocumentsUI.apk")))
            + sorted(glob.glob(os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/DocumentsUI/DocumentsUI/android_common/DocumentsUI.apk")))
        )
        uns_matches = sorted(glob.glob(os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/DocumentsUI/DocumentsUI/android_common/DocumentsUI-unsigned.apk")))
        for name, matches in (("DocumentsUI.apk", doc_matches), ("DocumentsUI-unsigned.apk", uns_matches)):
            if not matches or not os.path.isfile(matches[-1]):
                continue
            dst_path = os.path.join(out_dir, name)
            shutil.copyfile(matches[-1], dst_path)
            os.chmod(dst_path, 0o644)
            if gad:
                os.chown(dst_path, gad.pw_uid, gad.pw_gid)
            artifacts[name] = {"path": dst_path, "sha256": sha256_file(dst_path), "bytes": os.path.getsize(dst_path)}
        if gad:
            os.chown(out_dir, gad.pw_uid, gad.pw_gid)
        out["artifacts"] = artifacts
        if "DocumentsUI.apk" not in artifacts:
            out.update({"ok": False, "error": "missing built DocumentsUI.apk"})
    elif rc == 0 and targets_str == "${LINEAGE_SETUPWIZARD_TARGETS}":
        out_dir = os.path.join(root, "out")
        os.makedirs(out_dir, exist_ok=True)
        artifacts = {}
        gad = None if allow_any else __import__("pwd").getpwnam("gad")
        sw_matches = (
            sorted(glob.glob(os.path.join(merged, a["outDirName"], "target/product/*/system/system_ext/priv-app/LineageSetupWizard/LineageSetupWizard.apk")))
            + sorted(glob.glob(os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/SetupWizard/app/LineageSetupWizard/android_common/LineageSetupWizard.apk")))
        )
        uns_matches = sorted(glob.glob(os.path.join(merged, a["outDirName"], "soong/.intermediates/packages/apps/SetupWizard/app/LineageSetupWizard/android_common/LineageSetupWizard-unsigned.apk")))
        for name, matches in (("LineageSetupWizard.apk", sw_matches), ("LineageSetupWizard-unsigned.apk", uns_matches)):
            if not matches or not os.path.isfile(matches[-1]):
                continue
            dst_path = os.path.join(out_dir, name)
            shutil.copyfile(matches[-1], dst_path)
            os.chmod(dst_path, 0o644)
            if gad:
                os.chown(dst_path, gad.pw_uid, gad.pw_gid)
            artifacts[name] = {"path": dst_path, "sha256": sha256_file(dst_path), "bytes": os.path.getsize(dst_path)}
        if gad:
            os.chown(out_dir, gad.pw_uid, gad.pw_gid)
        out["artifacts"] = artifacts
        if "LineageSetupWizard.apk" not in artifacts:
            out.update({"ok": False, "error": "missing built LineageSetupWizard.apk"})
    elif rc == 0 and targets_str in SYSTEM_APP_TARGETS:
        # AWAI-4694: the system app's APK, and proof from the tree it was built from and from its dex that it carries the
        # repairs of SYSTEM_APP_TARGETS. A missing marker fails the run.
        name, spec = targets_str, SYSTEM_APP_TARGETS[targets_str]
        out_dir = os.path.join(root, "out")
        os.makedirs(out_dir, exist_ok=True)
        artifacts = {}
        gad = None if allow_any else __import__("pwd").getpwnam("gad")
        inter = os.path.join(merged, a["outDirName"], "soong/.intermediates", spec["intermediates"], "android_common")
        apk_matches = (
            sorted(glob.glob(os.path.join(merged, a["outDirName"], "target/product/*/system/system_ext/priv-app", name, name + ".apk")))
            + sorted(glob.glob(os.path.join(inter, name + ".apk")))
        )
        uns_matches = sorted(glob.glob(os.path.join(inter, name + "-unsigned.apk")))
        for fname, matches in ((name + ".apk", apk_matches), (name + "-unsigned.apk", uns_matches)):
            if not matches or not os.path.isfile(matches[-1]):
                continue
            dst_path = os.path.join(out_dir, fname)
            shutil.copyfile(matches[-1], dst_path)
            os.chmod(dst_path, 0o644)
            if gad:
                os.chown(dst_path, gad.pw_uid, gad.pw_gid)
            artifacts[fname] = {"path": dst_path, "sha256": sha256_file(dst_path), "bytes": os.path.getsize(dst_path)}
        if gad:
            os.chown(out_dir, gad.pw_uid, gad.pw_gid)
        out["artifacts"] = artifacts
        checks = {}
        for key, (rel, marker) in spec["sourceMarkers"].items():
            f = os.path.join(merged, spec["sourceDir"], rel)
            checks[key] = os.path.isfile(f) and marker in open(f, encoding="utf-8", errors="replace").read()
        built = artifacts.get(name + ".apk")
        if built and zipfile.is_zipfile(built["path"]):
            with zipfile.ZipFile(built["path"]) as z:
                dex = b"".join(z.read(n) for n in z.namelist() if n.endswith(".dex"))
            for m in spec["dexMarkers"]:
                checks["dex:" + m] = m.encode() in dex
        out["appChecks"] = checks
        failed = sorted(k for k, v in checks.items() if not v)
        if not built:
            out.update({"ok": False, "error": "missing built " + name + ".apk"})
        elif failed or not any(k.startswith("dex:") for k in checks):
            out.update({"ok": False, "error": name + " lacks required patches: " + ", ".join(failed or ["dex"])})
    elif rc == 0 and targets_str == CF_TARGETS:
        # Copy the Cuttlefish images and unpack the host package into layerRoot/out/cf, readable by the QA Action.
        prod = os.path.join(merged, a["outDirName"], "target/product/vsoc_x86_64")
        cf = os.path.join(root, "out", "cf"); images, host = os.path.join(cf, "images"), os.path.join(cf, "host")
        os.makedirs(images); os.makedirs(host)
        names = sorted(n for n in os.listdir(prod) if n.endswith(".img") or n in ("android-info.txt", "fastboot-info.txt"))
        for n in names:
            shutil.copyfile(os.path.join(prod, n), os.path.join(images, n))
        tars = sorted(glob.glob(os.path.join(merged, a["outDirName"], "host/linux-x86/cvd-host_package.tar.gz")))
        apk = os.path.join(prod, "system_ext/priv-app/Launcher3QuickStep/Launcher3QuickStep.apk")
        missing = [x for x in ("super.img", "boot.img", "vbmeta.img") if x not in names] + ([] if tars else ["cvd-host_package.tar.gz"]) + ([] if os.path.isfile(apk) else ["Launcher3QuickStep.apk"])
        if missing:
            out.update({"ok": False, "error": "missing Cuttlefish outputs: " + ", ".join(missing)})
        else:
            subprocess.run(["tar", "-xzf", tars[-1], "-C", host], check=True, capture_output=True)
            shutil.copyfile(apk, os.path.join(cf, "Launcher3QuickStep.apk"))
            with zipfile.ZipFile(apk) as z:
                dex = b"".join(z.read(n) for n in z.namelist() if n.endswith(".dex"))
            props = {}
            bp = os.path.join(prod, "product/etc/build.prop")
            if os.path.isfile(bp):
                for line in open(bp, encoding="utf-8", errors="replace"):
                    k = line.split("=", 1)[0]
                    if k in ("ro.product.product.name", "ro.product.product.device"):
                        props[k] = line.strip().split("=", 1)[1]
            out["cuttlefish"] = {
                "images": images, "hostPackage": host, "hostPackageSha256": sha256_file(tars[-1]),
                "imagesSha256": {n: sha256_file(os.path.join(images, n)) for n in names if n in ("super.img", "boot.img", "vendor_boot.img", "init_boot.img", "vbmeta.img")},
                "quickstepSha256": sha256_file(apk), "itonamiTaskbarRefs": dex.count(b"ItonamiTaskbar"), "cfGateString": b"lineage_cf_phone_x86_64" in dex,
                "props": props,
            }
        if not allow_any:
            gad = __import__("pwd").getpwnam("gad")
            for r, ds, fs in os.walk(os.path.join(root, "out")):
                for n in [r, *(os.path.join(r, x) for x in ds + fs)]:
                    os.lchown(n, gad.pw_uid, gad.pw_gid)
    else:
        found = sorted(glob.glob(os.path.join(merged, a["outDirName"], "target/product/*/obj/PACKAGING/target_files_intermediates/" + product + "-target_files*.zip")), key=os.path.getmtime)
        if rc == 0 and found and targets_str != "nothing":
            tf = found[-1]
            out.update({"targetFiles": os.path.relpath(tf, merged), "targetFilesSha256": sha256_file(tf), "targetFilesBytes": os.path.getsize(tf),
                        "targetFilesWritten": os.path.exists(os.path.join(upper, os.path.relpath(tf, merged)))})
        elif rc == 0:
            out.update({"analysis": analysis_files(os.path.join(merged, a["outDirName"]))} if targets_str == "nothing" else {"ok": False, "error": "no target-files zip"})
    out["upperBytes"] = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(upper) for f in fs if os.path.isfile(os.path.join(r, f)))
    finish(out)
except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
    finish({"ok": False, "error": " ".join(x for x in (str(exc), (getattr(exc, "stderr", b"") or b"").decode("utf-8", "replace")) if x)[-2000:]})
`;

/**
 * Repairs that live in the source of a system app. A release image starts from the tree of the one before, so an app that
 * nobody rebuilt keeps its old code: RC 1796450148 still could not open an app from the taskbar, three weeks after the patch
 * (AWAI-4687). Each patch writes a text into the app; staging looks for it and refuses a tree without it.
 */
const systemExtApp = (name: string) => ["SYSTEM/system_ext", "SYSTEM_EXT"].map((p) => `${p}/priv-app/${name}/${name}.apk`);
export const SOURCE_REPAIRS = [
  { id: "launcher3-taskbar-single-app-without-recents", marker: "awai-taskbar: opening without Recents", entries: systemExtApp("Launcher3QuickStep") },
  { id: "lineage-sdk-no-trust-welcome", marker: "awai: no upstream Trust welcome", entries: systemExtApp("LineageSettingsProvider") },
];

/**
 * stage-target-files (as gad): the RC derivation (the stage1NN.py scripts of RC 129-140): unpack the previous RC's
 * unsigned target-files (pinned by SHA-256) into a new tree, replace existing APK entries with pinned APKs, and
 * optionally raise the build incremental in every build.prop. Adds no entry and signs nothing. IMAGES/ is left out:
 * those images were built from the previous build.props, and add-img-to-target-files rebuilds them (it refuses a tree
 * that already has IMAGES/).
 */
export const STAGE_TARGET_FILES_STEP = PRELUDE_PY + String.raw`
import stat
ENTRY = r"(SYSTEM(?:/(?:system_ext|product))?|SYSTEM_EXT|PRODUCT|VENDOR)/(app|priv-app)/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\.apk"
ETC_ENTRY = r"(SYSTEM(?:/system_ext)?|SYSTEM_EXT|PRODUCT|VENDOR)/etc/(permissions|sysconfig|default-permissions)/[A-Za-z0-9._-]+\.xml"
OVERLAY_ENTRY = r"(SYSTEM/product|PRODUCT|VENDOR)/overlay/[A-Za-z0-9._-]+\.apk"
FRAMEWORK_ENTRY = r"SYSTEM/framework/(?:services\.jar(?:\.prof)?(?:\.fsv_meta)?|oat/x86_64/services\.(?:art|odex|vdex)(?:\.fsv_meta)?)"
REMOVABLE_ENTRY = r"SYSTEM/(?:system_ext/(?:priv-app/AudioFX/(?:AudioFX\.apk|oat/x86_64/AudioFX\.(?:odex|vdex))|etc/permissions/AudioFX\.xml|priv-app/(Launcher3QuickStep|LineageSettingsProvider)/oat/x86_64/\1\.(?:odex|vdex))|priv-app/DocumentsUI/oat/x86_64/DocumentsUI\.(?:odex|vdex))"
ADD_APP_ENTRY = r"SYSTEM/product/app/AwaiStandard[A-Za-z0-9]+/AwaiStandard[A-Za-z0-9]+\.apk"
PROP_KEY = r"ro\.([a-z_]+\.)?build\.(version\.incremental|fingerprint|description|display\.id|date\.utc)"
KEEPS_FILES = ("AwaiStandardHozon.apk", "AwaiStandardDrive.apk")
# Home 26 went into images before the check existed (AWAI-4999). Every other Home needs a result.
HOME_CHECK, HOME_BEFORE_CHECK = "network.awai.home/contacts-nobody", "f0110423fc70ddb353ba5f1729a17e67bd191a4e15845d968b81a4bda996b3b4"
PRESERVED_IMAGES = ("boot.img", "vendor_boot.img", "super_empty.img", "unsparse_super_empty.img")
try:
    has_zip = bool(a.get("previousTargetFiles"))
    has_tree = bool(a.get("previousTree"))
    if has_zip == has_tree:
        raise ValueError("give exactly one of previousTargetFiles or previousTree")
    tree = host_path(a["tree"], "tree")
    if os.path.exists(tree):
        raise ValueError("tree already exists")
    if not os.path.isdir(os.path.dirname(tree)):
        raise ValueError("tree parent missing")
    reps = a.get("replacements", [])
    for r in reps:
        if not re.fullmatch(ENTRY, r["entry"]) or not re.fullmatch(r"[0-9a-f]{64}", r["sha256"]):
            raise ValueError("invalid replacement " + str(r.get("entry")))
        if sha256_file(host_path(r["source"], "replacement source")) != r["sha256"]:
            raise ValueError("replacement digest mismatch: " + r["entry"])
    add_apps = a.get("addApps", [])
    for ap in add_apps:
        if not re.fullmatch(ADD_APP_ENTRY, ap["entry"]) or not re.fullmatch(r"[0-9a-f]{64}", ap["sha256"]):
            raise ValueError("invalid addApp " + str(ap.get("entry")))
        if sha256_file(host_path(ap["source"], "addApp source")) != ap["sha256"]:
            raise ValueError("addApp digest mismatch: " + ap["entry"])
    # Hozon and Drive hold a person's files: this very APK must have been installed over the published build and shown them again.
    # Home: this very APK was opened, a question was typed and sent, Home was left, and no packet of it left the device.
    proven, quiet = set(), {HOME_BEFORE_CHECK}
    for u in a.get("updateChecks", []):
        if sha256_file(host_path(u["source"], "updateChecks source")) != u["sha256"]:
            raise ValueError("updateChecks digest mismatch: " + u["source"])
        done = [p for p in json.load(open(u["source"]))["apps"] if p.get("complete") is True]
        proven |= {p["sha256"] for p in done if p.get("carriedOver") is True and p.get("dataFoundAgain") is True}
        quiet |= {p["sha256"] for p in done if p.get("id") == HOME_CHECK and p.get("webLog") and p.get("network", {}).get("expected") == "none" and p["network"].get("packetsLeft") == 0}
    unproven = [e["entry"] for e in reps + add_apps if os.path.basename(e["entry"]) in KEEPS_FILES and e["sha256"] not in proven]
    if unproven:
        raise ValueError("no passing app check over the published build (AWAI-4697): " + ", ".join(unproven))
    if any(os.path.basename(e["entry"]) == "AwaiHome.apk" and e["sha256"] not in quiet for e in reps + add_apps):
        raise ValueError("no passing app check %s for this AwaiHome.apk (AWAI-4999)" % HOME_CHECK)
    etc_files = a.get("etcFiles", [])
    for e in etc_files:
        if not re.fullmatch(ETC_ENTRY, e["entry"]) or not re.fullmatch(r"[0-9a-f]{64}", e["sha256"]):
            raise ValueError("invalid etcFile " + str(e.get("entry")))
        if sha256_file(host_path(e["source"], "etcFile source")) != e["sha256"]:
            raise ValueError("etcFile digest mismatch: " + e["entry"])
    overlay_files = a.get("overlayFiles", [])
    for o in overlay_files:
        if not re.fullmatch(OVERLAY_ENTRY, o["entry"]) or not re.fullmatch(r"[0-9a-f]{64}", o["sha256"]):
            raise ValueError("invalid overlayFile " + str(o.get("entry")))
        if sha256_file(host_path(o["source"], "overlayFile source")) != o["sha256"]:
            raise ValueError("overlayFile digest mismatch: " + o["entry"])
    framework_files = a.get("frameworkFiles", [])
    for fw in framework_files:
        if not re.fullmatch(FRAMEWORK_ENTRY, fw["entry"]) or not re.fullmatch(r"[0-9a-f]{64}", fw["sha256"]):
            raise ValueError("invalid frameworkFile " + str(fw.get("entry")))
        if sha256_file(host_path(fw["source"], "frameworkFile source")) != fw["sha256"]:
            raise ValueError("frameworkFile digest mismatch: " + fw["entry"])
    remove_entries = a.get("removeEntries", [])
    for rm in remove_entries:
        if not isinstance(rm, str) or not re.fullmatch(REMOVABLE_ENTRY, rm) or ".." in rm.split("/"):
            raise ValueError("invalid removeEntry " + str(rm))
    images_preserved = []
    if has_tree:
        prev_tree = host_path(a["previousTree"], "previousTree")
        if not os.path.isdir(prev_tree) or not os.path.isfile(os.path.join(prev_tree, "META/misc_info.txt")):
            raise ValueError("previousTree is not a target-files tree")
        boot_img = os.path.join(prev_tree, "IMAGES/boot.img")
        if not os.path.isfile(boot_img) or sha256_file(boot_img) != a["previousBootSha256"]:
            raise ValueError("previousTree boot.img digest mismatch")
        os.makedirs(tree)
        for name in sorted(os.listdir(prev_tree)):
            if name == "IMAGES":
                continue
            src_entry = os.path.join(prev_tree, name)
            dst_entry = os.path.join(tree, name)
            if os.path.islink(src_entry):
                os.symlink(os.readlink(src_entry), dst_entry)
            elif os.path.isdir(src_entry):
                shutil.copytree(src_entry, dst_entry, symlinks=True)
            else:
                shutil.copy2(src_entry, dst_entry)
        prev_images = os.path.join(prev_tree, "IMAGES")
        images_dropped = 0
        if os.path.isdir(prev_images):
            dst_images = os.path.join(tree, "IMAGES")
            os.makedirs(dst_images)
            for name in sorted(os.listdir(prev_images)):
                src_img = os.path.join(prev_images, name)
                if name in PRESERVED_IMAGES and os.path.isfile(src_img):
                    shutil.copy2(src_img, os.path.join(dst_images, name))
                    images_preserved.append(name)
                else:
                    images_dropped += 1
    else:
        prev = host_path(a["previousTargetFiles"], "previousTargetFiles")
        if sha256_file(prev) != a["previousSha256"]:
            raise ValueError("previous target-files digest mismatch")
        os.makedirs(tree)
        images_dropped = 0
        with zipfile.ZipFile(prev) as z:
            for info in z.infolist():
                name = info.filename
                if name.startswith("/") or ".." in name.split("/"):
                    raise ValueError("unsafe entry in previous target-files: " + name)
                if name.startswith("IMAGES/"):
                    images_dropped += 1
                    continue
                target = os.path.join(tree, name)
                mode = info.external_attr >> 16
                if stat.S_ISLNK(mode):
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    if os.path.lexists(target):
                        os.unlink(target)
                    os.symlink(z.read(info).decode("utf-8"), target)
                elif info.is_dir():
                    os.makedirs(target, exist_ok=True)
                else:
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    with z.open(info) as src, open(target, "wb") as dst:
                        shutil.copyfileobj(src, dst, 1 << 20)
                    if mode & 0o777:
                        os.chmod(target, mode & 0o777)
    replaced = []
    for r in reps:
        dst = os.path.join(tree, r["entry"])
        if not os.path.isfile(dst):
            raise ValueError("entry not in previous target-files: " + r["entry"])
        before = sha256_file(dst)
        if os.path.islink(dst):
            os.unlink(dst)
        shutil.copyfile(r["source"], dst)
        if sha256_file(dst) != r["sha256"]:
            raise ValueError("copy digest mismatch: " + r["entry"])
        replaced.append({"entry": r["entry"], "before": before, "after": r["sha256"]})
    repairs = []
    for rep in a.get("sourceRepairs", []):
        apk = next((p for p in (os.path.join(tree, e) for e in rep["entries"]) if os.path.isfile(p)), None)
        present = False
        if apk:
            with zipfile.ZipFile(apk) as az:
                present = any(rep["marker"].encode() in az.read(n) for n in az.namelist() if n.endswith(".dex"))
        repairs.append({"id": rep["id"], "app": os.path.relpath(apk, tree) if apk else None, "present": present})
    missing_repairs = [x["id"] for x in repairs if x["app"] and not x["present"]]
    if missing_repairs and not a.get("acceptMissingRepairs"):
        raise ValueError("built without a repair of this repository: " + ", ".join(missing_repairs) + " (build the app from patched source and give it in replacements, or set acceptMissingRepairs=yes)")
    added_apps = []
    fs_config_path = os.path.join(tree, "META/filesystem_config.txt")
    apkcerts_path = os.path.join(tree, "META/apkcerts.txt")
    for ap in add_apps:
        dst = os.path.join(tree, ap["entry"])
        if os.path.lexists(dst):
            raise ValueError("addApp entry already exists (use replacements): " + ap["entry"])
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        os.chmod(os.path.dirname(dst), 0o755)
        shutil.copyfile(ap["source"], dst)
        os.chmod(dst, 0o644)
        if sha256_file(dst) != ap["sha256"]:
            raise ValueError("addApp copy digest mismatch: " + ap["entry"])
        head, tail = ap["entry"].split("/", 1)
        fs_file = head.lower() + "/" + tail
        fs_dir = os.path.dirname(fs_file)
        if os.path.isfile(fs_config_path):
            content = open(fs_config_path, encoding="utf-8").read()
            lines = content.splitlines()
            existing = {l.split(" ", 1)[0] for l in lines}
            appended = False
            for fs_p, mode in ((fs_dir, "755"), (fs_file, "644")):
                if fs_p not in existing:
                    if content and not content.endswith("\n"):
                        content += "\n"
                    content += "%s 0 0 %s capabilities=0x0\n" % (fs_p, mode)
                    existing.add(fs_p)
                    appended = True
            if appended:
                open(fs_config_path, "w", encoding="utf-8").write(content)
        apk_name = os.path.basename(ap["entry"])
        if os.path.isfile(apkcerts_path):
            cert_content = open(apkcerts_path, encoding="utf-8").read()
            if not any(('name="%s"' % apk_name) in l for l in cert_content.splitlines()):
                if cert_content and not cert_content.endswith("\n"):
                    cert_content += "\n"
                cert_content += 'name="%s" certificate="PRESIGNED" private_key="" partition="system"\n' % apk_name
                open(apkcerts_path, "w", encoding="utf-8").write(cert_content)
        added_apps.append({"entry": ap["entry"], "after": ap["sha256"]})
    etc_installed = []
    for e in etc_files:
        dst = os.path.join(tree, e["entry"])
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        existed = os.path.lexists(dst)
        before = sha256_file(dst) if os.path.isfile(dst) else None
        if existed:
            os.unlink(dst)
        shutil.copyfile(e["source"], dst)
        os.chmod(dst, 0o644)
        if sha256_file(dst) != e["sha256"]:
            raise ValueError("etcFile copy digest mismatch: " + e["entry"])
        head, tail = e["entry"].split("/", 1)
        fs_path = head.lower() + "/" + tail
        added = False
        if os.path.isfile(fs_config_path):
            content = open(fs_config_path, encoding="utf-8").read()
            if not any(line.startswith(fs_path + " ") for line in content.splitlines()):
                if content and not content.endswith("\n"):
                    content += "\n"
                content += fs_path + " 0 0 644 capabilities=0x0\n"
                open(fs_config_path, "w", encoding="utf-8").write(content)
                added = True
        etc_installed.append({"entry": e["entry"], "existed": existed, "before": before, "after": e["sha256"], "fsConfigAdded": added})
    overlay_installed = []
    for o in overlay_files:
        dst = os.path.join(tree, o["entry"])
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        existed = os.path.lexists(dst)
        before = sha256_file(dst) if os.path.isfile(dst) else None
        if existed:
            os.unlink(dst)
        shutil.copyfile(o["source"], dst)
        os.chmod(dst, 0o644)
        if sha256_file(dst) != o["sha256"]:
            raise ValueError("overlayFile copy digest mismatch: " + o["entry"])
        head, tail = o["entry"].split("/", 1)
        fs_path = head.lower() + "/" + tail
        cfg_rel = "META/vendor_filesystem_config.txt" if head == "VENDOR" else "META/filesystem_config.txt"
        cfg_path = os.path.join(tree, cfg_rel)
        added = False
        if os.path.isfile(cfg_path):
            content = open(cfg_path, encoding="utf-8").read()
            if not any(line.startswith(fs_path + " ") for line in content.splitlines()):
                if content and not content.endswith("\n"):
                    content += "\n"
                content += fs_path + " 0 0 644 capabilities=0x0\n"
                open(cfg_path, "w", encoding="utf-8").write(content)
                added = True
        overlay_installed.append({"entry": o["entry"], "existed": existed, "before": before, "after": o["sha256"], "fsConfigAdded": added})
    framework_replaced = []
    for fw in framework_files:
        dst = os.path.join(tree, fw["entry"])
        if not os.path.isfile(dst):
            raise ValueError("frameworkFile entry not in previous target-files: " + fw["entry"])
        before = sha256_file(dst)
        if os.path.islink(dst):
            os.unlink(dst)
        shutil.copyfile(fw["source"], dst)
        os.chmod(dst, 0o644)
        if sha256_file(dst) != fw["sha256"]:
            raise ValueError("frameworkFile copy digest mismatch: " + fw["entry"])
        framework_replaced.append({"entry": fw["entry"], "before": before, "after": fw["sha256"]})
    removed_entries = []
    removed_fs_paths = set()
    audiofx_root = os.path.join(tree, "SYSTEM/system_ext/priv-app/AudioFX")
    for rm in remove_entries:
        dst = os.path.join(tree, rm)
        existed = os.path.lexists(dst)
        before = sha256_file(dst) if os.path.isfile(dst) else None
        if existed:
            os.unlink(dst)
            head, tail = rm.split("/", 1)
            removed_fs_paths.add(head.lower() + "/" + tail)
        removed_entries.append({"entry": rm, "existed": existed, "before": before})
    for clean_root in (audiofx_root, os.path.join(tree, "SYSTEM/priv-app/DocumentsUI/oat"),
                       os.path.join(tree, "SYSTEM/system_ext/priv-app/Launcher3QuickStep/oat"),
                       os.path.join(tree, "SYSTEM/system_ext/priv-app/LineageSettingsProvider/oat")):
        if os.path.isdir(clean_root):
            for dirpath, _, _ in os.walk(clean_root, topdown=False):
                if not os.listdir(dirpath):
                    os.rmdir(dirpath)
                    rel_dir = os.path.relpath(dirpath, tree).replace(os.sep, "/")
                    head, tail = rel_dir.split("/", 1)
                    removed_fs_paths.add(head.lower() + "/" + tail)
    if removed_fs_paths and os.path.isfile(fs_config_path):
        lines = open(fs_config_path, encoding="utf-8").read().splitlines()
        kept = [l for l in lines if l.split(" ", 1)[0] not in removed_fs_paths]
        if kept != lines:
            open(fs_config_path, "w", encoding="utf-8").write("\n".join(kept) + ("\n" if kept else ""))
    if any(r["entry"].endswith("/AudioFX.apk") for r in removed_entries):
        apkcerts_path = os.path.join(tree, "META/apkcerts.txt")
        if os.path.isfile(apkcerts_path):
            lines = open(apkcerts_path, encoding="utf-8").read().splitlines()
            kept = [l for l in lines if 'name="AudioFX.apk"' not in l]
            if kept != lines:
                open(apkcerts_path, "w", encoding="utf-8").write("\n".join(kept) + ("\n" if kept else ""))
    incremental = None
    if a.get("incremental"):
        new = a["incremental"]
        old = None
        for line in open(os.path.join(tree, "SYSTEM/build.prop"), encoding="utf-8"):
            if line.startswith("ro.build.version.incremental="):
                old = line.strip().split("=", 1)[1]
        if not (old and old.isdigit() and new.isdigit() and int(new) > int(old)):
            raise ValueError("the new incremental must be a larger number than %s" % old)
        prop_candidates = sorted(set(
            glob.glob(os.path.join(tree, "*/build.prop"))
            + glob.glob(os.path.join(tree, "*/etc/build.prop"))
            + [os.path.join(tree, p) for p in (
                "SYSTEM/product/etc/build.prop",
                "SYSTEM/system_ext/etc/build.prop",
                "VENDOR/odm/etc/build.prop",
                "VENDOR/odm_dlkm/etc/build.prop",
            ) if os.path.isfile(os.path.join(tree, p))]
        ))
        changed = []
        for prop in prop_candidates:
            lines = open(prop, encoding="utf-8").read().split("\n")
            out = [l.replace(old, new) if re.match(PROP_KEY + "=", l) else l for l in lines]
            if out != lines:
                open(prop, "w", encoding="utf-8").write("\n".join(out)); changed.append(os.path.relpath(prop, tree))
        misc = os.path.join(tree, "META/misc_info.txt")
        if os.path.isfile(misc):
            m_lines = open(misc, encoding="utf-8").read().split("\n")
            avb_keys = {"avb_%s_add_hashtree_footer_args" % p for p in ("system", "system_dlkm", "vendor", "vendor_dlkm")}
            m_out = []
            for l in m_lines:
                if "=" in l:
                    k, v = l.split("=", 1)
                    if k in avb_keys:
                        l = k + "=" + v.replace("/%s:user/release-keys" % old, "/%s:user/release-keys" % new)
                m_out.append(l)
            if m_out != m_lines:
                open(misc, "w", encoding="utf-8").write("\n".join(m_out))
        for derived in ("META/care_map.pb", "META/vbmeta_digest.txt"):
            dp = os.path.join(tree, derived)
            if os.path.lexists(dp):
                os.unlink(dp)
        incremental = {"from": old, "to": new, "propFiles": changed}
    symlinks = 0
    for root, dirs, files in os.walk(tree, followlinks=False):
        for n in dirs + files:
            p = os.path.join(root, n)
            if os.path.islink(p):
                symlinks += 1
    if not allow_any:
        gad = __import__("pwd").getpwnam("gad")
        os.lchown(tree, gad.pw_uid, gad.pw_gid)
        os.chmod(tree, os.lstat(tree).st_mode | 0o700)
        for root, dirs, files in os.walk(tree, followlinks=False):
            for n in dirs:
                p = os.path.join(root, n)
                os.lchown(p, gad.pw_uid, gad.pw_gid)
                if not os.path.islink(p):
                    os.chmod(p, (os.lstat(p).st_mode & 0o7777) | 0o700)
            for n in files:
                p = os.path.join(root, n)
                os.lchown(p, gad.pw_uid, gad.pw_gid)
                if not os.path.islink(p):
                    os.chmod(p, (os.lstat(p).st_mode & 0o7777) | 0o600)
    finish({"ok": True, "tree": tree, "entries": sum(len(f) for _, _, f in os.walk(tree)), "symlinks": symlinks, "sourceRepairs": repairs, "imagesPreserved": images_preserved, "imagesDropped": images_dropped, "replaced": replaced, "addedApps": added_apps, "etcInstalled": etc_installed, "overlayInstalled": overlay_installed, "frameworkReplaced": framework_replaced, "removedEntries": removed_entries, "incremental": incremental})
except (OSError, ValueError, KeyError, zipfile.BadZipFile) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** Packs a target-files tree into a zip (sorted, fixed timestamps; images stored; symlinks and empty dirs preserved), through a .partial file. */
const PACK_TREE_PY = String.raw`
def pack_tree(tree, out_zip):
    import stat
    tmp = out_zip + ".partial"
    with zipfile.ZipFile(tmp, "w", allowZip64=True) as z:
        for root, dirs, files in os.walk(tree, followlinks=False):
            dirs.sort()
            files.sort()
            rel_root = os.path.relpath(root, tree)
            if rel_root != "." and not dirs and not files:
                info = zipfile.ZipInfo(rel_root + "/", date_time=(2009, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_STORED
                info.external_attr = (stat.S_IFDIR | (os.lstat(root).st_mode & 0o777)) << 16
                z.writestr(info, b"")
            for name in list(dirs):
                full = os.path.join(root, name)
                if os.path.islink(full):
                    rel = os.path.relpath(full, tree)
                    info = zipfile.ZipInfo(rel, date_time=(2009, 1, 1, 0, 0, 0))
                    info.compress_type = zipfile.ZIP_STORED
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                    z.writestr(info, os.readlink(full).encode("utf-8"))
                    dirs.remove(name)
            for name in files:
                full = os.path.join(root, name); rel = os.path.relpath(full, tree)
                info = zipfile.ZipInfo(rel, date_time=(2009, 1, 1, 0, 0, 0))
                if os.path.islink(full):
                    info.compress_type = zipfile.ZIP_STORED
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                    z.writestr(info, os.readlink(full).encode("utf-8"))
                else:
                    info.compress_type = zipfile.ZIP_STORED if rel.startswith("IMAGES/") else zipfile.ZIP_DEFLATED
                    info.external_attr = (os.lstat(full).st_mode & 0xFFFF) << 16
                    with open(full, "rb") as src, z.open(info, "w", force_zip64=True) as dst:
                        shutil.copyfileobj(src, dst, 1 << 20)
    os.replace(tmp, out_zip)
def avb_blocks(data):
    """(header, auxiliary block, hash offset, signature offset, rollback index) of a SHA256_RSA4096 vbmeta image."""
    import struct
    if len(data) < 256 or data[:4] != b"AVB0":
        raise ValueError("not a vbmeta image")
    auth, aux, alg = struct.unpack_from(">QQI", data, 12)
    hash_off, hash_size, sig_off, sig_size = struct.unpack_from(">QQQQ", data, 32)
    if alg != 2 or hash_size != 32 or sig_size != 512 or 256 + auth + aux > len(data):
        raise ValueError("vbmeta is not a complete SHA256_RSA4096 image")
    return data[:256], data[256 + auth:256 + auth + aux], 256 + hash_off, 256 + sig_off, struct.unpack_from(">Q", data, 112)[0]
`;

/**
 * The rehearsal vbmeta (codex:rehearsal-signing, item 1341): instead of the build-time key named in META/misc_info.txt,
 * avbtool gets the production AVB public key and a placeholder signing helper that returns 512 zero bytes, with the
 * rollback index given. No key is read or generated here. The zero-signed vbmeta.img is returned, and the delegated
 * signer's rehearsal stream signs it on the Mac (sign-publish delegated-sign --stream rehearsal). pack-target-files then
 * puts the signed image in place and packs the zip. misc_info.txt is restored after add_img_to_target_files.
 */
const REHEARSAL_VBMETA_PY = String.raw`
PLACEHOLDER_SIGNER = "#!/usr/bin/env python3\n# rehearsal placeholder (item 1341): 512 zero bytes; the delegated signer signs later\nimport sys\nopen(sys.argv[3], 'wb').write(bytes(512))\n"
def rehearsal_misc_info(misc, original, pub, helper, rollback):
    out, args_seen = [], False
    for line in original.split("\n"):
        if line.startswith("avb_vbmeta_key_path="):
            line = "avb_vbmeta_key_path=" + pub
        elif line.startswith("avb_vbmeta_algorithm="):
            line = "avb_vbmeta_algorithm=SHA256_RSA4096"
        elif line.startswith("avb_vbmeta_args="):
            args = re.sub(r"--rollback_index(_location)?\s+\S+|--signing_helper(_with_files)?\s+\S+", " ", line.split("=", 1)[1]).split()
            line = "avb_vbmeta_args=" + " ".join(args + ["--rollback_index", str(rollback), "--signing_helper_with_files", helper])
            args_seen = True
        out.append(line)
    if not args_seen:
        raise ValueError("misc_info.txt has no avb_vbmeta_args")
    open(misc, "w").write("\n".join(out))
`;

/**
 * add-img-to-target-files (as gad): runs otatools' add_img_to_target_files on a staged tree (it rebuilds IMAGES/),
 * then packs the tree into a new target-files zip (sorted, fixed timestamps; images stored) and records digests.
 * With vbmeta=rehearsal-placeholder the vbmeta is zero-signed and the zip is not packed (see REHEARSAL_VBMETA_PY).
 */
export const ADD_IMG_STEP = PRELUDE_PY + PACK_TREE_PY + REHEARSAL_VBMETA_PY + String.raw`
try:
    tree = host_path(a["tree"], "tree")
    if not os.path.isfile(os.path.join(tree, "META/misc_info.txt")):
        raise ValueError("tree has no META/misc_info.txt")
    otatools = host_path(a["otatools"], "otatools")
    tool = os.path.join(otatools, "bin/add_img_to_target_files")
    if not os.path.isfile(tool):
        raise ValueError("otatools has no bin/add_img_to_target_files")
    out_zip = host_path(a["outZip"], "outZip")
    if os.path.exists(out_zip):
        raise ValueError("outZip already exists")
    tmp_dir = os.path.join(os.path.dirname(out_zip), ".add-img-tmp-" + os.path.basename(w))
    os.makedirs(tmp_dir, exist_ok=True)
    env = dict(os.environ, PATH=os.path.join(otatools, "bin") + ":" + os.environ.get("PATH", "/usr/bin:/bin"), TMPDIR=tmp_dir)
    misc = os.path.join(tree, "META/misc_info.txt")
    original = open(misc).read()
    avb_lines = [l for l in original.split("\n") if l.startswith("avb_") and ("key_path" in l or l.startswith("avb_vbmeta_args"))]
    rehearsal = a.get("vbmeta") == "rehearsal-placeholder"
    if rehearsal:
        if not re.fullmatch(r"[0-9]{1,6}", str(a.get("rollbackIndex", ""))):
            raise ValueError("rehearsal-placeholder needs rollbackIndex")
        pem = a["avbPublicKeyPem"]
        if "PRIVATE" in pem or not pem.startswith("-----BEGIN PUBLIC KEY-----"):
            raise ValueError("avbPublicKeyPem must be a public key")
        pub, helper = os.path.join(w, "avb-release-v2-public.pem"), os.path.join(w, "rehearsal_placeholder_signer.py")
        open(pub, "w").write(pem)
        open(helper, "w").write(PLACEHOLDER_SIGNER); os.chmod(helper, 0o755)
        rehearsal_misc_info(misc, original, pub, helper, int(a["rollbackIndex"]))
    images_dir = os.path.join(tree, "IMAGES")
    add_missing = os.path.isdir(images_dir)
    preserved = {}
    if add_missing:
        stale = [n for n in ("system.img", "system_dlkm.img", "vendor.img", "vendor_dlkm.img", "vbmeta.img") if os.path.exists(os.path.join(images_dir, n))]
        if stale:
            raise ValueError("IMAGES/ already contains generated images: " + ", ".join(stale))
        for n in ("boot.img", "vendor_boot.img"):
            p = os.path.join(images_dir, n)
            if os.path.isfile(p):
                preserved[n] = sha256_file(p)
    try:
        cmd = [tool, "--add_missing", tree] if add_missing else [tool, tree]
        rc, tail = logged(cmd, os.path.join(w, "add_img.log"), env=env)
    finally:
        if rehearsal:
            open(misc, "w").write(original)
        shutil.rmtree(tmp_dir, ignore_errors=True)
    if rc:
        finish({"ok": False, "error": "add_img_to_target_files exited %d" % rc, "logTail": tail, "avbMiscInfo": avb_lines})
    for n, want in preserved.items():
        if sha256_file(os.path.join(images_dir, n)) != want:
            raise ValueError("preserved image changed during add_img_to_target_files: " + n)
    images = {os.path.basename(p): sha256_file(p) for p in sorted(glob.glob(os.path.join(tree, "IMAGES/*.img")))}
    if rehearsal:
        data = open(os.path.join(tree, "IMAGES/vbmeta.img"), "rb").read()
        header, aux, hash_at, sig_at, rollback = avb_blocks(data)
        if rollback != int(a["rollbackIndex"]) or data[sig_at:sig_at + 512] != bytes(512):
            raise ValueError("the vbmeta is not the zero-signed placeholder at the given rollback index")
        finish({"ok": True, "vbmeta": "rehearsal-placeholder", "packed": False, "images": images, "rollbackIndex": rollback,
                "vbmetaSha256": hashlib.sha256(data).hexdigest(), "vbmetaAvbDigest": hashlib.sha256(header + aux).hexdigest(),
                "vbmetaImage": base64.b64encode(data).decode(), "avbMiscInfo": avb_lines, "logTail": tail[-600:]})
    pack_tree(tree, out_zip)
    finish({"ok": True, "outZip": out_zip, "outZipSha256": sha256_file(out_zip), "outZipBytes": os.path.getsize(out_zip), "images": images, "logTail": tail[-600:]})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/**
 * pack-target-files (as gad), after a rehearsal add-img: checks that the signed vbmeta has the same header and
 * auxiliary block as the zero-signed placeholder in the tree (only the hash and signature differ), puts it in place and
 * packs the zip. The signature itself is checked by the signer; this step only refuses a different image.
 */
export const PACK_TARGET_FILES_STEP = PRELUDE_PY + PACK_TREE_PY + String.raw`
try:
    tree = host_path(a["tree"], "tree")
    out_zip = host_path(a["outZip"], "outZip")
    if os.path.exists(out_zip):
        raise ValueError("outZip already exists")
    signed = base64.b64decode(a["signedVbmeta"])
    if hashlib.sha256(signed).hexdigest() != a["signedVbmetaSha256"]:
        raise ValueError("signed vbmeta digest mismatch")
    target = os.path.join(tree, "IMAGES/vbmeta.img")
    placeholder = open(target, "rb").read()
    p_header, p_aux, hash_at, sig_at, _ = avb_blocks(placeholder)
    s_header, s_aux, _, _, rollback = avb_blocks(signed)
    if (p_header, p_aux, len(placeholder)) != (s_header, s_aux, len(signed)) or placeholder[sig_at:sig_at + 512] != bytes(512):
        raise ValueError("the signed vbmeta is not the placeholder in this tree")
    if signed[hash_at:hash_at + 32] != hashlib.sha256(s_header + s_aux).digest() or signed[sig_at:sig_at + 512] == bytes(512):
        raise ValueError("the signed vbmeta carries no hash or signature")
    with open(target + ".partial", "wb") as f:
        f.write(signed)
    os.replace(target + ".partial", target)
    images = {os.path.basename(p): sha256_file(p) for p in sorted(glob.glob(os.path.join(tree, "IMAGES/*.img")))}
    pack_tree(tree, out_zip)
    finish({"ok": True, "outZip": out_zip, "outZipSha256": sha256_file(out_zip), "outZipBytes": os.path.getsize(out_zip), "images": images,
            "vbmetaSha256": a["signedVbmetaSha256"], "rollbackIndex": rollback})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/**
 * remove-build-output (as gad): deletes one test-build output (a staged tree or a target-files zip) that a done
 * build-ops run produced, after its receipts and SHA-256 are recorded (test builds are deleted after their tests).
 * Refuses a path outside the build roots, a mount point or a path with a mount inside, and a file whose SHA-256
 * differs from the recorded one.
 */
export const REMOVE_BUILD_OUTPUT_STEP = PRELUDE_PY + String.raw`
try:
    target = host_path(a["path"], "path").rstrip("/")
    if not os.path.lexists(target):
        raise ValueError("path does not exist")
    if os.path.islink(target):
        raise ValueError("path is a symlink")
    mounts = [l.split()[1] for l in open("/proc/mounts")] if os.path.exists("/proc/mounts") else []
    if any(m == target or m.startswith(target + "/") for m in mounts):
        raise ValueError("a mount point is at or under the path")
    if os.path.isdir(target):
        if a.get("sha256"):
            raise ValueError("sha256 applies to a file, not a directory")
        if not os.path.isfile(os.path.join(target, "META/misc_info.txt")):
            raise ValueError("not a target-files tree (no META/misc_info.txt)")
        freed = sum(os.lstat(os.path.join(r, f)).st_size for r, _, fs in os.walk(target) for f in fs)
        shutil.rmtree(target)
        kind = "tree"
    else:
        if not target.endswith(".zip"):
            raise ValueError("only a .zip file or a target-files tree")
        if not a.get("sha256") or sha256_file(target) != a["sha256"]:
            raise ValueError("the file SHA-256 differs from the recorded one")
        freed = os.path.getsize(target)
        os.unlink(target)
        kind = "zip"
    finish({"ok": not os.path.lexists(target), "path": target, "kind": kind, "bytesFreed": freed, "sha256": a.get("sha256")})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** build-record (as gad, read-only on the builds and the source): build-record-step.mts. */
export const BUILD_RECORD_STEP = PRELUDE_PY + BUILD_RECORD_BODY;

/**
 * image-apk-inventory (as gad, read-only on the image): stream a super image (raw or .zst), copy only the named dynamic
 * partitions of one slot, extract their app/ and priv-app/ trees (erofs or ext4) and record, per APK: path in the image,
 * SHA-256, signer certificate SHA-256, package, versionCode and native ABIs (AWAI-4094 inclusion tracking). The APKs are
 * kept under out/apks for later VM checks; the partition images are removed.
 */
export const IMAGE_APK_INVENTORY_STEP = PRELUDE_PY + String.raw`
import struct
LP_GEOMETRY_MAGIC, LP_HEADER_MAGIC = 0x616c4467, 0x414c5030
def read_prefix(stream, n):
    buf = b""
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            break
        buf += chunk
    return buf
def lp_partitions(head, slot):
    # Primary geometry at 4096 and primary metadata slot 0 after the two geometry copies (liblp format).
    magic, _size, _ck, max_size, slots, _bs = struct.unpack_from("<II32sIII", head, 4096)
    if magic != LP_GEOMETRY_MAGIC:
        raise ValueError("not a super image (no LP geometry)")
    off = 4096 + 4096 * 2
    if struct.unpack_from("<I", head, off)[0] != LP_HEADER_MAGIC:
        raise ValueError("no LP metadata header")
    header_size = struct.unpack_from("<I", head, off + 8)[0]
    tables = off + header_size
    p_off, p_n, p_sz = struct.unpack_from("<III", head, off + 80)
    e_off, e_n, e_sz = struct.unpack_from("<III", head, off + 92)
    extents = [struct.unpack_from("<QIQI", head, tables + e_off + i * e_sz) for i in range(e_n)]
    parts = {}
    for i in range(p_n):
        name, _attr, first, num, _grp = struct.unpack_from("<36sIIII", head, tables + p_off + i * p_sz)
        name = name.rstrip(b"\0").decode()
        parts[name] = [(extents[j][2] * 512, extents[j][0] * 512) for j in range(first, first + num) if extents[j][1] == 0]
    return {n[: -len("_" + slot)]: v for n, v in parts.items() if n.endswith("_" + slot) and v}
def copy_extents(stream, consumed, wanted, dest_dir):
    # wanted: name -> [(offset, length)], copied from one forward pass over the stream.
    jobs = sorted((o, l, n, i) for n, ex in wanted.items() for i, (o, l) in enumerate(ex))
    files = {n: open(os.path.join(dest_dir, n + ".img"), "wb") for n in wanted}
    pos = consumed
    for o, l, n, _ in jobs:
        if o < pos:
            raise ValueError("overlapping or out-of-order extents")
        while pos < o:
            skip = stream.read(min(1 << 22, o - pos))
            if not skip:
                raise ValueError("image ends before partition " + n)
            pos += len(skip)
        left = l
        while left:
            chunk = stream.read(min(1 << 22, left))
            if not chunk:
                raise ValueError("image ends inside partition " + n)
            files[n].write(chunk); left -= len(chunk); pos += len(chunk)
    for f in files.values():
        f.close()
def extract_tree(img, dest, tools):
    with open(img, "rb") as f:
        f.seek(1024); erofs = struct.unpack("<I", f.read(4))[0] == 0xE0F5E1E2
        f.seek(1080); ext4 = struct.unpack("<H", f.read(2))[0] == 0xEF53
    os.makedirs(dest)
    if erofs:
        p = subprocess.run([tools["fsckErofs"], "--extract=" + dest, "--no-preserve", img], capture_output=True, text=True, timeout=1800)
    elif ext4:
        p = subprocess.run(["debugfs", "-R", "rdump / " + dest, img], capture_output=True, text=True, timeout=1800)
    else:
        raise ValueError("unknown filesystem in " + os.path.basename(img))
    if p.returncode != 0:
        raise RuntimeError("extract failed for %s: %s" % (os.path.basename(img), p.stderr[-400:]))
    return "erofs" if erofs else "ext4"
def apk_facts(apk, tools):
    out = {"sha256": sha256_file(apk), "bytes": os.path.getsize(apk)}
    b = subprocess.run([tools["aapt2"], "dump", "badging", apk], capture_output=True, text=True, timeout=300).stdout
    m = re.search(r"^package: name='([^']+)' versionCode='([^']*)' versionName='([^']*)'", b, re.M)
    if m:
        out["package"], out["versionCode"], out["versionName"] = m.group(1), m.group(2), m.group(3)
    n = re.search(r"^native-code: (.*)$", b, re.M)
    out["nativeAbis"] = re.findall(r"'([^']+)'", n.group(1)) if n else []
    out["debuggable"] = bool(re.search(r"^application-debuggable", b, re.M))
    v = subprocess.run([tools["apksigner"], "verify", "--print-certs", apk], capture_output=True, text=True, timeout=300)
    out["signatureVerified"] = v.returncode == 0
    out["signerSha256"] = sorted(set(re.findall(r"certificate SHA-256 digest: ([0-9a-f]{64})", v.stdout)))
    return out
try:
    image = host_path(a["image"], "image")
    out_dir = host_path(a["out"], "out")
    tools = {k: host_path(a[k], k) for k in ("aapt2", "fsckErofs", "apksigner")}
    if os.path.exists(out_dir):
        raise ValueError("out directory already exists")
    slot = a.get("slot", "a")
    names = [n for n in a["partitions"] if re.fullmatch(r"[a-z_]{1,32}", n)]
    if not names or len(names) != len(a["partitions"]):
        raise ValueError("invalid partitions")
    module = re.compile(a.get("moduleRe") or ".*")
    os.makedirs(os.path.join(out_dir, "parts"))
    expected = a.get("imageSha256")
    if expected and sha256_file(image) != expected:
        raise ValueError("image digest mismatch")
    proc = subprocess.Popen(["zstd", "-dc", image], stdout=subprocess.PIPE) if image.endswith(".zst") else None
    stream = proc.stdout if proc else open(image, "rb")
    head = read_prefix(stream, 1 << 20)
    parts = lp_partitions(head, slot)
    missing = [n for n in names if n not in parts]
    if missing:
        raise ValueError("partitions not in slot %s: %s (slot has %s)" % (slot, ",".join(missing), ",".join(sorted(parts)) or "none"))
    copy_extents(stream, len(head), {n: parts[n] for n in names}, os.path.join(out_dir, "parts"))
    stream.close()
    if proc:
        proc.kill(); proc.wait()
    apps, fs = [], {}
    for n in names:
        img = os.path.join(out_dir, "parts", n + ".img")
        tree = os.path.join(out_dir, "parts", n)
        fs[n] = extract_tree(img, tree, tools)
        os.remove(img)
        for apk in sorted(glob.glob(os.path.join(tree, "**", "*.apk"), recursive=True)):
            rel = os.path.relpath(apk, tree)
            top = rel.split("/")
            # A system partition may carry product/ and system_ext/ inside it (system/product/app/...).
            while top and top[0] in ("system", "product", "system_ext") and len(top) > 3:
                top = top[1:]
            if top[0] not in ("app", "priv-app") or len(top) < 3 or not module.search(top[1]):
                continue
            dest = os.path.join(out_dir, "apks", n, top[1] + ".apk")
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(apk, dest)
            # system-as-root: the system partition's tree is the device root (system/product/app/... -> /system/product/app/...).
            device_path = "/" + rel if n == "system" and rel.startswith("system/") else "/" + n + "/" + rel
            apps.append(dict(apk_facts(dest, tools), partition=n, path=device_path, copy=dest))
    shutil.rmtree(os.path.join(out_dir, "parts"), ignore_errors=True)
    out = {"ok": True, "slot": slot, "filesystems": fs, "apps": apps, "count": len(apps)}
    json.dump(out, open(os.path.join(out_dir, "inventory.json"), "w"), indent=1)
except (OSError, ValueError, KeyError, RuntimeError, struct.error, subprocess.TimeoutExpired) as exc:
    out = {"ok": False, "error": str(exc)[-2000:]}
finish(out)
`;

/**
 * cuttlefish-dev-image (as root, AWAI-168): one development Cuttlefish image that already holds the given packages, built
 * from an existing development image by rebuilding only the partitions that change. Owner, mode and SELinux label of every
 * file that stays come from the base image; new files take the label of the directory they go into. Test keys only: the
 * base must be a userdebug build signed with test keys, and vbmeta is copied with verification switched off, so no
 * device with a locked boot loader accepts the result. It is never a release image. Reports the size of each partition
 * before and after, and what each entry costs.
 */
export const CUTTLEFISH_DEV_IMAGE_STEP = PRELUDE_PY + String.raw`
PARTS = ("product", "system_ext")
def run(*argv, **kw):
    p = subprocess.run([str(x) for x in argv], capture_output=True, text=True, **kw)
    if p.returncode != 0:
        raise RuntimeError("%s: %s" % (os.path.basename(str(argv[0])), (p.stderr or p.stdout)[-600:]))
    return p.stdout
def base_labels(image, root, mnt, part):
    # The host kernel cannot store SELinux labels on the extracted files, so they are read from the image itself, mounted
    # read-only in this unit's own mount namespace. File capabilities are carried over the same way.
    if allow_any:
        return {}
    os.makedirs(mnt, exist_ok=True)
    run("mount", "-t", "erofs", "-o", "ro,loop", image, mnt)
    try:
        labels = {}
        for d, dirs, files in os.walk(mnt):
            for p in [d] + [os.path.join(d, n) for n in files] + [os.path.join(d, n) for n in dirs if os.path.islink(os.path.join(d, n))]:
                rel = os.path.relpath(p, mnt)
                tag = os.getxattr(p, "security.selinux", follow_symlinks=False).decode().rstrip("\0")
                labels["/" + part + ("" if rel == "." else "/" + rel)] = tag
                if "security.capability" in os.listxattr(p, follow_symlinks=False):
                    os.setxattr(os.path.join(root, rel), "security.capability", os.getxattr(p, "security.capability"))
        return labels
    finally:
        run("umount", mnt); os.rmdir(mnt)
try:
    if not allow_any:
        os.unshare(os.CLONE_NEWNS)
        run("mount", "--make-rprivate", "/")
    base, host = host_path(a["baseImages"], "baseImages"), host_path(a["hostPackage"], "hostPackage")
    mkfs, out = host_path(a["mkfsErofs"], "mkfsErofs"), host_path(a["out"], "out")
    if os.path.exists(out):
        raise ValueError("out already exists")
    if os.path.realpath(out).startswith(os.path.realpath(base) + "/"):
        raise ValueError("out may not be inside the base images")
    free = shutil.disk_usage(os.path.dirname(out)).free
    if free < int(a["minFreeGiB"]) * 2**30:
        raise ValueError("only %d GiB free on the scratch disk" % (free >> 30))
    entries = a["entries"]
    for e in entries:
        if not re.fullmatch(r"(product|system_ext)/(app|priv-app|overlay|etc/(default-permissions|permissions|sysconfig))/[A-Za-z0-9._/-]+\.(apk|xml)", e["entry"]) or ".." in e["entry"]:
            raise ValueError("entry not allowed: " + e["entry"])
        if sha256_file(host_path(e["source"], "entry source")) != e["sha256"]:
            raise ValueError("digest mismatch: " + e["entry"])
    props = a["productProps"]
    for k, v in props.items():
        if not re.fullmatch(r"(ro|remote_provisioning|persist)\.[a-z0-9_.]{1,60}", k) or not re.fullmatch(r"[A-Za-z0-9._:/-]{0,80}", v):
            raise ValueError("property not allowed: " + k)
    tmp = os.path.join(out, "tree"); images = os.path.join(out, "images")
    os.makedirs(tmp); os.makedirs(images)
    report = {"partitions": {}, "entries": {}}
    changed = [p for p in PARTS if any(e["entry"].startswith(p + "/") for e in entries) or (p == "product" and props)]
    for part in changed:
        src_img, root = os.path.join(base, part + ".img"), os.path.join(tmp, part)
        run(os.path.join(host, "bin/fsck.erofs"), "--extract=" + root, src_img)
        labels = base_labels(src_img, root, os.path.join(out, "mnt"), part)
        prop_file = os.path.join(root, "etc/build.prop")
        text = open(prop_file).read()
        if part == "product":
            fingerprint = re.search(r"^ro\.product\.build\.(fingerprint|tags)=(.*)$", text, re.M)
            if not fingerprint or "test-keys" not in text:
                raise ValueError("the base image is not a test-keys build")
            kept = [l for l in text.splitlines() if l.split("=")[0] not in props]
            if props:
                with open(prop_file, "w") as f:
                    f.write("\n".join(kept + ["%s=%s" % kv for kv in sorted(props.items()) if kv[1]]) + "\n")
        for e in entries:
            if not e["entry"].startswith(part + "/"):
                continue
            dst = os.path.join(tmp, e["entry"]); parent = os.path.dirname(dst)
            app_dir = "/app/" in e["entry"] or "/priv-app/" in e["entry"]
            if app_dir and os.path.isdir(parent):
                shutil.rmtree(parent)  # a replaced app leaves its old APK and precompiled code behind otherwise
            missing = []
            while not os.path.isdir(parent):
                missing.append(parent); parent = os.path.dirname(parent)
            tag = labels.get("/" + os.path.relpath(parent, tmp), "")
            for d in reversed(missing):
                os.mkdir(d, 0o755); os.chmod(d, 0o755); labels["/" + os.path.relpath(d, tmp)] = tag
            shutil.copyfile(e["source"], dst); os.chmod(dst, 0o644); labels["/" + e["entry"]] = tag
            cost = os.path.getsize(dst)
            if app_dir:
                alone = os.path.join(out, "one.img")
                run(mkfs, "-zlz4hc,9", "-b4096", "--quiet", alone, os.path.dirname(dst))
                cost = os.path.getsize(alone); os.remove(alone)
            report["entries"][e["entry"]] = {"fileBytes": os.path.getsize(dst), "imageBytes": cost}
        new = os.path.join(out, part + ".img")
        contexts = os.path.join(out, "file_contexts")
        with open(contexts, "w") as f:
            f.write("".join("%s %s\n" % (re.sub(r"([.^$*+?()\[\]{}|\\])", r"\\\1", p), t) for p, t in sorted(labels.items()) if t))
        run(mkfs, "-zlz4hc,9", "-b4096", "-T1230768000", "--quiet", *([] if allow_any else ["--file-contexts=" + contexts]), "--mount-point=/" + part, new, root)
        os.remove(contexts)
        report["partitions"][part] = {"beforeBytes": os.path.getsize(src_img), "afterBytes": os.path.getsize(new), "sha256": sha256_file(new)}
        shutil.rmtree(root)
    os.rmdir(tmp)
    for name in sorted(os.listdir(base)):
        if name in ("super.img", "userdata.img", "vbmeta.img") or name.endswith(".lock") or name[:-4] in changed:
            continue
        os.symlink(os.path.join(base, name), os.path.join(images, name))
    for name in ("super.img", "userdata.img"):
        if allow_any:
            shutil.copyfile(os.path.join(base, name), os.path.join(images, name))
        else:
            run("cp", "--sparse=always", os.path.join(base, name), os.path.join(images, name))
    with open(os.path.join(base, "vbmeta.img"), "rb") as f:
        vb = bytearray(f.read())
    if vb[:4] != b"AVB0":
        raise ValueError("vbmeta.img has no AVB header")
    vb[120:124] = (int.from_bytes(vb[120:124], "big") | 1).to_bytes(4, "big")  # hashtree verification off: development only
    with open(os.path.join(images, "vbmeta.img"), "wb") as f:
        f.write(vb)
    for part in changed:
        run(os.path.join(host, "bin/lpadd"), "--replace", os.path.join(images, "super.img"), part + "_a", a["superGroup"], os.path.join(out, part + ".img"))
        os.remove(os.path.join(out, part + ".img"))
    if not allow_any:
        gad = __import__("pwd").getpwnam("gad")
        for d, _, files in os.walk(out):
            os.chown(d, gad.pw_uid, gad.pw_gid)
            for n in files:
                os.chown(os.path.join(d, n), gad.pw_uid, gad.pw_gid, follow_symlinks=False)
    report["diskBytes"] = sum(os.lstat(os.path.join(images, n)).st_blocks * 512 for n in os.listdir(images))
    finish({"ok": True, "releaseImage": False, "images": images, "report": report})
except (OSError, ValueError, KeyError, RuntimeError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** The Cuttlefish settings of the UI decision (AWAI-4413, emulators.mts use --role ui). */
export const CUTTLEFISH_FLAGS = [
  "--daemon", "--report_anonymous_usage_stats=n", "--vm_manager=crosvm", "--enable_sandbox=false",
  "--gpu_mode=gfxstream_guest_angle", "--x_res=1920", "--y_res=1080", "--dpi=160",
] as const;

/**
 * cuttlefish-boot-check (as gad): one launch_cvd of the given images in a fresh /dev/shm runtime directory, waits for
 * VIRTUAL_DEVICE_BOOT_COMPLETED (or FAILED), then stop_cvd and removes the runtime directory (10-20 GB per run).
 */
export const CUTTLEFISH_BOOT_STEP = PRELUDE_PY + String.raw`
flags = a["flags"]
run = None
try:
    host = host_path(a["hostPackage"], "hostPackage")
    images = host_path(a["images"], "images")
    if not re.fullmatch(r"[a-z0-9-]{1,40}", a["runTag"]):
        raise ValueError("invalid runTag")
    shm = a.get("shmRoot", "/dev/shm")
    if shm != "/dev/shm" and not allow_any:
        raise ValueError("runtime must be under /dev/shm")
    if a.get("runtimeRoot"):
        shm = host_path(a["runtimeRoot"], "runtimeRoot")
    inst = int(a["baseInstanceNum"])
    if not 1 <= inst <= 99:
        raise ValueError("baseInstanceNum out of range")
    # Never share an instance with another session's Cuttlefish: its adb port (6520 + N - 1) must be free.
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", 6519 + inst)) == 0:
            raise ValueError("instance %d is in use (adb port %d listens)" % (inst, 6519 + inst))
    # crosvm opens the host's cvd-{m,e,w}tap-NN; gad provides them only for some instances, and a tap with carrier is in use.
    net = a.get("netRoot", "/sys/class/net")
    if net != "/sys/class/net" and not allow_any:
        raise ValueError("taps must be read from /sys/class/net")
    for kind in ("mtap", "etap", "wtap"):
        tap = os.path.join(net, "cvd-%s-%02d" % (kind, inst))
        if not os.path.isdir(tap):
            raise ValueError("instance %d has no host tap %s" % (inst, os.path.basename(tap)))
        try:
            carrier = open(os.path.join(tap, "carrier")).read().strip()
        except OSError:
            carrier = "0"
        if carrier == "1":
            raise ValueError("instance %d is in use (%s has carrier)" % (inst, os.path.basename(tap)))
    flags = [*flags, "--base_instance_num=%d" % inst]
    run = os.path.join(shm, "awai-build-" + a["runTag"])
    if os.path.exists(run):
        run = None
        raise ValueError("runtime directory already exists")
    os.makedirs(run)
    # assemble_cvd unpacks the boot image under TMPDIR (default /tmp); the run keeps its own, the host /tmp is not changed.
    os.makedirs(os.path.join(run, "tmp"))
    env = dict(os.environ, HOME=run, TMPDIR=os.path.join(run, "tmp"), ANDROID_HOST_OUT=host, ANDROID_PRODUCT_OUT=images)
    secs = int(a["timeoutSec"])
    try:
        rc, tail = logged([os.path.join(host, "bin/launch_cvd"), *flags, "--system_image_dir=" + images], os.path.join(w, "launch.log"),
                          cwd=run, env=env, timeout=secs)
    except subprocess.TimeoutExpired:
        rc, tail = -1, "timeout after %d s" % secs
    log = ""
    for p in glob.glob(os.path.join(run, "cuttlefish*/instances/cvd-*/logs/launcher.log")) + [os.path.join(w, "launch.log")]:
        if os.path.isfile(p):
            log += open(p, encoding="utf-8", errors="replace").read()
    booted = "VIRTUAL_DEVICE_BOOT_COMPLETED" in log
    failed = "VIRTUAL_DEVICE_BOOT_FAILED" in log
    out = {"ok": rc == 0 and booted and not failed, "launchRc": rc, "booted": booted, "bootFailed": failed, "logTail": tail[-1200:]}
except (OSError, ValueError, KeyError) as exc:
    out = {"ok": False, "error": str(exc)[-2000:]}
finally:
    if run:
        stop = os.path.join(a.get("hostPackage", ""), "bin/stop_cvd")
        if os.path.isfile(stop):
            subprocess.run([stop], env=dict(os.environ, HOME=run), capture_output=True, timeout=300)
        shutil.rmtree(run, ignore_errors=True)
out["runtimeRemoved"] = not run or not os.path.exists(run)
finish(out)
`;

/** Shared start of the Cuttlefish QA steps: checks, launch, boot, the setup restart; the scenario follows inside the try. */
const CF_QA_HEAD = PRELUDE_PY + String.raw`
import xml.etree.ElementTree as ET
RAIL_TITLE = "Awai Launcher taskbar"
SETUP = (
    # The rail needs a set-up user; this disposable guest skips the LineageOS setup wizard.
    "settings put global device_provisioned 1",
    "settings put secure user_setup_complete 1",
    "pm disable-user --user 0 org.lineageos.setupwizard",
    "cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton",
    "settings put global enable_freeform_support 1",
    "settings put global force_resizable_activities 1",
    "settings put global development_settings_enabled 1",
    "settings put global override_desktop_experience_features 1",
    "settings put global override_desktop_mode_features 1",
    "setprop persist.wm.debug.desktop_mode_enforce_device_restrictions false",
)
flags = a["flags"]
run, steps, checks = None, [], {}
def adb(*args, timeout=120, binary=False):
    p = subprocess.run([adb_bin, "-s", serial, *args], env=adb_env, capture_output=True, timeout=timeout)
    return p.returncode, (p.stdout if binary else p.stdout.decode("utf-8", "replace"))
def sh(cmd, timeout=120):
    return adb("shell", cmd, timeout=timeout)[1]
def boot_wait(secs):
    end = time.time() + secs
    while time.time() < end:
        subprocess.run([adb_bin, "connect", serial], env=adb_env, capture_output=True, timeout=30)
        if sh("getprop sys.boot_completed", timeout=30).strip() == "1":
            return True
        time.sleep(5)
    return False
def capture(name, settle=3):
    time.sleep(0 if allow_any else settle)
    rc, png = adb("exec-out", "screencap -p", binary=True)
    path = os.path.join(ev, name + ".png")
    open(path, "wb").write(png)
    windows = sh("dumpsys window windows")
    top = sh("dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity:' | head -3")
    rail = [l.strip() for l in windows.splitlines() if RAIL_TITLE in l]
    step = {"step": name, "png": name + ".png", "pngSha256": hashlib.sha256(png).hexdigest(), "pngBytes": len(png), "screencapRc": rc,
            "railWindow": bool(rail), "top": top.strip()[:400]}
    open(os.path.join(ev, name + ".windows.txt"), "w").write(windows)
    steps.append(step)
    return step
def nodes(label):
    # Every window, as uiautomator sees it; the dump is kept as evidence.
    sh("uiautomator dump --windows /data/local/tmp/awai-qa.xml", timeout=60)
    xml = sh("cat /data/local/tmp/awai-qa.xml")
    open(os.path.join(ev, "ui-" + label + ".xml"), "w").write(xml)
    try:
        root = ET.fromstring(xml[xml.find("<"):]) if "<" in xml else None
    except ET.ParseError:
        root = None
    return list(root.iter("node")) if root is not None else []
def center(n):
    m = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", n.get("bounds", ""))
    if not m:
        return None
    x1, y1, x2, y2 = map(int, m.groups())
    return (x1 + x2) // 2, (y1 + y2) // 2
def find(ns, *names, contains=False, max_right=None):
    for n in ns:
        values = [n.get("text") or "", n.get("content-desc") or "", n.get("hint") or ""]
        if any((name in v) if contains else (name == v) for name in names for v in values):
            c = center(n)
            right = re.match(r"\[\d+,\d+\]\[(\d+),", n.get("bounds", ""))
            if c and (max_right is None or (right and int(right.group(1)) <= max_right)):
                return c
    return None
def labels(ns):
    return sorted({v for n in ns for v in (n.get("text"), n.get("content-desc")) if v})[:200]
def rail_node(label):
    # The rail is a non-focusable panel at the left edge; rail app entries are icons labelled by content description.
    return find(nodes(label), label, max_right=640)
try:
    host = host_path(a["hostPackage"], "hostPackage")
    images = host_path(a["images"], "images")
    ev = host_path(a["evidence"], "evidence")
    if os.path.exists(ev):
        raise ValueError("evidence directory already exists")
    if not re.fullmatch(r"[a-z0-9-]{1,40}", a["runTag"]):
        raise ValueError("invalid runTag")
    inst = int(a["baseInstanceNum"])
    if not 1 <= inst <= 99:
        raise ValueError("baseInstanceNum out of range")
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", 6519 + inst)) == 0:
            raise ValueError("instance %d is in use (adb port %d listens)" % (inst, 6519 + inst))
    # crosvm opens the host's cvd-{m,e,w}tap-NN; gad provides them only for some instances, and a tap with carrier is in use.
    net = a.get("netRoot", "/sys/class/net")
    if net != "/sys/class/net" and not allow_any:
        raise ValueError("taps must be read from /sys/class/net")
    for kind in ("mtap", "etap", "wtap"):
        tap = os.path.join(net, "cvd-%s-%02d" % (kind, inst))
        if not os.path.isdir(tap):
            raise ValueError("instance %d has no host tap %s" % (inst, os.path.basename(tap)))
        try:
            carrier = open(os.path.join(tap, "carrier")).read().strip()
        except OSError:
            carrier = "0"
        if carrier == "1":
            raise ValueError("instance %d is in use (%s has carrier)" % (inst, os.path.basename(tap)))
    shm = a.get("shmRoot", "/dev/shm")
    if shm != "/dev/shm" and not allow_any:
        raise ValueError("runtime must be under /dev/shm")
    run = os.path.join(shm, "awai-qa-" + a["runTag"])
    if os.path.exists(run):
        run = None
        raise ValueError("runtime directory already exists")
    # Headroom guard: a guest needs /dev/shm and RAM; other sessions' builds and guests on the host must not be starved.
    vfs = os.statvfs(shm)
    mem_path = a.get("meminfo", "/proc/meminfo") if allow_any else "/proc/meminfo"
    meminfo = dict(l.split(":", 1) for l in open(mem_path).read().splitlines() if ":" in l) if os.path.isfile(mem_path) or not allow_any else {"MemAvailable": "%d kB" % 2**30}
    checks["headroom"] = {"shmAvailGiB": round(vfs.f_bavail * vfs.f_frsize / 2**30, 1),
                          "memAvailGiB": round(int(meminfo["MemAvailable"].split()[0]) / 2**20, 1),
                          "minShmGiB": int(a.get("minShmGiB", 6)), "minMemGiB": int(a.get("minMemGiB", 8))}
    if checks["headroom"]["shmAvailGiB"] < checks["headroom"]["minShmGiB"] or checks["headroom"]["memAvailGiB"] < checks["headroom"]["minMemGiB"]:
        run = None
        raise ValueError("not enough headroom: %s" % json.dumps(checks["headroom"]))
    os.makedirs(run); os.makedirs(ev)
    # assemble_cvd unpacks the boot image under TMPDIR (default /tmp); the run keeps its own, the host /tmp is not changed.
    os.makedirs(os.path.join(run, "tmp"))
    adb_bin, serial = os.path.join(host, "bin/adb"), "127.0.0.1:%d" % (6519 + inst)
    # A private adb server port: other sessions' adb servers and devices are never touched.
    adb_env = dict(os.environ, HOME=run, ANDROID_ADB_SERVER_PORT=str(15000 + inst))
    env = dict(os.environ, HOME=run, TMPDIR=os.path.join(run, "tmp"), ANDROID_HOST_OUT=host, ANDROID_PRODUCT_OUT=images,
               ANDROID_ADB_SERVER_PORT=str(15000 + inst))
    secs = int(a["timeoutSec"])
    try:
        rc, tail = logged([os.path.join(host, "bin/launch_cvd"), *flags, "--base_instance_num=%d" % inst, "--system_image_dir=" + images],
                          os.path.join(ev, "launch.log"), cwd=run, env=env, timeout=secs)
    except subprocess.TimeoutExpired:
        rc, tail = -1, "timeout after %d s" % secs
    booted = rc == 0 and boot_wait(secs)
    checks["bootCompleted"] = booted
    checks["gpuMode"] = next((f.split("=", 1)[1] for f in flags if f.startswith("--gpu_mode=")), None)
    if not booted:
        checks["launchRc"], checks["launchLogTail"] = rc, tail[-1200:]
        raise RuntimeError("no sys.boot_completed (launch_cvd rc %d)" % rc)
    checks["product"] = sh("getprop ro.product.name").strip()
    checks["fingerprint"] = sh("getprop ro.build.fingerprint").strip()
    adb("root", timeout=60); time.sleep(0 if allow_any else 5); boot_wait(120)
    checks["setup"] = [(c, sh(c).strip()[:200]) for c in SETUP]
    # PackageManager writes package restrictions about 10 s after a change; restart only after that.
    time.sleep(0 if allow_any else 20)
    checks["setupWizardState"] = sh("pm list packages -d org.lineageos.setupwizard").strip()[:200]
    # Navigation and desktop windowing take effect after a restart; a scenario without them skips it.
    if a.get("setupRestart", True):
        adb("reboot", timeout=60)
        time.sleep(0 if allow_any else 20)
        checks["bootCompletedAfterSetup"] = boot_wait(secs)
        if not checks["bootCompletedAfterSetup"]:
            raise RuntimeError("no sys.boot_completed after the setup restart")
        time.sleep(0 if allow_any else 20)
    sh("input keyevent KEYCODE_WAKEUP"); sh("wm dismiss-keyguard")
`;
/** Shared end of the Cuttlefish QA steps: keeps device log tails on failure, stops the device, removes the runtime. */
const CF_QA_TAIL = String.raw`except (OSError, ValueError, KeyError, RuntimeError, subprocess.TimeoutExpired) as exc:
    out = {"ok": False, "error": str(exc)[-2000:], "checks": checks, "steps": steps}
finally:
    ev_dir = globals().get("ev")
    if run and not (globals().get("out") or {}).get("ok") and ev_dir and os.path.isdir(ev_dir):
        # The runtime is removed below; keep the last 256 KiB of the device logs as evidence of the failure.
        logs = os.path.join(run, "cuttlefish/instances/cvd-%d" % int(a["baseInstanceNum"]))
        for rel in ("logs/launcher.log", "kernel.log", "logs/logcat"):
            src = os.path.join(logs, rel)
            if os.path.isfile(src):
                with open(src, "rb") as f:
                    f.seek(max(0, os.path.getsize(src) - 262144))
                    open(os.path.join(ev_dir, os.path.basename(rel) + ".tail.txt"), "wb").write(f.read())
    if run:
        stop = os.path.join(a.get("hostPackage", ""), "bin/stop_cvd")
        if os.path.isfile(stop):
            subprocess.run([stop], env=dict(os.environ, HOME=run), capture_output=True, timeout=300)
        try:
            subprocess.run([os.path.join(a["hostPackage"], "bin/adb"), "kill-server"], env=dict(os.environ, HOME=run, ANDROID_ADB_SERVER_PORT=str(15000 + int(a["baseInstanceNum"]))), capture_output=True, timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            pass
        shutil.rmtree(run, ignore_errors=True)
out["runtimeRemoved"] = not run or not os.path.exists(run)
finish(out)
`;

/**
 * cuttlefish-launcher-qa (as gad, cvd groups; AWAI-4244): one launch_cvd of a development Cuttlefish image in a fresh
 * runtime directory, then a fixed adb sequence over a private adb server (never another session's): sys.boot_completed
 * is required; the launcher APK is pulled and hashed; three-button navigation and desktop windowing are turned on and
 * the device restarts; then HOME, Recents, a standard app launch, the Awai Launcher rail, a launch from the rail and the
 * return through Recents are captured as screenshots and window dumps in the evidence directory. Device shell commands
 * are fixed strings in this step; no parameter reaches the device. Stops the device and removes the runtime at the end.
 */
export const CUTTLEFISH_LAUNCHER_QA_STEP = CF_QA_HEAD + String.raw`    apk = sh("pm path com.android.launcher3").strip().replace("package:", "")
    pulled = os.path.join(ev, "Launcher3QuickStep.apk")
    adb("pull", apk, pulled, timeout=300)
    if os.path.isfile(pulled):
        checks["launcherApk"], checks["launcherApkSha256"] = apk, sha256_file(pulled)
        if a.get("quickstepSha256"):
            checks["launcherApkMatches"] = checks["launcherApkSha256"] == a["quickstepSha256"]
    home = capture("01-home", 5)
    sh("input keyevent KEYCODE_APP_SWITCH"); capture("02-recents")
    sh("input keyevent KEYCODE_HOME")
    sh("am start -W -n com.android.settings/.Settings"); capture("03-app-launch")
    checks["appTasks"] = sh("dumpsys activity recents | grep -E 'Recent #|mode=|bounds' | head -12").strip()[:1200]
    sh("input keyevent KEYCODE_HOME"); capture("04-home-rail")
    target = rail_node(a.get("railApp", "Settings"))
    checks["railAppFound"] = target is not None
    if target:
        sh("input tap %d %d" % target); capture("05-rail-launch")
        checks["railLaunchTasks"] = sh("dumpsys activity activities | grep -E 'mode=|mBounds|bounds=' | head -8").strip()[:1200]
        sh("input keyevent KEYCODE_HOME"); capture("06-home-again")
        sh("input keyevent KEYCODE_APP_SWITCH"); capture("07-recents-history")
        sh("input keyevent KEYCODE_APP_SWITCH"); capture("08-history-restore")
    out = {"ok": True, "checks": checks, "steps": steps, "railShownOnHome": home["railWindow"] or any(s["railWindow"] for s in steps if s["step"] == "04-home-rail")}
` + CF_QA_TAIL;

/**
 * cuttlefish-manimani-ipc-qa (as gad, cvd groups; AWAI-4249): the same disposable Cuttlefish start as the launcher QA,
 * without its navigation/desktop restart (the scenario needs neither), then the candidate's Murakumo, Itonami and Home APKs (each checked against its image inventory digest) are installed
 * as user apps, Murakumo first because it defines the LOCAL_INFERENCE signature permission. Home becomes the HOME role
 * holder and its composer sends a fixed ASCII prompt three times: Murakumo's per-generation confirmation is declined
 * with キャンセル, dismissed with the back key, and approved with 生成する (with no model admitted this ends in
 * model-not-loaded, the lazy-load path); a candidate whose Itonami or Murakumo requests INTERNET gets no composer, as
 * Home marks it "networked". After adb unroot, shell (uid 2000) calls to Murakumo's protected Activity and provider
 * are recorded. Then Itonami is replaced by the same APK re-signed with the public AOSP test key, and the permission grant,
 * Home's route and one more send are recorded. Device commands and the prompt are fixed strings in this step.
 * Stage 2b (AWAI-4244, signed Itonami 1005 / Murakumo 1001 / Home 26): the launch needs /dev/shm and RAM headroom; Home is
 * reinstalled once (its v26 upgrade path completes the PC setup); every send first meets Home's own FLAG_SECURE review
 * (やめる / 今回のみ), declined once; the uid after adb root is read, not assumed. With the pinned GGUF given (checked
 * against apps/murakumo/pins.json, never downloaded) and root, it is placed in Murakumo's models/ and the lazy load,
 * a cancel on the running page, a process-stop unload and the reload are recorded.
 */
export const CUTTLEFISH_MANIMANI_IPC_QA_STEP = CF_QA_HEAD + String.raw`    PKG = {"murakumo": "network.awai.murakumo", "itonami": "network.itonami.app", "home": "network.awai.home"}
    MODULE = {"murakumo": "AwaiStandardMurakumo", "itonami": "AwaiStandardItonami", "home": "AwaiHome"}
    apks = host_path(a["apks"], "apks")
    files = {}
    for role in ("murakumo", "itonami", "home"):
        f = os.path.join(apks, MODULE[role] + ".apk")
        if sha256_file(f) != a["apkSha256"][role]:
            raise ValueError("%s.apk does not match its inventory digest" % MODULE[role])
        files[role] = f
    def install(f):
        rc, text = adb("install", "-r", f, timeout=600)
        return {"rc": rc, "out": text.strip()[-200:]}
    def grant_lines():
        return [l.strip() for l in sh("dumpsys package network.itonami.app").splitlines() if "LOCAL_INFERENCE" in l][:4]
    def top():
        return sh("dumpsys activity activities | grep -E 'topResumedActivity' | head -2").strip()[:300]
    phases = []
    # Home's own per-turn review (SessionBridge: a FLAG_SECURE AlertDialog) comes before Murakumo's confirmation.
    HOME_TITLE = "Manimani に渡しますか"
    BUSY = ("この端末で生成しています", "キャンセルしています")
    anr = []
    def clear_anr(ns, tag):
        # A system "isn't responding" dialog on this disposable guest is answered with Wait (never Close app) and recorded.
        title = next((l for l in labels(ns) if "isn't responding" in l), None)
        wait = find(ns, "Wait") if title else None
        if wait:
            anr.append({"at": tag, "title": title[:120]})
            sh("input tap %d %d" % wait); time.sleep(0 if allow_any else 3)
        return wait is not None
    def wait_for(tag, names, tries=15, every=2):
        ns = []
        for i in range(1 if allow_any else tries):
            time.sleep(0 if allow_any else every)
            ns = nodes(tag)
            if clear_anr(ns, "%s#%d" % (tag, i)):
                ns = nodes(tag)
            if any(find(ns, n, contains=True) for n in names):
                return ns
        return ns
    def murakumo_info():
        pid = sh("pidof network.awai.murakumo").strip()[:40]
        total = [l.strip() for l in sh("dumpsys meminfo network.awai.murakumo").splitlines() if l.strip().startswith("TOTAL")][:2] if pid else []
        return {"pid": pid, "meminfoTotal": total}
    def bounds(n):
        m = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", n.get("bounds", ""))
        return tuple(map(int, m.groups())) if m else None
    def composer(ns):
        # The WebView may expose the message field without its aria-label: then it is the EditText on 送信's row, left of it.
        field = find(ns, "メッセージ", "Manimani に頼む")
        if field:
            return field, "label"
        send = next((bounds(n) for n in ns if "送信" in (n.get("text"), n.get("content-desc")) and bounds(n)), None)
        if not send:
            return None, None
        for n in ns:
            b = bounds(n)
            if n.get("class") == "android.widget.EditText" and b and b[2] <= send[0] and b[1] < send[3] and b[3] > send[1]:
                return center(n), "row-of-send"
        return None, None
    seen = {"labels": set()}
    def turn(tag, action, home="approve", settle=20, prompt="hello"):
        # Home's composer: the message field, a fixed ASCII prompt, then 送信; Home's review (やめる / 今回のみ), then
        # Murakumo's confirmation (キャンセル / back / 生成する), then the result in Home.
        # A SystemUI restart brings the keyguard back; every turn starts awake and unlocked (this guest has no lock).
        sh("input keyevent KEYCODE_WAKEUP"); sh("wm dismiss-keyguard"); sh("input keyevent KEYCODE_HOME")
        ns = wait_for(tag + "-home", ("送信",), tries=15, every=3)
        rec = {"phase": tag, "action": action, "home": home, "homeLabels": labels(ns)}
        phases.append(rec)
        field, rec["fieldBy"] = composer(ns)
        rec["field"] = field is not None
        if not field:
            capture(tag + "-home"); return rec
        # The WebView field takes the text only once focused; 送信 stays disabled until it has text, so retry on that.
        send, rec["typeAttempts"] = None, 0
        for attempt in range(1 if allow_any else 3):
            rec["typeAttempts"] = attempt + 1
            sh("input tap %d %d" % field); time.sleep(0 if allow_any else 2)
            sh("input text " + prompt); time.sleep(0 if allow_any else 2)
            ns = nodes(tag + "-typed")
            node = next((n for n in ns if "送信" in (n.get("text"), n.get("content-desc"))), None)
            send = center(node) if node is not None else None
            rec["sendEnabled"] = node is not None and node.get("enabled") != "false"
            if rec["sendEnabled"]:
                break
            field = composer(ns)[0] or field
        capture(tag + "-typed")
        rec["send"] = send is not None
        if not send or not rec["sendEnabled"]:
            return rec
        sh("input tap %d %d" % send)
        ns = wait_for(tag + "-wait", (HOME_TITLE, "からの生成"))
        rec["homeDialog"] = find(ns, HOME_TITLE, contains=True) is not None
        if rec["homeDialog"]:
            rec["homeDialogLabels"] = [l for l in labels(ns) if l in ("やめる", "今回のみ") or HOME_TITLE in l]
            # FLAG_SECURE: the screenshot of this step is expected to be blank; the window dump is the evidence.
            capture(tag + "-home-dialog")
            button = find(ns, "今回のみ" if home == "approve" else "やめる")
            rec["homeButton"] = button is not None
            if button:
                sh("input tap %d %d" % button)
            if home != "approve":
                time.sleep(0 if allow_any else 8)
                ns = nodes(tag + "-result")
                capture(tag + "-result")
                rec["resultLabels"], rec["resultTop"] = labels(ns), top()
                rec["newLabels"] = [l for l in rec["resultLabels"] if l not in seen["labels"]]
                seen["labels"].update(rec["resultLabels"])
                rec["homeDialogClosed"] = find(ns, HOME_TITLE, contains=True) is None
                rec["confirmation"] = find(ns, "からの生成", contains=True) is not None
                return rec
            ns = wait_for(tag + "-wait2", ("からの生成",))
        elif home != "approve":
            # No Home review appeared; clear Murakumo's confirmation, if it came, without generating.
            rec["confirmation"] = find(ns, "からの生成", contains=True) is not None
            button = find(ns, "キャンセル")
            if button:
                sh("input tap %d %d" % button)
            capture(tag + "-no-home-dialog"); return rec
        dialog = ns if find(ns, "からの生成", contains=True) else None
        rec["confirmation"], rec["top"] = dialog is not None, top()
        capture(tag + "-confirmation")
        if dialog is None:
            rec["waitLabels"] = labels(ns); return rec
        rec["confirmationLabels"] = [l for l in labels(dialog) if l in ("キャンセル", "生成する") or "からの生成" in l]
        if action == "back":
            sh("input keyevent KEYCODE_BACK")
        else:
            button = find(dialog, "キャンセル" if action == "deny" else "生成する")
            rec["button"] = button is not None
            if button:
                sh("input tap %d %d" % button)
        started = time.time()
        if action == "cancel":
            # Murakumo's running page registers its cancel as the back callback (Models.cancelJob); a window dump takes
            # longer than a short generation, so the back key is sent at a fixed delay and the outcome is read from Home.
            time.sleep(0 if allow_any else 1.5)
            sh("input keyevent KEYCODE_BACK")
            rec["cancelBy"], rec["cancelAfterSec"] = "back-key-on-running-page", round(time.time() - started, 1)
            ns = nodes(tag + "-generating")
            rec["generatingLabels"] = [l for l in labels(ns) if l == "キャンセル" or any(b in l for b in BUSY)]
        # Wait for the confirmation and the running page to close, then for Home to show the result.
        ns = []
        for _ in range(1 if allow_any else max(1, settle // 2)):
            time.sleep(0 if allow_any else 2)
            ns = nodes(tag + "-poll")
            if clear_anr(ns, tag + "-poll"):
                continue
            if not find(ns, "からの生成", contains=True) and not any(find(ns, b, contains=True) for b in BUSY):
                break
        time.sleep(0 if allow_any else 4)
        rec["elapsedSec"] = round(time.time() - started, 1)
        capture(tag + "-result")
        ns = nodes(tag + "-result")
        rec["resultLabels"], rec["resultTop"] = labels(ns), top()
        rec["newLabels"] = [l for l in rec["resultLabels"] if l not in seen["labels"]]
        seen["labels"].update(rec["resultLabels"])
        # The reply to this send: the texts that follow the last copy of the prompt, in layout order.
        texts = [n.get("text") for n in ns if n.get("text")]
        shown = prompt.replace("%s", " ")
        last = max((j for j, t in enumerate(texts) if t == shown), default=None)
        rec["reply"] = texts[last + 1:last + 4] if last is not None else []
        rec["confirmationClosed"] = not find(ns, "からの生成", contains=True)
        rec["runningClosed"] = not any(find(ns, b, contains=True) for b in BUSY)
        rec["murakumo"] = murakumo_info()
        return rec
    # adb root may leave adbd as shell on some builds; read the uid instead of assuming it.
    checks["rootUid"] = sh("id -u").strip()[:40]
    if checks["rootUid"] != "0":
        # LineageOS gates adb root behind its Rooted debugging setting (IADBRootService.setEnabled, transaction 2).
        checks["rootFirstUid"] = checks["rootUid"]
        checks["rootServiceEnable"] = sh("service call adbroot_service 2 i32 1 2>&1").strip()[:200]
        if a.get("model"):
            # Shell cannot call it (system caller only): turn on Developer options > Rooted debugging in Settings on this guest.
            sh("am start -W -a android.settings.APPLICATION_DEVELOPMENT_SETTINGS"); time.sleep(0 if allow_any else 4)
            def rooted_switch(ns):
                # The Switch that follows the "Rooted debugging" title in layout order, with its checked state.
                for i, n in enumerate(ns):
                    if n.get("text") == "Rooted debugging":
                        sw = next((m for m in ns[i:i + 12] if m.get("class", "").endswith("Switch")), None)
                        return (center(sw), sw.get("checked") == "true") if sw is not None and center(sw) else (center(n), False)
                return None, False
            toggle, on = None, False
            for i in range(1 if allow_any else 20):
                toggle, on = rooted_switch(nodes("rooted-debugging-%d" % i))
                if toggle:
                    break
                sh("input swipe 960 800 960 300 300"); time.sleep(0 if allow_any else 1)
            checks["rootedDebuggingFound"] = toggle is not None
            checks["rootedDebuggingTaps"] = 0
            for i in range(0 if on or not toggle else (1 if allow_any else 3)):
                time.sleep(0 if allow_any else 2)  # let the list settle so the tap is a click, not a fling stop
                toggle, on = rooted_switch(nodes("rooted-debugging-settled-%d" % i))
                if on or not toggle:
                    break
                sh("input tap %d %d" % toggle); checks["rootedDebuggingTaps"] += 1; time.sleep(0 if allow_any else 2)
                ns = nodes("rooted-debugging-confirm-%d" % i)
                ok = find(ns, "OK") or find(ns, "Allow")
                if ok:
                    sh("input tap %d %d" % ok); time.sleep(0 if allow_any else 2)
                toggle, on = rooted_switch(nodes("rooted-debugging-check-%d" % i))
            checks["rootedDebuggingOn"] = on
            capture("rooted-debugging")
            sh("input keyevent KEYCODE_HOME")
        # The toggle can restart adbd; adb root is retried a bounded number of times, reading the uid each time.
        checks["rootRetry"] = []
        for _ in range(1 if allow_any else 4):
            checks["rootRetry"].append(adb("root", timeout=60)[1].strip()[:200])
            time.sleep(0 if allow_any else 8); boot_wait(120)
            checks["rootUid"] = sh("id -u").strip()[:40]
            if checks["rootUid"] == "0":
                break
    model = None
    if a.get("model"):
        model = host_path(a["model"], "model")
        if os.path.getsize(model) != int(a["modelBytes"]) or sha256_file(model) != a["modelSha256"]:
            raise ValueError("model file does not match the Murakumo pin")
    checks["stayAwake"] = [sh(c).strip()[:120] for c in ("svc power stayon true", "settings put system screen_off_timeout 1800000", "locksettings set-disabled true")]
    checks["install"] = {role: install(files[role]) for role in ("murakumo", "itonami", "home")}
    # Home v26 completes its PC setup on an upgrade once the OS setup is complete (SetupPlatform.migrateLegacyPcSetup);
    # reinstalling the same APK is that upgrade, so the composer is reachable without a screen lock.
    checks["homeUpgrade"] = install(files["home"])
    checks["versions"] = {role: sh("dumpsys package %s | grep -E 'versionCode=' | head -1" % PKG[role]).strip()[:200] for role in PKG}
    checks["itonamiInferenceGrant"] = grant_lines()
    # Home treats an Itonami or Murakumo that can reach the network as "networked" and offers no on-device turn.
    checks["internetRequested"] = {role: "android.permission.INTERNET" in sh("dumpsys package %s | grep -A40 'requested permissions:'" % PKG[role])
                                   for role in ("itonami", "murakumo")}
    checks["homeRole"] = sh("cmd role add-role-holder --user 0 android.app.role.HOME network.awai.home").strip()[:200]
    checks["homeRoleHolders"] = sh("cmd role get-role-holders --user 0 android.app.role.HOME").strip()[:200]
    checks["murakumoBefore"] = murakumo_info()
    turn("09-home-deny", "deny", home="deny"); turn("10-deny", "deny"); turn("11-back", "back"); turn("12-approve", "approve")
    checks["modelStaged"] = None
    if model and checks["rootUid"] == "0":
        # The pinned file is placed where Murakumo's document-picker import puts it (files/models/<id>.gguf); Murakumo
        # admits it again by size and SHA-256 when the first approved Itonami request lazy-loads it.
        uid = sh("stat -c %u /data/data/network.awai.murakumo").strip()
        if not re.fullmatch(r"\d{5,6}", uid):
            raise RuntimeError("no Murakumo data directory uid")
        dest = "/data/data/network.awai.murakumo/files/models/%s.gguf" % a["modelId"]
        adb("push", model, "/data/local/tmp/awai-qa-model.gguf", timeout=1200)
        sh("mkdir -p /data/data/network.awai.murakumo/files/models && cp /data/local/tmp/awai-qa-model.gguf %s && rm /data/local/tmp/awai-qa-model.gguf"
           " && chown -R %s:%s /data/data/network.awai.murakumo/files && chmod 600 %s && restorecon -R /data/data/network.awai.murakumo/files" % (dest, uid, uid, dest), timeout=600)
        checks["modelStaged"] = {"guestSha256": sh("sha256sum %s" % dest, timeout=300).split(" ")[0].strip()[:64],
                                 "ls": sh("ls -lZ %s" % dest).strip()[:300]}
        turn("13-load", "approve", settle=240)
        turn("14-cancel", "cancel", settle=120, prompt="count%sfrom%s1%sto%s200%sin%swords")
        # Unload: stopping Murakumo's process releases the engine; the next approved request has to lazy-load again.
        checks["beforeUnload"] = murakumo_info()
        sh("am force-stop network.awai.murakumo"); time.sleep(0 if allow_any else 3)
        checks["afterUnload"] = murakumo_info()
        turn("15-reload", "approve", settle=240)
    # Shell (uid 2000, not root) is neither allowlisted nor holds LOCAL_INFERENCE; both protected entry points must refuse it.
    adb("unroot", timeout=60); time.sleep(0 if allow_any else 5); boot_wait(120)
    checks["shellUid"] = sh("id -u").strip()[:40]
    checks["shellStartsConfirmation"] = sh("am start -W -n network.awai.murakumo/.InferenceRequestActivity 2>&1").strip()[:400]
    checks["shellCallsProvider"] = sh("content call --uri content://network.awai.murakumo.engine --method status 2>&1").strip()[:400]
    checks["shellCallsReadiness"] = sh("content call --uri content://network.itonami.app.manimani.readiness --method manimani-readiness-v1 2>&1").strip()[:400]
    log = sh("logcat -d -v brief 2>&1 | grep -iE 'murakumo|itonami|manimani|awai.home|LOCAL_INFERENCE' | tail -300", timeout=120)
    open(os.path.join(ev, "logcat-ipc.txt"), "w").write(log)
    crash = sh("logcat -d -v brief -b crash 2>&1 | tail -200; logcat -d -v brief 2>&1 | grep -E 'ANR in|am_anr|am_crash|FATAL EXCEPTION|Process .* has died|Scheduling restart' | tail -100", timeout=120)
    open(os.path.join(ev, "logcat-crash-anr.txt"), "w").write(crash)
    tail = sh("logcat -d -v brief 2>&1 | grep -v AccessibilityNodeInfoDumper | tail -2500", timeout=120)
    open(os.path.join(ev, "logcat-tail.txt"), "w").write(tail)
    # Different signer: Itonami's own APK re-signed with the public AOSP test key (not a release key), on this guest only.
    resigned = os.path.join(run, "itonami-aosp-testkey.apk")
    keys = host_path(a["testKeyDir"], "testKeyDir")
    signer = host_path(a["apksigner"], "apksigner")
    p = subprocess.run([signer, "sign", "--key", os.path.join(keys, "testkey.pk8"), "--cert", os.path.join(keys, "testkey.x509.pem"),
                        "--out", resigned, files["itonami"]], capture_output=True, text=True, timeout=600)
    if p.returncode:
        raise RuntimeError("apksigner sign: " + (p.stdout + p.stderr)[-600:])
    v = subprocess.run([signer, "verify", "--print-certs", resigned], capture_output=True, text=True, timeout=600)
    m = re.search(r"Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})", v.stdout)
    checks["resignedSigner"] = m.group(1) if m else None
    checks["resignedApkSha256"] = sha256_file(resigned)
    checks["uninstallItonami"] = adb("uninstall", PKG["itonami"], timeout=300)[1].strip()[-200:]
    checks["installResigned"] = install(resigned)
    checks["resignedInferenceGrant"] = grant_lines()
    turn("20-resigned", "approve")
    same = [r for r in phases if not r["phase"].startswith("20-")]
    reviewed = [r for r in same if r["home"] == "approve"]
    resigned_turn = phases[-1]
    by = {r["phase"]: r for r in phases}
    def said(r, text):
        return any(text in l for l in r.get("reply") or r.get("newLabels", []))
    def pss(r):
        m = re.search(r"TOTAL PSS:\s+(\d+)", " ".join(r.get("murakumo", {}).get("meminfoTotal", [])))
        return int(m.group(1)) if m else 0
    loaded = [by[k] for k in ("13-load", "15-reload") if k in by]
    checks["anrDismissed"] = anr
    checks["verdicts"] = {
        "homeReviewShown": all(r.get("homeDialog") for r in same),
        "homeDenyNotSent": by["09-home-deny"].get("homeDialogClosed") is True and not by["09-home-deny"].get("confirmation")
                           and said(by["09-home-deny"], "質問を送信しませんでした"),
        "sameSignerConfirmation": all(r.get("confirmation") for r in reviewed),
        "confirmationClosedAfterChoice": all(r.get("confirmationClosed") for r in reviewed),
        "modelNotLoadedShown": said(by["12-approve"], "モデルが用意されていません"),
        "shellRefused": checks["shellUid"] == "2000" and all(re.search(r"Permission Denial|SecurityException", checks[k]) is not None
                                                             for k in ("shellStartsConfirmation", "shellCallsProvider")),
        "sameSignerGrant": any("granted=true" in l for l in checks["itonamiInferenceGrant"]),
        "resignedGrantDenied": not any("granted=true" in l for l in checks["resignedInferenceGrant"]),
        "homeTurnOffered": any(r.get("field") for r in same),
        "resignedNoConfirmation": not resigned_turn.get("confirmation"),
        "resignedTurnNotOffered": not resigned_turn.get("homeDialog") and not resigned_turn.get("confirmation"),
        "homeShowsUntrusted": "署名が一致しません" in " ".join(resigned_turn.get("homeLabels", [])),
        # With a staged pinned model: the cancel on the running page reaches Home as cancelled; after the process stop
        # Murakumo has no process until the next request loads the model again.
        "modelStaged": bool(checks["modelStaged"]) and checks["modelStaged"]["guestSha256"] == a.get("modelSha256"),
        # A reply: new conversation lines, no model-needed text among them, and Murakumo holding the model (PSS > 300 MB).
        "lazyLoadReplied": len(loaded) == 2 and all(r.get("confirmationClosed") and r.get("runningClosed") and len(r.get("reply", [])) >= 2
                                                    and not said(r, "モデルが用意されていません") and pss(r) > 300_000 for r in loaded),
        "cancelShown": said(by.get("14-cancel", {}), "Murakumo で生成をキャンセルしました"),
        "unloaded": bool(checks.get("beforeUnload", {}).get("pid")) and not checks.get("afterUnload", {}).get("pid", "x"),
    }
    out = {"ok": True, "checks": checks, "steps": steps, "phases": phases}
` + CF_QA_TAIL;

/**
 * cuttlefish-rc148-4bug-qa (as gad, cvd groups; AWAI-4683 / AWAI-4593): disposable Cuttlefish E2E verification of
 * all 4 client bugs on the exact RC 148 APKs extracted by image-apk-inventory:
 *   Bug #1: offline Itonami v1005 + Murakumo v1001 + Home v26 (LOCAL_INFERENCE, readiness provider, confirm deny/back/approve, optional qwen3-0.6b-q8_0 lazy-load turn).
 *   Bug #2: Murakumo "Murakumo Net で取得" opens network.awai.murakumo.net/.MainActivity (zero ActivityNotFoundException) + StatFs 2x guard / optional admit check.
 *   Bug #3: AwaiHome v26 Option B setup (no 9-step repeat) + LineageSetupWizard minimal state.
 *   Bug #4: HostActivity.openAccountLink -> Burauza (172f159f...), live https://auth.awai.network/sign-in, KagitabaCredentialProviderService enabled/primary in CredentialManager.
 */
export const CUTTLEFISH_RC148_4BUG_QA_STEP = CF_QA_HEAD + String.raw`    PKG = {
        "murakumo": "network.awai.murakumo",
        "murakumoNet": "network.awai.murakumo.net",
        "itonami": "network.itonami.app",
        "home": "network.awai.home",
        "kagitaba": "network.awai.kagitaba",
        "burauza": "network.awai.burauza",
    }
    MODULE = {
        "murakumo": "AwaiStandardMurakumo",
        "murakumoNet": "AwaiStandardMurakumoNet",
        "itonami": "AwaiStandardItonami",
        "home": "AwaiHome",
        "kagitaba": "AwaiStandardKagitaba",
        "burauza": "AwaiStandardBurauza",
    }
    apks = host_path(a["apks"], "apks")
    files = {}
    for role, mod in MODULE.items():
        f = os.path.join(apks, mod + ".apk")
        if sha256_file(f) != a["apkSha256"][role]:
            raise ValueError("%s.apk does not match its pinned SHA-256" % mod)
        files[role] = f
    def install(f):
        rc, text = adb("install", "-r", f, timeout=600)
        return {"rc": rc, "out": text.strip()[-200:]}
    def grant_lines(pkg):
        return [l.strip() for l in sh("dumpsys package " + pkg).splitlines() if "LOCAL_INFERENCE" in l][:4]
    def top():
        return sh("dumpsys activity activities | grep -E 'topResumedActivity' | head -2").strip()[:300]
    checks["install"] = {role: install(files[role]) for role in ("murakumo", "murakumoNet", "itonami", "home", "kagitaba", "burauza")}
    checks["versions"] = {role: sh("dumpsys package %s | grep -E 'versionCode=' | head -1" % pkg).strip()[:200] for role, pkg in PKG.items()}
    checks["internetRequested"] = {role: "android.permission.INTERNET" in sh("dumpsys package %s | grep -A40 'requested permissions:'" % pkg)
                                   for role, pkg in PKG.items()}
    checks["itonamiInferenceGrant"] = grant_lines(PKG["itonami"])
    checks["murakumoNetInferenceGrant"] = grant_lines(PKG["murakumoNet"])
    checks["homeRole"] = sh("cmd role add-role-holder --user 0 android.app.role.HOME network.awai.home").strip()[:200]
    checks["browserRole"] = sh("cmd role add-role-holder --user 0 android.app.role.BROWSER network.awai.burauza").strip()[:200]
    checks["setCredEnabled"] = sh("settings put secure credential_service network.awai.kagitaba/.KagitabaCredentialProviderService").strip()[:200]
    checks["setCredPrimary"] = sh("settings put secure credential_service_primary network.awai.kagitaba/.KagitabaCredentialProviderService").strip()[:200]
    checks["credEnabled"] = sh("settings get secure credential_service").strip()[:200]
    checks["credPrimary"] = sh("settings get secure credential_service_primary").strip()[:200]
    checks["defaultBrowser"] = sh("cmd role get-role-holders --user 0 android.app.role.BROWSER").strip()[:200]
    checks["credDumpsys"] = sh("dumpsys credential 2>&1 | head -n 80").strip()[:2000]
    # Bug #3: AwaiHome v26 Option B first-run setup (must NOT show 9-step duplicate wizard)
    sh("input keyevent KEYCODE_HOME"); time.sleep(0 if allow_any else 6)
    ns = nodes("bug3-home-initial")
    capture("bug3-home-initial")
    initial_labels = labels(ns)
    checks["bug3HomeInitialLabels"] = initial_labels
    checks["bug3NoNineStepRepeat"] = not any("Step 1 of 9" in l or "9 ステップ" in l for l in initial_labels)
    later_btn = find(ns, "あとで設定", "Set up later", contains=True)
    checks["bug3OptionBLaterButton"] = later_btn is not None
    if later_btn:
        sh("input tap %d %d" % later_btn); time.sleep(0 if allow_any else 3)
        ns_done = nodes("bug3-after-later")
        finish_btn = find(ns_done, "はじめる", "完了", "ホームへ", "Done", "Finish", "Get started", contains=True)
        checks["bug3AfterLaterLabels"] = labels(ns_done)
        if finish_btn:
            sh("input tap %d %d" % finish_btn); time.sleep(0 if allow_any else 4)
    # Bug #1: Manimani IPC turn + optional qwen3-0.6b-q8_0 lazy-load probe
    phases = []
    def turn(tag, action):
        sh("input keyevent KEYCODE_HOME"); time.sleep(0 if allow_any else 5)
        ns_h = nodes(tag + "-home")
        rec = {"phase": tag, "action": action, "homeLabels": labels(ns_h)}
        phases.append(rec)
        field = find(ns_h, "メッセージ", "Manimani に頼む", contains=True)
        rec["field"] = field is not None
        if not field:
            capture(tag + "-home"); return rec
        sh("input tap %d %d" % field); time.sleep(0 if allow_any else 1)
        sh("input text hello"); time.sleep(0 if allow_any else 2)
        send = find(nodes(tag + "-typed"), "送信", "Send")
        rec["send"] = send is not None
        if not send:
            capture(tag + "-typed"); return rec
        sh("input tap %d %d" % send)
        dialog = None
        for _ in range(1 if allow_any else 15):
            time.sleep(0 if allow_any else 2)
            ns_w = nodes(tag + "-wait")
            if find(ns_w, "からの生成", contains=True):
                dialog = ns_w
                break
        rec["confirmation"], rec["top"] = dialog is not None, top()
        capture(tag + "-confirmation")
        if dialog is None:
            rec["waitLabels"] = labels(ns_w); return rec
        rec["confirmationLabels"] = [l for l in labels(dialog) if l in ("キャンセル", "生成する") or "からの生成" in l]
        if action == "back":
            sh("input keyevent KEYCODE_BACK")
        else:
            button = find(dialog, "生成する" if action == "approve" else "キャンセル")
            rec["button"] = button is not None
            if button:
                sh("input tap %d %d" % button)
        time.sleep(0 if allow_any else 15)
        capture(tag + "-result")
        ns_r = nodes(tag + "-result")
        rec["resultLabels"], rec["resultTop"] = labels(ns_r), top()
        rec["confirmationClosed"] = not find(ns_r, "からの生成", contains=True)
        return rec
    turn("bug1-deny", "deny")
    turn("bug1-back", "back")
    turn("bug1-approve", "approve")
    checks["bug1ReadinessProvider"] = sh("content call --uri content://network.itonami.app.manimani.readiness --method manimani-readiness-v1 2>&1").strip()[:400]
    checks["bug1MurakumoEngineProvider"] = sh("content call --uri content://network.awai.murakumo.engine --method status 2>&1").strip()[:400]
    if a.get("modelGguf"):
        gguf = host_path(a["modelGguf"], "modelGguf")
        checks["modelPushRc"] = adb("push", gguf, "/data/local/tmp/qwen3-0.6b-q8_0.gguf", timeout=600)[0]
        checks["modelPushBytes"] = sh("ls -l /data/local/tmp/qwen3-0.6b-q8_0.gguf").strip()[:200]
    # Bug #2: Murakumo app -> Murakumo Net handoff + StatFs guard check
    sh("am start -W -n network.awai.murakumo/.MainActivity 2>&1")
    time.sleep(0 if allow_any else 6)
    ns_mk = nodes("bug2-murakumo")
    capture("bug2-murakumo")
    checks["bug2MurakumoLabels"] = labels(ns_mk)
    get_btn = find(ns_mk, "Murakumo Net で取得", "取得", contains=True)
    checks["bug2GetButtonFound"] = get_btn is not None
    if get_btn:
        sh("input tap %d %d" % get_btn); time.sleep(0 if allow_any else 6)
        capture("bug2-after-get")
        checks["bug2AfterGetTop"] = top()
        checks["bug2AfterGetLabels"] = labels(nodes("bug2-after-get"))
    checks["bug2DirectLaunchNet"] = sh("am start -W -n network.awai.murakumo.net/.MainActivity 2>&1").strip()[:400]
    time.sleep(0 if allow_any else 5)
    capture("bug2-murakumo-net")
    checks["bug2MurakumoNetTop"] = top()
    checks["bug2MurakumoNetLabels"] = labels(nodes("bug2-murakumo-net"))
    checks["bug2DataFreeDf"] = sh("df -k /data").strip()[:300]
    # Bug #4: Burauza HTTPS resolution + live https://auth.awai.network/sign-in + Kagitaba provider check
    checks["bug4ResolveLink"] = sh("cmd package resolve-activity --brief -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d 'https://awai.network/link/#rc148qa'").strip()[:300]
    checks["bug4ResolveAuth"] = sh("cmd package resolve-activity --brief -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d 'https://auth.awai.network/sign-in'").strip()[:300]
    checks["bug4LaunchBurauza"] = sh("am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d 'https://auth.awai.network/sign-in' network.awai.burauza 2>&1").strip()[:400]
    time.sleep(0 if allow_any else 10)
    capture("bug4-burauza-auth")
    checks["bug4BurauzaTop"] = top()
    checks["bug4BurauzaLabels"] = labels(nodes("bug4-burauza-auth"))
    checks["bug4KagitabaService"] = sh("cmd package query-services --brief -a android.service.credentials.CredentialProviderService 2>&1").strip()[:400]
    # Negative security check as shell (uid 2000)
    adb("unroot", timeout=60); time.sleep(0 if allow_any else 5); boot_wait(120)
    checks["shellUid"] = sh("id -u").strip()[:40]
    checks["shellStartsConfirmation"] = sh("am start -W -n network.awai.murakumo/.InferenceRequestActivity 2>&1").strip()[:400]
    checks["shellCallsProvider"] = sh("content call --uri content://network.awai.murakumo.engine --method status 2>&1").strip()[:400]
    log = sh("logcat -d -v brief 2>&1 | grep -iE 'murakumo|itonami|manimani|awai.home|burauza|kagitaba|CredentialManager|allowedOriginRules|FATAL EXCEPTION|ActivityNotFoundException' | tail -400", timeout=120)
    open(os.path.join(ev, "logcat-rc148-4bug.txt"), "w").write(log)
    checks["burauzaCrashDetected"] = "allowedOriginRules" in log or "Process: network.awai.burauza" in log and "FATAL EXCEPTION" in log
    checks["verdicts"] = {
        "bug1ItonamiOffline": checks["internetRequested"].get("itonami") is False and checks["internetRequested"].get("murakumo") is False,
        "bug1LocalInferenceGranted": any("granted=true" in l for l in checks["itonamiInferenceGrant"]) and any("granted=true" in l for l in checks["murakumoNetInferenceGrant"]),
        "bug1HomeTurnOffered": any(r.get("field") for r in phases),
        "bug1SameSignerConfirmation": all(r.get("confirmation") for r in phases),
        "bug1ShellRefused": checks["shellUid"] == "2000" and all(re.search(r"Permission Denial|SecurityException", checks[k]) is not None for k in ("shellStartsConfirmation", "shellCallsProvider")),
        "bug2MurakumoNetLaunchable": "network.awai.murakumo.net" in checks["bug2MurakumoNetTop"] and "Error" not in checks["bug2DirectLaunchNet"],
        "bug2GetOpenedNet": "network.awai.murakumo.net" in checks.get("bug2AfterGetTop", ""),
        "bug3NoNineStepRepeat": checks["bug3NoNineStepRepeat"],
        "bug4BurauzaResolves": "network.awai.burauza" in checks["bug4ResolveAuth"] and "network.awai.burauza" in checks["bug4ResolveLink"],
        "bug4BurauzaNoCrash": not checks["burauzaCrashDetected"] and "network.awai.burauza" in checks["bug4BurauzaTop"],
        "bug4KagitabaPrimary": "network.awai.kagitaba/.KagitabaCredentialProviderService" in checks["credPrimary"] and "network.awai.kagitaba" in checks["bug4KagitabaService"],
    }
    out = {"ok": True, "checks": checks, "steps": steps, "phases": phases}
` + CF_QA_TAIL;

/**
 * cuttlefish-preota-rc-qa (as gad, cvd groups; AWAI-4685): pre-Touch-ID disposable Cuttlefish verification of the
 * RC 148 staged APKs (3 already delegated-signed + 3 unsigned re-signed with the public AOSP test key inside /dev/shm),
 * disposable testkey-pinned Home + Itonami copies for the end-to-end Manimani turn (zero-model missing path plus
 * optional verified Qwen3-0.6B-Q8_0.gguf lazy-load), Store v18 (RC 147) vs Store v19 test across catalog expiry,
 * and standard dApps (awai-yotei, shirohan). Device commands and prompts are fixed strings; source APKs are never modified.
 */
export const CUTTLEFISH_PREOTA_RC_QA_STEP = CF_QA_HEAD + String.raw`    apks = host_path(a["apks"], "apks")
    sh("svc power stayon true")
    sh("settings put system screen_off_timeout 1800000")
    store_rc147 = host_path(a["storeRc147Apk"], "storeRc147Apk")
    keys = host_path(a["testKeyDir"], "testKeyDir")
    signer = host_path(a["apksigner"], "apksigner")
    expected = a["apkDigests"]
    for name, want in expected.items():
        p = os.path.join(apks, name)
        if not os.path.isfile(p) or sha256_file(p) != want:
            raise ValueError("%s does not match its expected digest" % name)
    if not os.path.isfile(store_rc147) or sha256_file(store_rc147) != a["storeRc147Sha256"]:
        raise ValueError("storeRc147Apk does not match its expected digest")
    gguf_path = None
    if a.get("gguf"):
        gguf_path = host_path(a["gguf"], "gguf")
        if not os.path.isfile(gguf_path) or sha256_file(gguf_path) != a["ggufSha256"]:
            raise ValueError("gguf does not match its expected digest")
    def install(f):
        rc, text = adb("install", "-r", f, timeout=600)
        return {"rc": rc, "out": text.strip()[-200:]}
    def uninstall(pkg):
        rc, text = adb("uninstall", pkg, timeout=300)
        return {"rc": rc, "out": text.strip()[-200:]}
    def resign(src, out_name):
        dest = os.path.join(run, out_name)
        p = subprocess.run([signer, "sign", "--key", os.path.join(keys, "testkey.pk8"),
                            "--cert", os.path.join(keys, "testkey.x509.pem"), "--out", dest, src],
                           capture_output=True, text=True, timeout=600)
        if p.returncode:
            raise RuntimeError("apksigner sign %s: %s" % (out_name, (p.stdout + p.stderr)[-600:]))
        return dest
    def cert_sha256(apk_file):
        v = subprocess.run([signer, "verify", "--print-certs", apk_file], capture_output=True, text=True, timeout=600)
        m = re.search(r"Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})", v.stdout)
        return m.group(1) if m else None
    def top():
        return sh("dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity:' | head -2").strip()[:300]
    def launcher_of(pkg):
        out_txt = sh("cmd package resolve-activity --brief %s | tail -1" % pkg).strip()
        return out_txt if "/" in out_txt else ""
    def grant_lines(pkg):
        return [l.strip() for l in sh("dumpsys package %s" % pkg).splitlines() if "LOCAL_INFERENCE" in l][:4]
    def has_internet(pkg):
        return "android.permission.INTERNET" in sh("dumpsys package %s | grep -A40 'requested permissions:'" % pkg)
    def _root_diag():
        return {
            "uid": sh("id -u").strip()[:40],
            "roDebuggable": sh("getprop ro.debuggable").strip()[:20],
            "serviceAdbRoot": sh("getprop service.adb.root").strip()[:20],
            "suId": sh("su 0 id -u 2>&1").strip()[:40],
        }
    checks["rootDiag"] = _root_diag()
    def _priv_prefix():
        if sh("id -u").strip() == "0":
            return ""
        if sh("su 0 id -u 2>&1").strip() == "0":
            return "su 0 "
        return None
    def _uptime_ms():
        txt = sh("cat /proc/uptime").strip().split()
        try:
            return int(float(txt[0]) * 1000)
        except (IndexError, ValueError):
            return 1000
    def set_clock(epoch):
        pfx = _priv_prefix()
        if pfx is not None:
            gm = time.gmtime(epoch)
            sh("%sdate -u %02d%02d%02d%02d%04d.%02d" % (pfx, gm.tm_mon, gm.tm_mday, gm.tm_hour, gm.tm_min, gm.tm_year, gm.tm_sec))
            got = sh("date -u +%s").strip()[:32]
            if not got.isdigit() or abs(int(got) - epoch) > 120:
                sh("%sdate -u -s @%d" % (pfx, epoch))
                got = sh("date -u +%s").strip()[:32]
            return got
        up = _uptime_ms()
        sh("cmd time_detector set_auto_detection_enabled false 2>&1 || true")
        sh("cmd time_detector set_time_state_for_tests --unix_epoch_time %d --elapsed_realtime %d 2>&1 || true" % (epoch * 1000, up))
        got = sh("date -u +%s").strip()[:32]
        if not got.isdigit() or abs(int(got) - epoch) > 120:
            sh("cmd time_detector suggest_manual_time --unix_epoch_time %d --elapsed_realtime %d 2>&1 || true" % (epoch * 1000, up))
            got = sh("date -u +%s").strip()[:32]
        return got
    def find_composer(ns):
        hit = find(ns, "メッセージ", "Manimani に頼む")
        if hit is not None:
            return hit
        for n in ns:
            if n.get("class") == "android.widget.EditText" and n.get("package") == "network.awai.home":
                m = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", n.get("bounds", ""))
                if m and int(m.group(2)) >= 700:
                    return center(n)
        return None
    def complete_home_setup(prefix):
        sh("cmd role add-role-holder --user 0 android.app.role.HOME network.awai.home")
        sh("input keyevent KEYCODE_HOME")
        ns = []
        for _ in range(1 if allow_any else 10):
            time.sleep(0 if allow_any else 2)
            ns = nodes(prefix + "-step1")
            if find(ns, "あとで設定", "Set up later", "Step 1 of 2", contains=True):
                break
        capture(prefix + "-step1", 1)
        step1_labels = labels(ns)
        btn = find(ns, "あとで設定", "Set up later", "次へ", "Next")
        if btn:
            sh("input tap %d %d" % btn)
        ns2 = []
        for _ in range(1 if allow_any else 5):
            time.sleep(0 if allow_any else 2)
            ns2 = nodes(prefix + "-step2")
            if find(ns2, "Awai をひらく", "Open Awai", contains=True):
                break
        capture(prefix + "-step2", 1)
        step2_labels = labels(ns2)
        open_btn_disabled = None
        for n in ns2:
            if any(k in (n.get("text") or "") or k in (n.get("content-desc") or "") for k in ("Awai をひらく", "Open Awai")):
                open_btn_disabled = (n.get("enabled") == "false")
                break
        sh("locksettings set-pin 1234 2>&1 || true")
        time.sleep(0 if allow_any else 2)
        sh("input keyevent KEYCODE_HOME")
        time.sleep(0 if allow_any else 3)
        ns3 = nodes(prefix + "-pin-ready")
        open_btn = find(ns3, "Awai をひらく", "Open Awai")
        if not open_btn:
            b2 = find(ns3, "あとで設定", "Set up later", "次へ", "Next")
            if b2:
                sh("input tap %d %d" % b2)
                time.sleep(0 if allow_any else 3)
            ns3 = nodes(prefix + "-pin-step2")
            open_btn = find(ns3, "Awai をひらく", "Open Awai")
        if open_btn:
            sh("input tap %d %d" % open_btn)
            time.sleep(0 if allow_any else 5)
        capture(prefix + "-ready", 1)
        return {"step1Labels": step1_labels, "step2Labels": step2_labels,
                "openDisabledWithoutPin": open_btn_disabled, "openTapped": open_btn is not None,
                "readyLabels": labels(nodes(prefix + "-ready"))}
    def run_turn(tag, action, wait_polls=15):
        sh("input keyevent KEYCODE_HOME")
        ns, field = [], None
        for _ in range(1 if allow_any else 10):
            time.sleep(0 if allow_any else 2)
            ns = nodes(tag + "-home")
            leftover = find(ns, "やめる", "キャンセル")
            if leftover:
                sh("input tap %d %d" % leftover)
                time.sleep(0 if allow_any else 2)
                continue
            field = find_composer(ns)
            if field is not None:
                break
        rec = {"phase": tag, "action": action, "homeLabels": labels(ns), "homeConfirmDialog": False}
        rec["field"] = field is not None
        if not field:
            capture(tag + "-home", 1); return rec
        sh("input tap %d %d" % field); time.sleep(0 if allow_any else 1)
        sh("input text hello"); time.sleep(0 if allow_any else 2)
        send = find(nodes(tag + "-typed"), "送信", "質問する")
        rec["send"] = send is not None
        if not send:
            capture(tag + "-typed", 1); return rec
        sh("input tap %d %d" % send)
        dialog = None
        for _ in range(2 if allow_any else wait_polls):
            time.sleep(0 if allow_any else 2)
            ns = nodes(tag + "-wait")
            once_btn = find(ns, "今回のみ")
            if once_btn and not rec["homeConfirmDialog"]:
                rec["homeConfirmDialog"] = True
                rec["homeConfirmLabels"] = [l for l in labels(ns) if l in ("今回のみ", "やめる") or "Manimani" in l]
                capture(tag + "-home-confirm", 1)
                sh("input tap %d %d" % once_btn)
                continue
            if find(ns, "からの生成", contains=True):
                dialog = ns
                break
        rec["confirmation"], rec["top"] = dialog is not None, top()
        capture(tag + "-confirmation", 1)
        if dialog is None:
            rec["waitLabels"] = labels(ns); return rec
        rec["confirmationLabels"] = [l for l in labels(dialog) if l in ("キャンセル", "生成する") or "からの生成" in l]
        if action == "back":
            sh("input keyevent KEYCODE_BACK")
        else:
            button = find(dialog, "生成する" if action == "approve" else "キャンセル")
            rec["button"] = button is not None
            if button:
                sh("input tap %d %d" % button)
        time.sleep(0 if allow_any else (25 if tag.startswith("34-") else 15))
        capture(tag + "-result", 1)
        ns = nodes(tag + "-result")
        rec["resultLabels"], rec["resultTop"] = labels(ns), top()
        rec["confirmationClosed"] = not find(ns, "からの生成", contains=True)
        return rec

    # --- OOBE / SetupWizard baseline ---
    checks["oobe"] = {
        "setupWizardPresent": sh("pm list packages -u org.lineageos.setupwizard").strip()[:200],
        "setupWizardDisabled": sh("pm list packages -d org.lineageos.setupwizard").strip()[:200],
        "setupWizardCrashLog": sh("logcat -d -b crash 2>&1 | grep -i setupwizard | tail -20").strip()[:1000],
    }

    # --- Pass 1: exact delegated-signed RC 148 trio ---
    home_signed = os.path.join(apks, "AwaiHome-v26-signed.apk")
    burauza_signed = os.path.join(apks, "AwaiStandardBurauza-v1000-signed.apk")
    kagitaba_signed = os.path.join(apks, "AwaiStandardKagitaba-v1000-signed.apk")
    p1 = {"signers": {
        "home": cert_sha256(home_signed),
        "burauza": cert_sha256(burauza_signed),
        "kagitaba": cert_sha256(kagitaba_signed),
    }}
    p1["install"] = {
        "home": install(home_signed),
        "burauza": install(burauza_signed),
        "kagitaba": install(kagitaba_signed),
    }
    p1["homeRole"] = sh("cmd role add-role-holder --user 0 android.app.role.HOME network.awai.home").strip()[:200]
    p1["homeRoleHolders"] = sh("cmd role get-role-holders --user 0 android.app.role.HOME").strip()[:200]
    p1["homeBurauzaMeta"] = sh("dumpsys package network.awai.home | grep -A1 -i burauza").strip()[:300]
    p1["setup"] = complete_home_setup("10-p1-home")
    p1["authViewResolveBeforeRole"] = sh("cmd package resolve-activity --brief -a android.intent.action.VIEW -d https://auth.awai.network/ | tail -1").strip()[:200]
    p1["browserRole"] = sh("cmd role add-role-holder --user 0 android.app.role.BROWSER network.awai.burauza").strip()[:200]
    p1["authViewResolve"] = sh("cmd package resolve-activity --brief -a android.intent.action.VIEW -d https://auth.awai.network/ | tail -1").strip()[:200]
    p1["authViewStart"] = sh("am start -W -a android.intent.action.VIEW -d https://auth.awai.network/ 2>&1").strip()[:400]
    capture("13-burauza-auth", 6)
    p1["authTop"] = top()
    p1["burauzaCrashLog"] = sh("logcat -d -b crash 2>&1 | grep -E 'network\\.awai\\.burauza' | tail -20").strip()[:1000]
    kag_act = launcher_of("network.awai.kagitaba")
    p1["kagitabaLauncher"] = kag_act
    if kag_act:
        p1["kagitabaStart"] = sh("am start -W -n %s 2>&1" % kag_act).strip()[:400]
    capture("14-kagitaba", 4)
    p1["kagitabaTop"] = top()
    p1["credentialProviders"] = sh("cmd package query-services -a android.service.credentials.CredentialProviderService 2>&1").strip()[:1000]
    checks["pass1"] = p1

    # --- Pass 2: production-signed trio (useSignedTrio=true) OR testkey-resigned unsigned trio ---
    signed_trio = bool(a.get("useSignedTrio"))
    if signed_trio:
        m_apk = os.path.join(apks, "AwaiStandardMurakumo-v1001-signed.apk")
        i_apk = os.path.join(apks, "AwaiStandardItonami-v1005-signed.apk")
        mn_apk = os.path.join(apks, "AwaiStandardMurakumoNet-v1000-signed.apk")
        p2 = {"mode": "production-signed", "signers": {
            "murakumo": cert_sha256(m_apk), "itonami": cert_sha256(i_apk), "murakumoNet": cert_sha256(mn_apk),
        }}
    else:
        m_apk = resign(os.path.join(apks, "AwaiStandardMurakumo-v1001-unsigned.apk"), "murakumo-testkey.apk")
        i_apk = resign(os.path.join(apks, "AwaiStandardItonami-v1005-unsigned.apk"), "itonami-testkey.apk")
        mn_apk = resign(os.path.join(apks, "AwaiStandardMurakumoNet-v1000-unsigned.apk"), "murakumo-net-testkey.apk")
        p2 = {"mode": "testkey-resigned", "testkeySigner": cert_sha256(m_apk)}
    p2["install"] = {
        "murakumo": install(m_apk),
        "itonami": install(i_apk),
        "murakumoNet": install(mn_apk),
    }
    for pkg in ("network.awai.murakumo", "network.itonami.app", "network.awai.murakumo.net"):
        sh("pm clear %s" % pkg)
    p2["internetRequested"] = {
        "murakumo": has_internet("network.awai.murakumo"),
        "itonami": has_internet("network.itonami.app"),
        "murakumoNet": has_internet("network.awai.murakumo.net"),
    }
    p2["localInferenceGrant"] = {
        "itonami": grant_lines("network.itonami.app"),
        "murakumoNet": grant_lines("network.awai.murakumo.net"),
    }
    for name, pkg in (("20-murakumo-fresh", "network.awai.murakumo"), ("21-itonami-fresh", "network.itonami.app"), ("22-murakumo-net-fresh", "network.awai.murakumo.net")):
        act = launcher_of(pkg)
        if act:
            sh("am start -W -n %s 2>&1" % act)
        capture(name, 5)
        p2[name + "Labels"] = labels(nodes(name))
        p2[name + "Top"] = top()
    sh("input keyevent KEYCODE_HOME")
    capture("23-home-signed-vs-testkey", 5)
    ns_u = nodes("23-home-signed-vs-testkey")
    p2["homeLabelsWithUntrustedItonami"] = labels(ns_u)
    status_row = find(ns_u, "Manimani の接続状況", contains=True)
    if status_row:
        sh("input tap %d %d" % status_row)
        time.sleep(0 if allow_any else 2)
    capture("23b-home-untrusted-detail", 1)
    p2["homeUntrustedDetailLabels"] = labels(nodes("23b-home-untrusted-detail"))
    checks["pass2"] = p2

    # --- Pass 3: real signed IPC (useSignedTrio=true) OR disposable testkey-pinned pair ---
    p3 = {"rootUidPass3": sh("id -u").strip()[:40], "mode": "production-signed" if signed_trio else "testkey-pinned"}
    if not signed_trio:
        h_tk = resign(os.path.join(apks, "AwaiHome-v26-testkey-unsigned.apk"), "home-testkey.apk")
        i_pin_tk = resign(os.path.join(apks, "AwaiStandardItonami-v1005-testkey-unsigned.apk"), "itonami-pinned-testkey.apk")
        p3["uninstall"] = {"home": uninstall("network.awai.home"), "itonami": uninstall("network.itonami.app")}
        p3["install"] = {"home": install(h_tk), "itonami": install(i_pin_tk)}
        p3["setup"] = complete_home_setup("30-p3-home")
    p3["itonamiInferenceGrant"] = grant_lines("network.itonami.app")
    p3["phases"] = [run_turn("31-deny", "deny"), run_turn("32-back", "back"), run_turn("33-approve", "approve")]
    if gguf_path:
        adb("push", gguf_path, "/sdcard/Download/Qwen3-0.6B-Q8_0.gguf", timeout=600)
        guest_sha = sh("sha256sum /sdcard/Download/Qwen3-0.6B-Q8_0.gguf").strip().split()[0]
        p3["ggufGuestShaMatches"] = (guest_sha == a["ggufSha256"])
        if p3["ggufGuestShaMatches"]:
            pfx = _priv_prefix()
            if pfx is not None:
                p3["ggufImportMode"] = "root" if pfx == "" else "su0"
                uid_gid = sh("%sstat -c %%u:%%g /data/user/0/network.awai.murakumo" % pfx).strip()
                sh("%ssh -c 'mkdir -p /data/user/0/network.awai.murakumo/files/models && mv /sdcard/Download/Qwen3-0.6B-Q8_0.gguf /data/user/0/network.awai.murakumo/files/models/qwen3-0.6b-q8_0.gguf && chown -R %s /data/user/0/network.awai.murakumo/files && chmod 600 /data/user/0/network.awai.murakumo/files/models/qwen3-0.6b-q8_0.gguf && restorecon -R /data/user/0/network.awai.murakumo/files'" % (pfx, uid_gid))
                p3["ggufStagedLs"] = sh("%sls -la /data/user/0/network.awai.murakumo/files/models/" % pfx).strip()[:300]
            else:
                p3["ggufImportMode"] = "picker"
                sh("am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/Qwen3-0.6B-Q8_0.gguf")
                sh("am start -W -n network.awai.murakumo/.MainActivity")
                time.sleep(0 if allow_any else 5)
                sh("input tap 100 100")
                time.sleep(0 if allow_any else 2)
                ns_m = nodes("33b-murakumo-import")
                imp_btn = find(ns_m, "Import from file", "ファイルから読み込む", contains=True)
                p3["importButtonFound"] = imp_btn is not None
                sh("input tap %d %d" % (imp_btn if imp_btn else (480, 355)))
                time.sleep(0 if allow_any else 4)
                capture("33c-picker", 1)
                ns_pk = nodes("33c-picker")
                file_node = find(ns_pk, "Qwen3-0.6B-Q8_0.gguf", contains=True)
                if not file_node:
                    dl_node = find(ns_pk, "Downloads", "ダウンロード")
                    if not dl_node:
                        roots = find(ns_pk, "Show roots", "ルートを表示", contains=True)
                        if roots:
                            sh("input tap %d %d" % roots)
                            time.sleep(0 if allow_any else 2)
                            dl_node = find(nodes("33c-picker-roots"), "Downloads", "ダウンロード")
                    if dl_node:
                        sh("input tap %d %d" % dl_node)
                        time.sleep(0 if allow_any else 3)
                        file_node = find(nodes("33c-picker-dl"), "Qwen3-0.6B-Q8_0.gguf", contains=True)
                p3["pickerFileFound"] = file_node is not None
                if file_node:
                    sh("input tap %d %d" % file_node)
                    time.sleep(0 if allow_any else 20)
                capture("33d-murakumo-imported", 1)
                p3["murakumoImportedLabels"] = labels(nodes("33d-murakumo-imported"))
                sh("rm -f /sdcard/Download/Qwen3-0.6B-Q8_0.gguf")
            sh("am force-stop network.awai.murakumo")
            sh("am force-stop network.itonami.app")
            sh("am force-stop network.awai.home")
            time.sleep(0 if allow_any else 3)
            sh("input keyevent KEYCODE_HOME")
            time.sleep(0 if allow_any else 6)
            p3["phases"].append(run_turn("34-gguf-approve", "approve", wait_polls=20))
            gguf_settled = False
            for _ in range(1 if allow_any else 18):
                ns_g = nodes("35-gguf-poll")
                txt_g = " ".join(labels(ns_g))
                if "からの生成" not in txt_g and any(k in txt_g for k in ("hello", "Qwen", "モデル", "回答", "生成", "エラー")):
                    gguf_settled = True
                    break
                time.sleep(0 if allow_any else 5)
            capture("35-gguf-after", 2)
            p3["ggufSettled"] = gguf_settled
            p3["ggufAfterLabels"] = labels(nodes("35-gguf-after"))
            p3["ggufLogs"] = sh("logcat -d -v brief 2>&1 | grep -iE 'llama|murakumo|InferenceService|manimani' | tail -120").strip()[:4000]
        else:
            sh("rm -f /sdcard/Download/Qwen3-0.6B-Q8_0.gguf")
    if signed_trio:
        i_bad_tk = resign(os.path.join(apks, "AwaiStandardItonami-v1005-signed.apk"), "itonami-untrusted-testkey.apk")
        p3["untrustedTestkeySigner"] = cert_sha256(i_bad_tk)
        p3["uninstallUntrusted"] = uninstall("network.itonami.app")
        p3["installUntrusted"] = install(i_bad_tk)
        p3["untrustedInferenceGrant"] = grant_lines("network.itonami.app")
        sh("am force-stop network.awai.home")
        sh("input keyevent KEYCODE_HOME")
        capture("36-home-untrusted-after-resign", 5)
        ns_u3 = nodes("36-home-untrusted-after-resign")
        sr3 = find(ns_u3, "Manimani の接続状況", contains=True)
        if sr3:
            sh("input tap %d %d" % sr3)
            time.sleep(0 if allow_any else 2)
        capture("36b-home-untrusted-detail", 1)
        p3["homeUntrustedDetailLabels"] = labels(nodes("36b-home-untrusted-detail"))
    checks["pass3"] = p3

    # --- Pass 4: Store v18 (RC 147) vs Store v19 (test) expiry + standard dApps ---
    p4 = {"rootUidPass4": sh("id -u").strip()[:40]}
    orig_epoch = int(time.time())
    def touch_store(tag):
        sh("input tap 100 100")
        time.sleep(0 if allow_any else 2)
        return nodes(tag)
    try:
        sh("settings put global auto_time 0")
        p4["installStoreV18"] = install(store_rc147)
        sh("am force-stop network.awai.store")
        sh("am start -W -n %s 2>&1" % (launcher_of("network.awai.store") or "network.awai.store/.StoreActivity"))
        capture("40-store-v18-now", 6)
        p4["storeV18NowLabels"] = labels(touch_store("40-store-v18-now"))
        p4["clockV18Exp"] = set_clock(1798355700)
        p4["storeV18ExpiredClockOk"] = p4["clockV18Exp"].isdigit() and abs(int(p4["clockV18Exp"]) - 1798355700) <= 120
        sh("am force-stop network.awai.store")
        sh("am start -W -n %s 2>&1" % (launcher_of("network.awai.store") or "network.awai.store/.StoreActivity"))
        capture("41-store-v18-expired", 6)
        p4["storeV18ExpiredLabels"] = labels(touch_store("41-store-v18-expired"))
        p4["clockRestoredMid"] = set_clock(int(time.time()))
        p4["uninstallStoreV18"] = uninstall("network.awai.store")
        p4["installStoreV19Test"] = install(os.path.join(apks, "AwaiStore-v19-test.apk"))
        sh("am start -W -n %s 2>&1" % (launcher_of("network.awai.store") or "network.awai.store/.StoreActivity"))
        capture("42-store-v19-now", 6)
        p4["storeV19NowLabels"] = labels(touch_store("42-store-v19-now"))
        p4["clockV19Exp"] = set_clock(1800708600)
        p4["storeV19ExpiredClockOk"] = p4["clockV19Exp"].isdigit() and abs(int(p4["clockV19Exp"]) - 1800708600) <= 120
        sh("am force-stop network.awai.store")
        sh("am start -W -n %s 2>&1" % (launcher_of("network.awai.store") or "network.awai.store/.StoreActivity"))
        capture("43-store-v19-expired", 6)
        ns_v19 = touch_store("43-store-v19-expired")
        p4["storeV19ExpiredLabels"] = labels(ns_v19)
        rec_btn = find(ns_v19, "署名付きカタログを確認", "Check signed catalog")
        p4["storeV19RecoveryButton"] = rec_btn is not None
        p4["storeV19RecoveryDialogLabels"] = []
        if rec_btn:
            sh("input tap %d %d" % rec_btn)
            time.sleep(0 if allow_any else 2)
            capture("43b-store-v19-recovery-dialog", 1)
            p4["storeV19RecoveryDialogLabels"] = labels(nodes("43b-store-v19-recovery-dialog"))
            sh("input keyevent KEYCODE_BACK")
    finally:
        p4["clockRestoredFinal"] = set_clock(max(orig_epoch, int(time.time())))
        sh("cmd time_detector set_auto_detection_enabled true 2>&1 || true")
        sh("settings put global auto_time 1")
    p4["installYotei"] = install(os.path.join(apks, "awai-yotei.apk"))
    y_act = launcher_of("network.awai.yotei")
    if y_act:
        p4["yoteiStart"] = sh("am start -W -n %s 2>&1" % y_act).strip()[:400]
    capture("44-yotei", 6)
    p4["yoteiLabels"] = labels(nodes("44-yotei"))
    p4["yoteiAgendaOld"] = sh("content query --uri content://network.itonami.yotei.agenda/events 2>&1").strip()[:400]
    p4["installShirohan"] = install(os.path.join(apks, "shirohan.apk"))
    s_act = launcher_of("network.itonami.shirohan")
    if s_act:
        p4["shirohanStart"] = sh("am start -W -n %s 2>&1" % s_act).strip()[:400]
    capture("45-shirohan", 6)
    p4["shirohanLabels"] = labels(nodes("45-shirohan"))
    sh("input keyevent KEYCODE_HOME")
    capture("46-home-after-apps", 4)
    p4["homeAfterAppsLabels"] = labels(nodes("46-home-after-apps"))
    checks["pass4"] = p4

    # --- Pass 5: Final unrooted shell (uid 2000) boundary checks ---
    if sh("id -u").strip() != "2000":
        adb("unroot", timeout=60); time.sleep(0 if allow_any else 5); boot_wait(120)
    p5 = {"shellUid": sh("id -u").strip()[:40]}
    p5["shellStartsConfirmation"] = sh("am start -W -n network.awai.murakumo/.InferenceRequestActivity 2>&1").strip()[:400]
    p5["shellCallsMurakumoStatus"] = sh("content call --uri content://network.awai.murakumo.engine --method status 2>&1").strip()[:400]
    p5["shellCallsMurakumoReadiness"] = sh("content call --uri content://network.awai.murakumo.engine --method manimani-readiness-v1 2>&1").strip()[:400]
    p5["shellCallsItonamiReadiness"] = sh("content call --uri content://network.itonami.app.manimani.readiness --method manimani-readiness-v1 2>&1").strip()[:400]
    p5["shellQueriesYoteiAgenda"] = sh("content query --uri content://network.awai.yotei.agenda/events 2>&1").strip()[:400]
    checks["pass5"] = p5

    log = sh("logcat -d -v brief 2>&1 | grep -iE 'murakumo|itonami|manimani|awai\\.home|awai\\.store|AwaiStore|AwaiHost|AwaiShell|burauza|kagitaba|yotei|shirohan|setupwizard|chromium|Console|FATAL EXCEPTION|AndroidRuntime|LOCAL_INFERENCE' | tail -1000", timeout=120)
    open(os.path.join(ev, "logcat-preota.txt"), "w").write(log)
    crash = sh("logcat -d -b crash 2>&1 | tail -300", timeout=60)
    open(os.path.join(ev, "logcat-crash.txt"), "w").write(crash)
    crash_blocks = crash.split("FATAL EXCEPTION:")
    app_crashes = [b for b in crash_blocks[1:] if not b.lstrip().startswith("UiAutomation")]
    checks["crashLines"] = len([l for l in crash.splitlines() if "FATAL EXCEPTION" in l or "Fatal signal" in l])
    checks["appCrashLines"] = len(app_crashes) + len([l for l in crash.splitlines() if "Fatal signal" in l])
    same = p3["phases"][:3]
    untrusted_txt = " ".join(p3.get("homeUntrustedDetailLabels", []) if signed_trio else (p2["homeLabelsWithUntrustedItonami"] + p2["homeUntrustedDetailLabels"]))
    checks["verdicts"] = {
        "pass1SignersMatch": p1["signers"]["burauza"] == "3c60dcdb0ab81fa02591b410f28b73ae3b841e2d337380e450b58f30bc973bb2"
                             and p1["signers"]["kagitaba"] == "829764328c3acf28373e13014db6986a4c7d4e321f7cd5ee63f8d3788349be5c",
        "pass1HomeSetupCompleted": p1["setup"]["openTapped"] or any(k in " ".join(p1["setup"]["readyLabels"]) for k in ("今日は何をしましょう？", "送信")),
        "pass1BurauzaAuthResolved": "network.awai.burauza" in p1["authViewResolve"],
        "pass1BurauzaStayedResumed": "network.awai.burauza" in p1["authTop"],
        "pass1BurauzaZeroCrash": not p1["burauzaCrashLog"],
        "pass1KagitabaCredentialService": "network.awai.kagitaba.KagitabaCredentialProviderService" in p1["credentialProviders"],
        "pass2InternetBoundary": p2["internetRequested"] == {"murakumo": False, "itonami": False, "murakumoNet": True},
        "pass2LocalInferenceGranted": any("granted=true" in l for l in p2["localInferenceGrant"]["itonami"])
                                      and any("granted=true" in l for l in p2["localInferenceGrant"]["murakumoNet"]),
        "pass2SignedTrioSignersMatch": (not signed_trio) or all(v == "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4" for v in p2["signers"].values()),
        "pass2HomeUntrustedNotice": any(k in untrusted_txt for k in ("署名が一致しません", "未接続", "端末内ガイド")),
        "pass3SameSignerConfirmation": all(r.get("confirmation") for r in same),
        "pass3ConfirmationClosed": all(r.get("confirmationClosed") for r in same),
        "pass4StoreV18ExpiredClockOk": p4["storeV18ExpiredClockOk"],
        "pass4StoreV18ExpiredShown": any(k in " ".join(p4["storeV18ExpiredLabels"]) for k in ("追加を停止しました", "Installation paused")),
        "pass4StoreV19ExpiredClockOk": p4["storeV19ExpiredClockOk"],
        "pass4StoreV19ExpiredShown": any(k in " ".join(p4["storeV19ExpiredLabels"]) for k in ("追加を停止しました", "Installation paused")),
        "pass4StoreV19RecoveryButtonShown": bool(p4["storeV19RecoveryButton"]),
        "pass5ShellRefused": p5["shellUid"] == "2000" and all(re.search(r"Permission Denial|SecurityException", p5[k]) is not None
                             for k in ("shellStartsConfirmation", "shellCallsMurakumoStatus", "shellCallsMurakumoReadiness", "shellCallsItonamiReadiness", "shellQueriesYoteiAgenda")),
        "zeroFatalCrashes": checks["crashLines"] == 0,
        "zeroAppFatalCrashes": checks["appCrashLines"] == 0,
    }
    out = {"ok": True, "checks": checks, "steps": steps}
` + CF_QA_TAIL;

/**
 * cuttlefish-daily-use-qa (as gad, cvd groups; AWAI-168, AWAI-3883, AWAI-4357, AWAI-4095): what a person uses every day,
 * measured on one disposable development Cuttlefish with the staged Home APK (and the Itonami APK when given): two-step
 * Home setup, HOME role, display language and time zone before and after a restart, input methods, screen readers,
 * WebView, dark mode and text size, every launcher app's cold start, then a soak that returns to Home every 30 seconds
 * and counts crashes, Home restarts and `missing-disclosure` log lines. Device commands are fixed strings.
 */
export const CUTTLEFISH_DAILY_USE_QA_STEP = CF_QA_HEAD + String.raw`    HOME_PKG = "network.awai.home"
    wait = lambda secs: time.sleep(0 if allow_any else secs)
    sh("svc power stayon true"); sh("settings put system screen_off_timeout 1800000")
    installs = {}
    for key in ("homeApk", "itonamiApk"):
        if not a.get(key):
            continue
        apk = host_path(a[key], key)
        if sha256_file(apk) != a[key[:-3] + "Sha256"]:
            raise ValueError("%s does not match its expected digest" % key)
        rc, text = adb("install", "-r", apk, timeout=600)
        installs[key] = {"rc": rc, "out": text.strip()[-200:]}
        if rc:
            raise RuntimeError("%s did not install: %s" % (key, text.strip()[-300:]))
    checks["installs"] = installs
    def home_role():
        return sh("cmd role get-role-holders --user 0 android.app.role.HOME").strip()[:120]
    def top():
        return sh("dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity:' | head -2").strip()[:300]
    def find_composer(ns):
        return any(n.get("class") == "android.widget.EditText" and n.get("package") == HOME_PKG for n in ns)
    def unlock():
        # The PIN page takes a moment; keys sent before it are lost, so a try that did not unlock is repeated from an empty field.
        for _ in range(1 if allow_any else 4):
            sh("input keyevent KEYCODE_WAKEUP"); sh("wm dismiss-keyguard"); wait(4)
            sh("input keyevent " + " ".join(["KEYCODE_DEL"] * 8)); sh("input text 1234"); wait(1); sh("input keyevent KEYCODE_ENTER"); wait(5)
            if "deviceLocked=0" in sh("dumpsys trust | grep deviceLocked"):
                return True
        return False
    def tap(ns, *names):
        c = find(ns, *names)
        if c:
            sh("input tap %d %d" % c); wait(3)
        return c is not None
    def system_state():
        return {"locale": sh("cmd locale get-device-locale").strip()[:80],
                "timezone": sh("getprop persist.sys.timezone").strip()[:60], "autoTimeZone": sh("settings get global auto_time_zone").strip()[:10],
                "night": sh("cmd uimode night").strip()[:40], "fontScale": sh("settings get system font_scale").strip()[:10], "homeRole": home_role()}
    checks["before"] = system_state()
    # Home's own two-step setup needs a device PIN; this guest is thrown away.
    sh("cmd role add-role-holder --user 0 android.app.role.HOME " + HOME_PKG)
    sh("locksettings set-pin 1234")
    sh("input keyevent KEYCODE_HOME"); capture("01-home-setup", 8)
    # Home's page appears in the dump only after its first accessibility read, so each step is looked for a few times.
    taps = []
    for i in range(1 if allow_any else 12):
        ns = nodes("setup-%d" % i)
        if find_composer(ns):
            break
        name = next((n for n in ("Awai をひらく", "Open Awai", "あとで設定", "Set up later", "次へ", "Next") if tap(ns, n)), None)
        if name:
            taps.append(name)
        wait(2)
    checks["setupTaps"] = taps
    home = capture("02-home", 5)
    checks["homeIsTop"] = HOME_PKG in home["top"]
    checks["homeLabels"] = labels(nodes("home"))[:60]
    checks["inputMethods"] = sh("ime list -a | grep -E 'mId=|mSubtypeLocale=ja|languageTag=ja|locale=ja' | sort -u | head -20").strip()[:1200]
    checks["screenReaders"] = sh("dumpsys accessibility | grep -iE 'installed services|talkback|screenreader' | head -6").strip()[:800]
    checks["a11yPackages"] = sh("pm list packages | grep -iE 'talkback|marvin|accessibility'").strip()[:300]
    checks["tts"] = sh("cmd package query-services --brief -a android.intent.action.TTS_SERVICE").strip()[:300]
    checks["webview"] = sh("dumpsys webviewupdate | grep -iE 'current webview package' | head -2").strip()[:300]
    checks["validatedNetworks"] = sh("dumpsys connectivity | grep -c 'VALIDATED'").strip()[:10]
    checks["browser"] = sh("cmd package resolve-activity --brief -a android.intent.action.VIEW -d https://awai.network/ | tail -1").strip()[:200]
    # Display language: set by the system's own locale service, read back after a restart.
    sh("cmd locale set-device-locale ja-JP"); wait(3)
    checks["timezoneAfterLanguage"] = sh("getprop persist.sys.timezone").strip()[:60]
    sh("cmd uimode night yes")
    checks["rebootPersistence"] = None
    adb("reboot", timeout=60); wait(20)
    if not boot_wait(int(a["timeoutSec"])):
        raise RuntimeError("no sys.boot_completed after the language restart")
    wait(20)
    # Until the first unlock an app cannot read its own storage, so nothing measured on a locked device counts.
    checks["unlockedAfterRestart"] = unlock()
    if not checks["unlockedAfterRestart"]:
        raise RuntimeError("the device stayed locked after the restart; nothing after it was measured")
    after = system_state()
    checks["afterLanguage"] = after
    checks["rebootPersistence"] = {"language": "ja" in after["locale"], "night": "yes" in after["night"], "homeRole": HOME_PKG in after["homeRole"]}
    checks["timezoneFollowsLanguage"] = after["timezone"] == "Asia/Tokyo"
    sh("input keyevent KEYCODE_HOME"); capture("03-home-ja-dark", 6)
    sh("am start -W -a android.settings.SETTINGS"); capture("04-settings-ja", 4)
    sh("settings put system font_scale 1.5"); sh("input keyevent KEYCODE_HOME"); capture("05-home-large-text", 6)
    sh("settings put system font_scale 1.0"); sh("cmd uimode night no")
    sh("cmd alarm set-timezone Asia/Tokyo"); checks["timezoneSet"] = sh("getprop persist.sys.timezone").strip()[:60]
    sh("cmd statusbar expand-notifications"); capture("06-shade", 3); sh("cmd statusbar collapse")
    # Every launcher app: cold start time and whether it is in front afterwards.
    apps = []
    listed = sh("cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER")
    for comp in sorted(set(re.findall(r"^\s*([A-Za-z0-9_.]+/[A-Za-z0-9_.$]+)\s*$", listed, re.M)))[:40]:
        pkg = comp.split("/")[0]
        sh("am force-stop " + pkg)
        text = sh("am start -W -n '%s'" % comp, timeout=90)
        ms = re.search(r"TotalTime: (\d+)", text)
        wait(2)
        front = top()
        apps.append(dict({"app": comp, "totalMs": int(ms.group(1)) if ms else None, "resumed": pkg in front}, **({} if pkg in front else {"front": front})))
    checks["apps"] = apps
    # Soak: Home stays the same process while the person goes away and comes back.
    sh("input keyevent KEYCODE_HOME"); wait(5)
    pid0, trips, on_home = sh("pidof " + HOME_PKG).strip(), 0, 0
    end = time.time() + int(a["soakSec"])
    while trips == 0 or time.time() < end:
        sh("am start -n com.android.settings/.Settings"); wait(10)
        sh("input keyevent KEYCODE_HOME"); wait(20)
        trips += 1
        on_home += HOME_PKG in top()
    capture("07-home-after-soak", 2)
    crash = sh("logcat -b crash -d", timeout=120)
    open(os.path.join(ev, "logcat-crash.txt"), "w").write(crash)
    main_log = sh("logcat -d -b main,system", timeout=180)
    # The device's log buffer is bounded; the lines it still holds are counted with the result.
    hits = [l[:300] for l in main_log.splitlines() if "missing-disclosure" in l]
    checks["soak"] = {"seconds": int(a["soakSec"]), "trips": trips, "returnsToHome": on_home, "homePidStable": pid0 != "" and pid0 == sh("pidof " + HOME_PKG).strip(),
                      "fatalExceptions": crash.count("FATAL EXCEPTION"), "homeFatal": crash.count("Process: " + HOME_PKG), "anr": main_log.count("ANR in "),
                      "anrIn": re.findall(r"ANR in ([^\s(]+)", main_log)[:10],
                      "missingDisclosureLines": hits[:10], "logLinesRead": len(main_log.splitlines())}
    k = checks["soak"]
    checks["problems"] = [name for name, bad in (
        ("home-not-in-front-after-setup", not checks["homeIsTop"]), ("home-role-lost-on-restart", not checks["rebootPersistence"]["homeRole"]),
        ("home-crashed", k["homeFatal"] > 0), ("home-restarted", not k["homePidStable"]), ("home-key-did-not-return", k["returnsToHome"] != k["trips"]),
        ("home-not-responding", HOME_PKG in k["anrIn"]), ("missing-disclosure", bool(hits))) if bad]
    out = {"ok": not checks["problems"], "checks": checks, "steps": steps}
` + CF_QA_TAIL;

/**
 * cuttlefish-app-check (as gad, cvd groups; AWAI-4687): the same short check for every app that has an APK, on one
 * disposable development Cuttlefish. The plan (a digest-pinned JSON file, app-check-plan.json) names each APK by SHA-256 and
 * a few fixed UI steps. Per app: install, cold start, the steps, a forced stop as soon as the app shows the saved text, a second start,
 * and the saved text looked for again; then crashes, ANRs, the app's sockets and its byte counters. One app's failure is
 * its result and the next app is still checked. Plans carry labels and ASCII text only, never a device command.
 * An entry with `web` is a page instead of an APK: the shell of web-check-shell/ opens it in the device's WebView and reports
 * what it asked for, its errors and what it offers a person to use. Its data is cleared before each page.
 * `over` lists earlier builds to install and use first, in order (the published build, or the old package of a handover).
 * The app is then installed over them, and `carried`, an entry saved in an earlier build, must be on its screen.
 */
export const CUTTLEFISH_APP_CHECK_STEP = CF_QA_HEAD + String.raw`    import shlex, struct, zipfile
    PKG_RE, SHA_RE = re.compile(r"[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,6}"), re.compile(r"[0-9a-f]{64}")
    KEYS = {"back": "KEYCODE_BACK", "enter": "KEYCODE_ENTER", "tab": "KEYCODE_TAB", "home": "KEYCODE_HOME"}
    wait = lambda secs: time.sleep(0 if allow_any else secs)
    plan_path, apk_dir = host_path(a["plan"], "plan"), host_path(a["apkDir"], "apkDir")
    if sha256_file(plan_path) != a["planSha256"]:
        raise ValueError("plan does not match its expected digest")
    plan = json.load(open(plan_path))
    wanted = [p for p in str(a.get("only") or "").split(",") if p]
    # A web entry opens its https address in the WebView shell (web-check-shell/) and is named by its id, not by the shell.
    # An APK may also carry an id, so that one app can be checked in several situations.
    key = lambda p: p.get("id") or p["package"]
    apps = [p for p in plan["apps"] if not wanted or key(p) in wanted]
    if not apps or set(wanted) - {key(p) for p in apps}:
        raise ValueError("the plan has no such app: %s" % ",".join(sorted(set(wanted) - {key(p) for p in apps})))
    def check_steps(steps_):
        for s in steps_:
            kind = [k for k in ("see", "tap", "type", "key", "swipe", "shot", "wait") if k in s]
            if len(kind) != 1:
                raise ValueError("a step has exactly one of see/tap/type/key/swipe/shot/wait: %s" % json.dumps(s)[:200])
            k, v = kind[0], s[kind[0]]
            if (k == "type" and not re.fullmatch(r"[A-Za-z0-9 .,@:/-]{1,60}", str(v))) or (k == "key" and v not in KEYS) or (k == "swipe" and v not in ("up", "down")) \
                    or (k == "shot" and not re.fullmatch(r"[a-z0-9-]{1,40}", str(v))) or (k == "wait" and not 0 < int(v) <= 30):
                raise ValueError("step value refused: %s" % json.dumps(s)[:200])
    for p in apps:
        if not PKG_RE.fullmatch(p["package"]) or not SHA_RE.fullmatch(p["sha256"]) or p.get("network", "none") not in ("none", "declared"):
            raise ValueError("plan entry refused: %s" % json.dumps(p)[:200])
        if any(type(p.get(k, False)) is not bool for k in ("netLog", "screenLock")):
            raise ValueError("netLog and screenLock are true or false")
        if type(p.get("stopAfterMs", 1)) is not int or not 0 < p.get("stopAfterMs", 1) <= 10000:
            raise ValueError("stopAfterMs is 1 to 10000")
        if "id" in p and not re.fullmatch(r"[A-Za-z0-9:/._-]{3,120}", p["id"]):
            raise ValueError("entry id refused: %s" % json.dumps(p)[:200])
        if "web" in p and (p["package"] != "network.awai.webcheck" or "id" not in p
                or not re.fullmatch(r"https://[a-z0-9.-]+(/[A-Za-z0-9._/#-]*)?", p["web"]) or any(not re.fullmatch(r"[a-z0-9.-]{4,253}", h) for h in p.get("hosts", []))):
            raise ValueError("web entry refused: %s" % json.dumps(p)[:200])
        if "open" in p and ("web" in p or not re.fullmatch(r"https://[a-z0-9.-]+(/[A-Za-z0-9._/#-]*)?", str(p["open"]))):
            raise ValueError("address to open refused: %s" % json.dumps(p)[:200])
        check_steps(p.get("steps", [])); check_steps(p.get("reopen", []))
        for o in p.get("over", []):
            if "web" in p or not PKG_RE.fullmatch(o["package"]) or not SHA_RE.fullmatch(o["sha256"]):
                raise ValueError("earlier build refused: %s" % json.dumps(o)[:200])
            check_steps(o.get("steps", []))
        if ("carried" in p) != any(o.get("proof") for o in p.get("over", [])):
            raise ValueError("carried goes with an earlier build that saves an entry: %s" % p["package"])
    sh("svc power stayon true"); sh("settings put system screen_off_timeout 1800000")
    sh("cmd locale set-device-locale ja-JP"); wait(2)
    checks["abilist"] = sh("getprop ro.product.cpu.abilist").strip()
    checks["online"] = "VALIDATED" in sh("dumpsys connectivity | grep -m1 VALIDATED")
    def top():
        return sh("dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity:' | head -2").strip()[:300]
    def hits(ns, label):
        want, part = (label[1:], True) if label.startswith("~") else (label, False)
        found = []
        for n in ns:
            vals = [n.get("text") or "", n.get("content-desc") or "", n.get("hint") or ""]
            if any((want in v) if part else (want == v.strip()) for v in vals) and center(n):
                x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds")))
                if x2 > x1 and y2 > y1:
                    found.append(n)
        return found
    def look(tag, label, secs=20):
        end = time.time() + (0 if allow_any else secs)
        while True:
            got = hits(nodes(tag), label)
            if got or time.time() >= end:
                return got
            time.sleep(1.5)
    def app_labels(tag, pkg):
        # A WebView fills the accessibility tree only after the first read, so an empty answer is read again.
        for _ in range(1 if allow_any else 6):
            got = labels([n for n in nodes(tag) if n.get("package") == pkg])
            if got:
                return got
            time.sleep(2)
        return []
    def traffic(uid):
        m = re.search(r"^\s*%s\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$" % uid, sh("dumpsys netstats", timeout=60).split("mAppUidStatsMap", 1)[-1], re.M)
        return [int(v) for v in m.groups()] if m else None
    # The byte counters above hold loopback too: the WebView rule that turns the form service off answers on a closed local
    # port. A firewall counter of the same app counts only packets that leave the device's own interface.
    LEAVING = "OUTPUT %s ! -o lo -m owner --uid-owner %s"
    def leaving(uid):
        n = [re.search(r"^\s*(\d+)\s+\d+\s.*owner UID match %s\b" % uid, sh("%s -w -nvxL OUTPUT" % t), re.M) for t in ("iptables", "ip6tables")]
        return sum(int(m.group(1)) for m in n) if all(n) else None
    def count_leaving(uid, on):
        for t in ("iptables", "ip6tables"):
            sh("%s -w %s %s" % (t, "-I" if on else "-D", LEAVING % ("1" if on else "", uid)))
    PCAP = "/data/local/tmp/app-check.pcap"
    # WebView's own network log. A userdebug device reads this file for every app; the log goes into the app's cache.
    WEBVIEW_FLAGS = "/data/local/tmp/webview-command-line"
    def net_log_on(pkg):
        sh("echo '_ --log-net-log=/data/user/0/%s/cache/awai-net-log.json --net-log-capture-mode=Everything' > %s && chmod 644 %s" % (pkg, WEBVIEW_FLAGS, WEBVIEW_FLAGS))
    def net_log(pkg, name, typed):
        # What WebView asked for: method, address without its query, bytes sent and how it ended. "typedSent" names the texts of
        # the steps that are in the bytes it sent, also as base64 or UTF-16. The whole log stays with the evidence.
        local = os.path.join(ev, name + "-net-log.json")
        if adb("pull", "/data/user/0/%s/cache/awai-net-log.json" % pkg, local, timeout=60)[0] or not os.path.isfile(local):
            return None
        lines = open(local, encoding="utf-8", errors="replace").read().splitlines()
        try:
            const = json.loads(lines[0].rstrip().rstrip(",") + "}")["constants"]
        except (IndexError, KeyError, ValueError):
            return None
        kinds, errors = {v: k for k, v in const["logEventTypes"].items()}, {v: k for k, v in const.get("netError", {}).items()}
        asked, looked, sent = {}, set(), b""
        for l in lines[1:]:
            try:
                e = json.JSONDecoder().raw_decode(l.strip().removeprefix('"events": ['))[0]  # the last line also closes the list
                kind, q, src = kinds.get(e["type"], ""), e.get("params") or {}, e["source"]["id"]
            except (ValueError, KeyError, TypeError):
                continue
            if kind == "URL_REQUEST_START_JOB" and re.match(r"(https?|wss?)://", q.get("url", "")):
                asked[src] = {"method": q.get("method"), "url": q["url"].split("?")[0][:300], "queryBytes": len(q["url"].partition("?")[2])}
                sent += q["url"].encode() + b"\n"
            elif src in asked and q.get("net_error"):
                asked[src]["error"] = errors.get(q["net_error"], str(q["net_error"]))
            elif kind.startswith("HOST_RESOLVER") and q.get("host"):
                looked.add(str(q["host"])[:253])
            if kind in ("SOCKET_BYTES_SENT", "SSL_SOCKET_BYTES_SENT", "UDP_BYTES_SENT") and q.get("bytes"):
                sent += base64.b64decode(q["bytes"]) + b"\n"
        def forms(t):
            raw = t.encode()
            yield from (raw, t.replace(" ", "+").encode(), t.replace(" ", "%20").encode(), t.encode("utf-16-le"))
            # The three ways the text can lie in base64, without the characters that its neighbours change.
            for i in range(3):
                b = base64.b64encode(bytes(i) + raw)[(0, 2, 3)[i]:].rstrip(b"=")
                yield b[:len(b) - 1]
                yield b[:len(b) - 1].replace(b"+", b"-").replace(b"/", b"_")
        return {"requests": list(asked.values())[:60], "looked": sorted(looked), "bytesSent": len(sent), "typedSent": sorted({t for t in typed if any(f in sent for f in forms(t))})}
    def names(tag, seen):
        # The host name from the TLS hello of each connection to an address this app had open. The second list has the names
        # that everybody else on the device connected to in the same time: the system, WebView's own services, other apps.
        local = os.path.join(ev, tag + ".pcap")
        try:
            if adb("pull", PCAP, local, timeout=60)[0] or not os.path.isfile(local):
                return [], []
            d = open(local, "rb").read()
        finally:
            if os.path.isfile(local):
                os.remove(local)
        if len(d) < 24:
            return [], []
        mine = {socket.inet_ntoa(bytes.fromhex(x.split(":")[0][-8:])[::-1]) for x in seen}
        head, at, found = {1: 14, 113: 16, 276: 20}.get(struct.unpack("<I", d[20:24])[0]), 24, (set(), set())
        while head and at + 16 <= len(d):
            size = struct.unpack("<I", d[at + 8:at + 12])[0]
            ip, at = d[at + 16 + head:at + 16 + size], at + 16 + size
            if len(ip) < 20 or ip[0] >> 4 != 4:
                continue
            for m in re.finditer(rb"\x00\x00(..)(..)\x00(..)([a-z0-9.-]{4,253})", ip, re.S):
                n = int.from_bytes(m[3], "big")
                if int.from_bytes(m[2], "big") == n + 3 and int.from_bytes(m[1], "big") == n + 5 and n <= len(m[4]):
                    found[socket.inet_ntoa(ip[16:20]) not in mine].add(m[4][:n].decode())
        return sorted(found[0]), sorted(found[1])
    def sockets(uid, seen):
        # Fields of /proc/net/tcp*: remote address in column 3, uid in column 8. The all-zero address is a listener.
        for l in sh("cat /proc/net/tcp /proc/net/tcp6 /proc/net/udp /proc/net/udp6 2>/dev/null").splitlines():
            f = l.split()
            if len(f) > 8 and f[7] == uid and not re.match(r"^0+:", f[2]):
                seen.add(f[2])
    def start(comp, url=None, view=None):
        text = sh("am start -W -n " + shlex.quote(comp) + (" -d " + shlex.quote(url) if url else "") + (" -a android.intent.action.VIEW -d " + shlex.quote(view) if view else ""), timeout=90)
        ms = re.search(r"TotalTime: (\d+)", text)
        return int(ms.group(1)) if ms else None
    def web_log(secs):
        # What the shell saw, one JSON object per line. The page is ready when it was measured twice after it finished and does not say that it is still loading.
        end = time.time() + (0 if allow_any else secs)
        while True:
            seen_ = []
            for l in sh("logcat -d -s awai-webcheck:I -v raw").splitlines():
                try:
                    seen_.append(json.loads(l))
                except ValueError:
                    pass
            facts_ = [e["facts"] for e in seen_ if e.get("event") == "facts"]
            if len(facts_) >= 2 and not facts_[-1].get("loading") or time.time() >= end:
                return seen_
            time.sleep(2)
    def web_result(p, r, log):
        of = lambda name: [e for e in log if e.get("event") == name]
        facts = (of("facts") or [{"facts": None}])[-1]["facts"]
        own = p["web"].split("/")[2]
        hosts_ = sorted({e["host"] for e in of("request")})
        short = lambda es: [{k: v for k, v in e.items() if k != "event"} for e in es][:10]
        r["web"] = {"url": p["web"], "loaded": bool(of("finished")) and not any(e.get("main") for e in of("load-error") + of("http-error")), "facts": facts, "hosts": hosts_,
            "undeclaredHosts": sorted(set(hosts_) - {own} - set(p.get("hosts", []))), "loadErrors": short(of("load-error") + of("http-error")), "consoleErrors": short(of("console-error"))}
        w, bad_ = r["web"], r["problems"].append
        if not w["loaded"] or not facts:
            bad_("page-did-not-load"); return
        if facts["text"] < 20 and not facts["fields"] + facts["buttons"]:
            bad_("first-screen-empty")
        elif not facts["fields"] + facts["buttons"] and not p.get("steps"):
            bad_("nothing-to-use")
        if facts.get("loading"):
            bad_("still-loading")
        if w["consoleErrors"] or w["loadErrors"]:
            bad_("page-errors")
        if w["undeclaredHosts"]:
            bad_("undeclared-hosts")
    tapped, locked = [0.0], [False]
    def do(tag, steps_, uid, seen):
        for i, s in enumerate(steps_):
            name = "%s-%d" % (tag, i)
            if "wait" in s:
                wait(int(s["wait"]))
            elif "shot" in s:
                capture(tag + "-" + s["shot"], 1); r["labels"][s["shot"]] = app_labels(tag + "-" + s["shot"], r["package"])[:60]
            elif "key" in s:
                sh("input keyevent " + KEYS[s["key"]]); wait(1)
            elif "swipe" in s:
                sh("input swipe 960 760 960 300 400" if s["swipe"] == "up" else "input swipe 960 300 960 760 400"); wait(1)
            elif "type" in s:
                if s.get("into"):
                    got = look(name, s["into"])
                    if not got:
                        return "no field: " + s["into"]
                    sh("input tap %d %d" % center(got[-1] if s.get("pick") == "last" else got[0])); wait(1)
                sh("input text " + shlex.quote(str(s["type"]).replace(" ", "%s"))); wait(1)
            else:
                label = s.get("tap") or s["see"]
                got = look(name, label, int(s.get("secs", 20)))
                if not got:
                    if s.get("optional"):
                        continue
                    return "not on screen: " + label
                if "tap" in s:
                    sh("input tap %d %d" % center(got[-1] if s.get("pick") == "last" else got[0]))
                    tapped[0] = time.time()
                    # No pause after the last step: the forced stop must come right after the app shows the save.
                    if s is not steps_[-1]:
                        wait(1.5)
            sockets(uid, seen)
        return None
    def launcher(pkg):
        line = re.compile(r"^\s*(%s/[A-Za-z0-9_.$]+)\s*$" % re.escape(pkg), re.M)
        for cmd_ in ("query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER", "resolve-activity --brief " + pkg):
            got = line.findall(sh("cmd package " + cmd_))
            if got:
                return got[0]
        return None
    def version(pkg):
        return int((re.search(r"versionCode=(\d+)", sh("dumpsys package " + pkg)) or [0, 0])[1])
    def earlier(tag, i, o):
        # One earlier build, installed over what is there, started, used and stopped. Returns what it did.
        apk, name, e = os.path.join(apk_dir, o["sha256"] + ".apk"), "%s-over-%d" % (tag, i), {"package": o["package"], "sha256": o["sha256"], "ok": False}
        if not os.path.isfile(apk) or sha256_file(apk) != o["sha256"]:
            e["error"] = "apk missing or changed"; return e
        rc, text = adb("install", "-r", apk, timeout=600)
        e["versionCode"], comp = version(o["package"]), launcher(o["package"])
        if rc or not comp:
            e["error"] = text.strip()[-200:]; return e
        start(comp); wait(6)
        e["stoppedAt"] = do(name, o.get("steps", []), "-", set())
        e["ok"] = e["stoppedAt"] is None and (not o.get("proof") or any(not (n.get("class") or "").endswith("EditText") for n in look(name + "-saved", o["proof"])))
        capture(name, 1); e["labels"] = app_labels(name, o["package"])[:60]
        sh("am force-stop " + o["package"])
        return e
    results, installed = [], {}
    for p in apps:
        pkg, tag = p["package"], (re.sub(r"[^a-z0-9]+", "-", p["id"].lower())[-60:].strip("-") if "id" in p else p["package"].split(".", 1)[1].replace(".", "-").replace("_", "-"))
        r = {"package": pkg, "sha256": p["sha256"], "problems": [], "labels": {}}
        if "id" in p:
            r["id"] = p["id"]
        results.append(r); tapped[0] = 0.0
        bad = r["problems"].append
        try:
            apk = os.path.join(apk_dir, p["sha256"] + ".apk")
            if not os.path.isfile(apk) or sha256_file(apk) != p["sha256"]:
                bad("apk-missing-or-changed"); continue
            with zipfile.ZipFile(apk) as z:
                r["abis"] = sorted({n.split("/")[1] for n in z.namelist() if n.startswith("lib/") and n.count("/") == 2})
            if p.get("over"):
                r["over"] = [earlier(tag, i, o) for i, o in enumerate(p["over"])]
                if not all(e["ok"] for e in r["over"]):
                    bad("earlier-build-failed"); continue
            # The WebView shell stays installed; its data is cleared before each page.
            rc, text = (0, sh("pm clear " + pkg)) if installed.get(pkg) == p["sha256"] else adb("install", "-r", apk, timeout=600)
            r["install"] = {"rc": rc, "out": text.strip()[-200:]}
            if rc:
                bad("install-failed"); continue
            info = sh("dumpsys package " + pkg)
            uid = (re.search(r"(?:appId|userId)=(\d+)", info) or [None, ""])[1]
            r["versionCode"] = int((re.search(r"versionCode=(\d+)", info) or [0, 0])[1])
            r["internetPermission"] = "android.permission.INTERNET" in info
            comp = launcher(pkg)
            r["activity"] = comp
            if not comp:
                bad("no-launcher-activity"); continue
            if "web" in p:
                installed[pkg] = p["sha256"]
            typed = [str(s["type"]) for s in p.get("steps", []) + p.get("reopen", []) if len(str(s.get("type", ""))) > 5]
            if p.get("screenLock"):
                # The setup of Home ends only on a device with a screen lock.
                sh("locksettings set-pin 4999"); locked[0] = True
            if p.get("netLog"):
                net_log_on(pkg)
            sh("logcat -b all -c"); before, seen = traffic(uid), set(); count_leaving(uid, True)
            sh("nohup tcpdump -i any -U -s 2048 -w %s 'tcp port 443' >/dev/null 2>&1 &" % PCAP); wait(1)
            r["coldStartMs"] = start(comp, p.get("web"), p.get("open"))
            if "web" in p:
                web_result(p, r, web_log(45))
            else:
                wait(6)
            first = capture(tag + "-start", 1)
            r["startLabels"] = app_labels(tag + "-start", pkg)[:60]
            sockets(uid, seen)
            r["inFront"] = pkg in first["top"]
            if not r["inFront"]:
                r["front"] = first["top"]; bad("not-in-front-after-start")
            if "carried" in p:
                r["carriedOver"] = do(tag + "-carried", p.get("reopen", []), uid, seen) is None and bool(look(tag + "-carried", p["carried"]))
                if not r["carriedOver"]:
                    bad("data-lost-on-update")
            if p.get("steps"):
                stopped_at = do(tag, p["steps"], uid, seen)
                r["mainScreenUsed"] = stopped_at is None
                if stopped_at:
                    r["stoppedAt"] = stopped_at; bad("main-screen-step-failed")
                    capture(tag + "-stopped", 1); r["stoppedLabels"] = app_labels(tag + "-stopped", pkg)[:60]
            ready = bool(p.get("steps") and p.get("proof") and not r.get("stoppedAt"))
            if ready and "stopAfterMs" in p:
                # Reading the screen takes seconds. A fixed delay reaches earlier than that; it proves a loss only next to
                # another build of the same app that keeps the entry at the same delay.
                r["stopAfterMs"] = p["stopAfterMs"]; time.sleep(0 if allow_any else max(0, tapped[0] + p["stopAfterMs"] / 1000 - time.time()))
            elif ready:
                # The app has to show the entry itself, outside the field it was typed into. Stopping it before that would
                # only test whether a tap is handled in no time, not whether data shown as saved is kept.
                shown = [n for n in look(tag + "-saved", p["proof"]) if not (n.get("class") or "").endswith("EditText")]
                end = time.time() + (0 if allow_any else 20)
                while not shown and time.time() < end:
                    shown = [n for n in look(tag + "-saved", p["proof"], 1) if not (n.get("class") or "").endswith("EditText")]
                r["savedShown"] = bool(shown)
                if shown and tapped[0]:
                    r["savedShownMs"] = int((time.time() - tapped[0]) * 1000)
                if not shown:
                    bad("save-not-shown"); capture(tag + "-unsaved", 1); r["unsavedLabels"] = app_labels(tag + "-unsaved", pkg)[:60]
            if p.get("netLog"):
                r["webLog"] = [net_log(pkg, tag, typed)]
            sh("am force-stop " + pkg)
            r["warmRestartMs"] = start(comp, p.get("web"), p.get("open")); wait(4)
            if r.get("savedShown") or "stopAfterMs" in r:
                back = do(tag + "-again", p.get("reopen", []), uid, seen)
                r["dataFoundAgain"] = back is None and bool(look(tag + "-proof", p["proof"]))
                if not r["dataFoundAgain"]:
                    r["reopenStoppedAt"] = back; bad("saved-data-not-found-after-forced-stop")
            capture(tag + "-again", 1)
            r["againLabels"] = app_labels(tag + "-again", pkg)[:60]
            sockets(uid, seen)
            if p.get("netLog"):
                r["webLog"].append(net_log(pkg, tag + "-again", typed)); sh("rm -f " + WEBVIEW_FLAGS)
                if None in r["webLog"]:
                    bad("no-web-log")
            after, left = traffic(uid), leaving(uid); count_leaving(uid, False); sh("pkill -INT tcpdump"); wait(1)
            hosts_seen = names(tag, seen) if "web" not in p else ([], [])
            r["network"] = {"uid": uid, "bytesBefore": before, "bytesAfter": after, "packetsLeft": left, "remotes": sorted(seen)[:20], "hosts": hosts_seen[0][:20] if "web" not in p else [], "otherHosts": hosts_seen[1][:20] if "web" not in p else [], "guestOnline": checks["online"], "expected": p.get("network", "none")}
            if "web" not in p and p.get("network", "none") == "none" and (seen or (left if left is not None else after and after != before)):
                bad("unexpected-network")
                with open(os.path.join(ev, tag + "-network.txt"), "w") as f:
                    f.write(sh("dumpsys dnsresolver", timeout=60)[-40000:] + sh("logcat -d -b main,system,events | grep -iE 'cr_|chromium|webview|dns|connect|%s'" % uid, timeout=120)[-40000:])
            crash = sh("logcat -b crash -d", timeout=120)
            r["crashes"], r["anrs"] = len(re.findall(r"Process: %s\b|>>> %s <<<" % (re.escape(pkg), re.escape(pkg)), crash)), sh("logcat -d -b system,main", timeout=180).count("ANR in " + pkg)
            if r["crashes"] or r["anrs"]:
                open(os.path.join(ev, tag + "-crash.txt"), "w").write(crash[-60000:]); bad("no-x86-64-code" if r["abis"] and "x86_64" not in r["abis"] else "crashed-or-not-responding")
            # The next app starts on a clean device: no dialog left over this one, and none of its data.
            for b in hits(nodes(tag + "-left"), "OK")[:1]:
                if r["crashes"]:
                    sh("input tap %d %d" % center(b))
            sh("am force-stop " + pkg)
            if "web" not in p:
                adb("uninstall", pkg, timeout=120)
        except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
            r["error"] = str(exc)[-400:]; bad("check-stopped")
        finally:
            # Also after a failure: no earlier build or its data may be there for the next app.
            if locked[0]:
                sh("locksettings clear --old 4999"); locked[0] = False
            for old in sorted({o["package"] for o in p.get("over", [])}):
                sh("am force-stop " + old); adb("uninstall", old, timeout=120)
            r["complete"] = not r["problems"] and bool(r.get("mainScreenUsed") or ("web" in p and not p.get("steps"))) and r.get("dataFoundAgain") is not False
            open(os.path.join(ev, "results.json"), "w").write(json.dumps({"schema": "awai.app-check.v1", "date": time.strftime("%Y-%m-%d", time.gmtime()), "product": checks.get("product"), "bootCompleted": checks.get("bootCompleted"), "apps": results}, ensure_ascii=False, indent=1))
    checks["apps"] = results
    # The check itself worked when every app has a result; an app's own failure is in its result, not hidden here.
    out = {"ok": True, "checks": checks, "steps": steps}
` + CF_QA_TAIL;

/**
 * cuttlefish-storage-check (as gad, cvd groups; AWAI-4117): does an app keep its data in the storage host of Awai Drive, and
 * does it come back on another device? Two runs on two disposable development Cuttlefish. role=write: Memo saves a note, both
 * apps are killed with SIGKILL and the note is read again; another app with the same signer and one with another signer
 * try to reach it; a backup is written; an older volume, an older copy of all of Drive and changed blocks are put in
 * place and must be refused with a sentence. role=restore: a fresh device refuses a changed backup and wrong keys, then
 * restores the note. "carry" holds the backup and the key between the runs. Notes and keys are made up in this step;
 * the key is removed from the evidence. Device commands are fixed strings here; no parameter reaches the device.
 * role=sync-write and sync-restore: the same question for the sync with yataverse.com. The device reaches it only through a
 * relay in this step, which names a Worker version that serves the one test account of "carry" and can break, lose or
 * change an answer.
 */
export const CUTTLEFISH_STORAGE_CHECK_STEP = CF_QA_HEAD + String.raw`    import http.client, http.server, threading
    PKGS = {"drive": "network.awai.hozon", "memo": "network.awai.memo", "probe": "network.awai.storageprobe", "itonami": "network.itonami.app"}
    DRIVE, MEMO, PROBE, ITONAMI = PKGS["drive"], PKGS["memo"], PKGS["probe"], PKGS["itonami"]
    HOST, SEEN = "/data/user/0/%s/no_backup/drive-host-v1" % DRIVE, "/data/user/0/%s/no_backup/storage-seen.v1.json" % MEMO
    KEY_RE = re.compile(r"\b(?:[0-9A-HJKMNP-TV-Z]{4}-){13}[0-9A-HJKMNP-TV-Z]{4}\b")
    NOTE, SECOND = "Storage check 4117", "Second note 4117"
    role, carry = a["role"], host_path(a["carry"], "carry")
    apks = {}
    for name in ("drive", "itonami") if role == "bot" else ("drive", "memo", "probe", "foreign"):
        apks[name] = host_path(a[name + "Apk"], name + "Apk")
        if sha256_file(apks[name]) != a[name + "Sha256"]:
            raise ValueError("%s APK does not match its expected digest" % name)
    if role not in ("write", "restore", "sync-write", "sync-restore", "bot") or not os.path.isdir(carry):
        raise ValueError("role is write, restore, sync-write, sync-restore or bot, and carry is a directory")
    syncing = role.startswith("sync-")
    if syncing and not a.get("serverVersion"):
        raise ValueError("a sync role needs serverVersion")
    wait = lambda secs: time.sleep(0 if allow_any else secs)
    results = checks["storage"] = []
    def note(what, ok, **more):
        results.append(dict({"check": what, "ok": bool(ok)}, **more))
    sh("svc power stayon true"); sh("settings put system screen_off_timeout 1800000")
    sh("cmd locale set-device-locale ja-JP"); wait(2)
    def install(name):
        rc, text = adb("install", "-r", apks[name], timeout=600)
        if rc:
            raise RuntimeError("install %s: %s" % (name, text.strip()[-300:]))
    def seen_labels(tag):
        return labels([n for n in nodes(tag) if n.get("package") in (MEMO, DRIVE, ITONAMI, "com.android.documentsui", "com.google.android.documentsui")])
    def hits(tag, label):
        want, part = (label[1:], True) if label.startswith("~") else (label, False)
        out_ = []
        for n in nodes(tag):
            vals = [n.get("text") or "", n.get("content-desc") or "", n.get("hint") or ""]
            if center(n) and any((want in v) if part else (want == v.strip()) for v in vals):
                x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds")))
                if x2 > x1 and y2 > y1:
                    out_.append(n)
        return out_
    def look(tag, label, secs=25):
        end = time.time() + (0 if allow_any else secs)
        while True:
            got = hits(tag, label)
            if got or time.time() >= end:
                return got
            time.sleep(1)
    def scroll_to(tag, label):
        for i in range(5):
            got = look(tag, label, 6 if i == 0 else 2)
            if got:
                return got
            sh("input swipe 960 760 960 300 400"); wait(1)
        raise RuntimeError("not on screen: %s; there is: %s" % (label, json.dumps(seen_labels(tag + "-missing"), ensure_ascii=False)[:900]))
    def tap(tag, label, last=False):
        got = scroll_to(tag, label)
        sh("input tap %d %d" % center(got[-1] if last else got[0])); wait(1.5)
    def fill(tag, label, text):
        # A web page gives the label and its field as two nodes: the field is the first one at or below the label.
        got = scroll_to(tag, label)
        top = lambda n: int(re.findall(r"\d+", n.get("bounds"))[1])
        edits = [n for n in nodes(tag) if (n.get("class") or "").endswith("EditText") and center(n)]
        field = [n for n in got if n in edits] or sorted((n for n in edits if top(n) >= top(got[-1])), key=top)[:1] or got
        sh("input tap %d %d" % center(field[0])); wait(1)
        sh("input keycombination 113 29"); sh("input keyevent KEYCODE_DEL")
        sh("input text " + text.replace(" ", "%s")); wait(1)
        # Back closes the keyboard, but without a keyboard it would close the dialog.
        if "mInputShown=true" in sh("dumpsys input_method | grep mInputShown"):
            sh("input keyevent KEYCODE_BACK"); wait(1)
    def stop_all():
        # SIGKILL to both apps and the storage host process: no save hook of an app runs.
        sh("for p in $(pgrep -f '^(%s|%s|%s)'); do kill -9 $p; done" % tuple(p.replace(".", "[.]") for p in (MEMO, DRIVE, ITONAMI)))
        for p in (MEMO, DRIVE, ITONAMI):
            sh("am force-stop " + p)
    def open_memo(tag):
        sh("am start -W -n %s/.MainActivity" % MEMO, timeout=90); wait(5)
        capture(tag, 1)
    def memo_shows(tag, *wanted):
        # The note itself, not a field that is being typed into.
        return all(any(not (n.get("class") or "").endswith("EditText") for n in look(tag, "~" + w)) for w in wanted)
    def refused(what, tag, *sentences):
        open_memo(tag)
        text = " ".join(seen_labels(tag + "-labels"))
        for _ in range(0 if allow_any else 6):
            if any(s in text for s in sentences):
                break
            wait(2); text = " ".join(seen_labels(tag + "-labels"))
        said = [s for s in sentences if s in text]
        note(what, bool(said) and NOTE not in text, sentence=said[:1], screen=text[:500])
    def write_note(tag, text, first):
        if first:
            tap(tag + "-new", "新しいメモ", last=True)
        tap(tag + "-edit", "編集"); fill(tag + "-body", "メモの内容", text); tap(tag + "-save", "保存する")
        at = time.time()
        if not memo_shows(tag + "-shown", text):
            raise RuntimeError("the save is not shown: %s" % json.dumps(seen_labels(tag + "-notsaved"), ensure_ascii=False)[:600])
        return at
    def probe(name, extra=""):
        install(name); sh("logcat -c")
        sh("am start -W -n %s/.ProbeActivity %s" % (PROBE, extra), timeout=60)
        end, line = time.time() + (0 if allow_any else 30), ""
        while True:
            m = re.search(r"AwaiStorageProbe\S*\s*:\s*(\{.*\})", sh("logcat -d -s AwaiStorageProbe:I"))
            if m or time.time() >= end:
                break
            time.sleep(1)
        adb("uninstall", PROBE, timeout=120)
        return json.loads(m.group(1)) if m else {}
    def shown_key(tag):
        found = None
        for _ in range(6):
            for n in nodes(tag + "-shown"):
                found = found or KEY_RE.search((n.get("text") or "") + " " + (n.get("content-desc") or ""))
            if found:
                break
            sh("input swipe 960 760 960 500 300"); wait(1)
        note("the recovery key is shown on request", bool(found))
        with open(os.path.join(carry, "key"), "w") as f:
            f.write(found.group(0) if found else "no key was shown")
        return found.group(0) if found else "no key was shown"
    raw = bytes([1] * 32); raw += hashlib.sha256(b"awai-recovery-key/v1" + raw).digest()[:3]
    digits = "".join("0123456789ABCDEFGHJKMNPQRSTVWXYZ"[int.from_bytes(raw, "big") >> (275 - 5 * i) & 31] for i in range(56))
    foreign_key = "-".join(digits[i:i + 4] for i in range(0, 56, 4))
    # ---- the sync roles: every request of Drive goes through this relay, which can break, drop or change it.
    THIRD, FOURTH, FIFTH, LATER, OTHER = "Third note 4117", "Fourth note 4117", "Fifth note 4117", "From the newer device", "From the older device"
    secrets_ = [w.encode() for w in (NOTE, SECOND, THIRD, FOURTH, FIFTH, LATER, OTHER, "network.awai.memo", "ontology-journal")]
    relay = {"version": a.get("serverVersion"), "down": False, "cut": None, "fault": None, "lose": False, "log": [], "leaks": 0, "refused": 0}
    class Relay(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def log_message(self, *_):
            pass
        def hang_up(self):
            relay["refused"] += 1; self.close_connection = True
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        def go(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if relay["down"] or relay["cut"] == 0:
                return self.hang_up()
            if relay["cut"]:
                relay["cut"] -= 1
            sent = self.path.encode() + b"\n" + str(self.headers).encode() + b"\n" + body
            relay["leaks"] += any(w in sent for w in secrets_)
            c = http.client.HTTPSConnection("yataverse.com", timeout=80)
            try:
                headers = {k: self.headers[k] for k in ("Awai-Volume-Auth", "Content-Type", "User-Agent") if self.headers[k]}
                headers["Cloudflare-Workers-Version-Overrides"] = 'yataverse-bytes="%s"' % relay["version"]
                c.request(self.command, self.path, body or None, headers)
                r = c.getresponse(); status, out_ = r.status, r.read()
            except OSError as exc:
                status, out_ = 599, str(exc)[:80].encode()
            finally:
                c.close()
            what = self.path.split("/", 5)[-1]
            entry = {"at": round(time.time(), 1), "method": self.command, "what": what, "status": status, "sent": len(body), "got": len(out_)}
            if status >= 400 or what in ("usage", "commits"):
                entry["answer"] = out_[:160].decode("utf-8", "replace")
            relay["log"].append(entry)
            if status == 599 or (relay["lose"] and self.command == "POST"):
                relay["lose"] = False
                return self.hang_up()
            if relay["fault"] and status == 200 and self.command == "GET" and what.startswith("objects/") and not out_.startswith(b'{"'):
                entry["fault"] = relay["fault"]
                if relay["fault"] == "missing":
                    status, out_ = 404, b'{"error":"object-not-found"}'
                else:
                    out_ = out_[:len(out_) // 2] + bytes([out_[len(out_) // 2] ^ 1]) + out_[len(out_) // 2 + 1:]
            self.send_response(status); self.send_header("Content-Length", str(len(out_))); self.end_headers(); self.wfile.write(out_)
        do_GET = do_PUT = do_POST = go
    def plan(n):
        # An event that changes the limit of the test account, signed before this step by the test issuer.
        body = open(os.path.join(carry, "plan-%d.json" % n), "rb").read()
        c = http.client.HTTPSConnection("yataverse.com", timeout=80)
        c.request("POST", "/awai-drive/v1/volumes/%s/plans" % json.loads(body)["volume"], body, {"User-Agent": "awai-drive", "Content-Type": "application/json", "Cloudflare-Workers-Version-Overrides": 'yataverse-bytes="%s"' % relay["version"]})
        r = c.getresponse(); got = (r.status, r.read()[:200].decode("utf-8", "replace")); c.close(); time.sleep(11)
        checks.setdefault("plans", []).append([n, *got])
        return got
    def until(test, secs):
        end = time.time() + (0 if allow_any else secs)
        while not test() and time.time() < end:
            time.sleep(1)
        return test()
    stored = lambda: [e for e in relay["log"] if e["method"] == "POST" and e["status"] == 201]
    puts = lambda: len([e for e in relay["log"] if e["method"] == "PUT"])
    def open_drive(tag):
        sh("am start -W -n %s/.MainActivity" % DRIVE, timeout=90); wait(5)
        tap(tag + "-tab", "端末", last=True)
        if not look(tag + "-card", "アプリのデータの同期", 20):
            raise RuntimeError("Drive does not offer the sync: %s" % json.dumps(seen_labels(tag + "-nocard"), ensure_ascii=False)[:600])
    def sync_says(what, tag, sentence, press="今すぐ同期", secs=150):
        if press:
            tap(tag + "-press", press)
        # The sentence of the run before stays until the new run has ended, and the buttons move with it.
        for _ in range(0 if allow_any else 100):
            if not hits(tag + "-busy", "~同期しています…"):
                break
            time.sleep(1.5)
        got = bool(look(tag + "-said", sentence, secs)); capture(tag, 0)
        note(what, got, **({} if got else {"screen": " ".join(seen_labels(tag + "-screen"))[:600]}))
        return got
    def type_account(tag, text):
        fill(tag + "-key", "アカウントキー", text); tap(tag + "-agree", "同意して始める")
    if syncing:
        account = open(os.path.join(carry, "account-key")).read().strip()
        if not KEY_RE.fullmatch(account):
            raise ValueError("carry has no account key")
        secrets_.append(account.encode())
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Relay); server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        port = server.server_address[1]
        rc, text = adb("reverse", "tcp:%d" % port, "tcp:%d" % port)
        sh("settings put global awai_drive_volume_origin http://127.0.0.1:%d" % port)
    sh("logcat -b all -c")
    if role != "bot":
        # Both orders of installation must give Memo its permission: a permission can be defined after it was asked for.
        for name in (("memo", "drive") if role.endswith("write") else ("drive", "memo")):
            install(name)
        perm = sh("dumpsys package %s | grep 'HOST_IPC: granted'" % MEMO)
        note("memo may use the storage host, installed %s it" % ("before" if role.endswith("write") else "after"), "granted=true" in perm)
        open_memo("01-start")
    if role == "bot":
        # The timer of a bot in Itonami. "paused" and "on" are read from the button of the first timer.
        own = "/data/user/0/%s/itonami-store.sealed" % ITONAMI
        def timers(tag):
            sh("am start -W -n %s/.MainActivity" % ITONAMI, timeout=90); wait(8)
            tap(tag + "-nav", "オートメーション"); capture(tag, 1)
            scroll_to(tag + "-list", "~Watch PR")
            return "paused" if look(tag + "-state", "有効化", 4) else "on" if look(tag + "-state", "一時停止", 4) else "unknown"
        def switch(tag, press, then):
            tap(tag + "-press", press); wait(1)
            sure = look(tag + "-sure", "実行を確定", 4) or look(tag + "-sure", "確定", 2)
            if sure:
                sh("input tap %d %d" % center(sure[-1]))
            return bool(look(tag + "-then", then, 20))
        install("itonami")
        note("the bot's timer is on at the start", timers("01") == "on")
        note("it can be paused", switch("02", "一時停止", "有効化"))
        note("without Drive the change is in Itonami's own file", own in sh("ls " + own))
        before = sh("sha256sum " + own).split(" ")[0]
        stop_all(); install("drive")
        note("Itonami may use the storage host, installed after it", "granted=true" in sh("dumpsys package %s | grep 'HOST_IPC: granted'" % ITONAMI))
        note("the timer is still paused with Drive", timers("03") == "paused")
        note("it can be switched on again", switch("04", "有効化", "一時停止"))
        note("the change is not in Itonami's own file any more", before == sh("sha256sum " + own).split(" ")[0])
        files = [l.split(None, 1) for l in sh("find %s -type f -exec stat -c '%%s %%n' {} +" % HOST).splitlines()]
        checks["volumeFiles"] = files[:40]; note("the storage host of Drive has it", sum(int(f[0]) for f in files) > 4096, bytes=sum(int(f[0]) for f in files))
        for word in ("Watch PR", "auto:watch-pr", "SyachiAutomation"):
            note("Drive holds no readable '%s'" % word, not sh("grep -rl '%s' %s /data/user/0/%s/files 2>/dev/null" % (word, HOST, DRIVE)).strip())
        stop_all(); note("processes are gone after the kill", not sh("pgrep -f '^(%s|%s)'" % (ITONAMI, DRIVE)).strip())
        note("after a restart the timer is on, as only Drive knows it", timers("05") == "on")
        note("it can be paused again", switch("06", "一時停止", "有効化")); stop_all()
        note("the last change is there after SIGKILL", timers("07") == "paused")
        sh("reboot"); wait(20)
        rc, _ = adb("wait-for-device", timeout=300); end = time.time() + (0 if allow_any else 300)
        while sh("getprop sys.boot_completed").strip() != "1" and time.time() < end:
            time.sleep(3)
        adb("root", timeout=60); adb("wait-for-device", timeout=60); wait(10); sh("wm dismiss-keyguard")
        note("the last change is there after a restart of the device", timers("08") == "paused")
        key = "no key in this role"
    elif role == "write":
        write_note("02", NOTE, True)
        stop_all(); note("processes are gone after the kill", not sh("pgrep -f '^(%s|%s)'" % (MEMO, DRIVE)).strip())
        open_memo("03-again"); note("the note is there after the kill", memo_shows("03", NOTE))
        host_files = sh("find %s -type f | sort" % HOST).split()
        note("the storage host of Drive has files", any("/meta/" in f for f in host_files), files=len(host_files))
        plain = sh("grep -rl '%s' %s /data/user/0/%s/files 2>/dev/null" % (NOTE, HOST, DRIVE)).strip()
        note("Drive holds no readable note", not plain, found=plain[:300])
        # Another app with the same signer sees an empty namespace; one with another signer sees nothing at all.
        root = json.loads(sh("cat " + SEEN) or "{}").get("root", "")
        mine = probe("probe", "--es cid " + root)
        note("another app cannot read the namespace of Memo", re.fullmatch(r"01(55|71)1220[0-9a-f]{64}", root) and mine.get("bound") is True and mine.get("head") == "none" and mine.get("members") == 0
             and mine.get("get") == "unauthorized" and mine.get("claimed") == "none" and mine.get("own") == "readable", probe=mine)
        other = probe("foreign", "--es cid " + root)
        note("an app with another signer cannot bind", other.get("bound") is False, probe=other)
        # Recovery key and backup file for the second device. The key belongs to made-up notes and stays out of the evidence.
        sh("am start -W -n %s/.MainActivity" % MEMO); wait(2)
        tap("04-panel", "保存と復旧"); note("the panel says where the notes are", bool(look("04-where", "~Awai Drive に保存しています")))
        tap("05-key", "復旧キーを表示する"); wait(2)
        key = shown_key("05")
        tap("06-hide", "復旧キーを隠す"); tap("06-backup", "バックアップを作る"); wait(4); capture("06-picker", 1)
        save = look("06-save", "保存", 15) or look("06-save", "SAVE", 3) or look("06-save", "Save", 2)
        if not save:
            raise RuntimeError("no save button in the picker: %s" % json.dumps(seen_labels("06-nosave"), ensure_ascii=False)[:600])
        sh("input tap %d %d" % center(save[-1]))
        note("Memo says that the backup is saved", bool(look("07-saved", "~バックアップを保存しました", 30)))
        where = sh("find /data/media/0 -name 'memo.awai-backup*' -type f").split()
        note("the backup file exists", len(where) == 1)
        rc, _ = adb("pull", where[0] if where else "/none", os.path.join(carry, "backup"), timeout=60)
        body = open(os.path.join(carry, "backup"), "rb").read() if not rc else b""
        note("the backup is not readable without the key", len(body) > 0 and NOTE.encode() not in body and key.encode() not in body, bytes=len(body), sha256=hashlib.sha256(body).hexdigest())
        # An older volume, then an older copy of everything Drive has.
        stop_all(); sh("rm -rf /data/local/tmp/sc; mkdir /data/local/tmp/sc; cp -a %s /data/local/tmp/sc/old" % HOST)
        open_memo("08-second"); write_note("08", SECOND, False); stop_all()
        sh("cp -a %s /data/local/tmp/sc/new" % HOST)
        def put_back(frm, *parts):
            for part in parts or ("",):
                sh("rm -rf %s/%s && cp -a /data/local/tmp/sc/%s/%s %s/%s" % (HOST, part, frm, part, HOST, part) if part else "rm -rf %s && cp -a /data/local/tmp/sc/%s %s" % (HOST, frm, HOST))
            sh("restorecon -R " + HOST)
        put_back("old", "meta", "pack")
        refused("an older volume is refused by the storage host", "09-older-volume", "保存先で問題が見つかった")
        stop_all(); put_back("old")
        refused("an older copy of all of Drive is refused by Memo", "10-older-drive", "前に見た内容より古く")
        stop_all(); put_back("new")
        segments = [l.split(None, 1) for l in sh("cd %s && find meta pack -type f -size +0 -exec stat -c '%%s %%n' {} +" % HOST).splitlines() if re.search(r"(wal|seg|pack)", l)]
        checks["volumeFiles"] = segments[:40]
        changed = 0
        for size, name in segments:
            # One bit in each block of every file that can hold note data; nothing else changes.
            path, size = "%s/%s" % (HOST, name.strip()), int(size)
            for at in range(min(200, size // 2), size, 4096):
                byte = sh("dd if='%s' bs=1 skip=%d count=1 2>/dev/null | od -An -tu1" % (path, at)).strip()
                if byte.isdigit():
                    sh("printf '\\x%02x' | dd of='%s' bs=1 seek=%d count=1 conv=notrunc 2>/dev/null" % (int(byte) ^ 1, path, at)); changed += 1
        refused("changed blocks are refused (%d bits)" % changed, "11-changed", "壊れているか、書き換えられています", "保存先で問題が見つかった", "前に見た内容より古く")
        stop_all(); put_back("new")
        open_memo("12-back"); note("with the right files the notes are back", memo_shows("12", SECOND))
    elif role == "sync-write":
        note("a plan event sets the limit of the account", plan(1)[0] == 201)
        write_note("02", NOTE, True); wait(8)
        note("nothing is sent before the person agrees", not relay["log"])
        open_drive("03"); tap("03-start", "同期を始める"); capture("03-consent", 1)
        note("the dialog says what goes out, to whom, and that it can be stopped", all(look("03-words", "~" + w, 5) for w in ("yataverse.com に送ります", "アプリの名前と内容は分かりません", "いつでも止められます")))
        tap("03-cancel", "キャンセル"); wait(5); note("nothing is sent after a cancel", not relay["log"])
        # An account that the server does not have on its list.
        tap("04-start", "同期を始める"); tap("04-agree", "同意して始める")
        if look("04-key", "閉じる", 60):
            tap("04-close", "閉じる")
        sync_says("an account that is not on the list is told so", "04-new", "~このアカウントでは、まだ同期を使えません", press=None)
        note("no data went out for it", puts() == 0 and not stored())
        stop_all(); sh("rm -rf /data/user/0/%s/no_backup/drive-sync-v1" % DRIVE)
        open_drive("05"); tap("05-start", "同期を始める"); tap("05-existing", "~別の端末のアカウントキーを入力する")
        type_account("05-typo", ("0000-" * 14)[:-1]); note("a mistyped account key is refused", bool(look("05-said", "~入力の間違い", 30)))
        type_account("05", account); sync_says("the notes are sent", "05-sent", "~送信済み", press=None)
        note("one commit is on the server", until(lambda: len(stored()) == 1, 5))
        sh("am start -W -n %s/.MainActivity" % MEMO); wait(2)
        tap("06-panel", "保存と復旧"); tap("06-key", "復旧キーを表示する"); wait(2); key = shown_key("06"); secrets_.append(key.encode())
        tap("06-hide", "復旧キーを隠す")
        open_memo("07-second"); write_note("07", SECOND, True); at = time.time(); sh("input keyevent KEYCODE_HOME")
        sent = until(lambda: len(stored()) == 2, 180); checks["job"] = sh("dumpsys jobscheduler %s | grep -E 'JOB #|Required|Satisfied|Unsatisfied' | head -12" % DRIVE)
        note("a save is sent without opening Drive", sent, seconds=round(stored()[-1]["at"] - at) if sent else None)
        relay["down"] = True
        open_memo("08-offline"); write_note("08", THIRD, True)
        open_drive("08-drive"); sync_says("without a network Drive says that it is not sent, and saved here", "08-said", "~つながらないため")
        relay["cut"], relay["down"] = 4, False
        sync_says("a connection that breaks in the middle is said", "09-cut", "~つながらないため"); note("the break came after something was sent", relay["refused"] > 0 and relay["cut"] == 0)
        note("a broken sync has made no commit", len(stored()) == 2)
        relay["cut"], relay["lose"] = None, True
        sync_says("a lost answer is not taken for a success", "10-lost", "~つながらないため")
        sync_says("the next run finds the commit that had arrived", "10-found", "~送信済み"); note("it was committed once", len(stored()) == 3)
        early = plan(3); note("a plan event that comes too early is refused", early[0] == 409 and "plan-event-early" in early[1])
        note("the plan ends, and the same event twice changes nothing", (plan(2)[0], plan(2)[0]) == (201, 200))
        open_memo("11-limit"); write_note("11", FOURTH, True); before = puts()
        open_drive("11-drive"); sync_says("above the limit Drive says so", "11-said", "~上限を超える")
        note("nothing was sent above the limit", len(stored()) == 3 and puts() == before)
        note("the limit is raised again", plan(3)[0] == 201)
        sync_says("with a higher limit it goes on", "12-more", "~送信済み"); note("the note above the limit is on the server", len(stored()) == 4)
        tap("13-stop", "同期を止める"); tap("13-sure", "止める"); note("Drive says that nothing is sent any more", bool(look("13-off", "~今は何も送っていません", 30)))
        before = (len(relay["log"]), relay["refused"])
        open_memo("13-memo"); write_note("13", FIFTH, True); wait(60)
        note("after the withdrawal there is no request", before == (len(relay["log"]), relay["refused"]))
        open_drive("14"); tap("14-start", "同期を始める"); tap("14-agree", "同意して始める")
        sync_says("after a new consent it goes on with the same account", "14-sent", "~送信済み", press=None); note("everything is on the server", len(stored()) == 5)
        stop_all(); open_memo("15-end"); note("the first device has all its notes", memo_shows("15", FIFTH))
    elif role == "sync-restore":
        key = open(os.path.join(carry, "key")).read().strip(); secrets_.append(key.encode())
        note("the second device starts without the notes", not look("01-none", "~4117", 3))
        relay["fault"] = "missing"
        open_drive("02"); tap("02-start", "同期を始める"); tap("02-existing", "~別の端末のアカウントキーを入力する"); type_account("02", account)
        sync_says("a missing block is said", "02-missing", "~見つかりません", press=None)
        relay["fault"] = "changed"
        sync_says("a changed block is said", "03-changed", "~壊れているか、書き換えられています")
        relay["fault"], relay["cut"] = None, 2
        sync_says("a break while restoring is said", "04-cut", "~つながらないため"); relay["cut"] = None
        stop_all(); open_memo("04-memo"); note("none of these left anything behind", bool(look("04-empty", "~メモはまだありません", 20)))
        open_drive("05"); sync_says("the data comes back", "05-back", "~送信済み")
        stop_all(); open_memo("06"); note("without the recovery key Memo shows nothing", bool(look("06-asks", "復旧キーで開く", 30)) and not hits("06-hidden", "~4117"))
        fill("06-foreign", "復旧キー", foreign_key); tap("06-go", "復旧キーで開く"); note("the key of somebody else opens nothing", bool(look("06-said", "~復旧キーが違います")))
        fill("07-key", "復旧キー", key); tap("07-go", "復旧キーで開く"); wait(5); capture("07-open", 1)
        note("every note of the lost device is here", all(scroll_to("07-" + str(i), "~" + w) for i, w in enumerate((FIFTH, FOURTH, THIRD, SECOND, NOTE))))
        # Two writers. The state of now is kept, the device goes on and syncs, and then the kept state is put back:
        # that is a second device of the same person which was away in the meantime.
        kept = [(p, "/data/local/tmp/sc/%d" % i) for i, p in enumerate("/data/user/0/%s/%s" % p for p in ((DRIVE, "no_backup"), (MEMO, "no_backup"), (MEMO, "app_webview")))]
        stop_all(); sh("rm -rf /data/local/tmp/sc; mkdir /data/local/tmp/sc")
        for live, copy in kept:
            sh("cp -a %s %s" % (live, copy))
        open_memo("08"); write_note("08", LATER, True); open_drive("08-drive"); sync_says("the second device sends its own note", "08-sent", "~送信済み")
        first = stored()[:1]; note("it went on from the commit of the lost device", allow_any or (len(first) == 1 and '"baseEpoch":5,"epoch":6' in first[0]["answer"]))
        stop_all()
        for live, copy in kept:
            sh("rm -rf %s && cp -a %s %s && restorecon -R %s" % (live, copy, live, live))
        open_memo("09"); note("the device that was away does not have it", bool(look("09-has", "~" + FIFTH, 20)) and not hits("09-not", "~" + LATER))
        before = (puts(), len(stored())); write_note("09", OTHER, True)
        open_drive("10"); sync_says("it is told that both have changed", "10-both", "~この端末と別の端末の両方で変更されています")
        note("it has sent nothing", before == (puts(), len(stored())))
        tap("11-load", "新しい内容を取り込む"); note("the loss is said before it happens", bool(look("11-warns", "~この端末だけにある変更は消えます", 10))); capture("11-warning", 0)
        tap("11-sure", "取り込む"); sync_says("the newer content is loaded", "11-loaded", "~送信済み", press=None)
        stop_all(); open_memo("12"); note("Memo asks before it goes on with another history", bool(look("12-asks", "保存先の内容で開く", 30)))
        tap("12-open", "保存先の内容で開く"); tap("12-sure", "この内容で続ける"); wait(5); capture("12-open", 1)
        note("the newer note is here and the older device's is not", bool(look("12-new", "~" + LATER, 25)) and not hits("12-old", "~" + OTHER))
        write_note("13", OTHER, True); open_drive("13-drive"); sync_says("it can save and send again", "13-sent", "~送信済み"); epochs = [int(m.group(1)) for m in (re.search(r'"epoch":(\d+)', e["answer"]) for e in stored()) if m]
        # A new note may go out in two commits, when Drive runs between the empty note and its text.
        note("both notes are on the server, each commit after the one before", allow_any or (len(epochs) > before[1] and epochs == list(range(6, 6 + len(epochs)))))
    else:
        key = open(os.path.join(carry, "key")).read().strip()
        backup = open(os.path.join(carry, "backup"), "rb").read()
        if not KEY_RE.fullmatch(key) or not backup:
            raise ValueError("carry has no key and backup of the first device")
        note("the second device starts without the note", not look("01-none", "~" + NOTE, 3))
        broken = bytearray(backup); broken[len(broken) * 2 // 3] ^= 1
        for name, body in (("backup-good.bin", backup), ("backup-changed.bin", bytes(broken))):
            local = os.path.join(run, name); open(local, "wb").write(body)
            adb("push", local, "/sdcard/Download/" + name, timeout=60)
            sh("content call --uri content://media --method scan_file --arg /storage/emulated/0/Download/" + name)
        wrong = ("0000-" * 14)[:-1]
        def choose(tag, name):
            tap(tag + "-choose", "バックアップを選ぶ"); wait(4)
            if not look(tag + "-file", "~" + name, 8):
                # The picker opens on recent files; the list of folders is behind the menu.
                for label in ("ルートを表示する", "Show roots"):
                    got = hits(tag + "-menu", label)
                    if got:
                        sh("input tap %d %d" % center(got[0])); wait(2); break
                for label in ("ダウンロード", "Downloads", "Download"):
                    got = hits(tag + "-roots", label)
                    if got:
                        sh("input tap %d %d" % center(got[0])); wait(3); break
            tap(tag + "-pick", "~" + name); wait(3); capture(tag + "-chosen", 1)
        tap("02-panel", "保存と復旧"); tap("02-restore", "バックアップから戻す")
        choose("03", "backup-changed"); fill("03-key", "復旧キー", key); tap("03-go", "このバックアップを戻す")
        note("a changed backup is refused", bool(look("03-said", "~バックアップが壊れているか")))
        choose("04", "backup-good"); fill("04-key", "復旧キー", wrong); tap("04-go", "このバックアップを戻す")
        note("a mistyped key is refused", bool(look("04-said", "~入力の間違い")))
        fill("05-key", "復旧キー", foreign_key); tap("05-go", "このバックアップを戻す")
        note("the key of somebody else is refused", bool(look("05-said", "~復旧キーが違います")))
        note("nothing was written by the refused attempts", '"root"' not in sh("cat %s 2>/dev/null" % SEEN))
        fill("06-key", "復旧キー", key); tap("06-go", "このバックアップを戻す"); wait(5); capture("06-restored", 1)
        note("the note of the first device is here", memo_shows("06", NOTE))
        stop_all(); open_memo("07-again"); note("it is still here after a kill", memo_shows("07", NOTE))
        write_note("08", SECOND, False); stop_all(); open_memo("09-goes-on")
        note("Memo goes on saving on the second device", memo_shows("09", SECOND))
    log = sh("logcat -d -v brief -b main,system,crash", timeout=180)
    crash = [l for l in log.splitlines() if re.search(r"Process: (%s|%s|%s)|>>> (%s|%s|%s)" % ((MEMO, DRIVE, ITONAMI) * 2), l)]
    note("no app crashed", not crash, lines=crash[:5])
    if syncing:
        note("no request held a note, a key or an app name", relay["leaks"] == 0 and len(relay["log"]) > 0, requests=len(relay["log"]))
        checks["requests"] = {"served": len(relay["log"]), "refusedByTheRelay": relay["refused"], "put": puts(), "bytesSent": sum(e["sent"] for e in relay["log"]), "waited429": len([e for e in relay["log"] if e["status"] == 429])}
        open(os.path.join(ev, "requests.json"), "w").write(json.dumps(relay["log"], indent=1))
    # adbd logs every command of this check, so the typed key is in its lines. No other process may write it.
    told = [l for l in log.splitlines() if any(w in l for w in (NOTE, SECOND, key) + ((account, LATER, OTHER) if syncing else ())) and not re.match(r"I/adbd\s*\(\s*\d+\): adbd service requested 'shell[^']*:input text ", l)]
    note("the device log has neither the note nor the key", not told, lines=[KEY_RE.sub("[key]", l)[:200] for l in told[:5]])
    open(os.path.join(ev, "logcat-storage.txt"), "w").write("\n".join(l for l in log.splitlines() if re.search(r"AwaiDrive|awai_drive|AwaiDriveSync|MemoStorage|avc: .*(hozon|memo)", l))[-60000:].replace(key, "[key]"))
    for f in os.listdir(ev):
        if f.endswith((".xml", ".txt")):
            p = os.path.join(ev, f); body = open(p, errors="replace").read(); open(p, "w").write(KEY_RE.sub("[key]", body))
    open(os.path.join(ev, "results.json"), "w").write(json.dumps({"schema": "awai.storage-check.v1", "role": role, "date": time.strftime("%Y-%m-%d", time.gmtime()), "product": checks.get("product"),
        "apks": {n: a[n + "Sha256"] for n in apks}, "checks": results}, ensure_ascii=False, indent=1))
    out = {"ok": all(r["ok"] for r in results), "failed": [r["check"] for r in results if not r["ok"]], "checks": checks, "steps": steps}
` + CF_QA_TAIL;

export const CUTTLEFISH_STORE_YOTEI_QA_STEP = makeCuttlefishStoreYoteiQaStep(CF_QA_HEAD, CF_QA_TAIL);
export const CUTTLEFISH_RC149_QA_STEP = makeCuttlefishRc149QaStep(CF_QA_HEAD, CF_QA_TAIL);

/** rebuild-uki (as gad): lab/misc-recovery/rebuild-uki.py from the pinned tree on pinned inputs; unsigned output. */
export const REBUILD_UKI_STEP = PRELUDE_PY + String.raw`
try:
    base = host_path(a["base"], "base"); initrd = host_path(a["initrd"], "initrd"); out = host_path(a["out"], "out")
    if sha256_file(base) != a["baseSha256"] or sha256_file(initrd) != a["initrdSha256"]:
        raise ValueError("input digest mismatch")
    if os.path.exists(out):
        raise ValueError("out already exists")
    repo = os.path.join(w, "repo"); unpack_tree(repo)
    p = subprocess.run([sys.executable, "-I", os.path.join(repo, "android/desktop/pc-ab-device/lab/misc-recovery/rebuild-uki.py"), base, initrd, out], capture_output=True, text=True)
    if p.returncode:
        finish({"ok": False, "error": (p.stdout + p.stderr)[-2000:]})
    finish({"ok": True, "out": out, "outSha256": sha256_file(out), "outBytes": os.path.getsize(out), "signed": False})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** build-installer-usb (as gad): installer/build-overlay.py from the pinned tree (stock ISO + pinned image -> USB ISO). */
export const INSTALLER_USB_STEP = PRELUDE_PY + String.raw`
try:
    iso = host_path(a["stockIso"], "stockIso"); image = host_path(a["imageZst"], "imageZst"); out = host_path(a["out"], "out")
    if os.path.exists(out):
        raise ValueError("out already exists")
    repo = os.path.join(w, "repo"); unpack_tree(repo)
    payload = {}
    for rel in a["payload"]:
        f = os.path.join(repo, rel)
        if not os.path.isfile(f):
            raise ValueError("installer payload file missing: " + rel)
        payload[rel] = sha256_file(f)
    argv = [sys.executable, "-I", os.path.join(repo, "android/desktop/pc-ab-device/installer/build-overlay.py"),
            "--stock-iso", iso, "--stock-iso-sha256", a["stockIsoSha256"], "--image-zst", image,
            "--archive-sha256", a["archiveSha256"], "--image-sha256", a["imageSha256"], "--out", out]
    if a.get("dryRun"):
        argv.append("--dry-run")
    rc, tail = logged(argv, os.path.join(w, "build-overlay.log"))
    if rc:
        finish({"ok": False, "error": "build-overlay.py exited %d" % rc, "logTail": tail})
    res = {"ok": True, "dryRun": bool(a.get("dryRun")), "payload": payload, "logTail": tail[-600:]}
    if not a.get("dryRun"):
        res.update(out=out, outSha256=sha256_file(out), outBytes=os.path.getsize(out))
    finish(res)
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** stage-build-candidate (as gad): mainline-generic/ab/stage-build-candidate.py stage|check|unstage from the pinned tree. */
export const STAGE_BUILD_CANDIDATE_STEP = PRELUDE_PY + String.raw`
try:
    src = host_path(a["source"], "source"); config = host_path(a["config"], "config")
    if a["mode"] not in ("stage", "check", "unstage"):
        raise ValueError("mode must be stage, check or unstage")
    repo = os.path.join(w, "repo"); unpack_tree(repo)
    argv = [sys.executable, "-I", os.path.join(repo, "android/desktop/mainline-generic/ab/stage-build-candidate.py"), a["mode"], src, config]
    for flag in ("otaLayout", "standardApps", "updateInstaller", "protectedBoot"):
        if a.get(flag):
            argv.append("--" + re.sub(r"([A-Z])", lambda m: "-" + m.group(1).lower(), flag))
    if a["mode"] == "stage" and a.get("otaLayout") and not a.get("updaterFeed"):
        raise ValueError("otaLayout stage requires updaterFeed")
    if a.get("updaterFeed"):
        if not a["updaterFeed"].startswith("https://ota.awai.network/v1/" + ("vm-arm64/" if a.get("arch") == "arm64" else "pc/pilot/")):
            raise ValueError("only the pilot feed, or for arm64 the vm-arm64 feed")
        argv += ["--updater-feed", a["updaterFeed"]]
    argv += ["--arch", a.get("arch") or "x86_64"]
    if a.get("pcFirmware"):
        argv += ["--pc-firmware", host_path(a["pcFirmware"], "pcFirmware")]
    if a.get("gpuPciPath"):
        argv += ["--gpu-pci-path", a["gpuPciPath"]] + ["--gpu-drm-node=" + n for n in (a.get("gpuDrmNodes") or "").split(",") if n]
    rc, tail = logged(argv, os.path.join(w, "stage.log"))
    finish({"ok": rc == 0, "mode": a["mode"], "rc": rc, "logTail": tail[-1500:]})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/**
 * The on-device installer payload that build-overlay.py puts on the install medium. These files run on the unit from
 * the medium (start.sh -> xsession.sh -> gui.py, or text_installer.py; both drive core.py through controller.py), so
 * OSDK reaches them only through build-installer-usb: the hosted step checks each one is in the shipped tree and
 * records its SHA-256 in the run's evidence.
 */
export const INSTALLER_PAYLOAD = [
  "start.sh", "xsession.sh", "gui.py", "text_installer.py", "controller.py", "core.py", "diagnostics.py", "glyphs.py",
  "keys.py", "strings.py", "agent.py",
].map((f) => `android/desktop/pc-ab-device/installer/${f}`).concat("android/desktop/pc-ab-device/awai-pc-install.py");

export const BUILD_HOST_PROGRAMS = {
  SOURCE_BUILD_STEP, SOURCE_BUILD_OVERLAY_STEP, STAGE_TARGET_FILES_STEP, ADD_IMG_STEP, PACK_TARGET_FILES_STEP, REMOVE_BUILD_OUTPUT_STEP, CUTTLEFISH_DEV_IMAGE_STEP, CUTTLEFISH_BOOT_STEP, CUTTLEFISH_LAUNCHER_QA_STEP, CUTTLEFISH_MANIMANI_IPC_QA_STEP, CUTTLEFISH_RC148_4BUG_QA_STEP, CUTTLEFISH_PREOTA_RC_QA_STEP, CUTTLEFISH_APP_CHECK_STEP, CUTTLEFISH_STORE_YOTEI_QA_STEP, CUTTLEFISH_RC149_QA_STEP, CUTTLEFISH_DAILY_USE_QA_STEP, IMAGE_APK_INVENTORY_STEP, REBUILD_UKI_STEP, INSTALLER_USB_STEP, STAGE_BUILD_CANDIDATE_STEP,
};

// ---------------------------------------------------------------------------------------------- the Actions

type ParamSpec = { re: RegExp; required?: boolean; default?: string; doc?: string };
type Params = Record<string, string>;
type Impl =
  | {
    kind: "hosted"; step: string; user: "gad" | "root" | "gad-cvd"; timeoutMs: number; tree?: readonly string[]; input: (p: Params) => Record<string, unknown>;
    /** Local follow-up on the hosted result (writes only files the parameters name, and never over an existing one). */
    after?: (p: Params, res: Record<string, unknown>) => Record<string, unknown>;
  }
  | { kind: "fleet"; fleetKind: string }
  | { kind: "local"; script: string; argv: (p: Params) => string[]; stdoutTo?: string }
  | { kind: "recipe"; steps: Step[] };
export type BuildActionSpec = {
  effect: "state-changing" | "read-only";
  stage: "source" | "target-files" | "image" | "boot-check" | "installer" | "device-file" | "app" | "vm" | "test";
  params: Record<string, ParamSpec>;
  impl: Impl;
  /** What it replaces: scripts or command lines that were run directly before 2026-12-19. */
  replaces: string[];
};

const HOST_PATH_SRC = String.raw`(?:/home/gad/github/workspaces|/mnt/awai-[a-z0-9-]+)/[A-Za-z0-9._/-]+`;
const REL_SRC = String.raw`(?!\.\.?(?:/|$))[A-Za-z0-9._-]+(?:/(?!\.\.?(?:/|$))[A-Za-z0-9._-]+)*`;
/** A comma-separated list of 1 to 8 items, each matching `item`. */
const LIST = (item: string) => new RegExp(`^${item}(?:,${item}){0,7}$`);
const split = (v?: string) => (v ? v.split(",") : []);
const host = (doc: string, required = true): ParamSpec => ({ re: RE.hostPath, required, doc });
const HOST_LIST = /^\/(home\/gad\/github\/workspaces|mnt\/awai-[a-z0-9-]+)\/[A-Za-z0-9._/-]+(,\/(home\/gad\/github\/workspaces|mnt\/awai-[a-z0-9-]+)\/[A-Za-z0-9._/-]+){0,15}$/;
const COMPONENT_LIST = /^$|^\/home\/gad\/github\/workspaces\/[A-Za-z0-9._/:-]+(,\/home\/gad\/github\/workspaces\/[A-Za-z0-9._/:-]+){0,15}$/;
/** The shared Android checkout on gad; builds mount it read-only below their own layer. */
const SHARED_SOURCE = "/home/gad/awai-desktop-e0b6e768/src";
/** Every source patch and the pinned manifest of one awai-os commit. */
export function recordInputs(rev: string, sourceRecord?: string): { patches: Record<string, string>; pinnedManifest: string; sourceRecord?: unknown; sourceRecordSha256?: string } {
  const git = (...args: string[]) => execFileSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = git("ls-tree", "-r", "--name-only", need(rev, RE.rev, "rev"), "--", "android/desktop").split("\n").filter((f) => /^android\/desktop\/.*\.patch$/.test(f) && !f.includes("/evidence/"));
  return { patches: Object.fromEntries(files.map((f) => [f, git("show", `${rev}:${f}`)])), pinnedManifest: git("show", `${rev}:android/desktop/manifest/pinned-manifest.xml`), ...(sourceRecord ? ((t) => ({ sourceRecord: JSON.parse(t), sourceRecordSha256: createHash("sha256").update(t).digest("hex") }))(git("show", `${rev}:android/desktop/manifest/${sourceRecord}`)) : {}) };
}
const digest = (doc: string, required = true): ParamSpec => ({ re: RE.sha256, required, doc });
const flag = (doc: string): ParamSpec => ({ re: RE.bool, default: "false", doc });
const repoFile = (doc: string, required = true): ParamSpec => ({ re: RE.repoPath, required, doc });
const local = (doc: string, required = true): ParamSpec => ({ re: RE.localPath, required, doc });
const truthy = (v: string | undefined) => v === "true";
/** Pass-through parameters of a fleet operation (fleet-ops.mts validates each one again). */
const fleetParam = (doc: string, required = false): ParamSpec => ({ re: /^[^\n\r]{1,1000}$/, required, doc });
/** Device files the generators write: only under pc-ab-device/devices/. */
const DEVICE_OUT = /^android\/desktop\/pc-ab-device\/devices\/[A-Za-z0-9._/-]+$/;

const MAINLINE_TREE = ["android/desktop/mainline-generic", "android/desktop/pc-ab-device", "android/desktop/manifest"] as const;

/** A fleet-ops operation kind as a build Action: its parameters pass through (fleet-ops validates each one again). */
function fleetAction(fleetKind: string, stage: BuildActionSpec["stage"], effect: BuildActionSpec["effect"], required: string[], optional: string[], replaces: string[], artifact: "none" | "optional" | "required" = "none"): BuildActionSpec {
  const params: Record<string, ParamSpec> = {};
  for (const k of required) params[k] = fleetParam("", true);
  for (const k of [...optional, "repoRev"]) params[k] ??= fleetParam("");
  if (artifact !== "none") params.artifact = { re: RE.id, required: artifact === "required", doc: "EfiArtifact (passed as --artifact)" };
  return { effect, stage, params, impl: { kind: "fleet", fleetKind }, replaces };
}

/** The fleet-ops kinds on the build and RC path (fleet-builders.mts and fleet-ops.mts hold their host programs). */
export const FLEET_BUILD_ACTIONS: Record<string, BuildActionSpec> = {
  "apply-source-patches": fleetAction("apply-source-patches", "source", "state-changing", ["profile", "srcRoot"], ["checkOnly"],
    ["apply.py", "apply-agent-access.py", "apply-pc-avb-build.py", "apply-pc-avb-disk.py", "apply-shipping-debug-lockdown.py (run by hand)"]),
  "stage-brave-apk": fleetAction("stage-brave-apk", "source", "state-changing", ["apk", "lineageRoot"], ["buildTools"], ["mainline-generic/brave/stage.sh (retired, AWAI-4377)"]),
  "stage-setupwizard-apk": fleetAction("stage-setupwizard-apk", "target-files", "state-changing", ["apk", "apkSha256", "targetFilesDir"], ["toolsBin"], ["mainline-generic/stage-setupwizard.sh (retired, AWAI-4377)"]),
  "ota-reference-build": fleetAction("ota-reference-build", "source", "state-changing", ["mode", "buildRoot"], ["jobs", "variant", "buildNumber", "targetRelease", "wrongKey"], ["ota-reference-check/{ab-build,ab-ota}.sh (retired, AWAI-4377)"]),
  "make-tf-disk": fleetAction("make-tf-disk", "image", "state-changing", ["targetFiles", "stockDisk"],
    ["output", "androidRoot", "androidHostOut", "targetFilesSha256", "stockDiskSha256", "protectedPc", "productEfi", "productEfiSha256", "productEfiCert", "productEfiCertSha256", "bootStateSeed", "bootStateSeedSha256"],
    ["make-tf-disk.py", "install-product-efi.py (run by hand)"]),
  "compose-rc-factory": fleetAction("compose-rc-factory", "image", "state-changing", ["gbl", "gblSha256"], ["v4", "rec", "out", "minFreeGb"], ["compose-rc-factory.sh (retired, AWAI-4377)"]),
  "compose-fleet-factory": fleetAction("compose-fleet-factory", "image", "state-changing", ["build", "targetFiles", "targetFilesSha256", "vbmeta", "vbmetaSha256", "gbl", "gblSha256"], ["v4", "rec", "out", "minFreeGb", "keepRaw", "otatools"], ["manual RC 147+ fleet factory composition (AWAI-4683 / AWAI-4678)"]),
  "build-derived-images": fleetAction("build-derived-images", "image", "state-changing", ["base", "apks"], ["out"], ["derived-image/build-images.sh (retired, AWAI-4377)"]),
  "create-persistence-images": fleetAction("create-persistence-images", "image", "state-changing", ["sourceDir", "outDir"], ["userdataBytes", "metadataBytes", "cacheBytes", "minFreeKb"], ["persistence/create-images.sh (retired, AWAI-4377)"]),
  "gbl-build": fleetAction("gbl-build", "image", "state-changing", ["efiRev"], ["profile", "profileSha256", "arch", "testAvbKey"], ["bazel product build of the GBL (typed in a shell on gad)"], "required"),
  "ab-packaging-check": fleetAction("ab-packaging-check", "boot-check", "read-only", ["profile", "check"], ["lineageRoot", "hardwareRoot", "out", "sharedPersistHeader"], ["ab/check-*.sh (retired, AWAI-4377)"]),
  "qemu-boot-check": fleetAction("vm-boot-test", "boot-check", "read-only", ["raw"], ["cert", "sequence", "label", "secs", "swapArtifact", "targetFiles", "targetSha256", "vbmeta", "vbmetaSha256", "upgradeTargetFiles", "upgradeTargetSha256", "upgradeVbmeta", "upgradeVbmetaSha256", "scratch"], ["qemu-system-x86_64 boots of a disk copy (typed in a shell on gad)"], "optional"),
  "factory-install-check": fleetAction("vm-boot-test", "boot-check", "read-only", ["sequence", "zst", "zstSha256", "rawSha256", "uki", "ukiSha256", "initrdTree"], ["cert", "label", "secs", "settle", "poll"], ["fleet installer VM rehearsal (typed in a shell on gad)"]),
  "installer-vm-check": fleetAction("vm-installer-test", "boot-check", "read-only", ["installerRev"], ["iso", "overlay", "actions", "compare", "secs", "size", "vga", "ramMiB"], ["installer/tests/vm/qmp.py and cmp.py (run by hand)"]),
  "live-iso-check": fleetAction("vm-live-iso-check", "boot-check", "read-only", ["dir"], ["gpu", "secs"], ["QEMU live ISO boot (typed in a shell on gad)"]),
  "misc-recovery-vm-check": fleetAction("vm-misc-recovery-test", "boot-check", "read-only", [], ["minFreeGb"], ["lab/misc-recovery VM rehearsal (typed in a shell on gad)"]),
  "build-misc-recovery": fleetAction("build-misc-recovery", "installer", "state-changing", ["baseEfi", "espTemplate", "ramBase"], ["out"], ["lab/misc-recovery/build.sh (retired, AWAI-4377)"]),
};

export const BUILD_ACTIONS: Record<string, BuildActionSpec> = {
  ...FLEET_BUILD_ACTIONS, ...vmArm64Actions(PRELUDE_PY, host), ...targetFilesActions(PRELUDE_PY, host), ...productSigningActions(PRELUDE_PY, host), ...appBuildActions(PRELUDE_PY, host),
  "stage-build-candidate": {
    effect: "state-changing", stage: "source",
    params: {
      repoRev: { re: RE.rev, required: true, doc: "awai-os commit whose mainline-generic tree is staged" },
      source: host("private pinned Repo checkout on the build host"), config: host("candidate board inputs file"),
      mode: { re: /^(stage|check|unstage)$/, required: true },
      otaLayout: flag("A/B OTA layout"), standardApps: flag("standard apps"), updateInstaller: flag("update installer"),
      protectedBoot: flag("protected boot"), arch: { re: /^(x86_64|arm64)$/, default: "x86_64", doc: "arm64: the VM of AWAI-4098, without PC firmware and labels" },
      updaterFeed: { re: /^https:\/\/ota\.awai\.network\/v1\/(?:pc\/pilot|vm-arm64)\/(?:[A-Za-z0-9._/-]|\{(?:device|type|incr)\})+$/, doc: "pilot feed, or with arch=arm64 the vm-arm64 feed ({device}, {type}, {incr} placeholders allowed)" },
      pcFirmware: host("Linux firmware source", false), gpuPciPath: { re: /^\/devices\/pci[0-9a-f:./]+$/ }, gpuDrmNodes: { re: /^(card|renderD)\d{1,3}(,(card|renderD)\d{1,3}){0,7}$/, doc: "DRM nodes seen on the hardware, for example card0,card1,renderD128" },
    },
    impl: {
      kind: "hosted", step: STAGE_BUILD_CANDIDATE_STEP, user: "gad", timeoutMs: 3600_000, tree: MAINLINE_TREE,
      input: (p) => ({
        source: p.source, config: p.config, mode: p.mode, otaLayout: truthy(p.otaLayout), standardApps: truthy(p.standardApps),
        updateInstaller: truthy(p.updateInstaller), protectedBoot: truthy(p.protectedBoot), arch: p.arch, updaterFeed: p.updaterFeed, pcFirmware: p.pcFirmware, gpuPciPath: p.gpuPciPath, gpuDrmNodes: p.gpuDrmNodes,
      }),
    },
    replaces: ["android/desktop/mainline-generic/ab/stage-build-candidate.py (run by hand)"],
  },
  "source-build": {
    effect: "state-changing", stage: "source",
    params: {
      source: host("staged Repo checkout (gad workspaces or the Extreme scratch mount)"),
      product: { re: /^(lineage_Generic_x86_64_awai_ab|lineage_Generic_x86_64|lineage_virtio_x86_64)$/, default: "lineage_Generic_x86_64_awai_ab" },
      variant: { re: /^(user|userdebug)$/, default: "user" }, jobs: { re: /^([1-9]|[1-5][0-9]|6[0-4])$/, default: "32" },
      buildNumber: { re: /^[0-9]{1,12}$/ }, targetRelease: { re: /^[a-z0-9_]{1,20}$/ }, outDir: host("OUT_DIR on the scratch disk", false),
    },
    impl: {
      kind: "hosted", step: SOURCE_BUILD_STEP, user: "gad", timeoutMs: 12 * 3600_000,
      input: (p) => ({ source: p.source, product: p.product, variant: p.variant, jobs: Number(p.jobs), buildNumber: p.buildNumber, targetRelease: p.targetRelease, outDir: p.outDir }),
    },
    replaces: ["m target-files-package otatools (typed in a shell on gad)"],
  },
  "source-build-overlay": {
    effect: "state-changing", stage: "source",
    params: {
      lowerSource: { re: /^\/home\/gad\/awai-desktop-[0-9a-f]{8}\/src$/, required: true, doc: "shared source tree: bound read-only, the overlay's bottom layer" },
      lowerLayers: { re: LIST(HOST_PATH_SRC), doc: "read-only upper layers of earlier builds, topmost first (comma-separated)" },
      layerRoot: host("new directory on the scratch disk for this run's upper, work and merged tree"),
      hide: { re: LIST(REL_SRC), doc: "tree directories shown empty in the namespace (comma-separated)" },
      binds: { re: LIST(`${REL_SRC}=${HOST_PATH_SRC}`), doc: "read-only input directories, target=source (comma-separated)" },
      hostTools: host("unpacked host-tool root layered read-only over /usr/bin and two library directories", false),
      soongNinja: flag("SOONG_NINJA=ninja, as the earlier build whose out/ is reused"), ccache: flag("USE_CCACHE with /usr/bin/ccache"),
      mergedAt: host("existing empty directory to mount the tree at, in the namespace only (the path an earlier build's out/ names)", false),
      product: { re: /^(lineage_Generic_x86_64_awai_ab|lineage_Generic_x86_64|lineage_virtio_x86_64|lineage_Generic_arm64_awai_ab|lineage_cf_phone_x86_64)$/, default: "lineage_Generic_x86_64_awai_ab", doc: "lineage_cf_phone_x86_64: development Cuttlefish for the launcher QA only, with targets=\"droid hosttar\"" },
      variant: { re: /^(user|userdebug)$/, default: "user" }, jobs: { re: /^([1-9]|[1-5][0-9]|6[0-4])$/, default: "16" },
      highmemJobs: { re: /^([1-9]|1[0-6])$/, default: "2", doc: "how many of the jobs may be metalava, R8 and the like at once (NINJA_HIGHMEM_NUM_JOBS)" },
      targetRelease: { re: /^[a-z0-9_]{1,20}$/ }, buildNumber: { re: /^\d{10}$/, doc: "ro.build.version.incremental" }, buildDateTime: { re: /^\d{10}$/, doc: "ro.build.date.utc in seconds, without it the time of the build. An update is refused when its date is older than the installed one: an older image made after its successor needs an earlier date" }, outDirName: { re: /^out[a-z0-9_]{0,30}$/, default: "out" },
      targets: { re: new RegExp(`^(target-files-package otatools|nothing|droid hosttar|Updater sysconfig_awai_updater|AwaiAgentAccess privapp_allowlist_network\\.awai\\.agentaccess\\.xml hiddenapi_allowlist_network\\.awai\\.agentaccess\\.xml default-permissions_network\\.awai\\.agentaccess\\.xml|${WAGARA_RRO_TARGETS}|${FRAMEWORK_DEFAULTS_RRO_TARGETS}|${SERVICES_TARGETS}|${DOCUMENTSUI_TARGETS}|${LINEAGE_SETUPWIZARD_TARGETS}|${LAUNCHER3_QUICKSTEP_TARGETS}|${LINEAGE_SETTINGS_PROVIDER_TARGETS})$`), default: "target-files-package otatools", doc: "allowlisted Soong targets; nothing: the analysis only, with the SHA-256 of its build files" },
      minFreeGiB: { re: /^\d{1,4}$/, default: "40" }, stopBelowGiB: { re: /^\d{1,4}$/, default: "20", doc: "stop the build when the scratch disk has less free" }, reuseAnalysis: flag("the build is over a finished output whose analysis still holds: less memory for the unit, and a start with less free; it stops if Soong starts an analysis"), waitMinutes: { re: /^(\d|[1-9]\d|1[01]\d|120)$/, default: "0", doc: "how long to wait for free memory and the end of another image build before the start; 0 refuses at once" },
    },
    impl: {
      kind: "hosted", step: SOURCE_BUILD_OVERLAY_STEP, user: "root", timeoutMs: 12 * 3600_000,
      input: (p) => ({
        lowerSource: p.lowerSource, lowerLayers: split(p.lowerLayers), layerRoot: p.layerRoot, hide: split(p.hide),
        binds: split(p.binds).map((b) => ({ target: b.slice(0, b.indexOf("=")), source: b.slice(b.indexOf("=") + 1) })),
        hostTools: p.hostTools, mergedAt: p.mergedAt, soongNinja: truthy(p.soongNinja), ccache: truthy(p.ccache), product: p.product, variant: p.variant, jobs: Number(p.jobs), targetRelease: p.targetRelease, buildNumber: p.buildNumber, buildDateTime: p.buildDateTime,
        outDirName: p.outDirName, targets: p.targets, minFreeGiB: Number(p.minFreeGiB), stopBelowGiB: Number(p.stopBelowGiB), highmemJobs: p.highmemJobs, waitMinutes: Number(p.waitMinutes ?? 0), ...buildLimits(truthy(p.reuseAnalysis)),
      }),
    },
    replaces: ["build_full.py / build_updater139.py (AWAI-4297 root overlay builds on gad, run by hand)"],
  },
  "stage-target-files": {
    effect: "state-changing", stage: "target-files",
    params: {
      previousTargetFiles: host("the previous RC's unsigned target-files zip", false), previousSha256: digest("its SHA-256", false),
      previousTree: host("the previous RC's extracted target-files tree on disk (preserves symlinks and boot images)", false),
      previousBootSha256: digest("previousTree IMAGES/boot.img SHA-256", false),
      tree: host("new staging tree (must not exist)"),
      replacements: { re: /^\[.{0,12000}\]$/, default: "[]", doc: 'JSON [{"entry":"PRODUCT/app/X/X.apk","source":"/home/gad/...","sha256":"..."}]' },
      addApps: { re: /^\[.{0,12000}\]$/, default: "[]", doc: 'JSON [{"entry":"SYSTEM/product/app/AwaiStandardX/AwaiStandardX.apk","source":"/home/gad/...","sha256":"..."}]' },
      etcFiles: { re: /^\[.{0,4000}\]$/, default: "[]", doc: 'JSON [{"entry":"SYSTEM/system_ext/etc/default-permissions/X.xml","source":"/home/gad/...","sha256":"..."}]' },
      overlayFiles: { re: /^\[.{0,24000}\]$/, default: "[]", doc: 'JSON [{"entry":"SYSTEM/product/overlay/AwaiWagaraIconOverlaySettings.apk","source":"/home/gad/...","sha256":"..."}]' },
      frameworkFiles: { re: /^\[.{0,12000}\]$/, default: "[]", doc: 'JSON [{"entry":"SYSTEM/framework/services.jar","source":"/home/gad/...","sha256":"..."}]' },
      removeEntries: { re: /^\[.{0,4000}\]$/, default: "[]", doc: 'JSON ["SYSTEM/system_ext/priv-app/AudioFX/AudioFX.apk", ...] (AudioFX allowlist only)' },
      incremental: { re: /^[0-9]{1,12}$/, doc: "new ro.build.version.incremental (larger than the previous)" },
      updateChecks: { re: /^\[.{0,4000}\]$/, default: "[]", doc: 'JSON [{"source":"/home/gad/.../results.json","sha256":"..."}] of cuttlefish-app-check runs over the published build; needed to put AwaiStandardHozon.apk, AwaiStandardDrive.apk or AwaiHome.apk into an image' },
      acceptMissingRepairs: { re: /^(yes|no)$/, default: "no", doc: "yes: stage although a system app was built without a repair of SOURCE_REPAIRS; the receipt names it" },
    },
    impl: {
      kind: "hosted", step: STAGE_TARGET_FILES_STEP, user: "root", timeoutMs: 2 * 3600_000,
      input: (p) => ({
        previousTargetFiles: p.previousTargetFiles, previousSha256: p.previousSha256,
        previousTree: p.previousTree, previousBootSha256: p.previousBootSha256,
        tree: p.tree, replacements: JSON.parse(p.replacements), addApps: JSON.parse(p.addApps), etcFiles: JSON.parse(p.etcFiles), overlayFiles: JSON.parse(p.overlayFiles), frameworkFiles: JSON.parse(p.frameworkFiles), removeEntries: JSON.parse(p.removeEntries), incremental: p.incremental,
        updateChecks: JSON.parse(p.updateChecks), sourceRepairs: SOURCE_REPAIRS, acceptMissingRepairs: p.acceptMissingRepairs === "yes",
      }),
    },
    replaces: ["stage1NN.py (per-RC scratch scripts on gad, RC 129-140)"],
  },
  "add-img-to-target-files": {
    effect: "state-changing", stage: "target-files",
    params: {
      tree: host("staged tree"), otatools: host("otatools directory (bin/add_img_to_target_files)"), outZip: host("new target-files zip"),
      vbmeta: { re: /^(build-key|rehearsal-placeholder)$/, default: "build-key", doc: "rehearsal-placeholder: zero-signed vbmeta with the production AVB public key, for the delegated rehearsal stream (item 1341); the zip is packed by pack-target-files" },
      rollbackIndex: { re: /^\d{1,6}$/, doc: "rehearsal-placeholder: the root AVB rollback index (the delegated signer refuses one above the production value)" },
      vbmetaOut: local("rehearsal-placeholder: local path for the zero-signed vbmeta.img (must not exist)", false),
    },
    impl: {
      kind: "hosted", step: ADD_IMG_STEP, user: "gad", timeoutMs: 4 * 3600_000,
      input: (p) => ({ tree: p.tree, otatools: p.otatools, outZip: p.outZip, vbmeta: p.vbmeta, rollbackIndex: p.rollbackIndex, avbPublicKeyPem: p.vbmeta === "rehearsal-placeholder" ? productionAvbPublicKey() : undefined }),
      after: (p, res) => saveVbmeta(p, res),
    },
    replaces: ["add_img_to_target_files (typed in a shell on gad)"],
  },
  "pack-target-files": {
    effect: "state-changing", stage: "target-files",
    params: {
      tree: host("tree after add-img vbmeta=rehearsal-placeholder"), outZip: host("new target-files zip"),
      signedVbmeta: local("the vbmeta.img the delegated rehearsal stream signed"), signedVbmetaSha256: digest("its SHA-256"),
    },
    impl: {
      kind: "hosted", step: PACK_TARGET_FILES_STEP, user: "gad", timeoutMs: 2 * 3600_000,
      input: (p) => ({ tree: p.tree, outZip: p.outZip, signedVbmeta: readFileSync(p.signedVbmeta).toString("base64"), signedVbmetaSha256: p.signedVbmetaSha256 }),
    },
    replaces: ["putting a signed vbmeta.img back into a target-files tree and zipping it (typed in a shell on gad)"],
  },
  "remove-build-output": {
    effect: "state-changing", stage: "target-files",
    params: {
      path: host("a tree or target-files zip that sourceRun produced"), sourceRun: { re: RE.id, required: true, doc: "the done build-ops run whose tree/outZip parameter is path" },
      sha256: digest("the zip's SHA-256 from sourceRun's evidence (zip only)", false),
    },
    impl: { kind: "hosted", step: REMOVE_BUILD_OUTPUT_STEP, user: "gad", timeoutMs: 3600_000, input: (p) => ({ path: p.path, sha256: p.sha256 }) },
    replaces: ["rm -rf of test-build trees and zips on gad scratch (typed in a shell)"],
  },
  "cuttlefish-dev-image": {
    effect: "state-changing", stage: "boot-check",
    params: {
      baseImages: host("development Cuttlefish images directory (userdebug, test keys); only read"), hostPackage: host("Cuttlefish host package (bin/fsck.erofs, bin/lpadd)"),
      mkfsErofs: host("mkfs.erofs of the same source build"), out: host("new output directory; images/ inside it boots with cuttlefish-daily-use-qa"),
      entries: { re: /^\[.{0,16000}\]$/, required: true, doc: 'JSON [{"entry":"product/app/AwaiHome/AwaiHome.apk","source":"/home/gad/...","sha256":"..."}]; an app directory that exists is replaced' },
      productProps: { re: /^\{.{0,2000}\}$/, default: "{}", doc: 'JSON {"ro.lineagelegal.url":""}: replaces a property of product/etc/build.prop, an empty value removes it' },
      superGroup: { re: /^[a-z0-9_]{1,60}$/, default: "google_system_dynamic_partitions_a" },
      minFreeGiB: { re: /^\d{1,4}$/, default: "45" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_DEV_IMAGE_STEP, user: "root", timeoutMs: 3600_000,
      input: (p) => ({ baseImages: p.baseImages, hostPackage: p.hostPackage, mkfsErofs: p.mkfsErofs, out: p.out, entries: JSON.parse(p.entries), productProps: JSON.parse(p.productProps), superGroup: p.superGroup, minFreeGiB: Number(p.minFreeGiB) }),
    },
    replaces: ["fsck.erofs, mkfs.erofs and lpadd typed on gad to preinstall an app in a disposable Cuttlefish (AWAI-168)"],
  },
  "cuttlefish-boot-check": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd)"), images: host("images directory"),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([1-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance: host taps cvd-{m,e,w}tap-NN exist without carrier and adb port 6520 + N - 1 does not listen; never another session's" },
      runtimeRoot: host("parent of the runtime directory on the scratch disk (default /dev/shm)", false),
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_BOOT_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => ({ hostPackage: p.hostPackage, images: p.images, runTag: p.runTag, timeoutSec: Number(p.timeoutSec), baseInstanceNum: p.baseInstanceNum,
        runtimeRoot: p.runtimeRoot, flags: [...CUTTLEFISH_FLAGS] }),
    },
    replaces: ["the gad `cycle` / `stop` scratch scripts of AWAI-4413"],
  },
  "image-apk-inventory": {
    effect: "read-only", stage: "image",
    params: {
      image: host("super image of the candidate (raw or .zst)"), imageSha256: digest("expected SHA-256 of the image file", false),
      out: host("new directory for inventory.json and the copied APKs"),
      partitions: { re: /^[a-z_]{1,32}(?:,[a-z_]{1,32}){0,3}$/, default: "product,system_ext", doc: "dynamic partitions to read" },
      slot: { re: /^[ab]$/, default: "a" },
      moduleRe: { re: /^[A-Za-z0-9_|^$.*()-]{1,120}$/, default: ".*", doc: "module directory names to record (regex)" },
      aapt2: host("aapt2 binary"), fsckErofs: host("fsck.erofs binary"), apksigner: host("apksigner wrapper"),
    },
    impl: {
      kind: "hosted", step: IMAGE_APK_INVENTORY_STEP, user: "gad", timeoutMs: 3600_000,
      input: (p) => ({ image: p.image, imageSha256: p.imageSha256, out: p.out, partitions: split(p.partitions), slot: p.slot, moduleRe: p.moduleRe,
        aapt2: p.aapt2, fsckErofs: p.fsckErofs, apksigner: p.apksigner }),
    },
    replaces: ["lpunpack + mount/unzip + apksigner/aapt2 typed by hand to list the APKs in a candidate image (AWAI-4094)"],
  },
  "build-record": {
    effect: "read-only", stage: "image",
    params: {
      targetFiles: host("target-files ZIP of the finished build"), targetSha256: digest("its SHA-256"),
      derivedFrom: { re: HOST_LIST, doc: "comma-separated target-files ZIPs it was derived from, the full source build first; none for a full build" }, sourceRecord: { re: /^source-record-[a-z0-9-]{1,30}\.json$/, doc: "the product's record in android/desktop/manifest: every patch must be taken or have a reason" },
      componentSources: { re: COMPONENT_LIST, default: "", doc: "comma-separated source directories of parts built separately later; DIR:PREFIX when DIR holds the files below PREFIX of the project" },
      sourceUpper: host("writable layer of the source tree the full build was compiled from"),
      aapt2: host("aapt2 binary"), out: host("new record file"), rev: { re: RE.rev, required: true, doc: "awai-os commit whose patches and pinned manifest are compared" },
    },
    impl: {
      kind: "hosted", step: BUILD_RECORD_STEP, user: "gad", timeoutMs: 1800_000,
      input: (p) => ({ targetFiles: p.targetFiles, targetSha256: p.targetSha256, derivedFrom: split(p.derivedFrom), sourceUpper: p.sourceUpper, source: SHARED_SOURCE, aapt2: p.aapt2, out: p.out, rev: p.rev,
        componentSources: split(p.componentSources).map((c) => ({ dir: c.split(":")[0], prefix: c.split(":")[1] ?? "" })), ...recordInputs(p.rev, p.sourceRecord) }),
    },
    replaces: ["release notes typed by hand to say which manifest, patches, kernel and app versions a target-files ZIP holds (AWAI-3061)"],
  },
  "cuttlefish-launcher-qa": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("development Cuttlefish images directory"),
      evidence: host("new directory for the screenshots and window dumps"),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([1-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance: host taps cvd-{m,e,w}tap-NN exist without carrier and adb port 6520 + N - 1 does not listen; never another session's" },
      quickstepSha256: digest("expected Launcher3QuickStep.apk SHA-256 from the build", false),
      railApp: { re: /^(Settings|Files|Clock|Calculator)$/, default: "Settings", doc: "app label tapped in the rail" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "gfxstream_guest_angle",
        doc: "guest_swiftshader only when the host package does not detect the gfxstream prerequisites; the result records it" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_LAUNCHER_QA_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => ({ hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, quickstepSha256: p.quickstepSha256, railApp: p.railApp,
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)) }),
    },
    replaces: ["adb screencap / input / dumpsys typed by hand against a development Cuttlefish (AWAI-4244 launcher QA)"],
  },
  "cuttlefish-manimani-ipc-qa": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("development Cuttlefish images directory"),
      evidence: host("new directory for the screenshots, window dumps and logcat excerpt"),
      apks: host("image-apk-inventory output apks/<partition> directory with AwaiStandardMurakumo.apk, AwaiStandardItonami.apk, AwaiHome.apk"),
      murakumoSha256: digest("AwaiStandardMurakumo.apk SHA-256 from the image inventory"),
      itonamiSha256: digest("AwaiStandardItonami.apk SHA-256 from the image inventory"),
      homeSha256: digest("AwaiHome.apk SHA-256 from the image inventory"),
      testKeyDir: host("directory with the public AOSP testkey.pk8 / testkey.x509.pem (build/make/target/product/security); never a release key"),
      apksigner: host("apksigner wrapper"),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([1-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance, as for cuttlefish-launcher-qa" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "gfxstream_guest_angle" },
      model: host("the pinned Murakumo GGUF already on the host (never downloaded here); without it the lazy-load, cancel and reload phases are skipped", false),
      modelSha256: { re: new RegExp(`^${MURAKUMO_PIN.sha256}$`), doc: "must be apps/murakumo/pins.json model.sha256" },
      minShmGiB: { re: /^\d{1,3}$/, default: "6", doc: "free /dev/shm required before launch" },
      minMemGiB: { re: /^\d{1,3}$/, default: "8", doc: "MemAvailable required before launch" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_MANIMANI_IPC_QA_STEP, user: "gad-cvd", timeoutMs: 3 * 3600_000,
      input: (p) => ({ hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, setupRestart: false, apks: p.apks, apkSha256: { murakumo: p.murakumoSha256, itonami: p.itonamiSha256, home: p.homeSha256 },
        testKeyDir: p.testKeyDir, apksigner: p.apksigner, minShmGiB: Number(p.minShmGiB), minMemGiB: Number(p.minMemGiB),
        ...(p.model ? { model: p.model, modelSha256: need(p.modelSha256, /./, "param modelSha256"), modelBytes: MURAKUMO_PIN.bytes, modelId: MURAKUMO_PIN.id } : {}),
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)) }),
    },
    replaces: ["adb install / input / uiautomator typed by hand to check the Home -> Itonami -> Murakumo turn on Cuttlefish (AWAI-4249)"],
  },
  "cuttlefish-rc148-4bug-qa": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("development Cuttlefish images directory"),
      evidence: host("new directory for the screenshots, window dumps and logcat excerpt"),
      apks: host("directory holding the 6 signed RC 148 APKs"),
      murakumoSha256: digest("AwaiStandardMurakumo.apk SHA-256"),
      murakumoNetSha256: digest("AwaiStandardMurakumoNet.apk SHA-256"),
      itonamiSha256: digest("AwaiStandardItonami.apk SHA-256"),
      homeSha256: digest("AwaiHome.apk SHA-256"),
      kagitabaSha256: digest("AwaiStandardKagitaba.apk SHA-256"),
      burauzaSha256: digest("AwaiStandardBurauza.apk SHA-256"),
      modelGguf: host("optional qwen3-0.6b-q8_0.gguf path", false),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([1-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance (never 1 or active 8)" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "gfxstream_guest_angle" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_RC148_4BUG_QA_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => ({
        hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, setupRestart: false, apks: p.apks,
        apkSha256: {
          murakumo: p.murakumoSha256, murakumoNet: p.murakumoNetSha256, itonami: p.itonamiSha256,
          home: p.homeSha256, kagitaba: p.kagitabaSha256, burauza: p.burauzaSha256,
        },
        ...(p.modelGguf ? { modelGguf: p.modelGguf } : {}),
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)),
      }),
    },
    replaces: ["manual Cuttlefish E2E checks for RC 148 bugs #1-#4 (AWAI-4683 / AWAI-4593)"],
  },
  "cuttlefish-preota-rc-qa": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("development Cuttlefish images directory"),
      evidence: host("new directory for the screenshots, window dumps and logcat excerpt"),
      apks: host("directory with the 11 staged disposable QA APKs"),
      storeRc147Apk: host("RC 147 AwaiStandardItonamiStore.apk path"),
      storeRc147Sha256: digest("RC 147 Store APK SHA-256"),
      homeSignedSha256: digest("AwaiHome-v26-signed.apk SHA-256"),
      homeTestkeySha256: digest("AwaiHome-v26-testkey-unsigned.apk SHA-256"),
      burauzaSha256: digest("AwaiStandardBurauza-v1000-signed.apk SHA-256"),
      kagitabaSha256: digest("AwaiStandardKagitaba-v1000-signed.apk SHA-256"),
      itonamiUnsignedSha256: digest("AwaiStandardItonami-v1005-unsigned.apk SHA-256"),
      itonamiTestkeySha256: digest("AwaiStandardItonami-v1005-testkey-unsigned.apk SHA-256"),
      murakumoSha256: digest("AwaiStandardMurakumo-v1001-unsigned.apk SHA-256"),
      murakumoNetSha256: digest("AwaiStandardMurakumoNet-v1000-unsigned.apk SHA-256"),
      storeTestSha256: digest("AwaiStore-v19-test.apk SHA-256"),
      yoteiSha256: digest("awai-yotei.apk SHA-256"),
      shirohanSha256: digest("shirohan.apk SHA-256"),
      gguf: host("optional verified Qwen3-0.6B-Q8_0.gguf path", false),
      ggufSha256: digest("optional GGUF SHA-256", false),
      testKeyDir: host("directory with the public AOSP testkey.pk8 / testkey.x509.pem; never a release key"),
      apksigner: host("apksigner wrapper"),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([1-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance, as for cuttlefish-launcher-qa" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "gfxstream_guest_angle" },
      useSignedTrio: { re: RE.bool, default: "false", doc: "true to test production-signed Murakumo/Itonami/MurakumoNet APKs directly instead of testkey-resigned unsigned copies" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_PREOTA_RC_QA_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => {
        const signed = truthy(p.useSignedTrio);
        const apkDigests: Record<string, string> = {
          "AwaiHome-v26-signed.apk": p.homeSignedSha256,
          "AwaiStandardBurauza-v1000-signed.apk": p.burauzaSha256,
          "AwaiStandardKagitaba-v1000-signed.apk": p.kagitabaSha256,
          "AwaiStore-v19-test.apk": p.storeTestSha256,
          "awai-yotei.apk": p.yoteiSha256,
          "shirohan.apk": p.shirohanSha256,
        };
        if (signed) {
          apkDigests["AwaiStandardItonami-v1005-signed.apk"] = p.itonamiUnsignedSha256;
          apkDigests["AwaiStandardMurakumo-v1001-signed.apk"] = p.murakumoSha256;
          apkDigests["AwaiStandardMurakumoNet-v1000-signed.apk"] = p.murakumoNetSha256;
        } else {
          apkDigests["AwaiHome-v26-testkey-unsigned.apk"] = p.homeTestkeySha256;
          apkDigests["AwaiStandardItonami-v1005-unsigned.apk"] = p.itonamiUnsignedSha256;
          apkDigests["AwaiStandardItonami-v1005-testkey-unsigned.apk"] = p.itonamiTestkeySha256;
          apkDigests["AwaiStandardMurakumo-v1001-unsigned.apk"] = p.murakumoSha256;
          apkDigests["AwaiStandardMurakumoNet-v1000-unsigned.apk"] = p.murakumoNetSha256;
        }
        return {
          hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
          baseInstanceNum: p.baseInstanceNum, setupRestart: false, apks: p.apks,
          storeRc147Apk: p.storeRc147Apk, storeRc147Sha256: p.storeRc147Sha256,
          gguf: p.gguf, ggufSha256: p.ggufSha256, useSignedTrio: signed, apkDigests,
          testKeyDir: p.testKeyDir, apksigner: p.apksigner,
          flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)),
        };
      },
    },
    replaces: ["pre-Touch-ID disposable Cuttlefish verification of RC 148 APKs, Store expiry, and standard dApps (AWAI-4685)"],
  },
  "cuttlefish-daily-use-qa": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("development Cuttlefish images directory"),
      evidence: host("new directory for the screenshots, window dumps and crash log"),
      homeApk: host("staged Awai Home APK"), homeSha256: digest("homeApk SHA-256"),
      itonamiApk: host("optional staged Itonami APK", false), itonamiSha256: digest("itonamiApk SHA-256", false),
      soakSec: { re: /^\d{2,4}$/, default: "600", doc: "seconds of leaving Home and coming back" },
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([1-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance, as for cuttlefish-launcher-qa" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "gfxstream_guest_angle" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_DAILY_USE_QA_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => ({ hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, setupRestart: false, soakSec: Number(p.soakSec),
        homeApk: p.homeApk, homeSha256: p.homeSha256, itonamiApk: p.itonamiApk, itonamiSha256: p.itonamiSha256,
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)) }),
    },
    replaces: ["language, time zone, input, accessibility and app-start checks typed by hand against a Cuttlefish (AWAI-168)"],
  },
  "cuttlefish-app-check": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("development Cuttlefish images directory"),
      evidence: host("new directory for the screenshots, window dumps and per-app results"),
      apkDir: host("directory of the staged APKs, each named <sha256>.apk"),
      plan: host("staged app-check-plan.json"), planSha256: digest("plan SHA-256"),
      only: { re: /^[A-Za-z0-9_.:\/-]{3,120}(,[A-Za-z0-9_.:\/-]{3,120}){0,80}$/, doc: "packages (web entries: ids) of the plan to check, comma separated; all when absent" },
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([2-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance (never 1), as for cuttlefish-launcher-qa" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "gfxstream_guest_angle" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_APP_CHECK_STEP, user: "gad-cvd", timeoutMs: 2 * 3600_000,
      input: (p) => ({ hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, setupRestart: false, apkDir: p.apkDir, plan: p.plan, planSha256: p.planSha256, only: p.only,
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)) }),
    },
    replaces: ["adb install / input / force-stop typed by hand to see whether an app runs and keeps its data (AWAI-4687)"],
  },
  "cuttlefish-storage-check": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("development Cuttlefish images directory"),
      evidence: host("new directory for the screenshots, window dumps and results"),
      role: { re: /^((sync-)?(write|restore)|bot)$/, required: true, doc: "write on the first device, restore on the second; sync-: through yataverse.com instead of a backup file; bot: a bot's timer in Itonami, on one device" },
      serverVersion: { re: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, doc: "sync roles: version of the yataverse-bytes Worker that serves the test account" },
      carry: host("directory that holds the backup and the recovery key between the two runs; delete it afterwards"),
      driveApk: host("Hozon (Awai Drive) APK"), driveSha256: digest("driveApk SHA-256"),
      memoApk: host("Memo APK, same signer as driveApk; every role but bot", false), memoSha256: digest("memoApk SHA-256", false),
      probeApk: host("probe app of app-hozon tauri/test/host-probe, same signer; every role but bot", false), probeSha256: digest("probeApk SHA-256", false),
      foreignApk: host("the probe app with another signer; every role but bot", false), foreignSha256: digest("foreignApk SHA-256", false),
      itonamiApk: host("role bot: Itonami APK, same signer as driveApk", false), itonamiSha256: digest("itonamiApk SHA-256", false),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([2-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance (never 1), as for cuttlefish-launcher-qa" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "gfxstream_guest_angle" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_STORAGE_CHECK_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => ({ hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, setupRestart: false, role: p.role, carry: p.carry, serverVersion: p.serverVersion,
        driveApk: p.driveApk, driveSha256: p.driveSha256, memoApk: p.memoApk, memoSha256: p.memoSha256,
        probeApk: p.probeApk, probeSha256: p.probeSha256, foreignApk: p.foreignApk, foreignSha256: p.foreignSha256,
        itonamiApk: p.itonamiApk, itonamiSha256: p.itonamiSha256,
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)) }),
    },
    replaces: ["adb install / kill / copy of app data typed by hand to see whether an app gets its data back (AWAI-4117)"],
  },
  "cuttlefish-store-yotei-qa": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("rootable AOSP 17 Cuttlefish images directory"),
      evidence: host("new directory for screenshots, window dumps and logcat excerpt"),
      yoteiApk: host("rebuilt network.awai.yotei APK path"), yoteiSha256: digest("yoteiApk SHA-256"),
      storeRc147Apk: host("RC 147 AwaiStandardItonamiStore.apk path"), storeRc147Sha256: digest("RC 147 Store APK SHA-256"),
      storeV19UnsignedApk: host("AwaiStandardItonamiStore-v19-unsigned.apk path"), storeV19UnsignedSha256: digest("Store v19 unsigned APK SHA-256"),
      burauzaApk: host("optional restaged AwaiStandardBurauza APK path", false), burauzaSha256: digest("optional Burauza APK SHA-256", false),
      testKeyDir: host("directory with the public AOSP testkey.pk8 / testkey.x509.pem; never a release key"),
      apksigner: host("apksigner wrapper"),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([1-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance (never 1)" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "guest_swiftshader" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_STORE_YOTEI_QA_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => ({
        hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, setupRestart: false,
        yoteiApk: p.yoteiApk, yoteiSha256: p.yoteiSha256,
        storeRc147Apk: p.storeRc147Apk, storeRc147Sha256: p.storeRc147Sha256,
        storeV19UnsignedApk: p.storeV19UnsignedApk, storeV19UnsignedSha256: p.storeV19UnsignedSha256,
        ...(p.burauzaApk ? { burauzaApk: p.burauzaApk, burauzaSha256: p.burauzaSha256 } : {}),
        testKeyDir: p.testKeyDir, apksigner: p.apksigner,
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)),
      }),
    },
    replaces: ["manual rootable Cuttlefish verification of Yotei JSONObject.NULL and Store v18/v19 clock expiry (AWAI-4685)"],
  },
  "cuttlefish-rc149-qa": {
    effect: "read-only", stage: "boot-check",
    params: {
      hostPackage: host("Cuttlefish host package (bin/launch_cvd, bin/adb)"), images: host("cf-dev-149 images directory"),
      evidence: host("new directory for screenshots, window dumps and logcat excerpt"),
      apks: host("directory holding the 6 extracted RC 149 APKs"),
      murakumoSha256: digest("AwaiStandardMurakumo.apk SHA-256"),
      murakumoNetSha256: digest("AwaiStandardMurakumoNet.apk SHA-256"),
      itonamiSha256: digest("AwaiStandardItonami.apk SHA-256"),
      homeSha256: digest("AwaiHome.apk SHA-256"),
      kagitabaSha256: digest("AwaiStandardKagitaba.apk SHA-256"),
      burauzaSha256: digest("AwaiStandardBurauza.apk SHA-256"),
      storeSha256: digest("production-signed Store v20 APK SHA-256"),
      launcherSha256: digest("Launcher3QuickStep APK SHA-256"),
      lineageSettingsSha256: digest("LineageSettingsProvider APK SHA-256"),
      apksigner: host("apksigner wrapper"),
      runTag: { re: RE.label, required: true }, timeoutSec: { re: /^\d{2,4}$/, default: "900" },
      baseInstanceNum: { re: /^([2-9]|[1-9][0-9])$/, required: true, doc: "a free Cuttlefish instance (never 1)" },
      gpuMode: { re: /^(gfxstream_guest_angle|guest_swiftshader)$/, default: "guest_swiftshader" },
    },
    impl: {
      kind: "hosted", step: CUTTLEFISH_RC149_QA_STEP, user: "gad-cvd", timeoutMs: 3600_000,
      input: (p) => ({
        hostPackage: p.hostPackage, images: p.images, evidence: p.evidence, runTag: p.runTag, timeoutSec: Number(p.timeoutSec),
        baseInstanceNum: p.baseInstanceNum, setupRestart: true, apks: p.apks, apksigner: p.apksigner,
        storeSha256: p.storeSha256, launcherSha256: p.launcherSha256, lineageSettingsSha256: p.lineageSettingsSha256,
        apkSha256: {
          murakumo: p.murakumoSha256, murakumoNet: p.murakumoNetSha256, itonami: p.itonamiSha256,
          home: p.homeSha256, kagitaba: p.kagitabaSha256, burauza: p.burauzaSha256,
        },
        flags: CUTTLEFISH_FLAGS.map((f) => (f.startsWith("--gpu_mode=") ? "--gpu_mode=" + p.gpuMode : f)),
      }),
    },
    replaces: ["manual Cuttlefish QA of RC 149 Store v20, Launcher3QuickStep, LineageSettingsProvider and Bugs #1-#4 (AWAI-4683)"],
  },
  "rebuild-uki": {
    effect: "state-changing", stage: "installer",
    params: {
      repoRev: { re: RE.rev, required: true }, base: host("unsigned base UKI"), baseSha256: digest(""), initrd: host("new initrd"), initrdSha256: digest(""),
      out: host("new unsigned UKI (must not exist)"),
    },
    impl: {
      kind: "hosted", step: REBUILD_UKI_STEP, user: "gad", timeoutMs: 600_000, tree: ["android/desktop/pc-ab-device/lab/misc-recovery"],
      input: (p) => ({ base: p.base, baseSha256: p.baseSha256, initrd: p.initrd, initrdSha256: p.initrdSha256, out: p.out }),
    },
    replaces: ["lab/misc-recovery/rebuild-uki.py (run by hand for the installer UKIs, e.g. installer-relocate-userdata.efi)"],
  },
  "build-installer-usb": {
    effect: "state-changing", stage: "installer",
    params: {
      repoRev: { re: RE.rev, required: true }, stockIso: host(""), stockIsoSha256: digest(""), imageZst: host(""),
      archiveSha256: digest(""), imageSha256: digest(""), out: host("new ISO (must not exist)"), dryRun: flag("checks only"),
    },
    impl: {
      kind: "hosted", step: INSTALLER_USB_STEP, user: "gad", timeoutMs: 2 * 3600_000, tree: ["android/desktop/pc-ab-device/installer", "android/desktop/pc-ab-device/awai-pc-install.py"],
      input: (p) => ({ stockIso: p.stockIso, stockIsoSha256: p.stockIsoSha256, imageZst: p.imageZst, archiveSha256: p.archiveSha256, imageSha256: p.imageSha256, out: p.out, dryRun: truthy(p.dryRun), payload: INSTALLER_PAYLOAD }),
    },
    replaces: ["installer/build-overlay.py (run by hand)"],
  },
  "gen-device-json": {
    effect: "state-changing", stage: "device-file",
    params: {
      probe: local("awai.pc.probe.v1 file"), id: { re: RE.id, required: true }, reference: repoFile("reference device file"),
      installerFrom: { re: /^android\/desktop\/pc-ab-device\/devices\/[A-Za-z0-9._/-]+\.json:[A-Za-z0-9._-]+$/ },
      lan: { re: /^10\.10\.10\.\d{1,3}\/24$/ }, out: { re: DEVICE_OUT, required: true },
    },
    impl: {
      kind: "local", script: "android/desktop/pc-ab-device/gen-device-json.py", stdoutTo: "out",
      argv: (p) => [p.probe, "--id", p.id, "--reference", repo(p.reference), ...(p.installerFrom ? ["--installer-from", repo(p.installerFrom)] : []), ...(p.lan ? ["--lan", p.lan] : [])],
    },
    replaces: ["gen-device-json.py (run by hand)"],
  },
  "gen-installer-autorun": {
    effect: "state-changing", stage: "device-file",
    params: {
      mode: { re: /^(device|fleet|fleet-relocate-userdata)$/, required: true }, input: repoFile("device or fleet file"),
      installer: { re: /^[A-Za-z0-9._-]{1,60}$/, doc: "installer name (mode device)" }, out: { re: DEVICE_OUT, required: true },
    },
    impl: {
      kind: "local", script: "android/desktop/pc-ab-device/gen-installer-autorun.py", stdoutTo: "out",
      argv: (p) => (p.mode === "device" ? [repo(p.input), need(p.installer, /./, "param installer")] : [`--${p.mode}`, repo(p.input)]),
    },
    replaces: ["gen-installer-autorun.py (run by hand)"],
  },
  "gen-efi-profile": {
    effect: "state-changing", stage: "device-file",
    params: { device: repoFile("device file"), profile: { re: /^[A-Za-z0-9._-]{1,60}$/, required: true }, out: { re: /^android\/desktop\/[A-Za-z0-9._/-]+\.c$/, required: true, doc: "repo path of the profile .c" } },
    impl: { kind: "local", script: "android/desktop/pc-ab-device/gen-efi-profile.py", stdoutTo: "out", argv: (p) => [repo(p.device), p.profile] },
    replaces: ["gen-efi-profile.py (run by hand)"],
  },
  "axml-home-priority": {
    effect: "state-changing", stage: "target-files",
    params: { input: local("compiled AndroidManifest.xml"), out: local("patched output (must not exist)") },
    impl: { kind: "local", script: "android/desktop/pc-ab-device/patches/axml_home_priority.py", argv: (p) => [p.input, p.out] },
    replaces: ["patches/axml_home_priority.py (run by hand)"],
  },
  "pc-firmware-prepare": {
    effect: "state-changing", stage: "source",
    params: { source: local("Repo checkout"), firmware: local("Linux firmware source") },
    impl: { kind: "local", script: "android/desktop/pc-ab-device/pc-firmware.py", argv: (p) => ["prepare", p.source, p.firmware] },
    replaces: ["pc-firmware.py prepare (run by hand)"],
  },
};
for (const [name, r] of Object.entries(RECIPES)) {
  if (r.kind === "action") BUILD_ACTIONS[name] = { effect: "state-changing", stage: r.stage, params: r.params, impl: { kind: "recipe", steps: r.steps }, replaces: r.replaces };
}
export const BUILD_ACTION_NAMES = Object.keys(BUILD_ACTIONS);

// A release boot record identifies the host archive, not a standalone download.
// Pin both layers before returning anything. No caller-selected entry, command,
// output path or digest. The public CLI emits metadata only.
const STORE_ENTRY = "SYSTEM/product/app/AwaiStandardItonamiStore/AwaiStandardItonamiStore.apk";
const STORE_READ_LIMIT = 45 * 1024 * 1024; // base64 plus JSON fits HostRunner's 64 MiB
const PILOT_STORE_READ = String.raw`
import base64, hashlib, json, os, stat, sys, zipfile
a = json.load(sys.stdin)
def stop(reason):
    print(json.dumps({"error": reason}))
    sys.exit(0)
try:
    path = a["targetFiles"]
    if os.path.realpath(path) != path or not stat.S_ISREG(os.lstat(path).st_mode):
        stop("not-regular")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        st = os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode) or not 0 < st.st_size <= 16 * 1024**3:
            stop("invalid-archive")
        digest = hashlib.sha256()
        for chunk in iter(lambda: f.read(1024**2), b""):
            digest.update(chunk)
        if digest.hexdigest() != a["archiveSha256"]:
            stop("archive-mismatch")
        with zipfile.ZipFile(f) as z:
            entries = [e for e in z.infolist() if e.filename == a["entry"]]
            if len(entries) != 1 or not 0 < entries[0].file_size <= 256 * 1024**2:
                stop("invalid-entry")
            size = entries[0].file_size
            if a["payload"] and size > a["limit"]:
                stop("transfer-limit")
            h = hashlib.sha256()
            data = bytearray()
            with z.open(entries[0]) as src:
                for chunk in iter(lambda: src.read(1024**2), b""):
                    h.update(chunk)
                    if a["payload"]:
                        data.extend(chunk)
            if h.hexdigest() != a["apkSha256"]:
                stop("apk-mismatch")
        after = os.fstat(f.fileno())
        if (st.st_size, st.st_ctime_ns) != (after.st_size, after.st_ctime_ns):
            stop("input-changed")
    print(json.dumps({"sha256": h.hexdigest(), "bytes": size, "data": base64.b64encode(data).decode("ascii")}))
except FileNotFoundError:
    stop("not-found")
except (OSError, zipfile.BadZipFile, RuntimeError):
    stop("unreadable")
`;

/**
 * Typed SDK callers can read the signed base into memory. Persisting an APK,
 * checking its publisher and building an update stay with the build workflow.
 */
export function readPilotStore(runner: HostRunner, targetFiles: string, payload = false) {
  const spec = BUILD_FUNCTIONS["pilot-store-base"];
  if (checkParams(spec.params, { targetFiles }).reasons.length ||
      !targetFiles.endsWith("/tf-" + pilot143.incremental + ".zip"))
    throw new FleetError("INVALID_ARGUMENT", "expected pilot target-files");
  const apkSha256 = pilot143.packages.store.sha256;
  const result = runner(PILOT_STORE_READ, {
    targetFiles, entry: STORE_ENTRY, archiveSha256: pilot143.targetFilesSha256, apkSha256, payload, limit: STORE_READ_LIMIT,
  }, 180_000);
  if (typeof result.error === "string" && /^[a-z-]{1,32}$/.test(result.error))
    throw new FleetError("FUNCTION_FAILED", "pilot-store-base: " + result.error);
  const size = result.bytes;
  if (result.sha256 !== apkSha256 || typeof size !== "number" || !Number.isSafeInteger(size) ||
      size < 1 || size > 256 * 1024 ** 2 || typeof result.data !== "string" ||
      (payload ? size > STORE_READ_LIMIT || result.data.length !== 4 * Math.ceil(size / 3) : result.data !== ""))
    throw new FleetError("FUNCTION_FAILED", "invalid pilot Store response");
  const data = payload ? Buffer.from(result.data, "base64") : undefined;
  if (data && (data.length !== size || sha256(data) !== apkSha256))
    throw new FleetError("FUNCTION_FAILED", "pilot Store transfer mismatch");
  return { sha256: apkSha256, bytes: size, transferable: size <= STORE_READ_LIMIT, data };
}

/** Read-only Functions. The local ones run one fixed script and print its JSON; they record nothing. */
export const BUILD_FUNCTIONS: Record<string, { params: Record<string, ParamSpec>; script?: string; argv?: (p: Params) => string[]; steps?: Step[]; replaces: string[] }> = {
  "script-catalog": { params: {}, replaces: [] },
  "pilot-store-base": { params: { targetFiles: host("pilot 143 target-files from the boot record") },
    replaces: ["Manual extraction of the signed pilot Store base on the build host"] },
  coverage: { params: {}, replaces: [] }, "build-run-state": { params: { run: { re: RE.id, required: true } }, replaces: [] },
  "compare-pc-source": { params: COMPARE_PC_SOURCE_PARAMS(SHARED_SOURCE), replaces: ["git status and git diff over the shared source tree, typed in a shell on gad (AWAI-4863)"] },
  "check-ota-source": {
    params: {
      disk: local(""), targetFiles: local(""), scratch: local(""), lpunpack: local(""), diskSha256: digest(""), targetSha256: digest(""),
      lpunpackSha256: digest(""), slot: { re: /^(a|b)$/, required: true }, reserveBytes: { re: /^\d{1,15}$/, default: "0" },
    },
    script: "android/desktop/pc-ab-device/check-ota-source.py",
    argv: (p) => ["--disk", p.disk, "--target-files", p.targetFiles, "--scratch", p.scratch, "--lpunpack", p.lpunpack, "--disk-sha256", p.diskSha256,
      "--target-sha256", p.targetSha256, "--lpunpack-sha256", p.lpunpackSha256, "--slot", p.slot, "--reserve-bytes", p.reserveBytes],
    replaces: ["check-ota-source.py (run by hand)"],
  },
  "boot-default": {
    params: { mode: { re: /^(cfg|env|image)$/, required: true }, input: local("") },
    script: "android/desktop/pc-ab-device/boot-default.py", argv: (p) => [p.mode, p.input], replaces: ["boot-default.py (run by hand)"],
  },
  "pc-firmware-verify": {
    params: { targetFiles: local(""), firmware: local(""), generic: flag("") },
    script: "android/desktop/pc-ab-device/pc-firmware.py",
    argv: (p) => ["verify", p.targetFiles, p.firmware, ...(truthy(p.generic) ? ["--generic"] : [])], replaces: ["pc-firmware.py verify (run by hand)"],
  },
  "run-tests": {
    params: {
      suite: { re: new RegExp(`^(${Object.keys(TEST_SUITES).join("|")})$`), required: true },
      ...Object.fromEntries(Object.values(TEST_SUITES).flatMap((t) => Object.entries(t.params ?? {})).map(([k, v]) => [k, { ...v, required: false }])),
    },
    replaces: ["the unittest / node --test / javac / nbb / bazel test lines of the build and RC READMEs"],
  },
  ...Object.fromEntries(Object.entries(RECIPES).filter(([, r]) => r.kind === "function").map(([k, r]) => [k, { params: r.params, steps: r.steps, replaces: r.replaces }])),
};

function need(v: string | undefined, re: RegExp, name: string): string {
  if (v === undefined || !re.test(v)) throw new FleetError("INVALID_ARGUMENT", name);
  return v;
}
const repo = (rel: string) => path.join(REPO_ROOT, rel);

// ------------------------------------------------------------------------------------------- validation

/** Defaults filled in, then every parameter checked. Returns the parameters and the refusal reasons. */
export function checkParams(specs: Record<string, ParamSpec>, given: Params): { params: Params; reasons: string[] } {
  const reasons: string[] = [];
  const params: Params = {};
  for (const key of Object.keys(given)) if (!specs[key]) reasons.push(`unknown-param:${key}`);
  for (const [key, spec] of Object.entries(specs)) {
    const value = given[key] ?? spec.default;
    if (value === undefined) {
      if (spec.required) reasons.push(`missing-param:${key}`);
      continue;
    }
    if (!spec.re.test(value)) reasons.push(`invalid-param:${key}`);
    else if (FORBIDDEN_VALUE.test(value)) reasons.push(`forbidden-value:${key}`);
    else if (value.split("/").includes("..")) reasons.push(`dotdot:${key}`);
    params[key] = value;
  }
  if (params.channel !== undefined && params.channel !== "pilot") reasons.push("pilot-channel-only");
  if (params.args !== undefined && !reasons.some((r) => r.endsWith(":args"))) {
    try {
      const args = JSON.parse(params.args) as unknown[];
      if (!Array.isArray(args) || args.length > 40 || args.some((a) => typeof a !== "string" || !SAFE_ARG.test(a))) reasons.push("invalid-param:args");
      else if (args.some((a) => FORBIDDEN_VALUE.test(a as string) || KEY_ARG.test(a as string))) reasons.push("forbidden-value:args");
      else if (args.some((a) => (a as string).split("/").includes(".."))) reasons.push("dotdot:args");
    } catch { reasons.push("invalid-param:args"); }
  }
  if (params.replacements) {
    try {
      const reps = JSON.parse(params.replacements) as Array<Record<string, string>>;
      if (!Array.isArray(reps) || reps.length > 32) reasons.push("invalid-param:replacements");
      else for (const r of reps) {
        if (!r || !APK_ENTRY.test(String(r.entry)) || !RE.hostPath.test(String(r.source)) || !RE.sha256.test(String(r.sha256)) || FORBIDDEN_VALUE.test(String(r.source))) {
          reasons.push("invalid-param:replacements"); break;
        }
      }
    } catch { reasons.push("invalid-param:replacements"); }
  }
  if (params.etcFiles) {
    try {
      const files = JSON.parse(params.etcFiles) as Array<Record<string, string>>;
      if (!Array.isArray(files) || files.length > 32) reasons.push("invalid-param:etcFiles");
      else for (const e of files) {
        if (!e || !ETC_ENTRY.test(String(e.entry)) || !RE.hostPath.test(String(e.source)) || !RE.sha256.test(String(e.sha256)) || FORBIDDEN_VALUE.test(String(e.source))) {
          reasons.push("invalid-param:etcFiles"); break;
        }
      }
    } catch { reasons.push("invalid-param:etcFiles"); }
  }
  if (params.overlayFiles) {
    try {
      const files = JSON.parse(params.overlayFiles) as Array<Record<string, string>>;
      if (!Array.isArray(files) || files.length > 48) reasons.push("invalid-param:overlayFiles");
      else for (const o of files) {
        if (!o || !OVERLAY_ENTRY.test(String(o.entry)) || !RE.hostPath.test(String(o.source)) || !RE.sha256.test(String(o.sha256)) || FORBIDDEN_VALUE.test(String(o.source))) {
          reasons.push("invalid-param:overlayFiles"); break;
        }
      }
    } catch { reasons.push("invalid-param:overlayFiles"); }
  }
  if (params.frameworkFiles) {
    try {
      const files = JSON.parse(params.frameworkFiles) as Array<Record<string, string>>;
      if (!Array.isArray(files) || files.length > 32) reasons.push("invalid-param:frameworkFiles");
      else for (const fw of files) {
        if (!fw || !FRAMEWORK_ENTRY.test(String(fw.entry)) || !RE.hostPath.test(String(fw.source)) || !RE.sha256.test(String(fw.sha256)) || FORBIDDEN_VALUE.test(String(fw.source))) {
          reasons.push("invalid-param:frameworkFiles"); break;
        }
      }
    } catch { reasons.push("invalid-param:frameworkFiles"); }
  }
  if (params.removeEntries) {
    try {
      const entries = JSON.parse(params.removeEntries) as unknown[];
      if (!Array.isArray(entries) || entries.length > 16) reasons.push("invalid-param:removeEntries");
      else for (const entry of entries) {
        if (typeof entry !== "string" || !REMOVABLE_ENTRY.test(entry) || entry.split("/").includes("..")) {
          reasons.push("invalid-param:removeEntries"); break;
        }
      }
    } catch { reasons.push("invalid-param:removeEntries"); }
  }
  return { params, reasons };
}

/** The code an Action runs, by digest: the local script file, or the git tree of repoRev shipped to the host. */
export function implementationDigests(spec: BuildActionSpec, params: Params, loadTree = gitTree): Record<string, string> {
  const impl = spec.impl;
  if (impl.kind === "local") return { [impl.script]: sha256(readFileSync(repo(impl.script))) };
  if (impl.kind === "recipe") return recipeDigests(impl.steps);
  if (impl.kind === "fleet") {
    return { [`fleet-ops:${impl.fleetKind}`]: sha256(Buffer.concat(["fleet-ops.mts", "fleet-builders.mts"].map((f) => readFileSync(path.join(HERE, f))))) };
  }
  const out: Record<string, string> = { program: sha256(impl.step) };
  if (impl.tree) out[`tree@${params.repoRev}`] = sha256(loadTree(params.repoRev, impl.tree));
  return out;
}

/** A recipe by digest: its steps, and every repo file they name. */
export function recipeDigests(steps: Step[]): Record<string, string> {
  const out: Record<string, string> = { steps: sha256(canonical(steps)) };
  for (const f of recipeFiles(steps)) out[f] = sha256(readFileSync(repo(f)));
  return out;
}

export function gitTree(rev: string, paths: readonly string[]): Buffer {
  return execFileSync("git", ["-C", REPO_ROOT, "archive", "--format=tar", need(rev, RE.rev, "repoRev"), "--", ...paths], { maxBuffer: 512 * 1024 * 1024 });
}

export function receiptDigest(action: string, runId: string, params: Params, impl: Record<string, string>): string {
  return sha256(canonical({ action, runId, params, impl, policy: BUILD_OPS_POLICY.version }));
}

export type BuildValidation = { decision: "allow-execute" | "fail-closed-block"; reasons: string[]; receipt: string; params: Params; implementationSha256: Record<string, string> };

export function validateBuildAction(action: string, runId: string, given: Params, loadTree = gitTree): BuildValidation {
  const spec = BUILD_ACTIONS[action];
  if (!spec) return { decision: "fail-closed-block", reasons: [`unknown-action:${action}`], receipt: "", params: {}, implementationSha256: {} };
  const { params, reasons } = checkParams(spec.params, given);
  if (action === "stage-build-candidate" && params.mode === "stage" && params.otaLayout === "true" && !params.updaterFeed) {
    reasons.push("ota-layout-stage-needs-updaterFeed");
  }
  if (action === "stage-target-files") {
    const hasZip = Boolean(params.previousTargetFiles || params.previousSha256);
    const hasTree = Boolean(params.previousTree || params.previousBootSha256);
    if (hasZip && hasTree) reasons.push("give-only-one-of-previousTargetFiles-or-previousTree");
    else if (hasZip && (!params.previousTargetFiles || !params.previousSha256)) reasons.push("previousTargetFiles-needs-previousSha256");
    else if (hasTree && (!params.previousTree || !params.previousBootSha256)) reasons.push("previousTree-needs-previousBootSha256");
    else if (!hasZip && !hasTree) reasons.push("missing-previousTargetFiles-or-previousTree");
  }
  if (action === "add-img-to-target-files") {
    const rehearsal = params.vbmeta === "rehearsal-placeholder";
    if (rehearsal && (!params.rollbackIndex || !params.vbmetaOut)) reasons.push("rehearsal-placeholder-needs-rollbackIndex-and-vbmetaOut");
    if (!rehearsal && (params.rollbackIndex || params.vbmetaOut)) reasons.push("rollbackIndex-and-vbmetaOut-only-with-rehearsal-placeholder");
    if (rehearsal && params.vbmetaOut && existsSync(params.vbmetaOut)) reasons.push("vbmetaOut-exists");
  }
  if (action === "pack-target-files" && params.signedVbmeta) {
    if (!existsSync(params.signedVbmeta)) reasons.push("signedVbmeta-missing");
    else if (sha256(readFileSync(params.signedVbmeta)) !== params.signedVbmetaSha256) reasons.push("signedVbmeta-sha256-mismatch");
  }
  let impl: Record<string, string> = {};
  if (!reasons.length) {
    try {
      impl = implementationDigests(spec, params, loadTree);
      // A mutable standard-apps lock at the same path must invalidate the receipt.
      if (action === "stage-standard-apps") impl["standard-apps.lock"] = sha256(readFileSync(params.lock));
    } catch (error) { reasons.push(`implementation-unavailable:${String((error as Error).message).slice(0, 120)}`); }
  }
  const receipt = reasons.length ? "" : receiptDigest(action, runId, params, impl);
  return { decision: reasons.length ? "fail-closed-block" : "allow-execute", reasons, receipt, params, implementationSha256: impl };
}

/** remove-build-output: the path must be the tree or outZip of a done build-ops run in the journal. */
export function sourceRunReasons(journal: BuildJournal, action: string, params: Params): string[] {
  if (action !== "remove-build-output" || !params.sourceRun) return [];
  const src = journal.runs().get(params.sourceRun);
  if (!src || src.state !== "done") return ["source-run-not-done"];
  const sp = JSON.parse(String(src.parametersJson ?? "{}")) as Params;
  if (![sp.tree, sp.outZip].includes(params.path)) return ["path-not-an-output-of-source-run"];
  if (params.path === sp.outZip && !params.sha256) return ["zip-needs-sha256"];
  return [];
}

// ------------------------------------------------------------------------------------------- journal

export type BuildJournalLine = { seq: number; at: string; action: string; params: Record<string, unknown>; mirror: string };

/** Append-only journal of BuildActionRun rows (authoritative), mirrored to the loopback OSDK server when it is set. */
export class BuildJournal {
  readonly file: string;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "actions.jsonl");
  }
  lines(): BuildJournalLine[] {
    return existsSync(this.file) ? readFileSync(this.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as BuildJournalLine) : [];
  }
  runs(): Map<string, Record<string, unknown>> {
    const out = new Map<string, Record<string, unknown>>();
    for (const l of this.lines()) {
      if (l.action === "record-build-action-run" || l.action === "complete-build-action-run") {
        const id = String(l.params.runId);
        out.set(id, { ...(out.get(id) ?? {}), ...l.params });
      }
    }
    return out;
  }
  append(action: string, params: Record<string, unknown>, mirror: string) {
    appendFileSync(this.file, `${JSON.stringify({ seq: this.lines().length + 1, at: new Date().toISOString(), action, params, mirror })}\n`);
  }
}

export type BuildWriter = { journal: BuildJournal; mirror: (action: string, params: Record<string, unknown>) => Promise<string> };

export async function buildMirror(action: string, params: Record<string, unknown>): Promise<string> {
  const route = await osdkRoute(BUILD_OPS_ONTOLOGY);
  if (route.route !== "osdk") return `local:${route.reason}`;
  const body = action === "complete-build-action-run" ? (({ runId, ...rest }) => ({ objectToModifyParameter: runId, ...rest }))(params) : params;
  const outcome = await applyActionChecked(route.client, { type: "action", apiName: action }, body);
  console.error(summarizeOutcome(outcome));
  return outcome.status === "applied" ? "osdk:applied" : `osdk:${outcome.status}`;
}

async function record(writer: BuildWriter, action: "record-build-action-run" | "complete-build-action-run", params: Record<string, unknown>) {
  const runs = writer.journal.runs();
  const id = String(params.runId);
  if (action === "record-build-action-run" && runs.has(id)) throw new FleetError("ALREADY_EXISTS", `BuildActionRun ${id}`);
  if (action === "complete-build-action-run" && !runs.has(id)) throw new FleetError("NOT_FOUND", `BuildActionRun ${id}`);
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));
  writer.journal.append(action, clean, await writer.mirror(action, clean));
}

// --------------------------------------------------------------------------------------- validate / execute

export type BuildOpsContext = {
  writer: BuildWriter;
  runner: HostRunner;
  gate?: Gate;
  now?: () => string;
  loadTree?: (rev: string, paths: readonly string[]) => Buffer;
  /** Runs a local script: python3 -I with the given arguments; returns stdout. */
  runLocal?: (script: string, argv: string[]) => string;
  /** fleet-ops main with this run's fleet writer (AWAI_FLEET_HISTORY). */
  fleet?: (argv: string[]) => Promise<unknown>;
  writeFile?: (file: string, data: string) => void;
  /** Runs one expanded recipe step and returns its stdout. */
  runStep?: (step: RecipeStepRun) => string;
};

const nowOf = (ctx: BuildOpsContext) => (ctx.now ?? (() => new Date().toISOString()))();

/** VALIDATE_ONLY: records the run (validated or refused) and returns its receipt. */
export async function validate(ctx: BuildOpsContext, action: string, given: Params, opts: { runId?: string; issueKey?: string } = {}) {
  const now = nowOf(ctx);
  const runId = opts.runId ?? `${action}.${now.replace(/[^0-9]/g, "").slice(0, 14)}`;
  if (!RE.id.test(runId)) throw new FleetError("INVALID_ARGUMENT", "--run");
  if (opts.issueKey !== undefined && !RE.issue.test(opts.issueKey)) throw new FleetError("INVALID_ARGUMENT", "--issue");
  const v = validateBuildAction(action, runId, given, ctx.loadTree);
  const extra = sourceRunReasons(ctx.writer.journal, action, v.params);
  if (extra.length) Object.assign(v, { decision: "fail-closed-block", reasons: [...v.reasons, ...extra], receipt: "" });
  const spec = BUILD_ACTIONS[action];
  await record(ctx.writer, "record-build-action-run", {
    runId, actionName: action, mode: "VALIDATE_ONLY", decision: v.decision, reasons: JSON.stringify(v.reasons), validateReceiptDigest: v.receipt,
    parametersJson: JSON.stringify(v.params), implementation: spec?.impl.kind ?? "unknown", implementationSha256: JSON.stringify(v.implementationSha256),
    state: v.decision === "allow-execute" ? "validated" : "refused", policyVersion: BUILD_OPS_POLICY.version, issueKey: opts.issueKey,
    requiresOwner: false, at: now, updatedAt: now,
  });
  return { runId, decision: v.decision, reasons: v.reasons, receipt: v.receipt, implementationSha256: v.implementationSha256 };
}

/** VALIDATE_AND_EXECUTE: re-validates the recorded parameters, checks the receipt and its age, runs, records the evidence. */
export async function execute(ctx: BuildOpsContext, runId: string, receipt: string, approvalRef: string) {
  const now = nowOf(ctx);
  const run = ctx.writer.journal.runs().get(runId);
  if (!run) throw new FleetError("NOT_FOUND", `BuildActionRun ${runId}`);
  if (run.state !== "validated" || run.mode !== "VALIDATE_ONLY") throw new FleetError("NOT_VALIDATED", `${runId} is ${String(run.state)}`);
  if (!RE.sha256.test(receipt)) throw new FleetError("INVALID_ARGUMENT", "--receipt");
  if (!RE.text.test(approvalRef) || /op:\/\//.test(approvalRef)) throw new FleetError("INVALID_ARGUMENT", "--approval (a reference, never a vault path)");
  const action = String(run.actionName);
  const v = validateBuildAction(action, runId, JSON.parse(String(run.parametersJson)) as Params, ctx.loadTree);
  const reasons = [...v.reasons, ...sourceRunReasons(ctx.writer.journal, action, v.params)];
  if (v.receipt !== receipt) reasons.push("validate-receipt-missing-or-stale");
  const age = Date.parse(now) - Date.parse(String(run.at));
  if (!(age >= 0 && age <= MAX_RECEIPT_AGE_MS)) reasons.push("validate-receipt-expired");
  const complete = (fields: Record<string, unknown>) => record(ctx.writer, "complete-build-action-run", { runId, updatedAt: nowOf(ctx), ...fields });
  if (reasons.length) {
    await complete({ mode: "VALIDATE_AND_EXECUTE", decision: "fail-closed-block", reasons: JSON.stringify(reasons), state: "refused", approvalRef });
    throw new FleetError("BUILD_ACTION_REFUSED", reasons.join(", "));
  }
  const spec = BUILD_ACTIONS[action];
  const guarded = spec.impl.kind === "recipe" ? guardedStep(spec.impl.steps, v.params) : undefined;
  await complete({ mode: "VALIDATE_AND_EXECUTE", decision: "allow-execute", state: "executing", approvalRef, guard: guarded ? guardBinding(guarded.program, guarded.argv) : undefined });
  let result: { ok: boolean; summary: string; evidence: unknown; fleetOperationId?: string };
  try {
    result = await perform(ctx, action, v.params, runId, approvalRef, guarded ? guardEnv(receipt, ctx.writer.journal.file) : undefined);
  } catch (error) {
    result = { ok: false, summary: String((error as Error).message).slice(0, 300), evidence: String((error as Error).message) };
  }
  await complete({ state: result.ok ? "done" : "failed", resultSummary: result.summary.slice(0, 1000), evidenceSha256: sha256(canonical(result.evidence)), fleetOperationId: result.fleetOperationId });
  return { runId, state: result.ok ? "done" : "failed", summary: result.summary, evidence: result.evidence, fleetOperationId: result.fleetOperationId };
}

const defaultRunLocal = (script: string, argv: string[]) =>
  execFileSync("python3", ["-I", repo(script), ...argv], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 3600_000 });

export type RecipeStepRun = { argv: string[]; cwd?: string; env?: Record<string, string>; guarded?: true };
/** Runs one expanded step from the repo root (or its cwd): no shell; stderr goes to the operator's terminal. */
const defaultRunStep = (step: RecipeStepRun) =>
  execFileSync(step.argv[0], step.argv.slice(1), {
    cwd: step.cwd ? path.resolve(REPO_ROOT, step.cwd) : REPO_ROOT, env: { ...process.env, ...(step.env ?? {}) },
    encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 12 * 3600_000, stdio: ["ignore", "pipe", "inherit"],
  });

/** Runs a recipe's steps in order and stops at the first failure. */
export function runRecipe(ctx: BuildOpsContext, steps: Step[], params: Params, guard?: Record<string, string>) {
  const run = ctx.runStep ?? defaultRunStep;
  const done: Array<{ argv0: string; stdoutSha256: string }> = [];
  let last = "";
  for (const step of steps) {
    const expanded = expandStep(step, params);
    if (expanded.guarded && guard) expanded.env = { ...(expanded.env ?? {}), ...guard };
    try { last = run(expanded); } catch (error) {
      return { ok: false, done, failed: expanded.argv.slice(0, 3).join(" "), error: String((error as Error).message).slice(0, 600), stdout: last };
    }
    done.push({ argv0: expanded.argv[0], stdoutSha256: sha256(last) });
  }
  return { ok: true, done, stdout: last };
}

async function perform(ctx: BuildOpsContext, action: string, params: Params, runId: string, approvalRef: string, guard?: Record<string, string>) {
  const { impl } = BUILD_ACTIONS[action];
  const source = action !== "source-build-overlay" ? undefined : requireRecordedSource(ctx.runner, PRELUDE_PY, params, nowOf(ctx));
  if (impl.kind === "hosted") {
    const input: Record<string, unknown> = Object.fromEntries(Object.entries({ ...impl.input(params), sourceCheck: source }).filter(([, v]) => v !== undefined));
    if (impl.tree) {
      const tree = (ctx.loadTree ?? gitTree)(params.repoRev, impl.tree);
      input.tree = tree.toString("base64");
      input.treeSha256 = sha256(tree);
    }
    // The hosted workdir follows fleet-ops' operation id shape, so HOSTED_PROGRAM accepts it. A run id has the second it
    // was made in, so the input belongs to it too: two runs of one second must not share a folder and a unit.
    const operationId = `op-${nowOf(ctx).slice(0, 10)}-${sha256(JSON.stringify([runId, input])).slice(0, 8)}`;
    const res = ctx.runner(HOSTED_PROGRAM, hostedInput(operationId, impl.step, impl.user, input), impl.timeoutMs);
    if (res.ok && impl.after) Object.assign(res, impl.after(params, res as Record<string, unknown>));
    const { tree: _t, vbmetaImage: _v, ...shown } = res as Record<string, unknown>;
    return { ok: Boolean(res.ok), summary: res.ok ? `${action} ok` + digestNote(res) : `${action} failed: ${String(res.error ?? res.logTail ?? "").slice(0, 400)}`, evidence: source ? { ...shown, source } : shown };
  }
  if (impl.kind === "fleet") {
    const fleet = ctx.fleet ?? ((argv: string[]) => fleetMain(argv, { runner: ctx.runner, gate: ctx.gate }));
    const { artifact, ...rest } = params;
    const flags = [...(artifact ? ["--artifact", artifact] : []), ...Object.entries(rest).flatMap(([k, v]) => ["--param", `${k}=${v}`])];
    const operationId = String(await fleet(["plan", "--kind", impl.fleetKind, ...flags, "--by", `build-ops:${runId}`]));
    const r = (await fleet(["run", "--operation", operationId, "--approval", `build-ops:${runId}:${approvalRef}`])) as Record<string, unknown>;
    return { ok: r?.state === "done", summary: String(r?.summary ?? r?.state ?? "no result"), evidence: r, fleetOperationId: operationId };
  }
  if (impl.kind === "recipe") {
    const r = runRecipe(ctx, impl.steps, params, guard);
    return { ok: r.ok, summary: r.ok ? `${action} ok (${r.done.length} steps)` : `${action} failed at ${r.failed}: ${r.error}`, evidence: { ...r, stdout: r.stdout.slice(-600) } };
  }
  const run = ctx.runLocal ?? defaultRunLocal;
  const stdout = run(impl.script, impl.argv(params));
  if (impl.stdoutTo) {
    const target = repo(params[impl.stdoutTo]);
    (ctx.writeFile ?? ((f: string, d: string) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, d); }))(target, stdout);
    return { ok: true, summary: `${action} wrote ${params[impl.stdoutTo]} (sha256 ${sha256(stdout).slice(0, 12)})`, evidence: { out: params[impl.stdoutTo], sha256: sha256(stdout), bytes: Buffer.byteLength(stdout) } };
  }
  return { ok: true, summary: `${action} ok`, evidence: { stdoutSha256: sha256(stdout), stdoutTail: stdout.slice(-600) } };
}

function digestNote(res: Record<string, unknown>): string {
  for (const key of ["targetFilesSha256", "outZipSha256", "outSha256"]) if (typeof res[key] === "string") return `: ${key} ${String(res[key]).slice(0, 12)}`;
  return "";
}

// ---------------------------------------------------------------------------------------------- Functions

export type ScriptRow = { path: string; disposition: string; reachedBy?: string; ownerScope?: string; before: string; reason: string };
export const SCRIPT_CATALOG_FILE = path.join(HERE, "build-scripts.json");

export function loadCatalog(file = SCRIPT_CATALOG_FILE): ScriptRow[] {
  return (JSON.parse(readFileSync(file, "utf8")) as { scripts: ScriptRow[] }).scripts;
}

/** Every .py / .sh under android/desktop/pc-ab-device outside osdk/, from git. */
export function trackedScripts(): string[] {
  return execFileSync("git", ["-C", REPO_ROOT, "ls-files", "--", "android/desktop/pc-ab-device"], { encoding: "utf8" })
    .split("\n").filter((p) => /\.(py|sh)$/.test(p) && !p.startsWith("android/desktop/pc-ab-device/osdk/")).sort();
}

/**
 * Function coverage: operation scripts (everything that is run as a step, not tests, libraries, on-device payloads or
 * generated files) reached through an Action, Function or fleet operation, before and after.
 */
export function coverage(rows: ScriptRow[]) {
  const ops = rows.filter((r) => !["test", "library", "on-device", "generated", "retired", "other-scope"].includes(r.disposition));
  const viaOsdk = (r: ScriptRow) => ["action", "function", "fleet-operation", "shipped-helper"].includes(r.disposition);
  const before = ops.filter((r) => r.before === "action").length;
  const after = ops.filter(viaOsdk).length;
  return {
    operationScripts: ops.length, beforeViaOsdk: before, afterViaOsdk: after,
    beforePct: ops.length ? Math.round((1000 * before) / ops.length) / 10 : 100, afterPct: ops.length ? Math.round((1000 * after) / ops.length) / 10 : 100,
    retired: rows.filter((r) => r.disposition === "retired").map((r) => r.path),
    otherScope: rows.filter((r) => r.disposition === "other-scope").map((r) => `${r.path} (${r.ownerScope})`),
    direct: ops.filter((r) => !viaOsdk(r)).map((r) => r.path),
  };
}

export async function runFunction(ctx: BuildOpsContext, name: string, given: Params) {
  const fn = BUILD_FUNCTIONS[name];
  if (!fn) throw new FleetError("UNKNOWN_FUNCTION", name);
  const { params, reasons } = checkParams(fn.params, given);
  if (reasons.length) throw new FleetError("INVALID_ARGUMENT", reasons.join(", "));
  if (name === "script-catalog") return loadCatalog(); if (name === "pilot-store-base") return readPilotStore(ctx.runner, params.targetFiles);
  if (name === "compare-pc-source") return compareFunction(ctx.runner, PRELUDE_PY, params, nowOf(ctx));
  if (name === "coverage") return coverage(loadCatalog());
  if (name === "build-run-state") return ctx.writer.journal.runs().get(params.run) ?? null;
  const steps = name === "run-tests" ? TEST_SUITES[params.suite].steps : fn.steps;
  if (steps) {
    let r: ReturnType<typeof runRecipe>;
    try { r = runRecipe(ctx, steps, params); } catch (error) { throw new FleetError("INVALID_ARGUMENT", String((error as Error).message)); }
    if (!r.ok) throw new FleetError("FUNCTION_FAILED", `${name}: ${r.failed}: ${r.error}`);
    try { return JSON.parse(r.stdout); } catch { return { ok: true, steps: r.done.length, stdoutTail: r.stdout.slice(-4000) }; }
  }
  const stdout = (ctx.runLocal ?? defaultRunLocal)(fn.script!, fn.argv!(params));
  try { return JSON.parse(stdout); } catch { return { stdout: stdout.slice(-4000) }; }
}

// ---------------------------------------------------------------------------------------------------- CLI

function parseArgs(argv: string[]) {
  const flags: Record<string, string> = {}, params: Params = {}, positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--param") {
      const [k, ...v] = (argv[++i] ?? "").split("=");
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(k) || !v.length) throw new FleetError("INVALID_ARGUMENT", "--param key=value");
      params[k] = v.join("=");
    } else if (arg.startsWith("--")) flags[arg.slice(2)] = argv[++i] ?? "";
    else positional.push(arg);
  }
  return { flags, params, positional };
}

export async function cli(argv: string[], deps: Partial<BuildOpsContext> = {}) {
  const [command, ...rest] = argv;
  const { flags, params, positional } = parseArgs(rest);
  if (command === "actions") {
    return Object.fromEntries(Object.entries(BUILD_ACTIONS).map(([k, s]) => [k, { effect: s.effect, stage: s.stage, implementation: s.impl.kind, params: Object.keys(s.params), replaces: s.replaces }]));
  }
  const historyDir = flags.history ?? process.env.AWAI_BUILD_HISTORY;
  if (!deps.writer && !/^\/.+/.test(String(historyDir ?? ""))) throw new FleetError("INVALID_ARGUMENT", "--history or AWAI_BUILD_HISTORY (absolute path)");
  const writer = deps.writer ?? { journal: new BuildJournal(String(historyDir)), mirror: buildMirror };
  const gatePath = flags.gate ?? process.env.AWAI_FLEET_GATE;
  const ctx: BuildOpsContext = {
    writer, runner: deps.runner ?? sshRunner(), gate: deps.gate ?? (gatePath ? gateCli(gatePath) : undefined), now: deps.now, loadTree: deps.loadTree,
    runLocal: deps.runLocal, fleet: deps.fleet, writeFile: deps.writeFile, runStep: deps.runStep,
  };
  switch (command) {
    case "validate": return validate(ctx, need(flags.action, RE.id, "--action"), params, { runId: flags.run, issueKey: flags.issue });
    case "execute": return execute(ctx, need(flags.run, RE.id, "--run"), String(flags.receipt ?? ""), String(flags.approval ?? ""));
    case "function": return runFunction(ctx, String(positional[0] ?? ""), params);
    default: throw new FleetError("USAGE", `${command}: validate | execute | function | actions`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  cli(process.argv.slice(2)).then((r) => console.log(JSON.stringify(r, null, 2)), (e) => { console.error(String((e as Error).message)); process.exit(1); });
}
