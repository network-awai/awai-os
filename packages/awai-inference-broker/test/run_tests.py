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
    client_src = (CORE_SRC / "InVmOllamaRuntimeClient.java").read_text(encoding="utf-8")
    binder_client_src = (ANDROID_SRC / "AwaiInferenceBrokerClient.java").read_text(encoding="utf-8")
    caller_verifier_src = (ANDROID_SRC / "AndroidCallerVerifier.java").read_text(encoding="utf-8")
    broker_service_src = (ANDROID_SRC / "AwaiInferenceBrokerService.java").read_text(encoding="utf-8")

    def strip_java_comments(src: str) -> str:
        import re
        no_block = re.sub(r"/\*[\s\S]*?\*/", "", src)
        return re.sub(r"//.*", "", no_block)

    binder_client_code = strip_java_comments(binder_client_src)
    caller_verifier_code = strip_java_comments(caller_verifier_src)
    broker_service_code = strip_java_comments(broker_service_src)

    checks = [
        ("broker manifest has zero android.permission.INTERNET",
         "android.permission.INTERNET" not in uses_permissions(broker_root)),
        ("broker manifest sets usesCleartextTraffic=false and allowBackup=false",
         broker_app is not None
         and broker_app.attrib.get(f"{ns}usesCleartextTraffic") == "false"
         and broker_app.attrib.get(f"{ns}allowBackup") == "false"),
        ("broker manifest has zero networkSecurityConfig cleartext loopback exception",
         broker_app is not None
         and broker_app.attrib.get(f"{ns}networkSecurityConfig") is None
         and not nsc_path.exists()),
        ("broker base manifest has NO same-signature-only protectionLevel=signature blocking independent signers",
         all(level != "signature" for level in broker_perms.values())),
        ("broker service exported with fixed canonical AwaiInferenceBrokerService class",
         any(
             s.attrib.get(f"{ns}name") == "network.awai.inference.broker.android.AwaiInferenceBrokerService"
             and s.attrib.get(f"{ns}exported") == "true"
             for s in broker_services
         )),
        ("broker consent activity exported with fixed class and excluded from recents",
         any(
             a.attrib.get(f"{ns}name") == "network.awai.inference.broker.android.AwaiInferenceConsentActivity"
             and a.attrib.get(f"{ns}exported") == "true"
             and a.attrib.get(f"{ns}excludeFromRecents") == "true"
             for a in broker_activities
         )),
        ("AwaiInferenceBrokerClient removes checkSignatures/getSigningCertificateHistory/implicit resolve and verifies pre-bind + on-connect + package update",
         "checkSignatures" not in binder_client_code
         and "getSigningCertificateHistory" not in binder_client_code
         and "resolveService(" not in binder_client_code
         and "resolveActivity(" not in binder_client_code
         and "getApkContentsSigners" in binder_client_code
         and "getLongVersionCode" in binder_client_code
         and "verifyOnConnect" in binder_client_code
         and "verifyConnectedUnchanged" in binder_client_code),
        ("AwaiInferenceBrokerClient separates bind registration from connected state so close() unbinds once after disconnect/death/null-binding",
         "markBindInitiated" in binder_client_code
         and "closeAndConsumeUnbind" in binder_client_code
         and "consumePendingUnbind" in binder_client_code
         and "if (bound)" not in binder_client_code),
        ("AndroidCallerVerifier removes getSigningCertificateHistory and enforces same-user + getApkContentsSigners",
         "getSigningCertificateHistory" not in caller_verifier_code
         and "checkSignatures" not in caller_verifier_code
         and "getApkContentsSigners" in caller_verifier_code
         and "getUserHandleForUid" in caller_verifier_code),
        ("AwaiInferenceBrokerService captures Binder.getCallingUid() before clearCallingIdentity()",
         broker_service_code.find("Binder.getCallingUid()") != -1
         and broker_service_code.find("Binder.getCallingUid()") < broker_service_code.find("Binder.clearCallingIdentity()")),
        ("InVmOllamaRuntimeClient contains zero TCP/HttpURLConnection/127.0.0.1 transport code",
         "HttpURLConnection" not in client_src
         and "InetAddress" not in client_src
         and "127.0.0.1" not in client_src),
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

    patch_path = PKG / "patches/ollama-v0.40.21-broker-uds.patch"
    builder_script = PKG / "scripts/build_android_ollama_uds.py"
    checks.append((
        "real ollama v0.40.21 0600 UDS patch and build script exist",
        patch_path.is_file() and builder_script.is_file()
        and "listenUnixSocket" in patch_path.read_text(encoding="utf-8")
        and "0o600" in patch_path.read_text(encoding="utf-8"),
    ))
    if builder_script.is_file():
        prod_pin = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0"
        dev_pin = "1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061"
        drive_pin = "99887766554433221100ffeeddccbbaa99887766554433221100ffeeddccbbaa"
        r_ok = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release", "--signer-sha256", prod_pin],
            capture_output=True, text=True,
        )
        r_empty = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release", "--signer-sha256", ""],
            capture_output=True, text=True,
        )
        r_dev = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release", "--signer-sha256", dev_pin],
            capture_output=True, text=True,
        )
        r_dev_ok = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "dev-qa", "--signer-sha256", dev_pin],
            capture_output=True, text=True,
        )
        r_spec_ok = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release",
             "--caller-pins", f"network.awai.murakumo={prod_pin},network.awai.providerhost={prod_pin}",
             "--providerhost-pin", prod_pin],
            capture_output=True, text=True,
        )
        r_spec_dev = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release",
             "--caller-pins", f"network.awai.murakumo={dev_pin},network.awai.providerhost={dev_pin}",
             "--providerhost-pin", dev_pin],
            capture_output=True, text=True,
        )
        r_spec_no_providerhost = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release",
             "--caller-pins", f"network.awai.murakumo={prod_pin}", "--providerhost-pin", prod_pin],
            capture_output=True, text=True,
        )
        r_spec_bad_providerhost = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release",
             "--caller-pins", f"network.awai.murakumo={prod_pin},network.awai.providerhost={prod_pin}",
             "--providerhost-pin", drive_pin],
            capture_output=True, text=True,
        )
        r_spec_empty = subprocess.run(
            [sys.executable, str(builder_script), "--validate-pin", "--profile", "release",
             "--caller-pins", "", "--providerhost-pin", prod_pin],
            capture_output=True, text=True,
        )
        checks.append((
            "build_android_ollama_uds.py --validate-pin enforces fail-closed release pin & caller-pins guard",
            r_ok.returncode == 0 and r_empty.returncode == 1 and r_dev.returncode == 1 and r_dev_ok.returncode == 0
            and r_spec_ok.returncode == 0 and r_spec_dev.returncode == 1 and r_spec_empty.returncode == 1
            and r_spec_no_providerhost.returncode == 1 and r_spec_bad_providerhost.returncode == 1,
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
        if res.returncode != 0:
            return False
    # AWAI-4361 items 2 and 3: runtime launch spec and supervisor.
    sup_test = str(TEST_DIR / "RuntimeSupervisorTest.java")
    with tempfile.TemporaryDirectory(prefix="awai-inference-broker-supervisor-") as tmp:
        subprocess.run([javac, "-Xlint:all", "-Werror", "-d", tmp, *core_files, sup_test], check=True)
        res = subprocess.run(
            [java, "-cp", tmp, "network.awai.inference.broker.RuntimeSupervisorTest"],
            capture_output=True, text=True, timeout=120,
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


def run_live_emulator_smoke(javac: str, sdk: pathlib.Path, serial: str, socket_path: str):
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
                f"CLASSPATH={remote_dex} app_process /system/bin network.awai.inference.broker.LiveEmulatorBrokerSmoke {socket_path}",
            ], capture_output=True, text=True)
            sys.stdout.write(res.stdout)
            sys.stderr.write(res.stderr)
            return res.returncode == 0
        finally:
            subprocess.run([str(adb), "-s", serial, "shell", f"rm -f {remote_dex}"], check=False)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--live-emulator", help="ADB serial of booted Awai VM with in-VM Vulkan UDS runtime")
    parser.add_argument(
        "--socket",
        default="/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock",
        help="Broker-private AF_UNIX socket path",
    )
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
            ok = run_live_emulator_smoke(javac, sdk, args.live_emulator, args.socket) and ok
    elif args.live_emulator:
        print("FAIL: --live-emulator requested but Android SDK not found", file=sys.stderr)
        ok = False

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
