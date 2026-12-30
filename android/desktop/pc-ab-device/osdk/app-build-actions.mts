// The build-ops Action that builds an app of the OS image, unsigned, from a stated commit of its own repository (AWAI-4885).
// The commit is what AWAI-4879 asks for with every app: the record names it, and the build host gets exactly that tree.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { BuildActionSpec } from "./build-ops.mts";

type Param = BuildActionSpec["params"][string];
/** The apps: repository, directory of the Tauri project, all paths its build reads, package, and the environment and extra steps its release build needs. */
export const TAURI_APPS: Record<string, { repository: string; directory: string; paths: string[]; packageName: string; env: Record<string, string>; initAndroid: boolean }> = {
  // app-hozon builds network.awai.hozon by default since #45; "legacy" is the Drive package of installed images. Older commits ignore it.
  drive: { repository: "network-awai/app-hozon", directory: "tauri", paths: ["tauri"], packageName: "network.awai.drive", env: { AWAI_PACKAGE_ROLE: "legacy" }, initAndroid: false },
  // gen/android is not in the repository; the Tauri CLI of package-lock.json writes it.
  dougaka: { repository: "cloud-itonami/app-itonami-dougaka", directory: "app", paths: ["app", "site", "src"], packageName: "network.itonami.dougaka", env: {}, initAndroid: true },
};

export const BUILD_TAURI_APK_BODY = String.raw`

def out_of(argv):
    p = subprocess.run(argv, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr
try:
    work, out, home = host_path(a["work"], "work"), host_path(a["out"], "out"), os.path.expanduser("~gad")
    sdk = home + "/android-sdk"
    if os.path.lexists(work) or os.path.lexists(out):
        raise ValueError("work and out must not exist")
    os.makedirs(work)
    data = base64.b64decode(a["source"])
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        if tar.pax_headers.get("comment") != a["commit"]:
            raise ValueError("the source archive is not of the stated commit")
        tar.extractall(os.path.join(work, "source"), filter="data")
    app = os.path.join(work, "source", a["directory"])
    for d in ("home", "tmp", "npm", "cargo", "gradle"):
        os.mkdir(os.path.join(work, d))
    for name in [n for n in os.environ if n.startswith("AWAI_")]:
        del os.environ[name]
    jdk = home + "/awai-desktop-e0b6e768/src/prebuilts/jdk/jdk21/linux-x86"  # the host has a runtime only, without javac
    # Caches stay in the work directory; the SDK is shared, so Gradle may not add to it.
    os.environ.update({"HOME": os.path.join(work, "home"), "TMPDIR": os.path.join(work, "tmp"), "npm_config_cache": os.path.join(work, "npm"), "CARGO_HOME": os.path.join(work, "cargo"),
        "GRADLE_USER_HOME": os.path.join(work, "gradle"), "RUSTUP_HOME": home + "/.rustup", "RUSTUP_TOOLCHAIN": "stable", "ANDROID_HOME": sdk, "NDK_HOME": sdk + "/ndk/27.0.12077973", "JAVA_HOME": jdk,
        "CARGO_BUILD_JOBS": str(a["jobs"]), "CI": "true", "ORG_GRADLE_PROJECT_android.builder.sdkDownload": "false",
        "PATH": "/opt/itonami-node-v22.23.3/bin:" + home + "/.cargo/bin:" + jdk + "/bin:/usr/local/bin:/usr/bin:/bin", **a["env"]})
    os.chdir(app)
    tauri, times = os.path.join(app, "node_modules/.bin/tauri"), {}
    steps = [("dependencies", ["npm", "ci"]), ("web", ["npm", "run", "build"])]
    steps += [("init", [tauri, "android", "init", "--ci"])] if a["initAndroid"] else []
    steps += [("apk", [tauri, "android", "build", "--apk", "--target", "aarch64", "--ci"])]
    for name, argv in steps:
        began = time.time()
        rc, tail = logged(["nice", "-n19", *argv], os.path.join(work, name + ".log"))
        times[name] = round(time.time() - began)
        if rc:
            finish({"ok": False, "error": name + ": " + tail[-1800:]})
    made = os.path.join(app, "src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk")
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
    if abis != ["arm64-v8a"]:
        raise ValueError("native code for " + ", ".join(abis))
    aligned, detail = out_of([sdk + "/build-tools/37.0.0/zipalign", "-c", "-P", "16", "4", made])
    if aligned:
        raise ValueError("not aligned for 16 KiB pages: " + detail[-300:])
    shutil.copyfile(made, out)
    finish({"ok": True, "out": out, "sha256": sha256_file(out), "bytes": os.path.getsize(out), "package": found[1], "versionCode": int(found[2]), "versionName": found[3], "abis": abis, "debuggable": False, "signed": False,
            "repository": a["repository"], "commit": a["commit"], "sourceSha256": hashlib.sha256(data).hexdigest(), "rustc": out_of(["rustc", "--version"])[1].strip(), "node": out_of(["node", "--version"])[1].strip(), "seconds": times})
except (OSError, ValueError, KeyError, tarfile.TarError, zipfile.BadZipFile) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** The parts of the commit the build reads, from the local clone. git archive writes the commit ID into the archive. */
function sourceArchive(repository: string, commit: string, paths: string[]): string {
  const clone = resolve(homedir(), "github", repository);
  return execFileSync("git", ["-C", clone, "archive", "--format=tar.gz", commit, ...paths], { maxBuffer: 256 * 1024 ** 2 }).toString("base64");
}

export function appBuildActions(prelude: string, host: (doc: string, required?: boolean) => Param): Record<string, BuildActionSpec> {
  return {
    "build-tauri-apk": {
      effect: "state-changing", stage: "app",
      params: {
        app: { re: new RegExp(`^(${Object.keys(TAURI_APPS).join("|")})$`), required: true, doc: "app; its repository is read from the clone in ~/github" },
        commit: { re: /^[0-9a-f]{40}$/, required: true, doc: "source commit" },
        versionCode: { re: /^[1-9]\d{0,8}$/, required: true, doc: "versionCode the APK must have" },
        work: host("new directory for the source, caches and build output"), out: host("new unsigned arm64 release APK"), jobs: { re: /^([1-9]|1\d|2[0-4])$/, default: "8" },
      },
      impl: { kind: "hosted", step: prelude + BUILD_TAURI_APK_BODY, user: "gad", timeoutMs: 2 * 3600_000,
        input: (p) => {
          const { repository, directory, paths, packageName, env, initAndroid } = TAURI_APPS[p.app];
          return { repository, directory, packageName, env, initAndroid, commit: p.commit, versionCode: Number(p.versionCode), work: p.work, out: p.out, jobs: Number(p.jobs), source: sourceArchive(repository, p.commit, paths) };
        } },
      replaces: ["tauri android build typed in a worktree, with the commit noted by hand or not at all"],
    },
  };
}
