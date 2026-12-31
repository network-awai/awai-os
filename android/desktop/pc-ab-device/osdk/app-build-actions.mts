// The build-ops Action that builds an app of the OS image, unsigned, from a stated commit of its own repository (AWAI-4885).
// The commit is what AWAI-4879 asks for with every app: the record names it, and the build host gets exactly that tree.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { BuildActionSpec } from "./build-ops.mts";

type Param = BuildActionSpec["params"][string];
interface TauriApp {
  repository: string; directory: string; paths: string[]; packageName: string; env: Record<string, string>; initAndroid: boolean; abis: string[];
  /** Installs with the pnpm version package.json names, in these directories; an app with a release script lists none. The others use npm ci. */
  pnpm?: string[];
  /** The app's own command that installs, builds the page and the APK, and writes gen/android, which is not in the repository. */
  command?: string[];
  /** Pinned libraries that are not in the repository. They come from an earlier APK of the app, and the app's own check compares each with its pin. */
  engine?: { directory: string; check: string[] };
  /** The app has a release script of its own. The build host has no private lists, so before the APK is signed its gate runs again, with --release and the record, where they are. It gets --out and --commit, checks its page and the finished APK, and writes these files next to the APK. */
  release?: { script: string; apk: string; records: string[] };
}
const BOTH = ["arm64-v8a", "x86_64"];
const TARGETS: Record<string, string> = { "arm64-v8a": "aarch64", x86_64: "x86_64" };
const MURAKUMO = ["apps/murakumo", "packages", "otehon/shell/vendor", "android/client/assets", "android/home/src/network/awai/review"];
/** The certificate of the inference broker, android/release-signing/delegated/inference-broker-apk.x509.pem. Murakumo trusts no other broker. */
const BROKER_SIGNER = "9d2f70b6d26aa0fefbbbc30edd6165cdc60e1a1bbda514edef9c68bb80a6e009";
/** One APK of an app serves the PC and the arm64 image, so it is signed once. The apps: repository, directory of the Tauri project, what git archive packs of it, package, processors, and the environment and extra steps its release build needs. */
export const TAURI_APPS: Record<string, TauriApp> = {
  // app-hozon builds network.awai.hozon by default since #45; "legacy" is the Drive package of installed images. Older commits ignore it.
  drive: { repository: "network-awai/app-hozon", directory: "tauri", paths: ["tauri"], packageName: "network.awai.drive", env: { AWAI_PACKAGE_ROLE: "legacy" }, initAndroid: false, abis: BOTH },
  dougaka: { repository: "cloud-itonami/app-itonami-dougaka", directory: "app", paths: [".", ":(exclude)docs", ":(exclude)legacy", ":(exclude)server"], packageName: "network.itonami.dougaka", env: {}, initAndroid: false, abis: BOTH, pnpm: [".."],
    command: ["node", "scripts/android-apk.mts", "universal", "release"] },
  // A vendored source has a licence link that leads out of the repository.
  burauza: { repository: "network-awai/app-burauza", directory: ".", paths: [".", ":(exclude,glob)**/CHARTER-RIDER.md"], packageName: "network.awai.burauza", env: {}, initAndroid: false, abis: BOTH, pnpm: ["."] },
  kagitaba: { repository: "network-awai/app-kagitaba", directory: ".", paths: ["."], packageName: "network.awai.kagitaba", env: {}, initAndroid: false, abis: BOTH, pnpm: [".", "osdk"] },
  murakumo: { repository: "network-awai/awai-os", directory: "apps/murakumo", paths: MURAKUMO, packageName: "network.awai.murakumo", env: { AWAI_BROKER_SIGNER_SHA256: BROKER_SIGNER }, initAndroid: false, abis: BOTH,
    engine: { directory: "src-tauri/gen/android/app/src/main/jniLibs", check: ["python3", "-I", "scripts/verify-native-pins.py"] } },
  "murakumo-net": { repository: "network-awai/awai-os", directory: "apps/murakumo-net", paths: ["apps/murakumo-net", ...MURAKUMO], packageName: "network.awai.murakumo.net", env: {}, initAndroid: false, abis: BOTH },
  // The public release build: the web page with the modules cleared for release, checked before it is packed and in the finished APK.
  itonami: { repository: "cloud-itonami/itonami", directory: ".", packageName: "network.itonami.app", env: {}, initAndroid: false, abis: BOTH,
    paths: [".", ":(exclude)docs/evidence"],
    release: { script: "scripts/build-android-apk.mts", apk: "itonami-unsigned.apk", records: ["dist.modules.json", "dist.release-data"] } },
};

export const BUILD_TAURI_APK_BODY = String.raw`

def out_of(argv):
    p = subprocess.run(argv, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr
try:
    work, out, home = host_path(a["work"], "work"), host_path(a["out"], "out"), os.path.expanduser("~gad")
    sdk = home + "/android-sdk"
    if any(os.path.lexists(p) for p in (work, out, out + ".record")):
        raise ValueError("work and out must not exist")
    os.makedirs(work)
    data = base64.b64decode(a["source"])
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        if tar.pax_headers.get("comment") != a["commit"]:
            raise ValueError("the source archive is not of the stated commit")
        tar.extractall(os.path.join(work, "source"), filter="data")
    app = os.path.join(work, "source", a["directory"])
    for d in ("home", "tmp", "npm", "cargo", "gradle", "bin", "corepack", "pnpm"):
        os.mkdir(os.path.join(work, d))
    for name in [n for n in os.environ if n.startswith("AWAI_")]:
        del os.environ[name]
    jdk = home + "/awai-desktop-e0b6e768/src/prebuilts/jdk/jdk21/linux-x86"  # the host has a runtime only, without javac
    # Caches stay in the work directory; the SDK is shared, so Gradle may not add to it.
    os.environ.update({"HOME": os.path.join(work, "home"), "TMPDIR": os.path.join(work, "tmp"), "npm_config_cache": os.path.join(work, "npm"), "npm_config_store_dir": os.path.join(work, "pnpm"), "COREPACK_HOME": os.path.join(work, "corepack"), "COREPACK_ENABLE_DOWNLOAD_PROMPT": "0", "CARGO_HOME": os.path.join(work, "cargo"),
        "GRADLE_USER_HOME": os.path.join(work, "gradle"), "RUSTUP_HOME": home + "/.rustup", "RUSTUP_TOOLCHAIN": "stable", "ANDROID_HOME": sdk, "NDK_HOME": sdk + "/ndk/27.0.12077973", "JAVA_HOME": jdk,
        "CARGO_BUILD_JOBS": str(a["jobs"]), "CI": "true", "ORG_GRADLE_PROJECT_android.builder.sdkDownload": "false",
        "PATH": os.path.join(work, "bin") + ":/opt/itonami-node-v22.23.3/bin:" + home + "/.cargo/bin:" + jdk + "/bin:/usr/local/bin:/usr/bin:/bin", **a["env"]})
    os.chdir(app)
    tauri, times = os.path.join(app, "node_modules/.bin/tauri"), {}
    if not a.get("release"):
        # rustc and the C compiler write source paths into the library: these stand for the folders of the host. The variable
        # replaces the flags of the Tauri CLI, so its three link arguments are repeated. The last prefix that fits wins.
        prefixes = [(home, "/home-dir"), (work, "/build")]
        os.environ["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(["--remap-path-prefix=%s=%s" % p for p in prefixes] + ["-Clink-arg=-landroid", "-Clink-arg=-llog", "-Clink-arg=-lOpenSLES"])
        os.environ["TARGET_CFLAGS"] = os.environ["TARGET_CXXFLAGS"] = " ".join("-ffile-prefix-map=%s=%s" % p for p in prefixes)
    if a.get("engine"):
        libs = os.path.join(app, a["engine"]["directory"])
        with zipfile.ZipFile(host_path(a["engineApk"], "engineApk")) as z:
            for n in z.namelist():
                if re.fullmatch(r"lib/[a-z0-9_-]+/[A-Za-z0-9_+.-]+\.so", n) and not n.endswith("_app_lib.so"):
                    os.makedirs(os.path.dirname(os.path.join(libs, n[4:])), exist_ok=True)
                    with open(os.path.join(libs, n[4:]), "wb") as f:
                        f.write(z.read(n))
    pnpm = ("pnpm", ["corepack", "enable", "--install-directory", os.path.join(work, "bin"), "pnpm"])  # the scripts call pnpm by name
    steps = [("dependencies", ["npm", "ci"])]
    if a.get("pnpm"):
        steps = [pnpm] + [("dependencies-%d" % i, ["pnpm", "--dir", d, "install", "--frozen-lockfile"]) for i, d in enumerate(a["pnpm"])]
    steps += [("engine", a["engine"]["check"])] if a.get("engine") else []
    steps += [("web", ["pnpm" if a.get("pnpm") else "npm", "run", "build"])]
    steps += [("init", [tauri, "android", "init", "--ci"])] if a["initAndroid"] else []
    steps += [("apk", [tauri, "android", "build", "--apk", "--target", *a["targets"], "--ci"])]
    if a.get("command"):
        steps = steps[:-2] + [("apk", a["command"])]
    release, records = a.get("release"), []
    made = os.path.join(app, "src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk")
    if release:  # the release script does the web and APK steps itself, with its checks before and after
        steps = [pnpm, ("dependencies", ["pnpm", "install", "--frozen-lockfile"]),
            ("release", ["node", release["script"], "--out", os.path.join(work, "made"), "--commit", a["commit"]])]
        made, records = os.path.join(work, "made", release["apk"]), release["records"]
    for name, argv in steps:
        began = time.time()
        rc, tail = logged(["nice", "-n19", *argv], os.path.join(work, name + ".log"))
        times[name] = round(time.time() - began)
        if rc:
            finish({"ok": False, "error": name + ": " + tail[-1800:]})
    checks = []
    if release:
        with open(os.path.join(work, "release.log"), encoding="utf-8", errors="replace") as log:
            checks = [json.loads(line) for line in log if line.startswith('{"ok":')]
        if not checks or checks[-1].get("sha256") != sha256_file(made) or checks[-1]["ok"] is not True:
            raise ValueError("the release script did not check this APK")
    _, badging = out_of([sdk + "/build-tools/37.0.0/aapt2", "dump", "badging", made])
    found = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", badging)
    if not found or (found[1], found[2]) != (a["packageName"], str(a["versionCode"])):
        raise ValueError("unexpected package or version: " + badging[:300])
    if "application-debuggable" in badging:
        raise ValueError("the APK is debuggable")
    signed, _ = out_of([sdk + "/build-tools/37.0.0/apksigner", "verify", made])
    if signed == 0:
        raise ValueError("the APK is signed")
    with zipfile.ZipFile(made) as z:
        abis = sorted({n.split("/")[1] for n in z.namelist() if n.startswith("lib/")})
        named = [n for n in z.namelist() for data in [z.read(n)] if any(p.encode() in data for p in (work, home + "/"))]
    if abis != sorted(a["abis"]):
        raise ValueError("native code for " + ", ".join(abis))
    if named:
        raise ValueError("a folder of the build host is named in " + ", ".join(named[:5]))
    aligned, detail = out_of([sdk + "/build-tools/37.0.0/zipalign", "-c", "-P", "16", "4", made])
    if aligned:
        raise ValueError("not aligned for 16 KiB pages: " + detail[-300:])
    if records:
        os.mkdir(out + ".record")
        for name in records:
            source = os.path.join(work, "made", name)
            (shutil.copytree if os.path.isdir(source) else shutil.copyfile)(source, os.path.join(out + ".record", name))
    shutil.copyfile(made, out)
    finish({"ok": True, "out": out, "record": out + ".record" if records else None, "checks": checks, "privateListsChecked": bool(checks) and checks[-1].get("release") is True, "sha256": sha256_file(out), "bytes": os.path.getsize(out), "package": found[1], "versionCode": int(found[2]), "versionName": found[3], "abis": abis, "debuggable": False, "signed": False,
            "repository": a["repository"], "commit": a["commit"], "sourceSha256": hashlib.sha256(data).hexdigest(), "rustc": out_of(["rustc", "--version"])[1].strip(), "node": out_of(["node", "--version"])[1].strip(), "seconds": times})
except (OSError, ValueError, KeyError, tarfile.TarError, zipfile.BadZipFile) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** The parts of the commit the build reads, from the local clone. git archive writes the commit ID into the archive. */
function sourceArchive(repository: string, commit: string, paths: string[]): string {
  const clone = resolve(homedir(), "github", repository);
  return execFileSync("git", ["-C", clone, "archive", "--format=tar.gz", commit, "--", ...paths], { maxBuffer: 256 * 1024 ** 2 }).toString("base64");
}

export function appBuildActions(prelude: string, host: (doc: string, required?: boolean) => Param): Record<string, BuildActionSpec> {
  return {
    "build-tauri-apk": {
      effect: "state-changing", stage: "app",
      params: {
        app: { re: new RegExp(`^(${Object.keys(TAURI_APPS).join("|")})$`), required: true, doc: "app; its repository is read from the clone in ~/github" },
        commit: { re: /^[0-9a-f]{40}$/, required: true, doc: "source commit" },
        versionCode: { re: /^[1-9]\d{0,8}$/, required: true, doc: "versionCode the APK must have" },
        engineApk: host("murakumo only: an earlier APK of the app, or a zip with lib/<abi>/ from its build-native.py, for the pinned engine libraries", false),
        work: host("new directory for the source, caches and build output"), out: host("new unsigned release APK"), jobs: { re: /^([1-9]|1\d|2[0-4])$/, default: "8" },
      },
      impl: { kind: "hosted", step: prelude + BUILD_TAURI_APK_BODY, user: "gad", timeoutMs: 2 * 3600_000,
        input: (p) => {
          const { repository, directory, paths, packageName, env, initAndroid, abis, release, pnpm, command, engine } = TAURI_APPS[p.app];
          if (Boolean(engine) !== Boolean(p.engineApk)) throw new Error(engine ? "engineApk is needed for this app" : "engineApk is for murakumo only");
          return { repository, directory, packageName, env, initAndroid, abis, targets: abis.map(a => TARGETS[a]), release, pnpm, command, engine, engineApk: p.engineApk, commit: p.commit, versionCode: Number(p.versionCode), work: p.work, out: p.out, jobs: Number(p.jobs), source: sourceArchive(repository, p.commit, paths) };
        } },
      replaces: ["tauri android build typed in a worktree, with the commit noted by hand or not at all"],
    },
  };
}
