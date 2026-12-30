#!/usr/bin/env python3
"""Stage the Awai EFI adapter into a clean checkout of the retained GBL overlay.

    python3 -I stage_pinned_gbl.py GBL_CHECKOUT [PRODUCT_BACKEND_C PRODUCT_BACKEND_SHA256]
                                   [--arch arm64] [--test-avb-key AVB_PUBLIC_KEY]

Replaces stage-pinned-gbl.sh (AWAI-4373) with the same checks: the checkout is at the pinned revision, is its own
top level and is clean; none of the staged files exist yet; the patches apply; and a product backend is a separate
C source whose SHA-256 matches the pinned one. Prints AWAI_GBL_BACKEND_MODE and AWAI_GBL_BACKEND_SHA256 last, and
with --json one JSON object instead.

--arch arm64 (the Awai OS VM, AWAI-4098) also applies arm64-handoff.patch: the same startup path on aarch64, where the
kernel gets the firmware's device tree. --test-avb-key replaces the release AVB key of the loader by a test key, given
as `avbtool extract_public_key` writes it, so that a VM can boot an image with evaluation keys; the output then names
the key. Such a loader is for a VM only: uefi-keys/sign-efi.py refuses to sign a loader without the release AVB key
(AWAI-4866). Without the option the loader of the PC is unchanged, and the arm64 loader takes the AVB key of its own
product, release-avb-key-vm-arm64.avbpubkey. That file comes from the owner's sitting (AWAI-4885); until it is there, an
arm64 loader without a test key is refused. The PC's key never goes into an arm64 loader.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

PIN = "f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5"
HERE = Path(__file__).resolve().parent
PROVIDER_FILES = (
    "linked-backend.c", "linked-backend.h", "locked-boot-policy.c", "locked-boot-policy.h", "factory-slot-state.h",
    "release-avb-key.h", "secure-boot-efi.h", "boot-pcr-evidence.h", "tpm-nv-rollback.c", "tpm-nv-rollback.h",
    "tpm-nv-tcg2.c", "tpm-nv-tcg2.h", "boot-state-record.c", "boot-state-record.h", "boot-state-efi.c",
    "boot-state-efi.h", "start-guard.c", "start-guard.h", "stop-message.h",
)
PATCHES = ("verified-generic-handoff.patch", "product-boot-console.patch", "recovery-request.patch", "start-guard.patch")
ARM64_PATCH = "arm64-handoff.patch"
ARM64_RELEASE_KEY = "release-avb-key-vm-arm64.avbpubkey"
AVB_KEY_BYTES = 8 + 2 * 512  # libavb: bits, n0inv, then modulus and Montgomery factor of an RSA4096 key


class StageError(Exception):
    pass


def git(root: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True, text=True).stdout


def absent(path: Path) -> None:
    if path.exists() or path.is_symlink():
        raise StageError(f"{path} already exists")


def avb_key_header(key: bytes, test: bool) -> bytes:
    """release-avb-key.h with another key: the same names, so that linked-backend.c stays as it is."""
    kind = "test AVB key" if test else "arm64 release AVB key"
    if len(key) != AVB_KEY_BYTES or key[:4] != (4096).to_bytes(4, "big"):
        raise StageError(f"the {kind} is not an RSA4096 public key in libavb format")
    digest = hashlib.sha256(key).hexdigest()
    arm64 = HERE / ARM64_RELEASE_KEY
    if digest in (HERE / "release-avb-key.h").read_text() or (test and arm64.exists() and key == arm64.read_bytes()):
        raise StageError(f"the {kind} is {'the' if test else 'the PC'} release key")
    rows = "\n".join("    " + ", ".join(f"0x{byte:02x}" for byte in key[i:i + 12]) + "," for i in range(0, len(key), 12))
    guard = "AWAI_TEST_EFI_AVB_KEY_H" if test else "AWAI_VM_ARM64_EFI_RELEASE_AVB_KEY_H"
    return f"""/* SPDX-License-Identifier: Apache-2.0 */
#ifndef {guard}
#define {guard}

/* {"TEST KEY, not for a release." if test else "AVB key of the arm64 VM product (AWAI-4885)."} AVB public key in libavb RSA4096 format.
 * SHA-256 {digest}
 */
static const unsigned char awai_7735hs_release_avb_key[] = {{
{rows}
}};

#endif
""".encode()


def stage(root: Path, backend: Path | None = None, backend_sha256: str | None = None, arch: str = "x86_64",
          test_avb_key: Path | None = None) -> dict:
    if arch not in ("x86_64", "arm64"):
        raise StageError(f"unknown architecture {arch}")
    own_key = test_avb_key or (HERE / ARM64_RELEASE_KEY if arch == "arm64" else None)
    if own_key and not own_key.is_file():
        raise StageError(f"{own_key.name} is missing: this product has no AVB key yet")
    key_header = avb_key_header(own_key.read_bytes(), test=bool(test_avb_key)) if own_key else None
    root = root.resolve()
    if git(root, "rev-parse", "HEAD").strip() != PIN:
        raise StageError(f"the GBL checkout is not at {PIN}")
    if Path(git(root, "rev-parse", "--show-toplevel").strip()).resolve() != root:
        raise StageError("the GBL checkout must be its own repository top level")
    if git(root, "status", "--porcelain", "--untracked-files=normal").strip():
        raise StageError("the retained GBL checkout must be clean before staging")
    provider = root / "gbl" / "efi" / "awai"
    boot = root / "gbl" / "libgbl" / "src" / "android_boot"
    for directory in (provider, boot):
        if directory.resolve() != directory:
            raise StageError(f"{directory} must not go through a symbolic link")
    for name in PROVIDER_FILES:
        absent(provider / name)
    absent(boot / "awai_generic.rs")
    profile = provider / "linked-backend-profile.c"
    absent(profile)

    none = HERE / "linked-backend-none.c"
    mode = "reference"
    if backend is None:
        backend = none
    else:
        mode = "product"
        if (not backend.is_file() or not re.fullmatch(r"[0-9a-f]{64}", backend_sha256 or "")
                or backend.read_bytes() == none.read_bytes()):
            raise StageError("product staging requires a separate backend C source and its SHA-256")

    # One stream, because the later patches change lines the first patch adds.
    patches = b"".join((HERE / name).read_bytes() for name in (*PATCHES, *([ARM64_PATCH] if arch == "arm64" else [])))
    subprocess.run(["git", "-C", str(root), "apply", "--index", "--check"], input=patches, check=True)
    # Hash the staged copy so the compiled source is the one checked.
    fd, scratch = tempfile.mkstemp(prefix=".linked-backend.", dir=provider)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(backend.read_bytes())
        os.chmod(scratch, 0o644)
        digest = hashlib.sha256(Path(scratch).read_bytes()).hexdigest()
        if mode == "product" and digest != backend_sha256:
            raise StageError("product backend SHA-256 does not match")
        subprocess.run(["git", "-C", str(root), "apply"], input=patches, check=True)
        os.replace(scratch, profile)
    finally:
        if os.path.exists(scratch):
            os.unlink(scratch)
    for name in PROVIDER_FILES:
        target = provider / name
        target.write_bytes(key_header if key_header and name == "release-avb-key.h" else (HERE / name).read_bytes())
        os.chmod(target, 0o644)
    rs = boot / "awai_generic.rs"
    rs.write_bytes((HERE / "awai_generic.rs").read_bytes())
    os.chmod(rs, 0o644)
    result = {"mode": mode, "backendSha256": digest}
    if own_key:
        result.update(arch=arch, avbKey=f"{'test' if test_avb_key else 'release'} {hashlib.sha256(own_key.read_bytes()).hexdigest()}")
    return result


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("backend", type=Path, nargs="?")
    parser.add_argument("backend_sha256", nargs="?")
    parser.add_argument("--arch", choices=("x86_64", "arm64"), default="x86_64")
    parser.add_argument("--test-avb-key", type=Path)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    if (args.backend is None) != (args.backend_sha256 is None):
        parser.error("give both the product backend C source and its SHA-256, or neither")
    try:
        result = stage(args.checkout, args.backend, args.backend_sha256, args.arch, args.test_avb_key)
    except (StageError, subprocess.CalledProcessError) as error:
        print(f"staging refused: {error}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result))
    else:
        print(f"AWAI_GBL_BACKEND_MODE={result['mode']}\nAWAI_GBL_BACKEND_SHA256={result['backendSha256']}")
        for name, key in (("ARCH", "arch"), ("AVB_KEY", "avbKey")):
            if key in result:
                print(f"AWAI_GBL_{name}={result[key]}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
