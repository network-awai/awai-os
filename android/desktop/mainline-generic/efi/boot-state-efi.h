/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_BOOT_STATE_EFI_H
#define AWAI_BOOT_STATE_EFI_H

#include "boot-state-record.h"
#include "gbl-efi-provider.h"
#include <uefi/protocols/block_io_protocol.h>
#include <uefi/system_table.h>

struct awai_state_efi_region {
    /* Validated upstream GPT extent on the selected whole-disk handle. */
    const void *media;
    uint64_t partition_first_lba;
    uint64_t partition_last_lba;
    uint64_t region_first_lba;
};

struct awai_state_efi {
    EfiBlockIoProtocol *block;
    uint64_t first_lba;
    uint64_t last_lba;
    uint32_t media_id;
    uint32_t block_size;
    _Alignas(AWAI_STATE_BLOCK) uint8_t transfer[AWAI_STATE_BLOCK];
};

/* Bind the raw record transport to the exact selected EFI whole disk.
 * A qualified product platform still supplies GPT and durable writer evidence. */
bool awai_state_efi_bind(struct awai_state_efi *state, struct awai_state_io *out,
                          const EfiSystemTable *system, const struct awai_efi_disk_identity *disk,
                          const struct awai_state_efi_region *region);

#endif
