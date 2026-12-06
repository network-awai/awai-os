#!/usr/bin/env python3
"""Run the awai-inference-broker unit, negative-case, manifest, and Android AIDL/Binder
compile checks (AWAI-4309 v0.2).

Usage:
  python3 packages/awai-inference-broker/test/run_tests.py
  python3 packages/awai-inference-broker/test/run_tests.py --live-emulator emulator-5562
"""
import argparse
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[3]
PKG = ROOT / "packages/awai-inference-broker"
CORE_SRC = PKG / "android/src/network/awai/inference/broker"
ANDROID_SRC = CORE_SRC / "android"
AIDL_DIR = PKG / "android/aidl"
TEST_DIR = PKG / "test"


def find_javac():
    env_home = os.environ.get("JAVA_HOME")
    candidates = []
    if env_home:
        candidates.append(str(pathlib.Path(env_home) / "bin/javac"))
    candidates.extend([
        "/opt/homebrew/opt/openjdk@21/bin/javac",
        "/opt/homebrew/opt/openjdk@17/bin/javac",
        "/opt/homebrew/opt/openjdk/bin/javac",
    ])
    for candidate in candidates:
        if pathlib.Path(candidate).is_file():
            return candidate
    return shutil.which("javac")


def find_android_sdk():
    for env_key in ("ANDROID_SDK_ROOT", "ANDROID_HOME"):
        val = os.environ.get(env_key)
        if val and pathlib.Path(val).is_dir():
            return pathlib.Path(val)
    default_sdk = pathlib.Path.home() / "Library/Android/sdk"
    if default_sdk.is_dir():
        return default_sdk
    return None


def find_latest_tool(sdk_root: pathlib.Path, sub: str, name: str):
    base = sdk_root / sub
    if not base.is_dir():
        return None
    versions = sorted([p for p in base.iterdir() if p.is_dir()], reverse=True)
    for v in versions:
        cand = v / name
        if cand.is_file():
            return cand
    return None


def check_manifests():
    ns = "{http://schemas.android.com/apk/res/android}"
    broker_root = ET.parse(PKG / "android/AndroidManifest.xml").getroot()
    client_root = ET.parse(PKG / "android/client/AndroidManifest.xml").getroot()
    murakumo_manifest_path = ROOT / "apps/murakumo/src-tauri/gen/android/app/src/main/AndroidManifest.xml"

    def uses_permissions(root):
        return {
            el.attrib.get(f"{ns}name")
            for el in root.findall("uses-permission")
        }

    broker_app = broker_root.find("application")
    client_app = client_root.find("application")
    broker_perms = {
        el.attrib.get(f"{ns}name"): el.attrib.get(f"{ns}protectionLevel")
        for el in broker_root.findall("permission")
    }
    broker_services = broker_app.findall("service") if broker_app is not None else []
    broker_activities = broker_app.findall("activity") if broker_app is not None else []

    nsc_path = PKG / "android/res/xml/network_security_config.xml"
    nsc_ok = False
    if nsc_path.is_file():
        nsc_root = ET.parse(nsc_path).getroot()
        base_cfg = nsc_root.find("base-config")
        domain_cfgs = nsc_root.findall("domain-config")
        allowed_domains = []
        for dc in domain_cfgs:
            if dc.attrib.get("cleartextTrafficPermitted") == "true":
                for dom in dc.findall("domain"):
                    allowed_domains.append((dom.attrib.get("includeSubdomains"), (dom.text or "").strip()))
        nsc_ok = (
            base_cfg is not None
            and base_cfg.attrib.get("cleartextTrafficPermitted") == "false"
            and allowed_domains == [("false", "127.0.0.1")]
        )

    checks = [
        ("broker manifest sets usesCleartextTraffic=false",
         broker_app is not None and broker_app.attrib.get(f"{ns}usesCleartextTraffic") == "false"),
        ("broker network_security_config restricts cleartext strictly to 127.0.0.1 loopback",
         broker_app is not None
         and broker_app.attrib.get(f"{ns}networkSecurityConfig") == "@xml/network_security_config"
         and nsc_ok),
        ("broker manifest declares signature permission INFERENCE_BROKER",
         broker_perms.get("network.awai.permission.INFERENCE_BROKER") == "signature"),
        ("broker service guarded by signature permission",
         any(
             s.attrib.get(f"{ns}permission") == "network.awai.permission.INFERENCE_BROKER"
             and s.attrib.get(f"{ns}exported") == "true"
             for s in broker_services
         )),
        ("broker consent activity guarded by signature permission and excluded from recents",
         any(
             a.attrib.get(f"{ns}permission") == "network.awai.permission.INFERENCE_BROKER"
             and a.attrib.get(f"{ns}exported") == "true"
             and a.attrib.get(f"{ns}excludeFromRecents") == "true"
             for a in broker_activities
         )),
        ("client manifest has zero android.permission.INTERNET",
         "android.permission.INTERNET" not in uses_permissions(client_root)),
        ("client manifest sets usesCleartextTraffic=false",
         client_app is not None and client_app.attrib.get(f"{ns}usesCleartextTraffic") == "false"),
    ]
    if murakumo_manifest_path.is_file():
        murakumo_root = ET.parse(murakumo_manifest_path).getroot()
        checks.append((
            "murakumo manifest retains zero android.permission.INTERNET",
            "android.permission.INTERNET" not in uses_permissions(murakumo_root),
        ))

    failures = []
    for label, ok in checks:
        if ok:
            print(f"PASS: manifest: {label}")
        else:
            print(f"FAIL: manifest: {label}", file=sys.stderr)
            failures.append(label)
    return len(failures) == 0


def run_host_unit_tests(javac: str):
    java = str(pathlib.Path(javac).parent / "java")
    core_files = sorted(str(p) for p in CORE_SRC.glob("*.java"))
    test_file = str(TEST_DIR / "InferenceBrokerTest.java")
    with tempfile.TemporaryDirectory(prefix="awai-inference-broker-unit-") as tmp:
        subprocess.run([javac, "-Xlint:all", "-Werror", "-d", tmp, *core_files, test_file], check=True)
        res = subprocess.run(
            [java, "-cp", tmp, "network.awai.inference.broker.InferenceBrokerTest"],
            capture_output=True, text=True,
        )
        sys.stdout.write(res.stdout)
        sys.stderr.write(res.stderr)
        return res.returncode == 0


def run_android_aidl_compile(javac: str, sdk: pathlib.Path):
    aidl = find_latest_tool(sdk, "build-tools", "aidl")
    android_jar = find_latest_tool(sdk, "platforms", "android.jar")
    if not aidl or not android_jar:
        print("SKIP: Android SDK aidl/android.jar not found on this host")
        return True
    core_files = sorted(str(p) for p in CORE_SRC.glob("*.java"))
    android_files = sorted(str(p) for p in ANDROID_SRC.glob("*.java"))
    aidl_files = sorted(str(p) for p in AIDL_DIR.rglob("*.aidl"))
    with tempfile.TemporaryDirectory(prefix="awai-inference-broker-aidl-") as tmp:
        gen_dir = pathlib.Path(tmp) / "gen"
        cls_dir = pathlib.Path(tmp) / "classes"
        gen_dir.mkdir()
        cls_dir.mkdir()
        for aidl_file in aidl_files:
            subprocess.run([str(aidl), f"-I{AIDL_DIR}", f"-o{gen_dir}", aidl_file], check=True)
        gen_java = sorted(str(p) for p in gen_dir.rglob("*.java"))
        subprocess.run([
            javac, "-cp", str(android_jar), "-d", str(cls_dir),
            *gen_java, *core_files, *android_files,
        ], check=True)
        print(f"PASS: Android AIDL + Binder service/client compiled cleanly against {android_jar.parent.name}")
        return True


def run_live_emulator_smoke(javac: str, sdk: pathlib.Path, serial: str, port: int):
    d8 = find_latest_tool(sdk, "build-tools", "d8")
    android_jar = find_latest_tool(sdk, "platforms", "android.jar")
    adb = sdk / "platform-tools/adb"
    if not d8 or not android_jar or not adb.is_file():
        print("FAIL: Android SDK d8/android.jar/adb required for --live-emulator", file=sys.stderr)
        return False
    core_files = sorted(str(p) for p in CORE_SRC.glob("*.java"))
    smoke_file = str(TEST_DIR / "LiveEmulatorBrokerSmoke.java")
    remote_dex = "/data/local/tmp/awai-broker-smoke.dex.jar"
    with tempfile.TemporaryDirectory(prefix="awai-inference-broker-live-") as tmp:
        cls_dir = pathlib.Path(tmp) / "classes"
        dex_out = pathlib.Path(tmp) / "broker-smoke.jar"
        cls_dir.mkdir()
        subprocess.run([javac, "--release", "11", "-d", str(cls_dir), *core_files, smoke_file], check=True)
        class_files = sorted(str(p) for p in cls_dir.rglob("*.class"))
        subprocess.run([str(d8), "--min-api", "31", "--lib", str(android_jar), "--output", str(dex_out), *class_files], check=True)
        subprocess.run([str(adb), "-s", serial, "push", str(dex_out), remote_dex], check=True)
        try:
            res = subprocess.run([
                str(adb), "-s", serial, "shell",
                f"CLASSPATH={remote_dex} app_process /system/bin network.awai.inference.broker.LiveEmulatorBrokerSmoke {port}",
            ], capture_output=True, text=True)
            sys.stdout.write(res.stdout)
            sys.stderr.write(res.stderr)
            return res.returncode == 0
        finally:
            subprocess.run([str(adb), "-s", serial, "shell", f"rm -f {remote_dex}"], check=False)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--live-emulator", help="ADB serial of booted Awai VM with in-VM Ollama running")
    parser.add_argument("--port", type=int, default=11434, help="In-VM Ollama loopback port (default 11434)")
    args = parser.parse_args()

    javac = find_javac()
    if not javac:
        print("javac not found; install JDK 17 or 21", file=sys.stderr)
        return 1

    ok = True
    ok = check_manifests() and ok
    ok = run_host_unit_tests(javac) and ok
    sdk = find_android_sdk()
    if sdk:
        ok = run_android_aidl_compile(javac, sdk) and ok
        if args.live_emulator:
            ok = run_live_emulator_smoke(javac, sdk, args.live_emulator, args.port) and ok
    elif args.live_emulator:
        print("FAIL: --live-emulator requested but Android SDK not found", file=sys.stderr)
        ok = False

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
