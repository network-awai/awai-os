#!/usr/bin/env python3
"""Check proposed TPM rollback and managed-verity indexes against a complete device inventory."""
import argparse
import hashlib
import json
import re
from pathlib import Path

from tpm_nv_policy import rollback_policy


def rollback_locations(info):
    root = re.findall(r"^Rollback Index Location:\s*(\d+)\s*$", info, re.MULTILINE)
    chains = re.findall(r"^ +Rollback Index Location:\s*(\d+)\s*$", info, re.MULTILINE)
    chain_count = len(re.findall(r"^ +Chain Partition descriptor:\s*$", info, re.MULTILINE))
    if root != ["0"] or len(chains) != chain_count:
        raise ValueError("expected Generic root rollback location 0 and one location per chain")
    locations = [0, *(int(location) for location in chains)]
    if len(set(locations)) != len(locations):
        raise ValueError("duplicate AVB rollback location")
    return set(locations)


def root_rollback_value(info):
    values = re.findall(r"^Rollback Index:[ \t]*(\d+)[ \t]*$", info, re.MULTILINE)
    if len(values) != 1 or int(values[0]) >= 1 << 64:
        raise ValueError("expected one uint64 root rollback index in verified vbmeta info")
    return str(int(values[0]))


def occupied_nv_indexes(console):
    lines = console.splitlines()
    states = [line for line in lines if line.startswith("AWAI_EFI_TPM2_NV_INVENTORY=")]
    if states != ["AWAI_EFI_TPM2_NV_INVENTORY=COMPLETE"] or lines.count("AWAI_EFI_TPM2=RESPONDED") != 1:
        raise ValueError("expected one complete TPM NV inventory")
    handles = []
    for line in lines:
        if not line.startswith("AWAI_EFI_TPM2_NV_INDEX="):
            continue
        _, value = line.split("=", 1)
        if not re.fullmatch(r"01[0-9a-f]{6}", value):
            raise ValueError("invalid TPM NV handle in inventory")
        handles.append(int(value, 16))
    if handles != sorted(set(handles)):
        raise ValueError("duplicate or unordered TPM NV handle observations")
    return set(handles)


def nv_handle(value):
    if not re.fullmatch(r"(?:0x)?01[0-9a-fA-F]{6}", value):
        raise argparse.ArgumentTypeError("expected TPM NV handle 0x01NNNNNN")
    return int(value, 16)


def nv_assignment(value):
    match = re.fullmatch(r"(\d+)=(?:0x)?(01[0-9a-fA-F]{6})", value)
    if not match:
        raise argparse.ArgumentTypeError("expected LOCATION=0x01NNNNNN")
    return int(match[1]), int(match[2], 16)


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate field in approved PCR profile")
    return result


# The PCRs the EFI binds: by default, and with bindGblEpoch in the product profile (AWAI-4329).
PCR_POLICIES = {"4+7": (4, 7), "7+13": (7, 13)}


def approved_policy(path, expected_digest, device, inventory, pcr_policy="4+7"):
    if not re.fullmatch(r"[0-9a-f]{64}", expected_digest):
        raise ValueError("expected the approved PCR profile SHA-256")
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected_digest:
        raise ValueError("approved PCR profile SHA-256 differs")
    secure_boot = [line for line in inventory.splitlines() if line.startswith("AWAI_EFI_SECURE_BOOT=")]
    if secure_boot != ["AWAI_EFI_SECURE_BOOT=ON"]:
        raise ValueError("policy preparation requires an enrolled, enforcing Secure Boot inventory")
    profile = json.loads(raw, object_pairs_hook=unique_fields)
    if (not isinstance(profile, dict) or profile.get("device") != device
            or profile.get("bank") != "sha256" or not isinstance(profile.get("pcrs"), dict)):
        raise ValueError("approved PCR profile must identify this device and its SHA-256 PCR bank")
    pcrs = {}
    for index, value in profile["pcrs"].items():
        if (not re.fullmatch(r"(?:[0-9]|1[0-9]|2[0-3])", index)
                or not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value)):
            raise ValueError("expected canonical PCR indexes and lowercase SHA-256 values")
        pcrs[int(index)] = bytes.fromhex(value)
    selected = PCR_POLICIES[pcr_policy]
    if not set(selected) <= pcrs.keys():
        raise ValueError(f"approved PCR profile must include PCR {selected[0]} and PCR {selected[1]}"
                         f" for the {pcr_policy} policy")
    # The EFI binds only these two, so another recorded PCR stays out of the policy.
    return rollback_policy({index: pcrs[index] for index in selected})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", required=True)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--vbmeta-info", required=True, type=Path)
    parser.add_argument("--assign", required=True, action="append", type=nv_assignment)
    parser.add_argument("--managed-verity-index", required=True, type=nv_handle,
                        help="dedicated NV handle for the 33-byte managed-verity record")
    parser.add_argument("--approved-pcr-profile", type=Path)
    parser.add_argument("--approved-pcr-profile-sha256")
    parser.add_argument("--pcr-policy", choices=sorted(PCR_POLICIES), default="4+7",
                        help="PCRs of the rollback policy; 7+13 only for a profile with bindGblEpoch")
    args = parser.parse_args()
    try:
        if not args.device.strip():
            raise ValueError("device identity is required")
        vbmeta_info = args.vbmeta_info.read_bytes()
        inventory = args.inventory.read_bytes()
        info = vbmeta_info.decode()
        required = rollback_locations(info)
        console = inventory.decode()
        occupied = occupied_nv_indexes(console)
        assignments = dict(args.assign)
        if (len(assignments) != len(args.assign) or set(assignments) != required
                or len(set(assignments.values())) != len(assignments)):
            raise ValueError("need one distinct TPM NV index for each AVB rollback location")
        if args.managed_verity_index in assignments.values():
            raise ValueError("managed-verity TPM NV index must differ from all AVB rollback indexes")
        conflicts = sorted(occupied.intersection({*assignments.values(), args.managed_verity_index}))
        if conflicts:
            raise ValueError("proposed TPM indexes already allocated: " +
                             ", ".join(f"0x{index:08x}" for index in conflicts))
        if bool(args.approved_pcr_profile) != bool(args.approved_pcr_profile_sha256):
            raise ValueError("provide both the approved PCR profile and its SHA-256")
        policy = None
        if args.approved_pcr_profile:
            policy = approved_policy(args.approved_pcr_profile, args.approved_pcr_profile_sha256,
                                     args.device, console, args.pcr_policy)
            initial_root = root_rollback_value(info)
    except (OSError, ValueError) as error:
        parser.exit(1, f"TPM NV preflight rejected: {error}\n")
    result = {
        "device": args.device,
        "inventorySha256": hashlib.sha256(inventory).hexdigest(),
        "vbmetaInfoSha256": hashlib.sha256(vbmeta_info).hexdigest(),
        "proposedNvIndexes": {location: f"0x{handle:08x}" for location, handle in assignments.items()},
        "managedVerity": {
            "nvIndex": f"0x{args.managed_verity_index:08x}",
            "byteLength": 33,
            "initialValueHex": "00" * 33,
        },
        "result": "no-inventory-collision",
    }
    if policy is not None:
        result.update(result="policy-prepared", pcrProfileSha256=args.approved_pcr_profile_sha256,
                      rootInitialRollbackIndex=initial_root, policy=policy)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
