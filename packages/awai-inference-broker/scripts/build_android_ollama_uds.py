#!/usr/bin/env python3
"""Reproducible builder and APK packager for real Ollama v0.40.21 over broker-exclusive
0600 AF_UNIX UDS on Android arm64-v8a (AWAI-4309 Slice 10).

Builds strictly inside --work-dir (must reside outside the git repo and outside /private/tmp,
e.g. /Volumes/261201/archive/awai-drive-vm/vm-slice10-ollama):
  1. Native host shaderc v2026.5-rc1 (glslc) for modern ggml-vulkan SPIR-V extensions
     (GL_EXT_integer_dot_product, GL_KHR_cooperative_matrix, GL_EXT_bfloat16).
  2. Ollama's pinned llama.cpp b12973 (llama-server + libggml-vulkan.so + shared libs)
     cross-compiled for Android arm64-v8a API 35 with NDK 27.0.12077973 and
     -O3 -march=armv8.2-a+dotprod+fp16.
  3. Real Ollama v0.40.21 patched with packages/awai-inference-broker/patches/ollama-v0.40.21-broker-uds.patch
     so OLLAMA_HOST=unix://<broker_private_dir>/ollama.sock binds strictly 0600 AF_UNIX with
     0700 parent dir, routes internal llama-server discovery & inference over broker-private
     AF_UNIX sockets, and opens ZERO TCP sockets (ZERO port 11434, ZERO AID_INET required).
  4. Optional Android APK nativeLibraryDir staging (lib/arm64-v8a/libollama.so,
     libllama_server.so, libggml-vulkan.so, libllama*.so, libggml*.so, libmtmd.so,
     libc++_shared.so) with SHA-256 manifest.
  5. Fail-closed release signer certificate SHA-256 pin validation (--validate-pin).

Never generates, reads, or outputs production private keys or signing secrets.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
PKG = ROOT / "packages/awai-inference-broker"
OLLAMA_PATCH = PKG / "patches/ollama-v0.40.21-broker-uds.patch"

OLLAMA_TAG = "v0.40.21"
OLLAMA_VERSION = "0.40.21"
LLAMA_CPP_TAG = "b12973"
SHADERC_TAG = "v2026.5"
VULKAN_HEADERS_TAG = "v1.4.321"
NDK_VERSION = "27.0.12077973"
CMAKE_VERSION = "3.31.6"

DEV_QA_DEBUG_SIGNER_SHA256 = "1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061"
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
ANDROID_PKG_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$")


def normalize_sha256(raw: str) -> str:
    return (raw or "").strip().replace(":", "").lower()


def validate_signer_pin(profile: str, raw_pin: str) -> tuple[bool, str]:
    """Fail-closed validation matching SignerPinConfig.java and Murakumo build.gradle.kts."""
    prof = (profile or "release").strip().lower()
    if prof not in ("dev-qa", "release"):
        return False, f"unsupported-build-profile:{prof}"
    pin = normalize_sha256(raw_pin)
    if not pin:
        return False, f"{prof}-pin-missing"
    if pin == "*" or not SHA256_RE.match(pin):
        return False, f"{prof}-pin-invalid-format"
    if pin in ("0" * 64, "f" * 64):
        return False, f"{prof}-pin-placeholder-forbidden"
    if prof == "release" and pin == DEV_QA_DEBUG_SIGNER_SHA256:
        return False, "release-pin-dev-qa-forbidden"
    return True, pin


def validate_caller_pin_spec(profile: str, raw_spec: str) -> tuple[bool, dict[str, str] | str]:
    """Validates comma-separated independent-signer package=sha256 allowlist specs fail-closed."""
    prof = (profile or "release").strip().lower()
    if prof not in ("dev-qa", "release"):
        return False, f"unsupported-build-profile:{prof}"
    spec = (raw_spec or "").strip()
    if not spec:
        return False, f"{prof}-pin-missing"
    parsed: dict[str, str] = {}
    for raw_entry in spec.split(","):
        entry = raw_entry.strip()
        if not entry or "=" not in entry:
            return False, "invalid-pin-spec"
        pkg, raw_pin = entry.split("=", 1)
        pkg = pkg.strip()
        if not pkg or pkg == "*" or not ANDROID_PKG_RE.match(pkg):
            return False, "invalid-caller-package"
        ok, norm_or_reason = validate_signer_pin(prof, raw_pin)
        if not ok:
            return False, norm_or_reason
        if pkg in parsed and parsed[pkg] != norm_or_reason:
            return False, "conflicting-caller-package-pin"
        parsed[pkg] = norm_or_reason
    if not parsed:
        return False, "caller-allowlist-empty"
    return True, parsed


def validate_provider_host_pin(
    profile: str, caller_pins: str, provider_host_pin: str
) -> tuple[bool, dict[str, str] | str]:
    """Require ProviderHost to be present with its own exact current-certificate pin."""
    ok, parsed_or_err = validate_caller_pin_spec(profile, caller_pins)
    if not ok:
        return False, parsed_or_err
    assert isinstance(parsed_or_err, dict)
    pin_ok, pin_or_reason = validate_signer_pin(profile, provider_host_pin)
    if not pin_ok:
        return False, pin_or_reason
    assert isinstance(pin_or_reason, str)
    expected = parsed_or_err.get("network.awai.providerhost")
    if expected is None:
        return False, "providerhost-pin-missing"
    if expected != pin_or_reason:
        return False, "providerhost-pin-mismatch"
    return True, parsed_or_err


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_safe_work_dir(work_dir: pathlib.Path) -> pathlib.Path:
    resolved = work_dir.resolve()
    if str(resolved).startswith("/private/tmp") or str(resolved).startswith("/tmp"):
        raise ValueError(f"Refusing /tmp work-dir for heavy native build: {resolved}")
    try:
        resolved.relative_to(ROOT.resolve())
        raise ValueError(f"Refusing work-dir inside git repository: {resolved}")
    except ValueError as e:
        if "inside git repository" in str(e):
            raise
    resolved.mkdir(parents=True, exist_ok=True)
    return resolved


def run(cmd, cwd=None, env=None):
    print("+", " ".join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], cwd=cwd, env=env, check=True)


def stage_apk_native_libs(ollama_prefix: pathlib.Path, out_jni_dir: pathlib.Path) -> dict:
    """Stages stripped Android arm64-v8a binaries into APK jniLibs/arm64-v8a/ naming (lib*.so)
    required by Android PackageManager extractNativeLibs=true (W^X compliant)."""
    abi_dir = out_jni_dir / "arm64-v8a"
    abi_dir.mkdir(parents=True, exist_ok=True)

    mapping = {
        ollama_prefix / "bin/ollama": abi_dir / "libollama.so",
        ollama_prefix / "lib/ollama/llama-server": abi_dir / "libllama_server.so",
        ollama_prefix / "lib/ollama/vulkan/libggml-vulkan.so": abi_dir / "libggml-vulkan.so",
        ollama_prefix / "lib/ollama/libllama.so": abi_dir / "libllama.so",
        ollama_prefix / "lib/ollama/libllama-common.so": abi_dir / "libllama-common.so",
        ollama_prefix / "lib/ollama/libllama-server-impl.so": abi_dir / "libllama-server-impl.so",
        ollama_prefix / "lib/ollama/libggml.so": abi_dir / "libggml.so",
        ollama_prefix / "lib/ollama/libggml-base.so": abi_dir / "libggml-base.so",
        ollama_prefix / "lib/ollama/libggml-cpu.so": abi_dir / "libggml-cpu.so",
        ollama_prefix / "lib/ollama/libmtmd.so": abi_dir / "libmtmd.so",
        ollama_prefix / "lib/ollama/libc++_shared.so": abi_dir / "libc++_shared.so",
    }
    manifest = {
        "schema": "awai.invm.ollama.android.arm64.v1",
        "ollamaVersion": OLLAMA_VERSION,
        "llamaCppTag": LLAMA_CPP_TAG,
        "shadercTag": SHADERC_TAG,
        "ndkVersion": NDK_VERSION,
        "patchSha256": sha256_file(OLLAMA_PATCH),
        "abi": "arm64-v8a",
        "files": {},
    }
    for src, dst in mapping.items():
        if not src.is_file():
            raise FileNotFoundError(f"Missing built artifact for APK staging: {src}")
        shutil.copy2(src, dst)
        os.chmod(dst, 0o755)
        manifest["files"][dst.name] = {
            "bytes": dst.stat().st_size,
            "sha256": sha256_file(dst),
        }
    (out_jni_dir / "ollama-bundle-manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return manifest


def build_all(work_dir: pathlib.Path, sdk_manager: pathlib.Path, java_home: pathlib.Path, stage_apk_dir: pathlib.Path | None):
    if not OLLAMA_PATCH.is_file():
        raise FileNotFoundError(f"Missing Ollama UDS patch: {OLLAMA_PATCH}")

    base = ensure_safe_work_dir(work_dir)
    for sub in ("sdk", "src", "build", "out", "gocache", "gopath"):
        (base / sub).mkdir(parents=True, exist_ok=True)

    ndk_dir = base / "sdk/ndk" / NDK_VERSION
    cmake_bin = base / "sdk/cmake" / CMAKE_VERSION / "bin/cmake"
    if not ndk_dir.is_dir() or not cmake_bin.is_file():
        env = os.environ.copy()
        env["JAVA_HOME"] = str(java_home)
        p = subprocess.run(
            [str(sdk_manager), f"--sdk_root={base / 'sdk'}", f"ndk;{NDK_VERSION}", f"cmake;{CMAKE_VERSION}"],
            input="y\n" * 20, text=True, env=env, check=True,
        )
        assert p.returncode == 0

    shaderc_src = base / "src/shaderc"
    if not shaderc_src.is_dir():
        run(["git", "clone", "--depth", "1", "--branch", SHADERC_TAG, "https://github.com/google/shaderc.git", shaderc_src])
        run([sys.executable, "utils/git-sync-deps"], cwd=shaderc_src)

    glslc_bin = base / "build/shaderc/glslc/glslc"
    if not glslc_bin.is_file():
        run([
            cmake_bin, "-G", "Ninja", "-S", shaderc_src, "-B", base / "build/shaderc",
            "-DCMAKE_BUILD_TYPE=Release", "-DSHADERC_SKIP_TESTS=ON", "-DSHADERC_SKIP_EXAMPLES=ON",
            "-DSHADERC_SKIP_COPYRIGHT_CHECK=ON", "-DSPIRV_SKIP_TESTS=ON", "-DENABLE_GLSLANG_BINARIES=OFF",
        ])
        run([cmake_bin, "--build", base / "build/shaderc", "--target", "glslc_exe", "-j8"])

    vk_inc = base / "build/vk-include"
    if not (vk_inc / "vulkan/vulkan.hpp").is_file():
        vk_hdr = base / "src/Vulkan-Headers"
        vk_hpp = base / "src/Vulkan-Hpp"
        if not vk_hdr.is_dir():
            run(["git", "clone", "--depth", "1", "--branch", VULKAN_HEADERS_TAG, "https://github.com/KhronosGroup/Vulkan-Headers.git", vk_hdr])
        if not vk_hpp.is_dir():
            run(["git", "clone", "--depth", "1", "--branch", VULKAN_HEADERS_TAG, "https://github.com/KhronosGroup/Vulkan-Hpp.git", vk_hpp])
        shutil.copytree(vk_hdr / "include", vk_inc, dirs_exist_ok=True)
        for f in (vk_hpp / "vulkan").glob("*.hpp"):
            shutil.copy2(f, vk_inc / "vulkan" / f.name)

    spirv_prefix = base / "build/spirv-headers-prefix"
    if not (spirv_prefix / "share/cmake/SPIRV-Headers/SPIRV-HeadersConfig.cmake").is_file():
        run([
            cmake_bin, "-G", "Ninja", "-S", shaderc_src / "third_party/spirv-headers",
            "-B", base / "build/spirv-headers",
            f"-DCMAKE_INSTALL_PREFIX={spirv_prefix}",
            "-DSPIRV_HEADERS_ENABLE_TESTS=OFF", "-DSPIRV_HEADERS_ENABLE_INSTALL=ON",
        ])
        run([cmake_bin, "--install", base / "build/spirv-headers"])

    llama_src = base / "src/llama.cpp"
    if not llama_src.is_dir():
        run(["git", "clone", "--depth", "1", "--branch", LLAMA_CPP_TAG, "https://github.com/ggml-org/llama.cpp.git", llama_src])

    ollama_src = base / "src/ollama"
    if not ollama_src.is_dir():
        run(["git", "clone", "--depth", "1", "--branch", OLLAMA_TAG, "https://github.com/ollama/ollama.git", ollama_src])
        run(["git", "apply", str(OLLAMA_PATCH)], cwd=ollama_src)

    out_prefix = base / "out/ollama-android"
    run(["git", "checkout", "--", "."], cwd=llama_src)
    run([
        cmake_bin, "-G", "Ninja",
        "-S", ollama_src / "llama/server",
        "-B", base / "build/llama-server-android",
        f"-DCMAKE_TOOLCHAIN_FILE={ndk_dir / 'build/cmake/android.toolchain.cmake'}",
        "-DANDROID_ABI=arm64-v8a", "-DANDROID_PLATFORM=android-35", "-DANDROID_STL=c++_shared",
        "-DCMAKE_BUILD_TYPE=Release",
        "-DCMAKE_C_FLAGS=-O3 -march=armv8.2-a+dotprod+fp16",
        f"-DCMAKE_CXX_FLAGS=-O3 -march=armv8.2-a+dotprod+fp16 -I{vk_inc}",
        f"-DVulkan_INCLUDE_DIR={vk_inc}",
        "-DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH",
        f"-DCMAKE_PREFIX_PATH={spirv_prefix}",
        f"-DSPIRV-Headers_DIR={spirv_prefix / 'share/cmake/SPIRV-Headers'}",
        f"-DFETCHCONTENT_SOURCE_DIR_LLAMA_CPP={llama_src}",
        "-DBUILD_SHARED_LIBS=ON", "-DGGML_BACKEND_DL=ON", "-DGGML_NATIVE=OFF",
        "-DGGML_OPENMP=OFF", "-DGGML_CPU_ALL_VARIANTS=OFF", "-DGGML_VULKAN=ON",
        f"-DVulkan_GLSLC_EXECUTABLE={glslc_bin}",
        f"-DCMAKE_INSTALL_PREFIX={out_prefix}",
    ])
    run([cmake_bin, "--build", base / "build/llama-server-android", "--target", "llama-server", "ggml-vulkan", "-j8"])
    run([cmake_bin, "--install", base / "build/llama-server-android", "--component", "llama-server"])

    vk_out = out_prefix / "lib/ollama/vulkan"
    vk_out.mkdir(parents=True, exist_ok=True)
    shutil.copy2(base / "build/llama-server-android/bin/libggml-vulkan.so", vk_out / "libggml-vulkan.so")
    shutil.copy2(
        ndk_dir / "toolchains/llvm/prebuilt/darwin-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so",
        out_prefix / "lib/ollama/libc++_shared.so",
    )
    strip = ndk_dir / "toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-strip"
    to_strip = list((out_prefix / "lib/ollama").glob("*.so")) + [
        vk_out / "libggml-vulkan.so",
        out_prefix / "lib/ollama/llama-server",
    ]
    run([strip, "--strip-unneeded", *to_strip])

    go_env = os.environ.copy()
    go_env.update({
        "GOCACHE": str(base / "gocache"),
        "GOPATH": str(base / "gopath"),
        "GOMODCACHE": str(base / "gopath/pkg/mod"),
        "CC": str(ndk_dir / "toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android35-clang"),
        "CXX": str(ndk_dir / "toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android35-clang++"),
        "GOOS": "android",
        "GOARCH": "arm64",
        "CGO_ENABLED": "1",
    })
    (out_prefix / "bin").mkdir(parents=True, exist_ok=True)
    run([
        "go", "build", "-trimpath",
        f"-ldflags=-s -w -X github.com/ollama/ollama/version.Version={OLLAMA_VERSION} -extldflags '-Wl,-rpath,\\$ORIGIN'",
        "-o", out_prefix / "bin/ollama", ".",
    ], cwd=ollama_src, env=go_env)

    if stage_apk_dir:
        manifest = stage_apk_native_libs(out_prefix, stage_apk_dir)
        print(f"Staged APK native libs ({len(manifest['files'])} files) in {stage_apk_dir}")
    print(f"OK: built real Ollama v{OLLAMA_VERSION} Android arm64-v8a UDS runtime in {out_prefix}")


def find_latest_sdk_tool(sdk_root: pathlib.Path, sub: str, name: str) -> pathlib.Path:
    base = sdk_root / sub
    if not base.is_dir():
        raise FileNotFoundError(f"Android SDK directory not found: {base}")
    for ver in sorted([p for p in base.iterdir() if p.is_dir()], reverse=True):
        cand = ver / name
        if cand.is_file():
            return cand
    raise FileNotFoundError(f"Tool {name} not found under {base}")


def build_unsigned_broker_apk(
    out_apk: pathlib.Path,
    profile: str,
    caller_pin_spec: str,
    jni_libs_dir: pathlib.Path,
    java_home: pathlib.Path,
    sdk_root: pathlib.Path,
    use_known_signer: bool = True,
) -> dict:
    """Assembles an UNSIGNED Broker release candidate APK bundling real arm64 Ollama binaries and
    validated independent-signer caller pins (AWAI-4309 addendum 463ffb14).

    Never signs the APK, never touches 1Password, and never generates or reads private keys.
    """
    ok, parsed_or_err = validate_caller_pin_spec(profile, caller_pin_spec)
    if not ok:
        raise ValueError(f"caller pin spec refused fail-closed ({profile}): {parsed_or_err}")
    assert isinstance(parsed_or_err, dict)
    ok, provider_detail = validate_provider_host_pin(
        profile, caller_pin_spec, parsed_or_err.get("network.awai.providerhost", "")
    )
    if not ok:
        raise ValueError(f"ProviderHost pin refused fail-closed ({profile}): {provider_detail}")
    canonical_spec = ",".join(f"{pkg}={pin}" for pkg, pin in sorted(parsed_or_err.items()))
    provider_host_pin = parsed_or_err.get("network.awai.providerhost", "")
    distinct_upper_pins = sorted({pin.upper() for pin in parsed_or_err.values()})

    abi_dir = jni_libs_dir / "arm64-v8a"
    for req_lib in ("libollama.so", "libllama_server.so", "libggml-vulkan.so"):
        if not (abi_dir / req_lib).is_file():
            raise FileNotFoundError(f"Missing required arm64-v8a native library: {abi_dir / req_lib}")

    aapt2 = find_latest_sdk_tool(sdk_root, "build-tools", "aapt2")
    aidl = find_latest_sdk_tool(sdk_root, "build-tools", "aidl")
    d8 = find_latest_sdk_tool(sdk_root, "build-tools", "d8")
    zipalign = find_latest_sdk_tool(sdk_root, "build-tools", "zipalign")
    android_jar = find_latest_sdk_tool(sdk_root, "platforms", "android.jar")
    javac = java_home / "bin/javac"
    if not javac.is_file():
        raise FileNotFoundError(f"javac not found at {javac}")

    core_src = PKG / "android/src/network/awai/inference/broker"
    android_src = core_src / "android"
    aidl_dir = PKG / "android/aidl"
    profile_enum = "SignerPinConfig.BuildProfile.RELEASE" if profile == "release" else "SignerPinConfig.BuildProfile.DEV_QA"

    import tempfile

    out_apk = out_apk.resolve()
    out_apk.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="awai-broker-unsigned-", dir=str(out_apk.parent)) as tmp:
        work = pathlib.Path(tmp)
        gen_dir = work / "gen"
        src_dir = work / "src"
        cls_dir = work / "classes"
        dex_dir = work / "dex"
        res_dir = work / "res/values"
        flat_dir = work / "flat"
        for d in (gen_dir, src_dir, cls_dir, dex_dir, res_dir, flat_dir):
            d.mkdir(parents=True, exist_ok=True)

        # Generate validated BrokerBuildConfig.java (non-secret public pins only)
        cfg_java = src_dir / "network/awai/inference/broker/android/BrokerBuildConfig.java"
        cfg_java.parent.mkdir(parents=True, exist_ok=True)
        cfg_java.write_text(
            f"""package network.awai.inference.broker.android;

import network.awai.inference.broker.InferenceBrokerEngine;
import network.awai.inference.broker.SignerPinConfig;

public final class BrokerBuildConfig {{
    public static final SignerPinConfig.BuildProfile BUILD_PROFILE = {profile_enum};
    public static final String ALLOWED_CALLER_PIN_SPEC = "{canonical_spec}";
    public static final String PROVIDER_HOST_SIGNER_SHA256 = "{provider_host_pin}";
    private BrokerBuildConfig() {{}}
    public static InferenceBrokerEngine createCustomEngineOrNull(AwaiInferenceBrokerService service) {{
        return null;
    }}
}}
""",
            encoding="utf-8",
        )

        # Optional knownSigner defense-in-depth (NEVER same-signature-only protectionLevel="signature")
        perm_decl = ""
        comp_perm = ""
        if use_known_signer:
            items_xml = "\n".join(f"        <item>{p}</item>" for p in distinct_upper_pins)
            (res_dir / "known_signers.xml").write_text(
                f"""<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string-array name="awai_inference_broker_known_signers">
{items_xml}
    </string-array>
</resources>
""",
                encoding="utf-8",
            )
            perm_decl = """
    <permission
        android:name="network.awai.permission.INFERENCE_BROKER"
        android:protectionLevel="signature|knownSigner"
        android:knownCerts="@array/awai_inference_broker_known_signers" />
"""
            comp_perm = '\n            android:permission="network.awai.permission.INFERENCE_BROKER"'

        manifest_path = work / "AndroidManifest.xml"
        manifest_path.write_text(
            f"""<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="network.awai.inference.broker"
    android:versionCode="1"
    android:versionName="0.4-{profile}">{perm_decl}
    <application
        android:label="Awai Inference Broker"
        android:debuggable="false"
        android:allowBackup="false"
        android:extractNativeLibs="true"
        android:usesCleartextTraffic="false">

        <service
            android:name="network.awai.inference.broker.android.AwaiInferenceBrokerService"
            android:exported="true"{comp_perm}>
            <intent-filter>
                <action android:name="network.awai.inference.broker.ACTION_BIND" />
            </intent-filter>
        </service>

        <activity
            android:name="network.awai.inference.broker.android.AwaiInferenceConsentActivity"
            android:exported="true"
            android:excludeFromRecents="true"{comp_perm}
            android:theme="@android:style/Theme.Material.Dialog.Alert">
            <intent-filter>
                <action android:name="network.awai.inference.broker.ACTION_REQUEST_CONSENT" />
                <category android:name="android.intent.category.DEFAULT" />
            </intent-filter>
        </activity>
    </application>
</manifest>
""",
            encoding="utf-8",
        )

        env = os.environ.copy()
        env["JAVA_HOME"] = str(java_home)
        for aidl_file in sorted(aidl_dir.rglob("*.aidl")):
            run([aidl, f"-I{aidl_dir}", f"-o{gen_dir}", aidl_file], env=env)

        java_files = sorted(str(p) for p in gen_dir.rglob("*.java"))
        java_files.extend(sorted(str(p) for p in core_src.glob("*.java")))
        java_files.extend(
            sorted(str(p) for p in android_src.glob("*.java") if p.name != "BrokerBuildConfig.java")
        )
        java_files.append(str(cfg_java))

        run([javac, "--release", "11", "-cp", str(android_jar), "-d", str(cls_dir), *java_files], env=env)
        class_files = sorted(str(p) for p in cls_dir.rglob("*.class"))
        run([d8, "--min-api", "35", "--lib", str(android_jar), "--output", str(dex_dir), *class_files], env=env)

        unaligned = work / "broker-unaligned.apk"
        link_cmd = [
            aapt2, "link",
            "-I", str(android_jar),
            "--manifest", str(manifest_path),
            "--min-sdk-version", "35",
            "--target-sdk-version", "37",
            "-o", str(unaligned),
        ]
        if use_known_signer:
            res_zip = flat_dir / "res.zip"
            run([aapt2, "compile", "--dir", str(work / "res"), "-o", str(res_zip)], env=env)
            link_cmd.append(str(res_zip))
        run(link_cmd, env=env)

        run(["zip", "-q", "-j", str(unaligned), str(dex_dir / "classes.dex")], env=env)
        lib_stage = work / "apk_stage"
        shutil.copytree(jni_libs_dir, lib_stage / "lib")
        run(["zip", "-q", "-r", "-0", str(unaligned), "lib"], cwd=lib_stage, env=env)
        # 16 KB page alignment for uncompressed ARM64 ELF binaries (Android 15+/API 35-37)
        run([zipalign, "-P", "16", "-f", "4", str(unaligned), str(out_apk)], env=env)
        run([zipalign, "-c", "-P", "16", "4", str(out_apk)], env=env)

    return {
        "apk": str(out_apk),
        "bytes": out_apk.stat().st_size,
        "sha256": sha256_file(out_apk),
        "profile": profile,
        "knownSignerDefenseInDepth": use_known_signer,
        "allowedCallerPackages": sorted(parsed_or_err.keys()),
    }


def main():
    parser = argparse.ArgumentParser(description="Build/stage Android arm64 real Ollama 0600 UDS runtime & validate signer pins")
    parser.add_argument("--work-dir", type=pathlib.Path, help="External SSD build directory (outside repo & /tmp)")
    parser.add_argument("--stage-apk-libs", type=pathlib.Path, help="Optional output jniLibs dir for Broker APK bundling")
    parser.add_argument("--from-existing-prefix", type=pathlib.Path, help="Stage APK jniLibs from an already-built ollama-android prefix")
    parser.add_argument("--sdk-manager", type=pathlib.Path,
                        default=pathlib.Path.home() / "Library/Android/sdk/cmdline-tools/latest/bin/sdkmanager")
    parser.add_argument("--sdk-root", type=pathlib.Path,
                        default=pathlib.Path(os.environ.get("ANDROID_SDK_ROOT") or os.environ.get("ANDROID_HOME") or (pathlib.Path.home() / "Library/Android/sdk")))
    parser.add_argument("--java-home", type=pathlib.Path,
                        default=pathlib.Path("/opt/homebrew/opt/openjdk@21"))
    parser.add_argument("--validate-pin", action="store_true", help="Validate build-profile signer SHA-256 pin fail-closed and exit")
    parser.add_argument("--profile", default="release", choices=("dev-qa", "release"))
    parser.add_argument("--signer-sha256", default=None, help="Certificate SHA-256 pin (or AWAI_RELEASE_SIGNER_SHA256 env)")
    parser.add_argument("--caller-pins", default=None, help="Independent-signer allowlist CSV package=sha256[,...] (or AWAI_BROKER_ALLOWED_CALLER_PINS env)")
    parser.add_argument("--providerhost-pin", default=None, help="Required network.awai.providerhost current-certificate SHA-256 (or AWAI_PROVIDERHOST_SIGNER_SHA256 env)")
    parser.add_argument("--build-unsigned-broker-apk", type=pathlib.Path, default=None,
                        help="Build an UNSIGNED Broker release candidate APK with bundled arm64 Ollama binaries")
    parser.add_argument("--jni-libs-dir", type=pathlib.Path, default=None,
                        help="Staged jniLibs directory (containing arm64-v8a/libollama.so etc.) for --build-unsigned-broker-apk")
    parser.add_argument("--no-known-signer", action="store_true",
                        help="Omit optional signature|knownSigner defense-in-depth manifest permission (runtime-only auth)")
    args = parser.parse_args()

    if args.validate_pin:
        if args.caller_pins is not None:
            provider_host_pin = (
                args.providerhost_pin
                if args.providerhost_pin is not None
                else os.environ.get("AWAI_PROVIDERHOST_SIGNER_SHA256", "")
            )
            ok, detail = validate_provider_host_pin(
                args.profile, args.caller_pins, provider_host_pin
            )
            if ok:
                assert isinstance(detail, dict)
                print(f"PASS: caller pin spec valid for profile={args.profile} packages={sorted(detail.keys())}")
                return 0
            print(f"FAIL: caller pin spec refused fail-closed for profile={args.profile} reason={detail}", file=sys.stderr)
            return 1
        raw_pin = args.signer_sha256 if args.signer_sha256 is not None else os.environ.get("AWAI_RELEASE_SIGNER_SHA256", "")
        ok, detail = validate_signer_pin(args.profile, raw_pin)
        if ok:
            print(f"PASS: signer pin valid for profile={args.profile} sha256={detail}")
            return 0
        print(f"FAIL: signer pin refused fail-closed for profile={args.profile} reason={detail}", file=sys.stderr)
        return 1

    if args.build_unsigned_broker_apk:
        caller_spec = (
            args.caller_pins
            if args.caller_pins is not None
            else os.environ.get("AWAI_BROKER_ALLOWED_CALLER_PINS", "")
        )
        provider_host_pin = (
            args.providerhost_pin
            if args.providerhost_pin is not None
            else os.environ.get("AWAI_PROVIDERHOST_SIGNER_SHA256", "")
        )
        ok, detail = validate_provider_host_pin(args.profile, caller_spec, provider_host_pin)
        if not ok:
            print(f"FAIL: unsigned broker APK refused fail-closed for profile={args.profile} reason={detail}", file=sys.stderr)
            return 1
        assert isinstance(detail, dict)
        caller_spec = ",".join(f"{pkg}={pin}" for pkg, pin in sorted(detail.items()))
        if not args.jni_libs_dir:
            print("FAIL: --build-unsigned-broker-apk requires --jni-libs-dir", file=sys.stderr)
            return 1
        info = build_unsigned_broker_apk(
            out_apk=args.build_unsigned_broker_apk,
            profile=args.profile,
            caller_pin_spec=caller_spec,
            jni_libs_dir=args.jni_libs_dir,
            java_home=args.java_home,
            sdk_root=args.sdk_root,
            use_known_signer=not args.no_known_signer,
        )
        print(json.dumps(info, indent=2, sort_keys=True))
        return 0

    if args.from_existing_prefix:
        if not args.stage_apk_libs:
            print("FAIL: --from-existing-prefix requires --stage-apk-libs", file=sys.stderr)
            return 1
        manifest = stage_apk_native_libs(args.from_existing_prefix, args.stage_apk_libs)
        print(f"PASS: staged {len(manifest['files'])} Android arm64 Ollama binaries into {args.stage_apk_libs}")
        return 0

    if not args.work_dir:
        parser.error("--work-dir is required unless --validate-pin, --from-existing-prefix, or --build-unsigned-broker-apk is specified")
    build_all(args.work_dir, args.sdk_manager, args.java_home, args.stage_apk_libs)
    return 0


if __name__ == "__main__":
    sys.exit(main())
