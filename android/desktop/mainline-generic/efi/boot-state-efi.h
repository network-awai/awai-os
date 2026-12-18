/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_BOOT_STATE_EFI_H
#define AWAI_BOOT_STATE_EFI_H

#include "boot-state-record.h"
#include "gbl-efi-provider.h"
#include <uefi/protocols/block_io_protocol.h>
#include <uefi/system_table.h>

/* GPT identity on the selected whole media. Last LBA is inclusive. */
struct awai_efi_partition_identity {
    uint8_t guid[16];
    uint64_t first_lba;
    uint64_t last_lba;
};

struct awai_state_efi_region {
    /* Validated upstream GPT extent on the selected whole-disk handle. */
    const void *media;
    uint64_t partition_first_lba;
    uint64_t partition_last_lba;
    uint64_t region_first_lba;
};

struct awai_state_efi {
    const EfiBootService *services;
    EfiBlockIoProtocol *block;
    uint64_t first_lba;
    uint64_t last_lba;
    uint32_t media_id;
    uint32_t block_size;
#if !defined(__x86_64__) && !defined(_M_X64)
    _Alignas(AWAI_STATE_BLOCK) uint8_t transfer[AWAI_STATE_BLOCK];
#endif
};

/* Synchronous 7735HS Block I/O with a page-aligned buffer below 4 GiB. */
bool awai_efi_block_transfer(const EfiBootService *services, EfiBlockIoProtocol *block,
                            uint32_t media_id, uint64_t lba, size_t size, void *bytes, bool write);

/* Bind the raw record transport to the exact selected EFI whole disk.
 * A qualified product platform still supplies GPT and durable writer evidence. */
bool awai_state_efi_bind(struct awai_state_efi *state, struct awai_state_io *out,
                          const EfiSystemTable *system, const struct awai_efi_disk_identity *disk,
                          const struct awai_state_efi_region *region);

/* Storage stays at a fixed address while the EFI protocols are installed. */
struct awai_state_efi_storage {
    struct awai_state_efi transport;
    struct awai_efi_partition_identity partition;
    struct awai_state_backend backend;
    struct awai_shared_persist shared;
};

bool awai_state_efi_bind_partition(struct awai_state_efi_storage *storage,
                                   const EfiSystemTable *system,
                                   const struct awai_efi_disk_identity *disk,
                                   const struct awai_efi_partition_identity *partition,
                                   bool (*legacy_writers_fenced)(void *context),
                                   bool (*durable_ordering_proven)(void *context));

#endif
