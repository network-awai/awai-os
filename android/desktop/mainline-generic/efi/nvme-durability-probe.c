/* SPDX-License-Identifier: Apache-2.0 */
#include "boot-state-efi.h"
#include "nvme-durability-profile.h"
#include <string.h>
#include <uefi/protocols/simple_text_input_protocol.h>

#define SECTOR_BYTES 512u
#define ENTRY_BYTES 128u
#define ENTRY_COUNT 128u
#define TABLE_BYTES (ENTRY_BYTES * ENTRY_COUNT)
#define TABLE_SECTORS (TABLE_BYTES / SECTOR_BYTES)
#define LAST_SCRATCH (AWAI_SCRATCH_FIRST_LBA + AWAI_STATE_BYTES / SECTOR_BYTES - 1)

/* This diagnostic supports the factory installer's ordinary 512-byte GPT. */
static const uint8_t disk_guid[] = AWAI_TEST_DISK_GUID_BYTES;
static const char first_environment[AWAI_GRUBENV_SIZE] = AWAI_TEST_MARKER "-written";
static const char last_environment[AWAI_GRUBENV_SIZE] = AWAI_TEST_MARKER "-committed";
static const struct awai_shared_operation_id operation = { .bytes = {0x41, 0x57, 0x41, 0x49, 2} };
static _Alignas(AWAI_STATE_BLOCK) uint8_t sector[SECTOR_BYTES];
static _Alignas(AWAI_STATE_BLOCK) uint8_t primary[TABLE_BYTES];
static _Alignas(AWAI_STATE_BLOCK) uint8_t backup[TABLE_BYTES];
static _Alignas(AWAI_STATE_BLOCK) uint8_t scratch[AWAI_STATE_BLOCK];
static struct awai_state_efi transport;

static void print(const EfiSystemTable *system, const EfiChar16 *message) {
    system->con_out->output_string(system->con_out, (EfiChar16 *)message);
}

static uint64_t little(const uint8_t *p, size_t size) {
    uint64_t value = 0;
    while (size)
        value = value << 8 | p[--size];
    return value;
}

static bool blank(const uint8_t *bytes, size_t size) {
    for (size_t i = 0; i < size; ++i)
        if (bytes[i])
            return false;
    return true;
}

static bool checksum(const EfiBootService *services, void *data, size_t bytes, uint32_t expected) {
    uint32_t actual = 0;
    return services->calculate_crc32(data, bytes, &actual) == 0 && actual == expected;
}

static bool media_matches(const EfiBlockIoMedia *media) {
    return media && media->media_present && !media->logical_partition && !media->removable_media
        && !media->read_only && media->block_size == SECTOR_BYTES
        && media->last_block == AWAI_DISK_LAST_LBA && media->io_align <= AWAI_STATE_BLOCK
        && (!media->io_align || !(media->io_align & (media->io_align - 1)));
}

static bool read_gpt(const EfiBootService *services, EfiBlockIoProtocol *block, uint64_t lba,
                     uint64_t other_header, uint64_t table_lba, uint8_t *entries,
                     uint64_t *first, uint64_t *last) {
    uint32_t media_id = block->media->media_id;
    if (!awai_efi_block_transfer(services, block, media_id, lba, sizeof(sector), sector, false)
        || memcmp(sector, "EFI PART", 8) || little(sector + 8, 4) != 0x10000
        || little(sector + 24, 8) != lba || little(sector + 32, 8) != other_header
        || memcmp(sector + 56, disk_guid, sizeof(disk_guid))
        || little(sector + 72, 8) != table_lba
        || little(sector + 80, 4) != ENTRY_COUNT || little(sector + 84, 4) != ENTRY_BYTES)
        return false;
    const uint64_t size = little(sector + 12, 4);
    if (size < 92 || size > sizeof(sector))
        return false;
    const uint32_t expected = (uint32_t)little(sector + 16, 4);
    memset(sector + 16, 0, 4);
    *first = little(sector + 40, 8);
    *last = little(sector + 48, 8);
    return checksum(services, sector, size, expected)
        && *first >= 2 + TABLE_SECTORS && *last < AWAI_DISK_LAST_LBA - TABLE_SECTORS
        && *first <= AWAI_SCRATCH_FIRST_LBA && *last >= LAST_SCRATCH
        && awai_efi_block_transfer(services, block, media_id, table_lba, TABLE_BYTES, entries, false)
        && checksum(services, entries, TABLE_BYTES, (uint32_t)little(sector + 88, 4))
        && media_matches(block->media) && block->media->media_id == media_id;
}

static bool no_overlap(const uint8_t *entries, uint64_t minimum, uint64_t maximum) {
    for (size_t i = 0; i < ENTRY_COUNT; ++i) {
        const uint8_t *entry = entries + ENTRY_BYTES * i;
        if (blank(entry, 16))
            continue;
        const uint64_t first = little(entry + 32, 8);
        const uint64_t last = little(entry + 40, 8);
        if (first < minimum || first > last || last > maximum
            || (first <= LAST_SCRATCH && last >= AWAI_SCRATCH_FIRST_LBA))
            return false;
    }
    return true;
}

static const EfiChar16 *range_failure(const EfiBootService *services, EfiBlockIoProtocol *block) {
    uint64_t first, last, backup_first, backup_last;
    if (!media_matches(block->media) || !block->read_blocks)
        return u"MEDIA_GEOMETRY";
    if (!read_gpt(services, block, 1, AWAI_DISK_LAST_LBA, 2, primary, &first, &last))
        return u"PRIMARY_GPT";
    if (!read_gpt(services, block, AWAI_DISK_LAST_LBA, 1, AWAI_DISK_LAST_LBA - TABLE_SECTORS,
                  backup, &backup_first, &backup_last))
        return u"BACKUP_GPT";
    if (first != backup_first || last != backup_last || memcmp(primary, backup, TABLE_BYTES))
        return u"GPT_COPIES_DIFFER";
    if (!no_overlap(primary, first, last))
        return u"PARTITION_OVERLAP";
    return NULL;
}

static EfiHandle select_disk(const EfiSystemTable *system) {
    const EfiBootService *services = system->boot_services;
    EfiHandle *handles = NULL;
    size_t count = 0;
    if (services->locate_handle_buffer(EFI_LOCATE_HANDLE_SEARCH_TYPE_BY_PROTOCOL,
                                        &EFI_BLOCK_IO_PROTOCOL_GUID, NULL, &count, &handles) != 0)
        return NULL;
    EfiHandle selected = NULL;
    const EfiChar16 *failure = u"NO_WRITABLE_DISK_WITH_EXPECTED_SIZE";
    for (size_t i = 0; i < count; ++i) {
        void *interface = NULL;
        if (services->handle_protocol(handles[i], &EFI_BLOCK_IO_PROTOCOL_GUID, &interface) != 0
            || !interface)
            continue;
        EfiBlockIoProtocol *block = interface;
        if (!media_matches(block->media))
            continue;
        failure = range_failure(services, block);
        if (failure)
            continue;
        if (selected) {
            failure = u"MULTIPLE_MATCHES";
            selected = NULL;
            break;
        }
        selected = handles[i];
    }
    services->free_pool(handles);
    if (!selected) {
        print(system, u"AWAI_NVME_PROBE_DETAIL=");
        print(system, failure);
        print(system, u"\r\n");
    }
    return selected;
}

static bool read_key(const EfiSystemTable *system, EfiInputKey *key) {
    EfiSimpleTextInputProtocol *input = system->con_in;
    if (!input || !input->read_key_stroke)
        return false;
    for (unsigned attempt = 0; attempt < 300; ++attempt) {
        if (input->read_key_stroke(input, key) == 0)
            return true;
        if (system->boot_services->stall(100000) != 0)
            break;
    }
    return false;
}

static bool write_requested(const EfiSystemTable *system) {
    EfiInputKey key = {0};
    print(system, u"AWAI_NVME_PROBE=BLANK. Press uppercase W to write this scratch range.\r\n");
    return read_key(system, &key) && key.unicode_char == 'W';
}

static const EfiChar16 *probe(const EfiSystemTable *system) {
    _Static_assert(sizeof(disk_guid) == 16, "GPT GUID must contain 16 bytes");
    _Static_assert(AWAI_SCRATCH_FIRST_LBA > 33 && AWAI_SCRATCH_FIRST_LBA % 8 == 0
                   && LAST_SCRATCH < AWAI_DISK_LAST_LBA - 33, "scratch range is invalid");
    const EfiHandle selected = select_disk(system);
    if (!selected)
        return u"AWAI_NVME_PROBE=DISK_OR_GPT_REJECTED\r\n";
    struct awai_efi_disk_identity disk = { .media = selected };
    memcpy(disk.gpt_guid, disk_guid, sizeof(disk_guid));
    const struct awai_state_efi_region region = {
        .media = selected, .partition_first_lba = AWAI_SCRATCH_FIRST_LBA,
        .partition_last_lba = LAST_SCRATCH, .region_first_lba = AWAI_SCRATCH_FIRST_LBA,
    };
    struct awai_state_io io;
    if (!awai_state_efi_bind(&transport, &io, system, &disk, &region))
        return u"AWAI_NVME_PROBE=TRANSPORT_REJECTED\r\n";
    struct awai_shared_snapshot state;
    if (awai_state_read(&io, &state) && state.generation == 2
        && !memcmp(state.env, last_environment, sizeof(state.env)))
        return u"AWAI_NVME_PROBE=GENERATION_2_READ_BACK_NO_WRITES\r\n";
    for (size_t offset = 0; offset < AWAI_STATE_BYTES; offset += AWAI_STATE_BLOCK)
        if (!io.read(io.context, offset, scratch) || !blank(scratch, sizeof(scratch)))
            return u"AWAI_NVME_PROBE=SCRATCH_NOT_BLANK\r\n";
    if (!write_requested(system))
        return u"AWAI_NVME_PROBE=NO_WRITES\r\n";
    /* Recheck the GPT and blank range after the key wait, before allowing writes. */
    if (range_failure(system->boot_services, transport.block))
        return u"AWAI_NVME_PROBE=GPT_CHANGED\r\n";
    if (awai_state_initialize(&io, first_environment) != AWAI_SHARED_COMMITTED
        || !awai_state_read(&io, &state) || state.generation != 1
        || memcmp(state.env, first_environment, sizeof(state.env))
        || awai_state_commit(&io, &operation, &state, last_environment) != AWAI_SHARED_COMMITTED
        || !awai_state_read(&io, &state) || state.generation != 2
        || memcmp(state.env, last_environment, sizeof(state.env)))
        return u"AWAI_NVME_PROBE=WRITE_UNCONFIRMED\r\n";
    return u"AWAI_NVME_PROBE=GENERATION_2_FLUSHED. Power off before readback.\r\n";
}

EfiStatus efi_main(EfiHandle image, EfiSystemTable *system) {
    (void)image;
    print(system, u"AWAI_NVME_DURABILITY_PROBE\r\n");
    print(system, probe(system));
    print(system, u"Press any key to return to firmware, or wait 30 seconds.\r\n");
    EfiInputKey key;
    read_key(system, &key);
    return 0;
}
