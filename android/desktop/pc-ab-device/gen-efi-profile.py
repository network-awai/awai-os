#!/usr/bin/env python3
"""AWAI-4313: write the GBL EFI backend profile (linked-backend-profile.c) for one device.

  gen-efi-profile.py DEVICE.json PROFILE-NAME > profile.c

DEVICE.json is an awai.pc.device.v1 file. PROFILE-NAME selects one entry of its "efiProfiles".
The GPT disk GUID and the persist and awai_boot_state partitions come from the device's "gpt";
the NV indexes, the factory environment and the migration source come from the profile.
Output is deterministic; the same input gives the same bytes.
"""
import json
import sys
import uuid
from pathlib import Path

GRUBENV_SIZE = 1024


def hexbytes(data):
    return ", ".join("0x%02x" % b for b in data)


def guid_bytes(text):
    return uuid.UUID(text).bytes_le


def partition(device, name):
    found = [p for p in device["gpt"]["partitions"] if p["name"] == name]
    if len(found) != 1:
        sys.exit(f"REFUSED the device must have exactly one {name} partition")
    return found[0]


def identity_line(var, part):
    last = part["firstLba"] + part["sectors"] - 1
    return (f"static const struct awai_efi_partition_identity {var} = {{ .guid = {{ "
            f"{hexbytes(guid_bytes(part['guid']))} }}, .first_lba = {part['firstLba']}ull, "
            f".last_lba = {last}ull }};\n")


def index(value):
    return "0x%08xu" % value


def factory_environment(text):
    data = text.encode("ascii")
    if len(data) > GRUBENV_SIZE:
        sys.exit("REFUSED the factory environment is larger than a GRUB environment block")
    data += b"#" * (GRUBENV_SIZE - len(data))
    rows = [data[i:i + 16] for i in range(0, GRUBENV_SIZE, 16)]
    body = "".join(f"    {hexbytes(row)},\n" for row in rows)
    return f"static const char factory_environment[AWAI_GRUBENV_SIZE] = {{\n{body}}};\n"


TAIL = """
static bool partition_matches(const struct awai_efi_partition_identity *actual,
                              const struct awai_efi_partition_identity *qualified) {
    return actual && !memcmp(actual->guid, qualified->guid, sizeof(actual->guid))
        && actual->first_lba == qualified->first_lba && actual->last_lba == qualified->last_lba;
}

static bool qualified_storage(void *context) {
    const struct awai_state_efi *state = context;
    return state == &backend.boot_state.transport && state->block_size == 512
        && state->first_lba == qualified_state.first_lba
        && state->last_lba == qualified_state.first_lba + AWAI_STATE_BYTES / 512 - 1;
}

bool awai_efi_get_linked_backend(const EfiSystemTable *system,
                                 const struct awai_efi_disk_identity *selected,
                                 const struct awai_efi_partition_identity *persist,
                                 const struct awai_efi_partition_identity *boot_state,
                                 const struct awai_efi_registrar *registrar,
                                 struct awai_efi_backend_request *request) {
    (void)system;
    (void)registrar;
    if (!selected || memcmp(selected->gpt_guid, qualified_disk, sizeof(qualified_disk))
        || !partition_matches(persist, &qualified_persist)
        || !partition_matches(boot_state, &qualified_state))
        return false;
    return awai_efi_prepare_normal_backend(&backend, selected, qualified_storage, qualified_storage, request);
}
"""


def render(device, name, base_dir):
    profiles = device.get("efiProfiles", {})
    if name not in profiles:
        sys.exit(f"REFUSED no efiProfiles entry named {name}")
    prof = profiles[name]
    out = ["/* SPDX-License-Identifier: Apache-2.0 */\n",
           f"/* {prof.get('comment', 'Generated from a reviewed factory storage qualification.')} */\n",
           '#include "linked-backend.h"\n', "#include <string.h>\n", "\n",
           f"static const uint8_t qualified_disk[] = {{ {hexbytes(guid_bytes(device['gpt']['diskGuid']))} }};\n",
           identity_line("qualified_persist", partition(device, "persist")),
           identity_line("qualified_state", partition(device, "awai_boot_state"))]
    enrolled = prof["enrolled"]
    fields = [f".root_index = {index(enrolled['rootIndex'])}", f".verity_index = {index(enrolled['verityIndex'])}",
              f".minimum_root_value = {enrolled['minimumRootValue']}ull"]
    if enrolled.get("defineFactoryIndexes"):
        fields.append(".define_factory_indexes = true")
    backend = []
    if "factoryEnvironmentFile" in prof:
        text = (base_dir / prof["factoryEnvironmentFile"]).read_text()
        out.append(factory_environment(text))
        backend.append("    .factory_environment = &factory_environment,\n")
    if "migration" in prof:
        mig = prof["migration"]
        out.append("\n")
        out.append("static const uint8_t old_images[][32] = {\n")
        out.extend(f"    {{ {hexbytes(bytes.fromhex(h))} }},\n" for h in mig["revokedImageSha256"])
        out.append("};\n")
        out.append("static const struct awai_efi_migration migration = {\n")
        out.append(f"    .source = {{.root_index = {index(mig['rootIndex'])}, .verity_index = {index(mig['verityIndex'])},\n")
        out.append(f"                .policy_digest = {{ {hexbytes(bytes.fromhex(mig['policyDigest']))} }} }},\n")
        out.append("    .revoked_images = old_images,\n")
        out.append("    .revoked_image_count = sizeof(old_images) / sizeof(old_images[0]),\n")
        out.append("};\n")
        backend.append("    .migration = &migration,\n")
    else:
        out.append("\n")
    out.append("static struct awai_efi_normal_backend backend = {\n")
    out.extend(backend)
    out.append(f"    .enrolled = {{ {', '.join(fields)} }},\n")
    out.append("};\n")
    out.append(TAIL)
    return "".join(out)


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    path = Path(sys.argv[1])
    device = json.loads(path.read_text())
    if device.get("schema") != "awai.pc.device.v1":
        sys.exit("REFUSED expected schema awai.pc.device.v1")
    sys.stdout.write(render(device, sys.argv[2], path.parent))


if __name__ == "__main__":
    main()
