/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_GBL_LINKED_BACKEND_H
#define AWAI_GBL_LINKED_BACKEND_H

#include "boot-state-efi.h"
#include "gbl-efi-provider.h"
#include "locked-boot-policy.h"
#include "tpm-nv-rollback.h"
#include <uefi/system_table.h>

struct awai_efi_migration {
    struct awai_tpm_nv_migration source;
    /* All authorized predecessor loaders must be represented here. */
    const uint8_t (*revoked_images)[32];
    size_t revoked_image_count;
};

/* This context is provided by one explicitly linked product backend. Its
 * objects must remain live until the EFI image ends. The backend must use the
 * selected whole-media handle. Linked registration owns the persist binding. */
struct awai_efi_backend_request {
    struct awai_efi_provider provider;
    /* Backend-owned mutable storage referenced by the provider for the life of EFI. */
    struct awai_avb_platform *platform;
    struct awai_tpm_nv_rollback *rollback;
    struct awai_efi_verified_tables *tables;
    const struct awai_efi_policy *policy;
    struct awai_tpm_nv_enrolled_policy *enrolled_policy;
    const char (*factory_environment)[AWAI_GRUBENV_SIZE];
    const struct awai_efi_migration *migration;
    const unsigned *rollback_locations;
    size_t rollback_location_count;
    /* Filled only for a product-authorized provisioning operation. */
    const struct awai_tpm_nv_initial_value *rollback_initial_values;
    size_t rollback_initial_value_count;
    struct awai_state_efi_storage *boot_state_storage;
    bool (*legacy_writers_fenced)(void *context);
    bool (*durable_ordering_proven)(void *context);
    bool allow_recommission;
};

/* Backend-owned storage for the enrolled, locked 7735HS boot path. */
struct awai_efi_normal_backend {
    struct awai_avb_platform platform;
    struct awai_efi_verified_tables tables;
    struct awai_tpm_nv_rollback rollback;
    struct awai_state_efi_storage boot_state;
    struct awai_tpm_nv_enrolled_policy enrolled;
    /* Optional exact factory GRUB environment pinned by the linked profile. */
    const char (*factory_environment)[AWAI_GRUBENV_SIZE];
    const struct awai_efi_migration *migration;
    /* Commission again although the unit was commissioned before. Only for a reviewed one-off service build. */
    bool allow_recommission;
};

bool awai_efi_prepare_normal_backend(struct awai_efi_normal_backend *backend,
                                     const struct awai_efi_disk_identity *selected,
                                     bool (*legacy_writers_fenced)(void *context),
                                     bool (*durable_ordering_proven)(void *context),
                                     struct awai_efi_backend_request *request);

bool awai_efi_get_linked_backend(const EfiSystemTable *system_table,
                                 const struct awai_efi_disk_identity *selected,
                                 const struct awai_efi_partition_identity *persist,
                                 const struct awai_efi_partition_identity *boot_state,
                                 const struct awai_efi_registrar *registrar,
                                 struct awai_efi_backend_request *request);
/* Values are part of the Rust FFI in efi/src/awai_provider.rs. */
enum awai_efi_registration_reason {
    AWAI_EFI_REGISTERED = 0,
    AWAI_EFI_DISK_BINDING = 1,
    AWAI_EFI_SECURE_BOOT_DISABLED = 2,
    AWAI_EFI_SECURE_BOOT_UNPROVISIONED = 3,
    AWAI_EFI_SECURE_BOOT_UNREADABLE = 4,
    AWAI_EFI_PROVIDER_ABSENT = 5,
    AWAI_EFI_PROVIDER_POLICY = 6,
    AWAI_EFI_TPM_TRANSPORT = 7,
    AWAI_EFI_SLOT_STORAGE = 8,
    AWAI_EFI_PROTOCOL_PUBLISH = 9,
    /* The TPM rollback index exists but its PCR policy (PCR 4 and 7 by default) does not match this boot, and the
     * boot-state partition has left factory state, so the GBL cannot commission it again. The firmware boot path (boot order, PXE
     * attempts, firmware update) differs from the one recorded at commissioning (AWAI-4327). */
    AWAI_EFI_TPM_POLICY_MISMATCH = 10,
    /* PCR 13 already held a measurement other than this EFI's policy epoch, or the extend failed (AWAI-4329). */
    AWAI_EFI_GBL_MEASUREMENT = 11,
    /* The indexes do not attach and the disk is in factory state, but firmware records an earlier commissioning
     * (or that record cannot be read). */
    AWAI_EFI_ALREADY_COMMISSIONED = 12,
};
/* Refusal for an enrolled policy that could not be attached on the factory commissioning path: a snapshot that
 * cannot be read is a storage fault; a readable one that is past factory state means the device was commissioned
 * under other PCR values and this boot does not match it. */
static inline uint32_t awai_efi_factory_commission_refusal(bool snapshot_read, bool factory_state) {
    if (!snapshot_read)
        return AWAI_EFI_SLOT_STORAGE;
    return factory_state ? AWAI_EFI_REGISTERED : AWAI_EFI_TPM_POLICY_MISMATCH;
}
uint32_t awai_efi_register_linked_backend(const EfiSystemTable *system_table,
                                      const struct awai_efi_disk_identity *selected,
                                      const struct awai_efi_partition_identity *persist,
                                      const struct awai_efi_partition_identity *boot_state,
                                      struct awai_efi_registrar *registrar);

#endif
