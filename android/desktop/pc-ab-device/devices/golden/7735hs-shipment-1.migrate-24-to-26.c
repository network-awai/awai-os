/* SPDX-License-Identifier: Apache-2.0 */
/* Generated from a reviewed factory storage qualification. */
#include "linked-backend.h"
#include <string.h>

static const uint8_t qualified_disk[] = { 0x0f, 0x77, 0x8e, 0xde, 0x5e, 0x77, 0x96, 0x4d, 0x8a, 0xcd, 0xe3, 0xaf, 0x4e, 0xd8, 0xdf, 0x1d };
static const struct awai_efi_partition_identity qualified_persist = { .guid = { 0x26, 0x1b, 0x66, 0xed, 0xaa, 0xd4, 0x2a, 0x43, 0xa3, 0xd8, 0xfb, 0x30, 0xd6, 0x46, 0x02, 0xa5 }, .first_lba = 25432064ull, .last_lba = 25563135ull };
static const struct awai_efi_partition_identity qualified_state = { .guid = { 0x64, 0x3a, 0x9e, 0x30, 0x5c, 0x63, 0x0b, 0x4e, 0xa1, 0xe6, 0xb8, 0x0f, 0x07, 0x83, 0xee, 0x0c }, .first_lba = 60432384ull, .last_lba = 60434431ull };

static const uint8_t old_images[][32] = {
    { 0x23, 0x4f, 0x95, 0x73, 0xf7, 0xda, 0xe6, 0x5f, 0xc5, 0x4e, 0x4c, 0xad, 0x5b, 0x66, 0x47, 0xdf, 0xe3, 0x90, 0x46, 0x7d, 0x82, 0x94, 0x05, 0x27, 0x20, 0x5d, 0x64, 0x02, 0xc4, 0x0d, 0x5e, 0x69 },
    { 0x20, 0x10, 0xda, 0xfe, 0x83, 0xe4, 0x73, 0x43, 0x50, 0x74, 0x6e, 0x3d, 0x3b, 0xa0, 0x58, 0x22, 0x29, 0x32, 0x23, 0xc7, 0x33, 0x02, 0x0d, 0x72, 0xcb, 0xe2, 0x09, 0xcd, 0x44, 0x50, 0x3b, 0x4a },
};
static const struct awai_efi_migration migration = {
    .source = {.root_index = 0x01500024u, .verity_index = 0x01500025u,
                .policy_digest = { 0x7b, 0xd3, 0xff, 0xb2, 0xd6, 0x7d, 0x6f, 0x2f, 0x6d, 0xef, 0xad, 0x61, 0x1c, 0x7b, 0x68, 0x99, 0x79, 0x8c, 0x66, 0xe0, 0x59, 0xfa, 0x34, 0xb9, 0xe5, 0xe4, 0x45, 0x43, 0x50, 0xdd, 0xd4, 0xe9 } },
    .revoked_images = old_images,
    .revoked_image_count = sizeof(old_images) / sizeof(old_images[0]),
};
static struct awai_efi_normal_backend backend = {
    .migration = &migration,
    .enrolled = { .root_index = 0x01500026u, .verity_index = 0x01500027u, .minimum_root_value = 5ull },
};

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
