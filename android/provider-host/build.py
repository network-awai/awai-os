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
    parser.add_argument("--broker-signer-sha256", default=None,
                        help="Current network.awai.inference.broker certificate SHA-256")
    args = parser.parse_args()
    tools = args.sdk / "build-tools/36.1.0"
    jar = args.sdk / "platforms/android-37.0/android.jar"
    key = pathlib.Path.home() / ".android/debug.keystore"
    for path in [jar, tools / "aapt2", tools / "aidl", tools / "d8", tools / "apksigner",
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
    broker_root = ROOT / "packages/awai-inference-broker/android"
    aidl_gen = stage / "aidl"
    aidl_gen.mkdir(parents=True)
    run([tools / "aidl", f"-I{broker_root / 'aidl'}", f"-o{aidl_gen}",
         broker_root / "aidl/network/awai/inference/broker/IAwaiInferenceBroker.aidl"])
    broker_sources = [
        broker_root / "src/network/awai/inference/broker/BrokerJson.java",
        broker_root / "src/network/awai/inference/broker/BrokerTrustState.java",
        broker_root / "src/network/awai/inference/broker/CallerIdentity.java",
        broker_root / "src/network/awai/inference/broker/InferenceError.java",
        broker_root / "src/network/awai/inference/broker/InferenceErrorCode.java",
        broker_root / "src/network/awai/inference/broker/InferenceOperation.java",
        broker_root / "src/network/awai/inference/broker/InferenceRequest.java",
        broker_root / "src/network/awai/inference/broker/InferenceResponse.java",
        broker_root / "src/network/awai/inference/broker/SignerPinConfig.java",
        broker_root / "src/network/awai/inference/broker/SigningCertValidator.java",
        broker_root / "src/network/awai/inference/broker/android/AwaiInferenceBrokerClient.java",
    ]
    generated = sorted(aidl_gen.rglob("*.java"))
    pin = (args.broker_signer_sha256 or os.environ.get(
        "AWAI_PROVIDERHOST_BROKER_SIGNER_SHA256", "")).strip().replace(":", "").lower()
    if len(pin) != 64 or any(c not in "0123456789abcdef" for c in pin) or pin in {"0" * 64, "f" * 64}:
        raise SystemExit("broker signer SHA-256 is required and must be 64 lowercase hex")
    generated_config = stage / "ProviderHostBuildConfig.java"
    generated_config.write_text(
        "package network.awai.providerhost;\n\n"
        "public final class ProviderHostBuildConfig {\n"
        "    public static final String BROKER_BUILD_PROFILE = \"release\";\n"
        f"    public static final String BROKER_SIGNER_SHA256 = \"{pin}\";\n"
        "    private ProviderHostBuildConfig() {}\n}\n", encoding="utf-8")
    build_config_sources = [path for path in (HERE / "src").rglob("*.java")
                            if path.name != "ProviderHostBuildConfig.java"]
    build_config_sources.append(generated_config)
    run([args.java / "javac", "--release", "8", "-encoding", "UTF-8",
         "-cp", jar, "-d", stage / "classes", *generated, *broker_sources,
         *build_config_sources])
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
