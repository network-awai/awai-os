#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Render the reviewed disk binding and initial state into a 7735HS GBL profile."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from uuid import UUID
from zlib import crc32

SHA256 = re.compile(r"[a-f0-9]{64}")


def pinned(path, digest):
    data = path.read_bytes()
    if not isinstance(digest, str) or not SHA256.fullmatch(digest) or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"{path.name}: SHA-256 differs from the reviewed input")
    return data


def unique_fields(pairs):
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError(f"duplicate JSON field: {name}")
        result[name] = value
    return result


def extent(record, label):
    first, last = record["firstLba"], record["lastLba"]
    if type(first) is not int or type(last) is not int or not 34 <= first <= last < 2**64:
        raise ValueError(f"{label}: invalid LBA extent")
    return first, last


def factory_environment(seed):
    # Match the on-disk journal format in boot-state-record.c.
    data, seal = seed[:4096], seed[4096:8192]
    generation = (1).to_bytes(8, "big")
    if (len(seed) != 1 << 20 or data[:16] != b"AWAIST01" + generation
            or seal[:16] != b"AWAIOK01" + generation
            or int.from_bytes(seal[16:20], "big") != crc32(data)
            or int.from_bytes(seal[20:24], "big") != crc32(seal[:20])
            or any(data[16:40]) or any(seed[8192:16384])):
        raise ValueError("expected one intact generation-1 factory boot-state record")
    return data[64:1088]


def byte_literals(value):
    return ", ".join(f"0x{byte:02x}" for byte in value)


def c_extent(guid, extent):
    return f"{{ .guid = {{ {byte_literals(guid)} }}, .first_lba = {extent[0]}ull, .last_lba = {extent[1]}ull }}"


def render(qualification, plan, vbmeta, seed):
    device = qualification["device"]
    if (not isinstance(device, str) or not device.strip() or device != plan["device"]
            or plan["result"] != "no-inventory-collision"):
        raise ValueError("the qualification and TPM allocation must identify the same device")
    for field in ("writerFencingEvidenceSha256", "durableFlushEvidenceSha256"):
        if not SHA256.fullmatch(qualification[field]):
            raise ValueError(f"missing reviewed storage evidence: {field}")
    if qualification["logicalSectorBytes"] != 512:
        raise ValueError("the protected factory installer requires 512-byte logical sectors")
    disk_uuid, persist_uuid, state_uuid = (
        UUID(item).bytes_le for item in (qualification["diskGuid"], qualification["persist"]["guid"],
                                        qualification["bootState"]["guid"])
    )
    if bytes(16) in (disk_uuid, persist_uuid, state_uuid) or len({disk_uuid, persist_uuid, state_uuid}) != 3:
        raise ValueError("the disk, persist and boot-state GUIDs must be distinct and nonzero")
    persist = extent(qualification["persist"], "persist")
    state = extent(qualification["bootState"], "awai_boot_state")
    if state[0] % 2048 or state[1] - state[0] != 2047 or max(state[0], persist[0]) <= min(state[1], persist[1]):
        raise ValueError("expected a separate 1 MiB-aligned boot-state partition")
    root_indexes = plan["proposedNvIndexes"]
    root = root_indexes.get("0", "")
    verity = plan["managedVerity"]["nvIndex"]
    if (set(root_indexes) != {"0"} or root == verity
            or not all(re.fullmatch(r"0x01[a-f0-9]{6}", index) for index in (root, verity))
            or plan["managedVerity"]["byteLength"] != 33):
        raise ValueError("expected distinct root and managed-verity NV handles")
    info = vbmeta.decode()
    locations = re.findall(r"^\s*Rollback Index Location:[ \t]*(\d+)[ \t]*$", info, re.MULTILINE)
    floors = re.findall(r"^Rollback Index:[ \t]*(\d+)[ \t]*$", info, re.MULTILINE)
    if locations != ["0"] or re.search(r"^\s*Chain Partition descriptor:", info, re.MULTILINE) or len(floors) != 1:
        raise ValueError("expected one root vbmeta rollback location")
    floor = int(floors[0])
    # The EFI refuses a zero floor, so such a profile could never boot.
    if not 0 < floor < 2**64:
        raise ValueError("root rollback index must be a nonzero uint64")
    define_factory_indexes = qualification.get("defineFactoryIndexes", False)
    if type(define_factory_indexes) is not bool:
        raise ValueError("defineFactoryIndexes must be a reviewed boolean")
    # Off by default, and then absent from the profile, so it stays identical to the reviewed default.
    for field in ("bindGblEpoch", "allowRecommission"):
        if type(qualification.get(field, False)) is not bool:
            raise ValueError(f"{field} must be a reviewed boolean")
    epoch = ", .bind_gbl_epoch = true" if qualification.get("bindGblEpoch") else ""
    recommission = "    .allow_recommission = true,\n" if qualification.get("allowRecommission") else ""
    define_c = "true" if define_factory_indexes else "false"
    env = factory_environment(seed)
    rows = "\n".join(f"    {byte_literals(env[i:i+16])}," for i in range(0, len(env), 16))
    return f"""/* SPDX-License-Identifier: Apache-2.0 */
/* Generated from a reviewed factory storage qualification. */
#include "linked-backend.h"
#include <string.h>

static const uint8_t qualified_disk[] = {{ {byte_literals(disk_uuid)} }};
static const struct awai_efi_partition_identity qualified_persist = {c_extent(persist_uuid, persist)};
static const struct awai_efi_partition_identity qualified_state = {c_extent(state_uuid, state)};
static const char factory_environment[AWAI_GRUBENV_SIZE] = {{
{rows}
}};

static struct awai_efi_normal_backend backend = {{
    .factory_environment = &factory_environment,
    .enrolled = {{ .root_index = {root}u, .verity_index = {verity}u, .minimum_root_value = {floor}ull, .define_factory_indexes = {define_c}{epoch} }},
{recommission}}};

static bool partition_matches(const struct awai_efi_partition_identity *actual,
                              const struct awai_efi_partition_identity *qualified) {{
    return actual && !memcmp(actual->guid, qualified->guid, sizeof(actual->guid))
        && actual->first_lba == qualified->first_lba && actual->last_lba == qualified->last_lba;
}}

static bool qualified_storage(void *context) {{
    const struct awai_state_efi *state = context;
    return state == &backend.boot_state.transport && state->block_size == 512
        && state->first_lba == qualified_state.first_lba
        && state->last_lba == qualified_state.first_lba + AWAI_STATE_BYTES / 512 - 1;
}}

bool awai_efi_get_linked_backend(const EfiSystemTable *system,
                                 const struct awai_efi_disk_identity *selected,
                                 const struct awai_efi_partition_identity *persist,
                                 const struct awai_efi_partition_identity *boot_state,
                                 const struct awai_efi_registrar *registrar,
                                 struct awai_efi_backend_request *request) {{
    (void)system;
    (void)registrar;
    if (!selected || memcmp(selected->gpt_guid, qualified_disk, sizeof(qualified_disk))
        || !partition_matches(persist, &qualified_persist)
        || !partition_matches(boot_state, &qualified_state))
        return false;
    return awai_efi_prepare_normal_backend(&backend, selected, qualified_storage, qualified_storage, request);
}}
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qualification", type=Path, required=True)
    parser.add_argument("--qualification-sha256", required=True)
    parser.add_argument("--nv-plan", type=Path, required=True)
    parser.add_argument("--vbmeta-info", type=Path, required=True)
    parser.add_argument("--factory-seed", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        qualification = json.loads(pinned(args.qualification, args.qualification_sha256), object_pairs_hook=unique_fields)
        plan = json.loads(pinned(args.nv_plan, qualification["nvPlanSha256"]), object_pairs_hook=unique_fields)
        vbmeta = pinned(args.vbmeta_info, plan["vbmetaInfoSha256"])
        seed = pinned(args.factory_seed, qualification["factorySeedSha256"])
        source = render(qualification, plan, vbmeta, seed)
        with args.output.open("x", encoding="utf-8") as output:
            output.write(source)
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as error:
        parser.exit(1, f"product EFI profile rejected: {error}\n")


if __name__ == "__main__":
    main()
