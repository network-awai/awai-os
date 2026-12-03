/* SPDX-License-Identifier: Apache-2.0 */
#include <uefi/system_table.h>

#include "gbl-efi-boot-services.h"
#include "tpm-nv-tcg2.h"

static const EfiGuid global_variable_guid = {
    0x8be4df61, 0x93ca, 0x11d2, {0xaa, 0x0d, 0x00, 0xe0, 0x98, 0x03, 0x2b, 0x8c},
};

static uint32_t read_be32(const uint8_t *buffer) {
    return (uint32_t)buffer[0] << 24 | (uint32_t)buffer[1] << 16 |
           (uint32_t)buffer[2] << 8 | buffer[3];
}

static void print(const EfiSystemTable *system, const EfiChar16 *message) {
    system->con_out->output_string(system->con_out, (EfiChar16 *)message);
}

static void show_secure_boot(const EfiSystemTable *system) {
    uint8_t enabled;
    size_t length = sizeof(enabled);
    EfiStatus status = system->runtime_services->get_variable(
        u"SecureBoot", &global_variable_guid, NULL, &length, &enabled);
    if (status != 0 || length != sizeof(enabled) || enabled > 1) {
        print(system, u"AWAI_EFI_SECURE_BOOT=UNKNOWN\r\n");
        return;
    }
    print(system, enabled ? u"AWAI_EFI_SECURE_BOOT=ON\r\n" : u"AWAI_EFI_SECURE_BOOT=OFF\r\n");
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
    const EfiChar16 hex[] = u"0123456789abcdef";
    EfiChar16 vendor[] = u"AWAI_EFI_TPM2_MANUFACTURER=00000000\r\n";
    for (size_t i = 0; i < 4; i++) {
        size_t offset = sizeof(u"AWAI_EFI_TPM2_MANUFACTURER=") / sizeof(EfiChar16) - 1 + i * 2;
        vendor[offset] = hex[response[23 + i] >> 4];
        vendor[offset + 1] = hex[response[23 + i] & 0xf];
    }
    print(system, vendor);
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
