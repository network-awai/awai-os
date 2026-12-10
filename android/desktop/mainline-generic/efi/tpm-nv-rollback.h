/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_TPM_NV_ROLLBACK_H
#define AWAI_TPM_NV_ROLLBACK_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

struct awai_tpm_nv_location {
    unsigned avb_location;
    uint32_t nv_index;
    uint8_t policy_digest[32];
    uint8_t write_policy_digest[32];
    uint8_t lock_policy_digest[32];
};

struct awai_tpm_nv_rollback {
    void *transport;
    bool (*submit)(void *transport, const uint8_t *command, size_t size,
                   uint8_t *response, size_t capacity);
    const struct awai_tpm_nv_location *locations;
    size_t location_count;
    uint8_t pcr_select[3]; /* SHA-256 bank, PC PCRs 0 through 23. */
    uint8_t pcr_digest[32]; /* Approved digest of the selected PCR values. */
    /* Dedicated 33-byte NV index for libavb's managed-verity digest.
     * avb_location is unused for this entry. */
    const struct awai_tpm_nv_location *managed_verity;
};

/* Return exactly size bytes (1–32) from the configured TPM. */
bool awai_tpm_get_random(const struct awai_tpm_nv_rollback *ctx, uint8_t *out, size_t size);

struct awai_tpm_boot_pcrs {
    uint32_t update_counter;  /* Of the PCR 4 and 7 snapshot. */
    uint8_t boot_manager[32]; /* PCR 4. */
    uint8_t secure_boot[32];  /* PCR 7. */
    uint8_t gbl_epoch[32];    /* PCR 13. */
};

/* Read SHA-256 PCRs 4 and 7 in one TPM snapshot, and PCR 13 in a second one. */
bool awai_tpm_read_boot_pcrs(const struct awai_tpm_nv_rollback *ctx, struct awai_tpm_boot_pcrs *out);

/* Only for a profile with bind_gbl_epoch: extend PCR 13 once with this EFI's TPM policy epoch, before any policy
 * is derived. Succeeds if PCR 13 now holds exactly that one measurement (also when an earlier start of this EFI
 * in the same boot made it); fails closed if anything else was extended into PCR 13. */
bool awai_tpm_measure_gbl_epoch(const struct awai_tpm_nv_rollback *ctx);

/* Firmware must serialize calls and restrict the configured write policy to
 * the measured, trusted writer. The adapter never creates TPM NV indices. */
bool awai_tpm_nv_ready(const void *context, const unsigned *locations, size_t count);
bool awai_tpm_nv_read(void *context, unsigned location, uint64_t *value);
bool awai_tpm_nv_advance(void *context, unsigned location, uint64_t expected, uint64_t value);

struct awai_tpm_nv_initial_value {
    unsigned location;
    uint64_t value;
};

/* Provisioning only: write fresh, already defined indexes using the approved
 * baseline. An exact existing value is an idempotent retry. */
bool awai_tpm_nv_initialize(const struct awai_tpm_nv_rollback *ctx,
                            const struct awai_tpm_nv_initial_value *values, size_t count);

/* Normal boot uses an explicitly linked index map and the pre-enrolled TPM
 * policy. The EFI derives the expected policy from the current measurements.
 * Storage must remain live for the lifetime of the rollback context. */
struct awai_tpm_nv_enrolled_policy {
    uint32_t root_index;
    uint32_t verity_index;
    uint64_t minimum_root_value;
    bool define_factory_indexes;
    /* Bind the policy to PCR 7 and the GBL epoch in PCR 13 instead of PCR 4 and 7. The default (false) is the
     * policy of the shipped GBL; an index commissioned under one of them does not attach under the other. */
    bool bind_gbl_epoch;
    struct awai_tpm_nv_location root;
    struct awai_tpm_nv_location verity;
};

bool awai_tpm_nv_attach_enrolled_policy(struct awai_tpm_nv_rollback *ctx,
                                        struct awai_tpm_nv_enrolled_policy *profile);

/* First-boot commissioning only, after checking the exact factory state.
 * Requires both matching NV definitions and at least one unwritten index.
 * An explicitly authorized factory profile may define absent indexes first.
 * A partial transaction is replayable only at the compiled rollback floor. */
bool awai_tpm_nv_commission_enrolled_policy(struct awai_tpm_nv_rollback *ctx,
                                            struct awai_tpm_nv_enrolled_policy *profile);

/* These source inputs are pinned by the signed, device-bound EFI profile.
 * Callers must first establish that firmware rejects the predecessor EFI. */
struct awai_tpm_nv_migration {
    uint32_t root_index;
    uint32_t verity_index;
    uint8_t policy_digest[32];
};
bool awai_tpm_nv_migrate_enrolled_policy(struct awai_tpm_nv_rollback *ctx,
                                        struct awai_tpm_nv_enrolled_policy *profile,
                                        const struct awai_tpm_nv_migration *source);

/* Read or clear/replace libavb's managed-verity SHA-256 digest. */
bool awai_tpm_nv_read_verity(const struct awai_tpm_nv_rollback *ctx, uint8_t digest[32], size_t *size);
bool awai_tpm_nv_write_verity(const struct awai_tpm_nv_rollback *ctx, const uint8_t *digest, size_t size);

/* Close configured rollback and managed-verity writers before OS handoff. */
bool awai_tpm_nv_close_writer(const struct awai_tpm_nv_rollback *ctx);

#endif
