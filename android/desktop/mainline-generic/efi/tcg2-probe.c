/* SPDX-License-Identifier: Apache-2.0 */
#include <uefi/system_table.h>

#include "gbl-efi-boot-services.h"
#include "boot-pcr-evidence.h"
#include "secure-boot-efi.h"
#include "tpm-nv-tcg2.h"

static uint32_t read_be32(const uint8_t *buffer) {
    return (uint32_t)buffer[0] << 24 | (uint32_t)buffer[1] << 16 |
           (uint32_t)buffer[2] << 8 | buffer[3];
}

static void print(const EfiSystemTable *system, const EfiChar16 *message) {
    system->con_out->output_string(system->con_out, (EfiChar16 *)message);
}

static void print_u32(const EfiSystemTable *system, const EfiChar16 *key, uint32_t value) {
    const EfiChar16 hex[] = u"0123456789abcdef";
    EfiChar16 digits[] = u"00000000\r\n";
    for (size_t i = 0; i < 8; ++i)
        digits[i] = hex[(value >> (28 - 4 * i)) & 0xf];
    print(system, key);
    print(system, digits);
}

static void show_secure_boot(const EfiSystemTable *system) {
    switch (awai_efi_secure_boot(system)) {
        case AWAI_SECURE_BOOT_ENFORCING:
            print(system, u"AWAI_EFI_SECURE_BOOT=ON\r\n");
            break;
        case AWAI_SECURE_BOOT_DISABLED:
            print(system, u"AWAI_EFI_SECURE_BOOT=OFF\r\n");
            break;
        case AWAI_SECURE_BOOT_SETUP:
            print(system, u"AWAI_EFI_SECURE_BOOT=SETUP\r\n");
            break;
        default:
            print(system, u"AWAI_EFI_SECURE_BOOT=UNKNOWN\r\n");
            break;
    }
}

/* TPM2_GetCapability(TPM_CAP_HANDLES), restricted to the NV index range. */
static bool show_nv_indexes(const EfiSystemTable *system, struct awai_tpm_nv_rollback *transport) {
    const uint32_t last_nv_index = 0x01ffffff;
    uint32_t previous = 0x00ffffff;
    for (unsigned page = 0; page < 8; ++page) {
        uint32_t first = previous + 1;
        uint8_t command[] = {
            0x80, 0x01, 0, 0, 0, 22, 0, 0, 1, 0x7a,
            0, 0, 0, 1, first >> 24, first >> 16, first >> 8, first, 0, 0, 0, 16,
        };
        uint8_t response[19 + 16 * 4] = {0};
        if (!transport->submit(transport->transport, command, sizeof(command), response, sizeof(response))
            || response[0] != 0x80 || response[1] != 0x01 || read_be32(response + 6) != 0
            || response[10] > 1 || read_be32(response + 11) != 1)
            return false;
        uint32_t count = read_be32(response + 15);
        if (count > 16 || read_be32(response + 2) != 19 + 4 * count || (response[10] && !count))
            return false;
        for (uint32_t index = 0; index < count; ++index) {
            uint32_t handle = read_be32(response + 19 + index * 4);
            if (handle <= previous || handle > last_nv_index)
                return false;
            previous = handle;
            print_u32(system, u"AWAI_EFI_TPM2_NV_INDEX=", handle);
        }
        if (!response[10]) {
            print(system, u"AWAI_EFI_TPM2_NV_INVENTORY=COMPLETE\r\n");
            return true;
        }
        if (previous == last_nv_index)
            return false;
    }
    print(system, u"AWAI_EFI_TPM2_NV_INVENTORY=TRUNCATED\r\n");
    return true;
}

static void show_tpm2(const EfiSystemTable *system) {
    struct awai_efi_registrar registrar = {0};
    struct awai_tpm_nv_rollback transport = {0};
    if (!awai_efi_registrar_bind(system, &registrar) || !awai_tpm_nv_bind_tcg2(&registrar, &transport)) {
        print(system, u"AWAI_EFI_TPM2=UNAVAILABLE\r\n");
        return;
    }
    /* TPM2_GetCapability(TPM_CAP_TPM_PROPERTIES, TPM_PT_MANUFACTURER, 1).
     * TPM_ST_NO_SESSIONS with a 22-byte command. This is a read-only query. */
    uint8_t command[] = {
        0x80, 0x01, 0, 0, 0, 22, 0, 0, 1, 0x7a,
        0, 0, 0, 6, 0, 0, 1, 5, 0, 0, 0, 1,
    };
    uint8_t response[64] = {0};
    if (!transport.submit(transport.transport, command, sizeof(command), response, sizeof(response)) || response[0] != 0x80 || response[1] != 0x01 ||
        read_be32(response + 2) != 27 || read_be32(response + 6) != 0 ||
        response[10] > 1 || read_be32(response + 11) != 6 ||
        read_be32(response + 15) != 1 || read_be32(response + 19) != 0x105) {
        print(system, u"AWAI_EFI_TPM2=QUERY_FAILED\r\n");
        return;
    }
    print(system, u"AWAI_EFI_TPM2=RESPONDED\r\n");
    print_u32(system, u"AWAI_EFI_TPM2_MANUFACTURER=", read_be32(response + 23));
    if (!show_nv_indexes(system, &transport))
        print(system, u"AWAI_EFI_TPM2_NV_INVENTORY=QUERY_FAILED\r\n");
    report_boot_pcrs(system, &transport, u"AWAI_EFI_TPM2_PCR_SOURCE=DIAGNOSTIC\r\n");
}

EfiStatus efi_main(EfiHandle image, EfiSystemTable *system) {
    (void)image;
    show_secure_boot(system);
    show_tpm2(system);
    /* Stay in this read-only view so the receipts can be captured over KVM. */
    for (;;) {
        system->boot_services->stall(1000000);
    }
}
