/* SPDX-License-Identifier: Apache-2.0 */
#include "boot-state-efi.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static int physical_handle, other_handle;
static uint8_t image[64 * AWAI_STATE_BLOCK];
static unsigned flushes;
static const uint64_t region_lba = 16;
static EfiBlockIoMedia media = {
    .media_id = 42, .media_present = true, .block_size = 512,
    .io_align = AWAI_STATE_BLOCK, .last_block = sizeof(image) / 512 - 1,
};
static EfiStatus direct_read(EfiBlockIoProtocol *self, uint32_t id, uint64_t lba,
                             size_t length, void *buffer) {
    assert(self->media == &media && id == media.media_id && length == AWAI_STATE_BLOCK);
    assert((uintptr_t)buffer % media.io_align == 0);
    assert(lba >= region_lba && lba + length / media.block_size - 1 < region_lba + AWAI_STATE_BYTES / 512);
    memcpy(buffer, image + lba * media.block_size, length);
    return 0;
}
static EfiStatus direct_write(EfiBlockIoProtocol *self, uint32_t id, uint64_t lba,
                              size_t length, void *buffer) {
    assert(self->media == &media && id == media.media_id && length == AWAI_STATE_BLOCK);
    assert((uintptr_t)buffer % media.io_align == 0);
    assert(lba >= region_lba && lba + length / media.block_size - 1 < region_lba + AWAI_STATE_BYTES / 512);
    memcpy(image + lba * media.block_size, buffer, length);
    return 0;
}
static EfiStatus direct_flush(EfiBlockIoProtocol *self) {
    assert(self->media == &media);
    ++flushes;
    return 0;
}
static EfiBlockIoProtocol block = {
    .media = &media, .read_blocks = direct_read,
    .write_blocks = direct_write, .flush_blocks = direct_flush,
};
static EfiStatus handle_protocol(EfiHandle handle, const EfiGuid *guid, void **out) {
    assert(guid->data1 == 0x964e5b21);
    if (handle != &physical_handle)
        return EFI_STATUS_NOT_FOUND;
    *out = &block;
    return 0;
}

static bool writers_fenced;
static bool fence_verified(void *context) {
    return writers_fenced && ((struct awai_state_efi *)context)->block == &block;
}

static bool ordering_verified(void *context) {
    return ((struct awai_state_efi *)context)->last_lba == region_lba + AWAI_STATE_BYTES / 512 - 1;
}

int main(void) {
    EfiBootService boot = {
        .hdr.signature = 0x56524553544f4f42ull, .handle_protocol = handle_protocol,
    };
    EfiSystemTable system = {
        .header.signature = 0x5453595320494249ull, .boot_services = &boot,
    };
    struct awai_state_efi transport = {0};
    struct awai_state_io io;
    const struct awai_efi_disk_identity disk = {.media = &physical_handle, .gpt_guid = {1}};
    struct awai_state_efi_region region = {
        .media = &physical_handle, .partition_first_lba = 8,
        .partition_last_lba = 64, .region_first_lba = region_lba,
    };
#if defined(__x86_64__) && !defined(_WIN32)
    assert(!awai_state_efi_bind(&transport, &io, &system, &disk, &region));
    puts("System V host correctly refused to bind firmware ABI");
    return 0;
#endif
    assert(awai_state_efi_bind(&transport, &io, &system, &disk, &region));
    static const char initial[AWAI_SHARED_PERSIST_ENV_BYTES] = "slot=a";
    static const char next[AWAI_SHARED_PERSIST_ENV_BYTES] = "slot=b";
    struct awai_shared_snapshot current;
    const struct awai_shared_operation_id id = {{4}};
    assert(awai_state_initialize(&io, initial) == AWAI_SHARED_COMMITTED);
    assert(awai_state_read(&io, &current) && current.generation == 1);
    assert(awai_state_commit(&io, &id, &current, next) == AWAI_SHARED_COMMITTED);
    assert(awai_state_read(&io, &current) && current.generation == 2);
    assert(!memcmp(current.env, next, sizeof(current.env)) && flushes == 4);
    assert(!io.read(io.context, AWAI_STATE_BYTES, &current));
    assert(!io.write(io.context, 1, &current));
    struct awai_state_efi_storage storage = {0};
    struct awai_efi_partition_identity partition = {{3}, region_lba, 64};
    assert(!awai_state_efi_bind_partition(&storage, &system, &disk, &partition,
                                          fence_verified, ordering_verified));
    assert(!storage.shared.context);
    writers_fenced = true;
    assert(awai_state_efi_bind_partition(&storage, &system, &disk, &partition,
                                         fence_verified, ordering_verified));
    assert(storage.shared.state_partition == &storage.partition);
    assert(awai_shared_persist_read(&storage.shared, disk.media, &current));
    assert(current.generation == 2 && !memcmp(current.env, next, sizeof(current.env)));
    writers_fenced = false;
    assert(!awai_shared_persist_read(&storage.shared, disk.media, &current));
    writers_fenced = true;
    assert(!awai_state_efi_bind_partition(&storage, &system, &disk, &partition,
                                          fence_verified, ordering_verified));
    media.media_id = 43;
    assert(!awai_shared_persist_read(&storage.shared, disk.media, &current));
    assert(!awai_state_read(&io, &current) && !io.flush(io.context));
    region.media = &other_handle;
    assert(!awai_state_efi_bind(&transport, &io, &system, &disk, &region));
    region.media = &physical_handle;
    region.partition_last_lba = 32;
    assert(!awai_state_efi_bind(&transport, &io, &system, &disk, &region));
    puts("EFI state bound the selected GPT extent and refused an unfenced writer or replaced media");
    return 0;
}
