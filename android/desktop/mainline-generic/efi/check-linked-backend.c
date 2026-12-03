/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"
#include "secure-boot-efi.h"
#include "tpm-nv-rollback.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

struct boot_policy_fixture {
    GblEfiAvbDeviceStatus device_status;
    EfiStatus verification_status;
    EfiStatus handoff_status;
    unsigned tpm_reads;
    unsigned handoffs;
    bool tpm_read_ok;
};

static EfiStatus read_policy_status(void *context, GblEfiAvbDeviceStatus *out) {
    struct boot_policy_fixture *fixture = context;
    *out = fixture->device_status;
    return EFI_STATUS_SUCCESS;
}

static EfiStatus record_verification(void *context, const GblEfiAvbVerificationResult *result) {
    struct boot_policy_fixture *fixture = context;
    assert(result);
    return fixture->verification_status;
}

static EfiStatus record_handoff(void *context, const GblEfiLoadedOs *os) {
    struct boot_policy_fixture *fixture = context;
    assert(os);
    ++fixture->handoffs;
    return fixture->handoff_status;
}

static bool read_locked_nv(void *context, const uint8_t *command, size_t size,
                           uint8_t *response, size_t capacity) {
    struct boot_policy_fixture *fixture = context;
    const uint8_t read_public[] = {0x80, 1, 0, 0, 0, 14, 0, 0, 1, 0x69, 1, 0x50, 0, 0x20};
    const uint8_t reply[94] = {
        [0] = 0x80, [1] = 1, [5] = 94, [11] = 46,
        [12] = 1, [13] = 0x50, [15] = 0x20, [17] = 0x0b,
        [18] = 0x22, [19] = 0x04, [20] = 0x58, [21] = 0x08,
        [23] = 32, [57] = 8, [59] = 34, [61] = 0x0b,
    };
    assert(size == sizeof(read_public) && memcmp(command, read_public, size) == 0);
    assert(capacity >= sizeof(reply));
    ++fixture->tpm_reads;
    memcpy(response, reply, sizeof(reply));
    return fixture->tpm_read_ok;
}

static void check_locked_boot(void) {
    struct boot_policy_fixture fixture = {
        .device_status = GBL_EFI_AVB_DEVICE_STATUS_UNLOCKABLE, .tpm_read_ok = true,
    };
    const struct awai_tpm_nv_location root = {.nv_index = 0x01500020};
    struct awai_tpm_nv_rollback rollback = {
        .transport = &fixture, .submit = read_locked_nv, .locations = &root,
        .location_count = 1, .pcr_select = {0x90},
    };
    const struct awai_avb_platform platform = {.rollback = &rollback};
    const struct awai_efi_policy policy = {
        .context = &fixture, .read_device_status = read_policy_status,
        .handle_verification_result = record_verification, .handle_loaded_os = record_handoff,
    };
    struct awai_efi_verified_tables verified = {0};
    assert(awai_efi_verified_tables_init(&verified, &platform, &policy));
    GblEfiAvbProtocol *avb = &verified.tables.avb;
    GblEfiBootControlProtocol *boot = &verified.tables.boot;
    const GblEfiLoadedOs os = {0};
    GblEfiAvbDeviceStatus status = 0;
    assert(avb->read_device_status(avb, &status) == EFI_STATUS_SUCCESS);
    assert(status == GBL_EFI_AVB_DEVICE_STATUS_UNLOCKABLE);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);

    const EfiChar8 digest[] = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    GblEfiAvbVerificationResult result = {
        .color_flags = GBL_EFI_AVB_BOOT_COLOR_GREEN, .digest = digest,
    };
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    result.color_flags |= GBL_EFI_AVB_BOOT_COLOR_RED_EIO;
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);
    result.color_flags = GBL_EFI_AVB_BOOT_COLOR_GREEN;
    result.digest = (const EfiChar8 *)"broken";
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);

    result.digest = digest;
    fixture.verification_status = EFI_STATUS_UNSUPPORTED;
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_UNSUPPORTED);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);
    fixture.verification_status = EFI_STATUS_SUCCESS;
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    fixture.device_status = GBL_EFI_AVB_DEVICE_STATUS_UNLOCKED;
    assert(avb->read_device_status(avb, &status) == EFI_STATUS_ACCESS_DENIED);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);
    fixture.device_status = GBL_EFI_AVB_DEVICE_STATUS_DM_VERITY_FAILED;
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);
    assert(fixture.tpm_reads == 0 && fixture.handoffs == 0);

    fixture.device_status = 0;
    fixture.tpm_read_ok = false;
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);
    assert(fixture.tpm_reads == 1 && fixture.handoffs == 0);
    fixture.tpm_read_ok = true;
    fixture.handoff_status = EFI_STATUS_UNSUPPORTED;
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);

    fixture.handoff_status = EFI_STATUS_SUCCESS;
    assert(avb->handle_verification_result(avb, &result) == EFI_STATUS_SUCCESS);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_SUCCESS);
    assert(boot->handle_loaded_os(boot, &os) == EFI_STATUS_ACCESS_DENIED);
    assert(fixture.tpm_reads == 3 && fixture.handoffs == 2);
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
    check_locked_boot();
    puts("Unprovisioned reference checkout publishes no EFI protocol handle");
    return EXIT_SUCCESS;
}
