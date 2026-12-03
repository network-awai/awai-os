/* SPDX-License-Identifier: Apache-2.0 */
#include "locked-boot-policy.h"
#include "tpm-nv-rollback.h"
#include <string.h>

_Static_assert(EFI_STATUS_NOT_FOUND == (((EfiStatus)1 << (sizeof(EfiStatus) * 8 - 1)) | 14),
               "EFI status constants must retain the native-width error bit");

static struct awai_efi_verified_tables *verified_from_avb(GblEfiAvbProtocol *avb) {
    if (!avb)
        return NULL;
    struct awai_efi_tables *tables =
        (void *)((uint8_t *)avb - offsetof(struct awai_efi_tables, avb));
    return tables->self == tables ? (void *)tables : NULL;
}

static EfiStatus read_locked_status(GblEfiAvbProtocol *avb, GblEfiAvbDeviceStatus *out) {
    struct awai_efi_verified_tables *verified = verified_from_avb(avb);
    if (!verified || !out)
        return EFI_STATUS_INVALID_PARAMETER;
    const struct awai_efi_policy *policy = verified->tables.policy;
    GblEfiAvbDeviceStatus status = GBL_EFI_AVB_DEVICE_STATUS_UNLOCKED;
    const GblEfiAvbDeviceStatus unlocked = GBL_EFI_AVB_DEVICE_STATUS_UNLOCKED
        | GBL_EFI_AVB_DEVICE_STATUS_UNLOCKED_CRITICAL;
    if (policy->read_device_status(policy->context, &status) != EFI_STATUS_SUCCESS
        || (status & unlocked))
        return EFI_STATUS_ACCESS_DENIED;
    *out = status;
    return EFI_STATUS_SUCCESS;
}

static const EfiChar8 managed_verity_name[] = "avb.managed_verity_mode";

static EfiStatus read_protected_value(GblEfiAvbProtocol *avb, const EfiChar8 *name, size_t *size,
                                     uint8_t *value) {
    struct awai_efi_verified_tables *verified = verified_from_avb(avb);
    if (!verified || !name || !size)
        return EFI_STATUS_INVALID_PARAMETER;
    const struct awai_efi_policy *policy = verified->tables.policy;
    if (strcmp((const char *)name, (const char *)managed_verity_name) != 0)
        return policy->read_persistent_value(policy->context, name, size, value);
    uint8_t digest[32];
    const size_t capacity = *size;
    if (!awai_tpm_nv_read_verity(verified->tables.platform->rollback, digest, size))
        return EFI_STATUS_DEVICE_ERROR;
    if (!*size)
        return EFI_STATUS_NOT_FOUND;
    if (value && capacity < *size)
        return EFI_STATUS_BUFFER_TOO_SMALL;
    if (value)
        memcpy(value, digest, *size);
    return EFI_STATUS_SUCCESS;
}

static EfiStatus write_protected_value(GblEfiAvbProtocol *avb, const EfiChar8 *name,
                                      size_t size, const uint8_t *value) {
    struct awai_efi_verified_tables *verified = verified_from_avb(avb);
    if (!verified || !name || (size && !value))
        return EFI_STATUS_INVALID_PARAMETER;
    const struct awai_efi_policy *policy = verified->tables.policy;
    if (strcmp((const char *)name, (const char *)managed_verity_name) != 0)
        return policy->write_persistent_value(policy->context, name, size, value);
    if (size && size != 32)
        return EFI_STATUS_INVALID_PARAMETER;
    return awai_tpm_nv_write_verity(verified->tables.platform->rollback, value, size)
        ? EFI_STATUS_SUCCESS : EFI_STATUS_DEVICE_ERROR;
}

static bool valid_digest(const EfiChar8 *digest) {
    if (!digest)
        return false;
    size_t i = 0;
    for (; i < 128 && digest[i]; ++i) {
        EfiChar8 digit = digest[i];
        if (!((digit >= '0' && digit <= '9') || (digit >= 'a' && digit <= 'f')))
            return false;
    }
    return (i == 64 || i == 128) && digest[i] == 0;
}

static EfiStatus handle_verification(GblEfiAvbProtocol *avb, const GblEfiAvbVerificationResult *result) {
    struct awai_efi_verified_tables *verified = verified_from_avb(avb);
    if (!verified)
        return EFI_STATUS_INVALID_PARAMETER;
    verified->boot_verified = false;
    if (!result)
        return EFI_STATUS_INVALID_PARAMETER;
    const struct awai_efi_policy *policy = verified->tables.policy;
    EfiStatus status = policy->handle_verification_result(policy->context, result);
    verified->boot_verified = status == EFI_STATUS_SUCCESS
        && result->color_flags == GBL_EFI_AVB_BOOT_COLOR_GREEN && valid_digest(result->digest);
    return status;
}

static EfiStatus handle_verified_os(GblEfiBootControlProtocol *boot, const GblEfiLoadedOs *os) {
    if (!boot || !os)
        return EFI_STATUS_INVALID_PARAMETER;
    struct awai_efi_tables *tables =
        (void *)((uint8_t *)boot - offsetof(struct awai_efi_tables, boot));
    struct awai_efi_verified_tables *verified = (void *)tables;
    if (tables->self != tables || !verified->boot_verified)
        return EFI_STATUS_ACCESS_DENIED;
    verified->boot_verified = false;
    GblEfiAvbDeviceStatus status;
    const struct awai_efi_policy *policy = tables->policy;
    if (read_locked_status(&tables->avb, &status) != EFI_STATUS_SUCCESS
        || (status & GBL_EFI_AVB_DEVICE_STATUS_DM_VERITY_FAILED)
        || !awai_tpm_nv_close_writer(tables->platform->rollback))
        return EFI_STATUS_ACCESS_DENIED;
    /* GBL permits optional handoff errors. A protected handoff must succeed. */
    return policy->handle_loaded_os(policy->context, os) == EFI_STATUS_SUCCESS
        ? EFI_STATUS_SUCCESS : EFI_STATUS_ACCESS_DENIED;
}

bool awai_efi_verified_tables_init(struct awai_efi_verified_tables *verified,
                                    const struct awai_avb_platform *platform,
                                    const struct awai_efi_policy *policy) {
    const struct awai_tpm_nv_rollback *rollback = platform ? platform->rollback : NULL;
    if (!verified || !policy || !policy->read_device_status
        || (rollback && rollback->managed_verity
            && (!policy->read_persistent_value || !policy->write_persistent_value))
        || !policy->handle_verification_result || !policy->handle_loaded_os
        || !awai_efi_tables_init(&verified->tables, platform, policy))
        return false;
    verified->boot_verified = false;
    verified->tables.avb.read_device_status = read_locked_status;
    verified->tables.avb.handle_verification_result = handle_verification;
    if (rollback && rollback->managed_verity) {
        verified->tables.avb.read_persistent_value = read_protected_value;
        verified->tables.avb.write_persistent_value = write_protected_value;
    }
    verified->tables.boot.handle_loaded_os = handle_verified_os;
    return true;
}

static EfiStatus normal_status(void *context, GblEfiAvbDeviceStatus *status) {
    (void)context;
    if (!status)
        return EFI_STATUS_INVALID_PARAMETER;
    *status = 0; /* Locked and not unlockable. */
    return EFI_STATUS_SUCCESS;
}

static EfiStatus normal_partition_attributes(void *context, size_t *count,
                                              GblEfiAvbPartitionAttributes *partitions) {
    (void)context;
    (void)partitions;
    if (!count)
        return EFI_STATUS_INVALID_PARAMETER;
    /* All boot and OS image requirements come from GBL and signed vbmeta. */
    *count = 0;
    return EFI_STATUS_SUCCESS;
}

static EfiStatus normal_read_persistent(void *context, const EfiChar8 *name,
                                        size_t *size, uint8_t *value) {
    (void)context;
    (void)name;
    (void)value;
    if (!size)
        return EFI_STATUS_INVALID_PARAMETER;
    *size = 0;
    return EFI_STATUS_NOT_FOUND;
}

static EfiStatus normal_write_persistent(void *context, const EfiChar8 *name,
                                         size_t size, const uint8_t *value) {
    (void)context;
    (void)name;
    (void)size;
    (void)value;
    return EFI_STATUS_ACCESS_DENIED;
}

static EfiStatus normal_verification(void *context, const GblEfiAvbVerificationResult *result) {
    (void)context;
    return result && result->color_flags == GBL_EFI_AVB_BOOT_COLOR_GREEN && valid_digest(result->digest)
        ? EFI_STATUS_SUCCESS : EFI_STATUS_ACCESS_DENIED;
}

static EfiStatus normal_write_lock_state(void *context, GblEfiAvbLockType type,
                                         GblEfiAvbLockState state) {
    (void)context;
    (void)type;
    (void)state;
    return EFI_STATUS_ACCESS_DENIED;
}

static EfiStatus normal_factory_reset(void *context) {
    (void)context;
    return EFI_STATUS_ACCESS_DENIED;
}

static EfiStatus normal_boot_mode(void *context, GblEfiOneShotBootMode *mode) {
    (void)context;
    if (!mode)
        return EFI_STATUS_INVALID_PARAMETER;
    *mode = GBL_EFI_ONE_SHOT_BOOT_MODE_NONE;
    return EFI_STATUS_SUCCESS;
}

static EfiStatus normal_handoff(void *context, const GblEfiLoadedOs *os) {
    (void)context;
    return os && os->kernel && os->kernel_size && os->ramdisk && os->ramdisk_size
        ? EFI_STATUS_SUCCESS : EFI_STATUS_ACCESS_DENIED;
}

const struct awai_efi_policy *awai_efi_normal_boot_policy(void) {
    static const struct awai_efi_policy policy = {
        .read_device_status = normal_status,
        .read_partition_attributes = normal_partition_attributes,
        .read_persistent_value = normal_read_persistent,
        .write_persistent_value = normal_write_persistent,
        .handle_verification_result = normal_verification,
        .write_lock_state = normal_write_lock_state,
        .factory_data_reset = normal_factory_reset,
        .get_one_shot_boot_mode = normal_boot_mode,
        .handle_loaded_os = normal_handoff,
    };
    return &policy;
}
