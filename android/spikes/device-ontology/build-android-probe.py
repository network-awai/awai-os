"""Build the synthetic Home and Yotei metadata probe APKs, without running adb."""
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


def run(*args):
    subprocess.run(args, check=True)


def package(name, manifest, keystore, dex=None, assets=None, resources=None):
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
    run(TOOLS / "zipalign", "-f", "4", unsigned, aligned)
    run(TOOLS / "apksigner", "sign", "--ks", keystore, "--ks-pass", "pass:android",
        "--out", OUT / (name + ".apk"), aligned)


def main():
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
    run("javac", "--release", "8", "-Xlint:-options", "-cp", JAR, "-d", classes, *sources)
    run(TOOLS / "d8", "--min-api", "35", "--lib", JAR, "--output", dex, *classes.rglob("*.class"))
    keystore = OUT / "synthetic-probe.jks"
    if not keystore.exists():
        run("keytool", "-genkeypair", "-keystore", keystore, "-storepass", "android", "-keypass", "android",
            "-alias", "synthetic-probe", "-dname", "CN=Synthetic Test Only", "-keyalg", "RSA", "-validity", "30")
    package("home", """<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="network.awai.home">
      <uses-sdk android:minSdkVersion="35" android:targetSdkVersion="35"/>
      <uses-permission android:name="android.permission.INTERNET"/>

      <queries><package android:name="network.itonami.yotei"/></queries>
      <application><activity android:name="network.awai.home.HomeActivity" android:exported="false"/></application>
      <instrumentation android:name="network.awai.platform.AndroidReadProbe" android:targetPackage="network.awai.home"/>
    </manifest>""", keystore, dex / "classes.dex", assets, resources)
    package("yotei-fixture", """<manifest xmlns:android="http://schemas.android.com/apk/res/android"
      package="network.itonami.yotei" android:versionCode="42">
      <uses-sdk android:minSdkVersion="35" android:targetSdkVersion="35"/>
      <application android:hasCode="false"/>
    </manifest>""", keystore)


if __name__ == "__main__":
    main()
