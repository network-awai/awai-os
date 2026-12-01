#ifndef AWAI_GBL_EFI_PROVIDER_H
#define AWAI_GBL_EFI_PROVIDER_H

#include "gbl-efi-registration.h"
#include "shared-persist.h"
#include <uefi/protocols/gbl_efi_avb_protocol.h>
#include <uefi/protocols/gbl_efi_boot_control_protocol.h>

struct awai_efi_disk_identity {
    /* Whole-device media handle and validated on-disk GPT disk GUID bytes. */
    const void *media;
    uint8_t gpt_guid[16];
};

struct awai_efi_provider {
    struct awai_efi_disk_identity disk;
    const struct awai_avb_platform *platform;
    const void *persist;
    const struct awai_shared_persist *shared_persist;
    /* Firmware platform attests the selected persist backend supports durable,
     * atomic compare-and-replace; an ordinary write+flush cannot attest this. */
    bool (*persist_has_atomic_replace)(const void *media, const void *persist);
    /* The build-linked backend must confirm provisioning and current read/
     * advance authorization for implicit location zero and all chain locations.
     * The proof must apply to the very context used by read_index/advance_index.
     * This check must not provision, advance an index, or accept a fallback. */
    bool (*protected_nv_ready)(const void *rollback, const unsigned *locations, size_t count);
    /* Tables and callback contexts must live while the EFI handle is published. */
    GblEfiBootControlProtocol *boot_control;
    GblEfiAvbProtocol *avb;
};

bool awai_efi_same_disk(const struct awai_efi_disk_identity *selected,
                        const struct awai_efi_disk_identity *provider);

bool awai_efi_read_selected(const struct awai_efi_disk_identity *selected,
                            const struct awai_efi_provider *provider, unsigned slot,
                            const char *partition, uint64_t offset, void *out, size_t size);

bool awai_efi_start_provider(const struct awai_efi_disk_identity *selected,
                             const struct awai_efi_provider *provider,
                             struct awai_efi_registrar *registrar,
                             const struct awai_gpt_entry *entries, size_t entry_count,
                             const unsigned *locations, size_t location_count);

#endif
