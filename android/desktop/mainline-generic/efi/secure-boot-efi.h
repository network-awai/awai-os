/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_SECURE_BOOT_EFI_H
#define AWAI_SECURE_BOOT_EFI_H

#include <uefi/system_table.h>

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

#endif
