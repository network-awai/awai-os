#!/usr/bin/env python3
"""Build the separate owner-internal Android provider-host skeleton.

The script uses installed SDK tools and never installs or connects to a device.  It keeps the
provider host outside network.awai.murakumo and network.awai.sanka, and writes only under the
task worktree's .agent-output directory.
"""
import argparse
import hashlib
import os
import pathlib
import shutil
import subprocess
import zipfile


HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def run(cmd, **kwargs):
    subprocess.run([str(value) for value in cmd], check=True, **kwargs)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sdk", type=pathlib.Path,
                        default=pathlib.Path.home() / "Library/Android/sdk")
    parser.add_argument("--java", type=pathlib.Path,
                        default=pathlib.Path(os.environ.get(
                            "JAVA_HOME",
                            "/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home")) / "bin")
    args = parser.parse_args()
    tools = args.sdk / "build-tools/36.1.0"
    jar = args.sdk / "platforms/android-37.0/android.jar"
    key = pathlib.Path.home() / ".android/debug.keystore"
    for path in [jar, tools / "aapt2", tools / "d8", tools / "apksigner",
                 tools / "zipalign", key, args.java / "javac"]:
        if not path.exists():
            raise SystemExit("missing " + str(path))
    out = ROOT / ".agent-output/provider-host"
    stage = out / "stage"
    shutil.rmtree(stage, ignore_errors=True)
    (stage / "classes").mkdir(parents=True)
    resources = stage / "resources.zip"
    run([tools / "aapt2", "compile", "--dir", HERE / "res", "-o", resources])
    run([tools / "aapt2", "link", "-o", stage / "resources.apk",
         "--manifest", HERE / "AndroidManifest.xml", "-I", jar, "--debug-mode", resources])
    sources = sorted((HERE / "src").rglob("*.java"))
    run([args.java / "javac", "--release", "8", "-encoding", "UTF-8",
         "-cp", jar, "-d", stage / "classes", *sources])
    run([tools / "d8", "--min-api", "35", "--lib", jar, "--output", stage,
         *sorted((stage / "classes").rglob("*.class"))])
    unsigned = stage / "unsigned.apk"
    shutil.copy(stage / "resources.apk", unsigned)
    with zipfile.ZipFile(unsigned, "a") as archive:
        archive.write(stage / "classes.dex", "classes.dex")
    run([tools / "zipalign", "-f", "4", unsigned, stage / "aligned.apk"])
    apk = out / "provider-host-debug.apk"
    run([tools / "apksigner", "sign", "--ks", key, "--ks-key-alias", "androiddebugkey",
         "--ks-pass", "pass:android", "--key-pass", "pass:android", "--out", apk,
         stage / "aligned.apk"])
    run([tools / "apksigner", "verify", apk], stdout=subprocess.DEVNULL)
    digest = hashlib.sha256(apk.read_bytes()).hexdigest()
    print(f"{apk} {apk.stat().st_size} bytes sha256 {digest}")


if __name__ == "__main__":
    main()
