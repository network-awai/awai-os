"""Derive the read-only NV policy inputs used by the Awai EFI adapter."""

import hashlib
import struct


NV_INITIAL_ATTRIBUTES = 0x02045008  # NoDA, AuthRead, WriteSTClear, WriteAll, PolicyWrite.


def rollback_policy(pcrs):
    """Return SHA-256 policy digests for PCR-bound NV_Write and NV_WriteLock."""
    if not pcrs or any(type(index) is not int or not 0 <= index < 24
                       or not isinstance(value, bytes) or len(value) != 32
                       for index, value in pcrs.items()):
        raise ValueError("expected SHA-256 values for PC PCR indexes 0 through 23")
    selection = sum(1 << index for index in pcrs).to_bytes(3, "little")
    pcr_digest = hashlib.sha256(b"".join(pcrs[index] for index in sorted(pcrs))).digest()

    # TPM 2.0 Part 3: PolicyPCR marshals the selection list, then hashes the
    # PCR digest without a TPM2B length prefix. PolicyOR concatenates raw digests.
    zero = bytes(32)
    bank = struct.pack(">IHB", 1, 0x000b, len(selection)) + selection
    measured = hashlib.sha256(zero + struct.pack(">I", 0x17f) + bank + pcr_digest).digest()
    write, lock = (
        hashlib.sha256(measured + struct.pack(">II", 0x16c, operation)).digest()
        for operation in (0x137, 0x138)
    )
    policy = hashlib.sha256(zero + struct.pack(">I", 0x171) + write + lock).digest()
    return {
        "nvInitialAttributes": f"0x{NV_INITIAL_ATTRIBUTES:08x}",
        "nvDataBytes": 8,
        "pcrSelection": selection.hex(),
        "pcrDigest": pcr_digest.hex(),
        "writePolicyDigest": write.hex(),
        "lockPolicyDigest": lock.hex(),
        "policyDigest": policy.hex(),
    }
