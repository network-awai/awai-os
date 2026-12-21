/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_SECURE_BOOT_EFI_H
#define AWAI_SECURE_BOOT_EFI_H

#include <uefi/system_table.h>
#include <string.h>

enum awai_secure_boot_state {
    AWAI_SECURE_BOOT_UNKNOWN,
    AWAI_SECURE_BOOT_DISABLED,
    AWAI_SECURE_BOOT_SETUP,
    AWAI_SECURE_BOOT_ENFORCING,
};

/* Read this boot's enforcement flags. The signer and firmware trust database
 * still need their own product qualification. */
static inline enum awai_secure_boot_state awai_efi_secure_boot(const EfiSystemTable *system) {
    static const EfiGuid global_variable = {
        0x8be4df61, 0x93ca, 0x11d2, {0xaa, 0x0d, 0x00, 0xe0, 0x98, 0x03, 0x2b, 0x8c},
    };
#if defined(__x86_64__) && !defined(_WIN32)
    /* The firmware headers use the target's default calling convention. */
    (void)system;
    (void)global_variable;
    return AWAI_SECURE_BOOT_UNKNOWN;
#else
    if (!system || system->header.signature != 0x5453595320494249ull || !system->runtime_services ||
        system->runtime_services->hdr.signature != 0x56524553544e5552ull ||
        !system->runtime_services->get_variable)
        return AWAI_SECURE_BOOT_UNKNOWN;

    uint8_t secure = 0, setup = 0;
    size_t secure_length = sizeof(secure), setup_length = sizeof(setup);
    EfiRuntimeService *runtime = system->runtime_services;
    if (runtime->get_variable(u"SecureBoot", &global_variable, NULL, &secure_length, &secure) != 0 ||
        runtime->get_variable(u"SetupMode", &global_variable, NULL, &setup_length, &setup) != 0 ||
        secure_length != sizeof(secure) || setup_length != sizeof(setup) || secure > 1 || setup > 1 ||
        (secure && setup))
        return AWAI_SECURE_BOOT_UNKNOWN;

    if (setup)
        return AWAI_SECURE_BOOT_SETUP;
    return secure ? AWAI_SECURE_BOOT_ENFORCING : AWAI_SECURE_BOOT_DISABLED;
#endif
}

static inline uint32_t awai_efi_read_le32(const uint8_t *bytes) {
    return (uint32_t)bytes[0] | (uint32_t)bytes[1] << 8
        | (uint32_t)bytes[2] << 16 | (uint32_t)bytes[3] << 24;
}

/* EFI_SIGNATURE_LIST entries from the authenticated dbx variable. */
static inline bool awai_dbx_contains_image(const uint8_t *bytes, size_t size,
                                            const uint8_t image_hash[32]) {
    static const uint8_t sha256_guid[] = {
        0x26, 0x16, 0xc4, 0xc1, 0x4c, 0x50, 0x92, 0x40,
        0xac, 0xa9, 0x41, 0xf9, 0x36, 0x93, 0x43, 0x28,
    };
    bool present = false;
    while (size) {
        if (size < 28)
            return false;
        size_t length = awai_efi_read_le32(bytes + 16);
        size_t header = awai_efi_read_le32(bytes + 20);
        size_t stride = awai_efi_read_le32(bytes + 24);
        if (length < 28 || length > size || header > length - 28
            || stride <= 16 || (length - 28 - header) % stride)
            return false;
        if (stride == 48 && !memcmp(bytes, sha256_guid, sizeof(sha256_guid)))
            for (size_t offset = 28 + header; offset < length; offset += stride)
                present |= !memcmp(bytes + offset + 16, image_hash, 32);
        bytes += length;
        size -= length;
    }
    return present;
}

static inline bool awai_efi_predecessors_revoked(const EfiSystemTable *system,
                                                 const uint8_t (*hashes)[32], size_t count) {
#if defined(__x86_64__) && !defined(_WIN32)
    (void)system;
    (void)hashes;
    (void)count;
    return false;
#else
    static uint8_t dbx[65536];
    static const EfiGuid security_db = {
        0xd719b2cb, 0x3d3a, 0x4596, {0xa3, 0xbc, 0xda, 0xd0, 0x0e, 0x67, 0x65, 0x6f},
    };
    size_t size = sizeof(dbx);
    uint32_t attrs = 0;
    if (!hashes || !count || awai_efi_secure_boot(system) != AWAI_SECURE_BOOT_ENFORCING
        || system->runtime_services->get_variable(u"dbx", &security_db, &attrs, &size, dbx) != 0
        || attrs != 0x27 || size > sizeof(dbx))
        return false;
    for (size_t i = 0; i < count; ++i)
        if (!awai_dbx_contains_image(dbx, size, hashes[i]))
            return false;
    return true;
#endif
}

/* A nonvolatile, boot-services-only variable that records that this unit's TPM rollback indexes were set up.
 * The operating system can neither read nor delete it. Without it, deleting the indexes (empty owner
 * authorization) and restoring the factory boot state would let the EFI commission again at its compiled floor. */
static const EfiGuid awai_commission_guid = {
    0x41574149, 0x5c1f, 0x4d52, {0x9b, 0x0e, 0x73, 0x35, 0x48, 0x53, 0x00, 0x01},
};
static const EfiChar16 awai_commission_name[] = u"AwaiTpmCommissioned";

static inline EfiStatus awai_efi_commission_status(const EfiSystemTable *system) {
    uint8_t value = 0;
    size_t size = sizeof(value);
#if defined(__x86_64__) && !defined(_WIN32)
    (void)system;
    (void)value;
    (void)size;
    return EFI_STATUS_UNSUPPORTED;
#else
    if (!system || !system->runtime_services || !system->runtime_services->get_variable)
        return EFI_STATUS_UNSUPPORTED;
    return system->runtime_services->get_variable(awai_commission_name, &awai_commission_guid, NULL, &size, &value);
#endif
}

/* Only a definite "not found" counts. An unreadable record does not allow commissioning. */
static inline bool awai_efi_never_commissioned(const EfiSystemTable *system) {
    return awai_efi_commission_status(system) == EFI_STATUS_NOT_FOUND;
}

static inline bool awai_efi_record_commissioned(const EfiSystemTable *system) {
    const EfiStatus status = awai_efi_commission_status(system);
    if (status == EFI_STATUS_SUCCESS)
        return true;
#if defined(__x86_64__) && !defined(_WIN32)
    return false;
#else
    uint8_t value = 1;
    return status == EFI_STATUS_NOT_FOUND && system->runtime_services->set_variable
        && system->runtime_services->set_variable(awai_commission_name, &awai_commission_guid,
                                                  0x3 /* NON_VOLATILE | BOOTSERVICE_ACCESS */,
                                                  sizeof(value), &value) == EFI_STATUS_SUCCESS;
#endif
}

#endif
