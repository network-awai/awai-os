/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_BOOT_PCR_EVIDENCE_H
#define AWAI_BOOT_PCR_EVIDENCE_H

#include "tpm-nv-rollback.h"
#include <uefi/system_table.h>

static inline void print_pcr_digest(const EfiSystemTable *system,
                                    const EfiChar16 *label, const uint8_t digest[32]) {
    const EfiChar16 hex[] = u"0123456789abcdef";
    EfiChar16 digits[67];
    for (size_t i = 0; i < 32; ++i) {
        digits[2 * i] = hex[digest[i] >> 4];
        digits[2 * i + 1] = hex[digest[i] & 0xf];
    }
    digits[64] = u'\r';
    digits[65] = u'\n';
    digits[66] = 0;
    system->con_out->output_string(system->con_out, (EfiChar16 *)label);
    system->con_out->output_string(system->con_out, digits);
}

static inline void report_boot_pcrs(const EfiSystemTable *system,
                                    const struct awai_tpm_nv_rollback *transport,
                                    const EfiChar16 *source) {
    if (!system->con_out || !system->con_out->output_string)
        return;
    system->con_out->output_string(system->con_out, (EfiChar16 *)source);
    struct awai_tpm_boot_pcrs snapshot;
    if (!awai_tpm_read_boot_pcrs(transport, &snapshot)) {
        system->con_out->output_string(system->con_out, u"AWAI_EFI_TPM2_PCR_READ=QUERY_FAILED\r\n");
        return;
    }
    print_pcr_digest(system, u"AWAI_EFI_TPM2_PCR4_SHA256=", snapshot.boot_manager);
    print_pcr_digest(system, u"AWAI_EFI_TPM2_PCR7_SHA256=", snapshot.secure_boot);
    print_pcr_digest(system, u"AWAI_EFI_TPM2_PCR13_SHA256=", snapshot.gbl_epoch);
    system->con_out->output_string(system->con_out, u"AWAI_EFI_TPM2_PCR_READ=COMPLETE\r\n");
}

#endif
