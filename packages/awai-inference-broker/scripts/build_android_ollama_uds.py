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


def main():
    parser = argparse.ArgumentParser(description="Build/stage Android arm64 real Ollama 0600 UDS runtime & validate signer pins")
    parser.add_argument("--work-dir", type=pathlib.Path, help="External SSD build directory (outside repo & /tmp)")
    parser.add_argument("--stage-apk-libs", type=pathlib.Path, help="Optional output jniLibs dir for Broker APK bundling")
    parser.add_argument("--from-existing-prefix", type=pathlib.Path, help="Stage APK jniLibs from an already-built ollama-android prefix")
    parser.add_argument("--sdk-manager", type=pathlib.Path,
                        default=pathlib.Path.home() / "Library/Android/sdk/cmdline-tools/latest/bin/sdkmanager")
    parser.add_argument("--java-home", type=pathlib.Path,
                        default=pathlib.Path("/opt/homebrew/opt/openjdk@21"))
    parser.add_argument("--validate-pin", action="store_true", help="Validate build-profile signer SHA-256 pin fail-closed and exit")
    parser.add_argument("--profile", default="release", choices=("dev-qa", "release"))
    parser.add_argument("--signer-sha256", default=None, help="Certificate SHA-256 pin (or AWAI_RELEASE_SIGNER_SHA256 env)")
    args = parser.parse_args()

    if args.validate_pin:
        raw_pin = args.signer_sha256 if args.signer_sha256 is not None else os.environ.get("AWAI_RELEASE_SIGNER_SHA256", "")
        ok, detail = validate_signer_pin(args.profile, raw_pin)
        if ok:
            print(f"PASS: signer pin valid for profile={args.profile} sha256={detail}")
            return 0
        print(f"FAIL: signer pin refused fail-closed for profile={args.profile} reason={detail}", file=sys.stderr)
        return 1

    if args.from_existing_prefix:
        if not args.stage_apk_libs:
            print("FAIL: --from-existing-prefix requires --stage-apk-libs", file=sys.stderr)
            return 1
        manifest = stage_apk_native_libs(args.from_existing_prefix, args.stage_apk_libs)
        print(f"PASS: staged {len(manifest['files'])} Android arm64 Ollama binaries into {args.stage_apk_libs}")
        return 0

    if not args.work_dir:
        parser.error("--work-dir is required unless --validate-pin or --from-existing-prefix is specified")
    build_all(args.work_dir, args.sdk_manager, args.java_home, args.stage_apk_libs)
    return 0


if __name__ == "__main__":
    sys.exit(main())
