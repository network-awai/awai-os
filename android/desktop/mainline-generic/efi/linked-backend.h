/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_GBL_LINKED_BACKEND_H
#define AWAI_GBL_LINKED_BACKEND_H

#include "boot-state-efi.h"
#include "gbl-efi-provider.h"
#include "gbl-efi-tables.h"
#include "tpm-nv-rollback.h"
#include <uefi/system_table.h>

/* This context is provided by one explicitly linked product backend. Its
 * objects must remain live until the EFI image ends. The backend must use the
 * selected whole-media handle and bind persist to the requested GPT identity. */
struct awai_efi_backend_request {
    struct awai_efi_provider provider;
    /* Backend-owned mutable storage referenced by the provider for the life of EFI. */
    struct awai_avb_platform *platform;
    struct awai_tpm_nv_rollback *rollback;
    struct awai_efi_tables *tables;
    const struct awai_efi_policy *policy;
    const struct awai_gpt_entry *entries;
    size_t entry_count;
    const unsigned *rollback_locations;
    size_t rollback_location_count;
    uint8_t persist_part_uuid[16];
    struct awai_state_efi_storage *boot_state_storage;
    bool (*legacy_writers_fenced)(void *context);
    bool (*durable_ordering_proven)(void *context);
};

bool awai_efi_get_linked_backend(const EfiSystemTable *system_table,
                                 const struct awai_efi_disk_identity *selected,
                                 const struct awai_efi_partition_identity *persist,
                                 const struct awai_efi_partition_identity *boot_state,
                                 const struct awai_efi_registrar *registrar,
                                 struct awai_efi_backend_request *request);
bool awai_efi_register_linked_backend(const EfiSystemTable *system_table,
                                      const struct awai_efi_disk_identity *selected,
                                      const struct awai_efi_partition_identity *persist,
                                      const struct awai_efi_partition_identity *boot_state,
                                      struct awai_efi_registrar *registrar);

#endif
