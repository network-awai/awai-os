"""Build the synthetic Home and Yotei metadata probe APKs, without running adb."""
import hashlib
import os
from pathlib import Path
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[3]
SPIKE = Path(__file__).resolve().parent
SDK = Path(os.environ.get("ANDROID_HOME", Path.home() / "Library/Android/sdk"))
TOOLS = SDK / "build-tools/36.0.0"
JAR = SDK / "platforms/android-36/android.jar"
OUT = ROOT / ".agent-output/ontology-probe"
SDK_SOURCE = ROOT / ".agent-output/sdk/DeviceAppClient.java"
SDK_SHA = "f245f2435b8de93f9142675245abc0a22b6dd635eedc30e6f110809fedf297ff"
NDK = SDK / "ndk/27.0.12077973/toolchains/llvm/prebuilt/darwin-x86_64/bin"


def run(*args):
    subprocess.run(args, check=True)


def package(name, manifest, keystore, dex=None, assets=None, resources=None, backend=None):
    desc = OUT / (name + ".xml")
    desc.write_text(manifest)
    unsigned = OUT / (name + "-unsigned.apk")
    aligned = OUT / (name + "-aligned.apk")
    asset_args = ("-A", assets) if assets else ()
    resource_args = (resources,) if resources else ()
    run(TOOLS / "aapt2", "link", "-I", JAR, "--manifest", desc, "-o", unsigned,
        *asset_args, *resource_args)
    if dex:
        with ZipFile(unsigned, "a", ZIP_DEFLATED) as apk:
            apk.write(dex, "classes.dex")
            apk.write(backend, "lib/arm64-v8a/libdevice_app_ontology.so")
    run(TOOLS / "zipalign", "-f", "4", unsigned, aligned)
    run(TOOLS / "apksigner", "sign", "--ks", keystore, "--ks-pass", "pass:android",
        "--out", OUT / (name + ".apk"), aligned)


def main():
    if hashlib.sha256(SDK_SOURCE.read_bytes()).hexdigest() != SDK_SHA:
        raise ValueError("generated Java SDK SHA-256 mismatch")
    classes, dex, assets = (OUT / name for name in ("classes", "dex", "assets"))
    for folder in (classes, dex, assets):
        folder.mkdir(parents=True, exist_ok=True)
    (assets / "assets.list").write_text("index.html\n")
    (assets / "index.html").write_text("<!doctype html><title>Synthetic Home fixture</title>")
    values = OUT / "res/values"
    values.mkdir(parents=True, exist_ok=True)
    (values / "colors.xml").write_text('<resources><color name="awai_background">#FFFFFF</color></resources>')
    resources = OUT / "resources.zip"
    run(TOOLS / "aapt2", "compile", "--dir", values.parent, "-o", resources)
    sources = [
        *ROOT.glob("android/shared/src/**/*.java"),
        *ROOT.glob("packages/awai-system-bars/android/**/*.java"),
        *SPIKE.glob("src/**/*.java"),
        ROOT / "android/home/src/network/awai/home/HomeActivity.java",
        SPIKE / "test/network/awai/platform/AndroidReadProbe.java",
    ]
    run("javac", "--release", "17", "-cp", JAR, "-d", classes, SDK_SOURCE, *sources)
    run(TOOLS / "d8", "--min-api", "35", "--lib", JAR, "--output", dex, *classes.rglob("*.class"))
    backend = OUT / "fixture-wire"
    run(NDK / "aarch64-linux-android35-clang", SPIKE / "test/wire-fixture.c", "-o", backend)
    keystore = OUT / "synthetic-probe.jks"
    if not keystore.exists():
        run("keytool", "-genkeypair", "-keystore", keystore, "-storepass", "android", "-keypass", "android",
            "-alias", "synthetic-probe", "-dname", "CN=Synthetic Test Only", "-keyalg", "RSA", "-validity", "30")
    package("home", """<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="network.awai.home">
      <uses-sdk android:minSdkVersion="35" android:targetSdkVersion="35"/>
      <uses-permission android:name="android.permission.INTERNET"/>

      <queries><package android:name="network.itonami.yotei"/></queries>
      <application android:extractNativeLibs="true"><activity android:name="network.awai.home.HomeActivity" android:exported="false"/></application>
      <instrumentation android:name="network.awai.platform.AndroidReadProbe" android:targetPackage="network.awai.home"/>
    </manifest>""", keystore, dex / "classes.dex", assets, resources, backend)
    package("yotei-fixture", """<manifest xmlns:android="http://schemas.android.com/apk/res/android"
      package="network.itonami.yotei" android:versionCode="42">
      <uses-sdk android:minSdkVersion="35" android:targetSdkVersion="35"/>
      <application android:hasCode="false"/>
    </manifest>""", keystore)


if __name__ == "__main__":
    main()
