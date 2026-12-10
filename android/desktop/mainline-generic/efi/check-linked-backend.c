/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"
#include "factory-slot-state.h"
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

static EfiStatus variable_status;
static unsigned variable_writes;

static EfiStatus read_commission_record(const EfiChar16 *name, const EfiGuid *guid, uint32_t *attributes,
                                        size_t *size, void *out) {
    assert(name[0] == 'A' && guid->data1 == 0x41574149 && attributes == NULL && *size == 1);
    if (!variable_status)
        *(uint8_t *)out = 1;
    return variable_status;
}

static EfiStatus write_commission_record(const EfiChar16 *name, const EfiGuid *guid, uint32_t attributes,
                                         size_t size, const void *data) {
    /* Nonvolatile and boot services only: never visible to the operating system. */
    assert(name[0] == 'A' && guid->data1 == 0x41574149 && attributes == 0x3);
    assert(size == 1 && *(const uint8_t *)data == 1);
    ++variable_writes;
    return EFI_STATUS_SUCCESS;
}

static void check_commission_record(void) {
    EfiRuntimeService runtime = {
        .hdr.signature = 0x56524553544e5552ull, .get_variable = read_commission_record,
        .set_variable = write_commission_record,
    };
    const EfiSystemTable system = {.header.signature = 0x5453595320494249ull, .runtime_services = &runtime};
#if defined(__x86_64__) && !defined(_WIN32)
    assert(!awai_efi_never_commissioned(&system) && !awai_efi_record_commissioned(&system));
#else
    variable_status = EFI_STATUS_NOT_FOUND;
    assert(awai_efi_never_commissioned(&system));
    assert(awai_efi_record_commissioned(&system) && variable_writes == 1);
    variable_status = EFI_STATUS_SUCCESS;
    assert(!awai_efi_never_commissioned(&system));
    assert(awai_efi_record_commissioned(&system) && variable_writes == 1);
    variable_status = EFI_STATUS_DEVICE_ERROR; /* An unreadable record must not allow commissioning. */
    assert(!awai_efi_never_commissioned(&system));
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

static bool valid_slot_environment(void *disk, char *block) {
    static const char data[] =
        "# GRUB Environment Block\n"
        "abootctrl_global_active_slot=a\n"
        "abootctrl_global_current_slot=a\n"
        "abootctrl_global_no_auto_slot_switch=false\n"
        "abootctrl_global_snapshot_merge_status=none\n"
        "abootctrl_slot_a_is_bootable=true\n"
        "abootctrl_slot_a_is_successful=false\n"
        "abootctrl_slot_a_retry_count=\n"
        "abootctrl_slot_b_is_bootable=false\n"
        "abootctrl_slot_b_is_successful=false\n"
        "abootctrl_slot_b_retry_count=\n";
    assert(disk);
    memset(block, '#', AWAI_GRUBENV_SIZE);
    memcpy(block, data, sizeof(data) - 1);
    return true;
}

static bool no_slot_change(void *disk, const char *before, const char *after) {
    (void)disk;
    (void)before;
    (void)after;
    return false;
}

static bool known_rollback(void *store, unsigned location, uint64_t *value) {
    assert(store && !location);
    *value = 5;
    return true;
}

static bool check_publish_pair(void *context, const struct awai_gbl_guid *boot_guid,
                                void *boot, const struct awai_gbl_guid *avb_guid, void *avb) {
    assert(boot_guid && boot && avb_guid && avb);
    ++*(unsigned *)context;
    return true;
}

static void check_gbl_partition_io(void) {
    int disk = 1, persist = 2, boot = 3, avb = 4, rollback = 5;
    static const uint8_t key[] = {1};
    struct awai_avb_platform platform = {
        .disk = &disk, .read_persist = valid_slot_environment, .replace_persist = no_slot_change,
        .rollback = &rollback, .read_index = known_rollback, .advance_index = advance_index,
        .expected_key = key, .expected_key_size = sizeof(key),
    };
    struct awai_gpt_entry entry = {
        .disk = &disk, .partition = &persist, .name = "persist", .linux_data = true,
    };
    unsigned calls = 0;
    struct awai_gbl_registration registration = {
        .context = &calls, .persist = &persist, .publish_pair = check_publish_pair,
        .boot_control = &boot, .avb = &avb,
    };
    assert(!awai_gbl_publish(&platform, &registration, &entry, 1, NULL, 0));
    assert(calls == 0);
    registration.gbl_owns_partition_io = true;
    entry.disk = &persist;
    assert(!awai_gbl_publish(&platform, &registration, &entry, 1, NULL, 0));
    assert(calls == 0);
    entry.disk = &disk;
    assert(awai_gbl_publish(&platform, &registration, &entry, 1, NULL, 0));
    assert(calls == 1);
}

static void check_normal_backend(const struct awai_efi_disk_identity *selected) {
    static struct awai_efi_normal_backend backend;
    struct awai_efi_backend_request request = {0};
    assert(!awai_efi_prepare_normal_backend(&backend, selected, NULL, qualified, &request));
    assert(!backend.platform.disk && !request.platform);
    assert(awai_efi_prepare_normal_backend(&backend, selected, qualified, qualified, &request));
    assert(!awai_efi_prepare_normal_backend(&backend, selected, qualified, qualified, &request));
    assert(awai_efi_same_disk(selected, &request.provider.disk));
    assert(request.platform == &backend.platform && request.rollback == &backend.rollback);
    assert(request.tables == &backend.tables && request.enrolled_policy == &backend.enrolled);
    assert(request.boot_state_storage == &backend.boot_state);
    assert(!request.rollback_initial_values && !request.rollback_location_count);
    assert(!request.platform->partition_size && !request.platform->read_partition);

    const struct awai_efi_policy *policy = request.policy;
    GblEfiAvbDeviceStatus verified_status = GBL_EFI_AVB_DEVICE_STATUS_UNLOCKED;
    assert(policy->read_device_status(policy->context, &verified_status) == EFI_STATUS_SUCCESS);
    assert(verified_status == 0);
    size_t count = 1;
    assert(policy->read_partition_attributes(policy->context, &count, NULL) == EFI_STATUS_SUCCESS);
    assert(count == 0);
    GblEfiOneShotBootMode mode = GBL_EFI_ONE_SHOT_BOOT_MODE_RECOVERY;
    assert(policy->get_one_shot_boot_mode(policy->context, &mode) == EFI_STATUS_SUCCESS);
    assert(mode == GBL_EFI_ONE_SHOT_BOOT_MODE_NONE);
    assert(policy->write_lock_state(policy->context, GBL_EFI_AVB_LOCK_TYPE_DEVICE,
                                    GBL_EFI_AVB_LOCK_STATE_UNLOCKED) == EFI_STATUS_ACCESS_DENIED);
    assert(policy->factory_data_reset(policy->context) == EFI_STATUS_ACCESS_DENIED);

    const EfiChar8 name[] = "example";
    uint8_t byte = 0;
    size_t capacity = 1;
    assert(policy->read_persistent_value(policy->context, name, &capacity, &byte) == EFI_STATUS_NOT_FOUND);
    assert(capacity == 0);
    assert(policy->write_persistent_value(policy->context, name, 1, &byte) == EFI_STATUS_ACCESS_DENIED);

    GblEfiAvbVerificationResult result = {.color_flags = GBL_EFI_AVB_BOOT_COLOR_GREEN};
    assert(policy->handle_verification_result(policy->context, &result) == EFI_STATUS_ACCESS_DENIED);
    static const EfiChar8 digest[] = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    result.digest = digest;
    assert(policy->handle_verification_result(policy->context, &result) == EFI_STATUS_SUCCESS);
    result.color_flags |= GBL_EFI_AVB_BOOT_COLOR_RED_EIO;
    assert(policy->handle_verification_result(policy->context, &result) == EFI_STATUS_ACCESS_DENIED);

    GblEfiLoadedOs os = {.kernel_size = 16, .kernel = 0x1000};
    assert(policy->handle_loaded_os(policy->context, &os) == EFI_STATUS_ACCESS_DENIED);
    os.ramdisk = 0x2000;
    os.ramdisk_size = 16;
    assert(policy->handle_loaded_os(policy->context, &os) == EFI_STATUS_SUCCESS);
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
    check_normal_backend(&disk);
    check_gbl_partition_io();
    char factory_environment[AWAI_GRUBENV_SIZE];
    struct awai_shared_snapshot snapshot = {.generation = 1};
    assert(valid_slot_environment((void *)disk.media, factory_environment));
    memcpy(snapshot.env, factory_environment, sizeof(snapshot.env));
    assert(awai_factory_snapshot_matches(&snapshot, factory_environment));
    snapshot.env[sizeof(snapshot.env)-1] = ' ';
    assert(!awai_factory_snapshot_matches(&snapshot, factory_environment));
    memcpy(snapshot.env, factory_environment, sizeof(snapshot.env));
    snapshot.generation = 2;
    assert(!awai_factory_snapshot_matches(&snapshot, factory_environment));
    assert(awai_efi_factory_commission_refusal(false, false) == AWAI_EFI_SLOT_STORAGE);
    assert(awai_efi_factory_commission_refusal(false, true) == AWAI_EFI_SLOT_STORAGE);
    assert(awai_efi_factory_commission_refusal(true, false) == AWAI_EFI_TPM_POLICY_MISMATCH);
    assert(awai_efi_factory_commission_refusal(true, true) == AWAI_EFI_REGISTERED);
    check_locked_boot();
    check_commission_record();
    puts("Unprovisioned reference checkout publishes no EFI protocol handle");
    return EXIT_SUCCESS;
}
