/* SPDX-License-Identifier: Apache-2.0 */
#include "boot-state-efi.h"
#include <string.h>

static const EfiGuid block_io_guid = {
    0x964e5b21, 0x6459, 0x11d2, {0x8e, 0x39, 0x00, 0xa0, 0xc9, 0x69, 0x72, 0x3b},
};

static bool valid_media(const EfiBlockIoMedia *media) {
    return media && media->media_present && !media->logical_partition && !media->removable_media
        && !media->read_only && (media->block_size == 512 || media->block_size == AWAI_STATE_BLOCK)
        && media->io_align <= AWAI_STATE_BLOCK
        && (!media->io_align || !(media->io_align & (media->io_align - 1)));
}

static bool live(const struct awai_state_efi *state) {
    const EfiBlockIoMedia *media = state->block->media;
    return valid_media(media) && media->media_id == state->media_id
        && media->block_size == state->block_size && media->last_block >= state->last_lba;
}

static bool valid_offset(const struct awai_state_efi *state, size_t offset) {
    return offset < AWAI_STATE_BYTES && offset % AWAI_STATE_BLOCK == 0 && live(state);
}

bool awai_efi_block_transfer(const EfiBootService *services, EfiBlockIoProtocol *block,
                            uint32_t media_id, uint64_t lba, size_t size, void *bytes, bool write) {
    if (!services || !services->allocate_pages || !services->free_pages || !block || !bytes
        || !size || size > UINT32_MAX || (write ? !block->write_blocks : !block->read_blocks))
        return false;
    const size_t pages = 1 + (size - 1) / AWAI_STATE_BLOCK;
    EfiPhysicalAddr address = UINT32_MAX;
    if (services->allocate_pages(EFI_ALLOCATOR_TYPE_ALLOCATE_MAX_ADDRESS,
                                 EFI_MEMORY_TYPE_LOADER_DATA, pages, &address) != 0)
        return false;
    bool ok = false;
    if (address && address % AWAI_STATE_BLOCK == 0
        && address <= (uint64_t)UINT32_MAX + 1 - size) {
        void *transfer = (void *)(uintptr_t)address;
        if (write) {
            memcpy(transfer, bytes, size);
            ok = block->write_blocks(block, media_id, lba, size, transfer) == 0;
        } else {
            ok = block->read_blocks(block, media_id, lba, size, transfer) == 0;
            if (ok)
                memcpy(bytes, transfer, size);
        }
    }
    return services->free_pages(address, pages) == 0 && ok;
}

static bool state_read(void *context, size_t offset, void *block) {
    struct awai_state_efi *state = context;
    if (!block || !valid_offset(state, offset))
        return false;
    uint64_t lba = state->first_lba + offset / state->block_size;
#if defined(__x86_64__) || defined(_M_X64)
    return awai_efi_block_transfer(state->services, state->block, state->media_id, lba,
                                   AWAI_STATE_BLOCK, block, false) && live(state);
#else
    if (state->block->read_blocks(state->block, state->media_id, lba, AWAI_STATE_BLOCK,
                                  state->transfer) != 0)
        return false;
    memcpy(block, state->transfer, AWAI_STATE_BLOCK);
    return live(state);
#endif
}

static bool state_write(void *context, size_t offset, const void *block) {
    struct awai_state_efi *state = context;
    if (!block || !valid_offset(state, offset))
        return false;
    uint64_t lba = state->first_lba + offset / state->block_size;
#if defined(__x86_64__) || defined(_M_X64)
    return awai_efi_block_transfer(state->services, state->block, state->media_id, lba,
                                   AWAI_STATE_BLOCK, (void *)block, true) && live(state);
#else
    memcpy(state->transfer, block, AWAI_STATE_BLOCK);
    return state->block->write_blocks(state->block, state->media_id, lba, AWAI_STATE_BLOCK,
                                      state->transfer) == 0 && live(state);
#endif
}

static bool state_flush(void *context) {
    struct awai_state_efi *state = context;
    return live(state) && state->block->flush_blocks(state->block) == 0 && live(state);
}

bool awai_state_efi_bind(struct awai_state_efi *state, struct awai_state_io *out,
                          const EfiSystemTable *system, const struct awai_efi_disk_identity *disk,
                          const struct awai_state_efi_region *region) {
    /* These C firmware headers use the target's default ABI. */
#if defined(__x86_64__) && !defined(_WIN32)
    const bool matching_abi = false;
#else
    const bool matching_abi = true;
#endif
    if (!matching_abi || !state || !out || !system || !disk || !disk->media || !region
        || region->media != disk->media
        || system->header.signature != 0x5453595320494249ull || !system->boot_services
        || system->boot_services->hdr.signature != 0x56524553544f4f42ull
        || !system->boot_services->handle_protocol)
        return false;
#if defined(__x86_64__) || defined(_M_X64)
    if (!system->boot_services->allocate_pages || !system->boot_services->free_pages)
#else
    if ((uintptr_t)state->transfer % AWAI_STATE_BLOCK)
#endif
        return false;
    void *interface = NULL;
    if (system->boot_services->handle_protocol(disk->media, &block_io_guid, &interface) != 0
        || !interface)
        return false;
    EfiBlockIoProtocol *block = interface;
    const EfiBlockIoMedia *media = block->media;
    if (!valid_media(media) || !block->read_blocks || !block->write_blocks || !block->flush_blocks)
        return false;
    const uint64_t first = region->region_first_lba;
    const uint64_t limit = region->partition_last_lba;
    const uint64_t blocks = AWAI_STATE_BYTES / media->block_size;
    if (first < region->partition_first_lba || first > limit || limit > media->last_block
        || limit - first < blocks - 1 || first % (AWAI_STATE_BLOCK / media->block_size))
        return false;
    state->services = system->boot_services;
    state->block = block;
    state->first_lba = first;
    state->last_lba = first + blocks - 1;
    state->media_id = media->media_id;
    state->block_size = media->block_size;
    *out = (struct awai_state_io){state, state_read, state_write, state_flush};
    return true;
}


bool awai_state_efi_bind_partition(struct awai_state_efi_storage *storage,
                                   const EfiSystemTable *system,
                                   const struct awai_efi_disk_identity *disk,
                                   const struct awai_efi_partition_identity *partition,
                                   bool (*legacy_writers_fenced)(void *context),
                                   bool (*durable_ordering_proven)(void *context)) {
    const uint8_t no_guid[16] = {0};
    if (!storage || storage->shared.context || !disk || !partition || !partition->first_lba
        || !memcmp(partition->guid, no_guid, sizeof(no_guid)) || !legacy_writers_fenced
        || !durable_ordering_proven)
        return false;
    const struct awai_state_efi_region region = {
        .media = disk->media,
        .partition_first_lba = partition->first_lba,
        .partition_last_lba = partition->last_lba,
        .region_first_lba = partition->first_lba,
    };
    struct awai_state_io io;
    if (!awai_state_efi_bind(&storage->transport, &io, system, disk, &region)
        || !legacy_writers_fenced(io.context) || !durable_ordering_proven(io.context))
        return false;
    storage->partition = *partition;
    storage->backend = (struct awai_state_backend){
        .io = io, .media = disk->media, .state_partition = &storage->partition,
        .legacy_writers_fenced = legacy_writers_fenced,
        .durable_ordering_proven = durable_ordering_proven,
    };
    return awai_state_bind(&storage->backend, &storage->shared);
}
