/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"
#include "secure-boot-efi.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

static bool qualified(void *context) { return context != NULL; }

static bool read_shared(void *context, struct awai_shared_snapshot *out) {
    (void)context;
    (void)out;
    return false;
}

static enum awai_shared_commit_result commit_shared(
    void *context, const struct awai_shared_operation_id *id,
    const struct awai_shared_snapshot *expected, const char *replacement) {
    (void)context;
    (void)id;
    (void)expected;
    (void)replacement;
    return AWAI_SHARED_REJECTED;
}

static bool read_index(void *context, unsigned location, uint64_t *value) {
    (void)context;
    (void)location;
    (void)value;
    return false;
}

static bool advance_index(void *context, unsigned location, uint64_t old_value, uint64_t next) {
    (void)context;
    (void)location;
    (void)old_value;
    (void)next;
    return false;
}

static unsigned nv_checks;
static bool reject_unprovisioned_nv(const void *context, const unsigned *locations, size_t count) {
    assert(context && !locations && !count);
    ++nv_checks;
    return false;
}

static void check_shared_gate(const struct awai_efi_disk_identity *disk,
                              struct awai_efi_registrar *registrar) {
    const int persist = 2;
    const int state_partition = 3;
    int rollback = 4;
    struct awai_shared_persist shared = {
        .abi = AWAI_SHARED_PERSIST_ABI, .media = disk->media, .state_partition = &state_partition,
        .context = &rollback, .legacy_writers_fenced = qualified,
        .durable_commit_order_proven = qualified, .read_committed = read_shared, .commit = commit_shared,
    };
    struct awai_avb_platform platform = {
        .disk = (void *)disk->media, .shared_state = &shared, .rollback = &rollback,
        .read_index = read_index, .advance_index = advance_index,
    };
    const struct awai_efi_provider provider = {
        .disk = *disk, .platform = &platform, .persist = &persist,
        .shared_persist = &shared, .protected_nv_ready = reject_unprovisioned_nv,
    };
    assert(!awai_efi_start_provider(disk, &provider, registrar, NULL, 0, NULL, 0));
    assert(nv_checks == 1);
    platform.shared_state = NULL;
    assert(!awai_efi_start_provider(disk, &provider, registrar, NULL, 0, NULL, 0));
    platform.shared_state = &shared;
    shared.state_partition = &persist;
    assert(!awai_efi_start_provider(disk, &provider, registrar, NULL, 0, NULL, 0));
    assert(nv_checks == 1 && !registrar->handle);
}

static uint8_t secure_boot = 1, setup_mode;
static bool malformed_mode;

static EfiStatus read_boot_mode(const EfiChar16 *name, const EfiGuid *guid, uint32_t *attributes,
                                size_t *size, void *out) {
    assert(guid->data1 == 0x8be4df61 && *size == 1 && attributes == NULL);
    assert(name[2] == 'c' || name[2] == 't');
    *(uint8_t *)out = name[2] == 'c' ? secure_boot : setup_mode;
    if (malformed_mode) *size = 0;
    return 0;
}

static void check_secure_mode(EfiSystemTable *system) {
#if defined(__x86_64__) && !defined(_WIN32)
    assert(awai_efi_secure_boot(system) == AWAI_SECURE_BOOT_UNKNOWN);
#else
    assert(awai_efi_secure_boot(system) == AWAI_SECURE_BOOT_ENFORCING);
    setup_mode = 1;
    assert(awai_efi_secure_boot(system) == AWAI_SECURE_BOOT_UNKNOWN);
    secure_boot = 0;
    assert(awai_efi_secure_boot(system) == AWAI_SECURE_BOOT_SETUP);
    setup_mode = 0;
    assert(awai_efi_secure_boot(system) == AWAI_SECURE_BOOT_DISABLED);
    secure_boot = 1;
    malformed_mode = true;
    assert(awai_efi_secure_boot(system) == AWAI_SECURE_BOOT_UNKNOWN);
    malformed_mode = false;
#endif
}

int main(void)
{
    const int handle = 1;
    const struct awai_efi_disk_identity disk = { .media = &handle, .gpt_guid = {1} };
    const struct awai_efi_partition_identity persist = {{2}, 2096, 4100};
    const struct awai_efi_partition_identity boot_state = {{3}, 8192, 10239};
    EfiRuntimeService runtime = {
        .hdr.signature = 0x56524553544e5552ull, .get_variable = read_boot_mode,
    };
    EfiSystemTable system = {
        .header.signature = 0x5453595320494249ull, .runtime_services = &runtime,
    };
    check_secure_mode(&system);
    struct awai_efi_registrar registrar = {0};
    uint32_t result = awai_efi_register_linked_backend(&system, &disk, &persist, &boot_state, &registrar);
#if defined(__x86_64__) && !defined(_WIN32)
    const uint32_t expected = AWAI_EFI_SECURE_BOOT_UNREADABLE;
#else
    const uint32_t expected = AWAI_EFI_PROVIDER_ABSENT;
#endif
    if (result != expected || registrar.handle) {
        return EXIT_FAILURE;
    }
    assert(awai_efi_register_linked_backend(&system, &disk, &persist, &persist, &registrar)
           == AWAI_EFI_DISK_BINDING);
    check_shared_gate(&disk, &registrar);
    puts("Unprovisioned reference checkout publishes no EFI protocol handle");
    return EXIT_SUCCESS;
}
