/* SPDX-License-Identifier: Apache-2.0 */
#include "tpm-nv-rollback.h"
#include <string.h>

#define NO_SESSIONS 0x8001
#define SESSIONS 0x8002
#define PASSWORD_SESSION 0x40000009
#define SHA256 0x000b
#define TPM_HASH 0x17d
#define TPM_RH_NULL 0x40000007
#define TPM_ST_HASHCHECK 0x8024
#define POLICY_PCR 0x17f
#define POLICY_COMMAND_CODE 0x16c
#define POLICY_OR 0x171
#define BOOT_PCR_MASK 0x90 /* PCR 4 and 7: the default policy. */
/* Opt-in (bind_gbl_epoch, AWAI-4329): PCR 7 (Secure Boot policy) and PCR 13, which only this EFI extends, once
 * per boot, with the policy epoch below. PCR 4 also records the firmware's earlier boot attempts, so under the
 * default policy a boot-order change locks the indexes (AWAI-4327). */
#define EPOCH_PCR_SELECT0 0x80 /* PCR 7. */
#define EPOCH_PCR_SELECT1 0x20 /* PCR 13. */
#define GBL_EPOCH_PCR 13
#define NV_INITIAL_ATTRIBUTES 0x02045008u /* NoDA, AuthRead, WriteSTClear, WriteAll, PolicyWrite. */
#define NV_WRITE_LOCKED (1u << 11)
#define NV_WRITTEN (1u << 29)
#define NV_WRITE 0x137
#define NV_WRITE_LOCK 0x138
#define VERITY_NV_SIZE 33u
#define PCR_EXTEND 0x182

/* SHA-256("AWAI-GBL-TPM-POLICY-EPOCH:1"). */
static const uint8_t gbl_epoch_digest[32] = {
    0xcc, 0x1c, 0x6d, 0xae, 0xc5, 0x90, 0x50, 0xf0, 0xe3, 0x5e, 0xd8, 0x60, 0xb8, 0x44, 0x83, 0x93,
    0x53, 0x3f, 0xde, 0x01, 0x76, 0x32, 0xb7, 0x5d, 0xdf, 0xac, 0x7f, 0xa7, 0x1e, 0xa5, 0x5a, 0xee,
};
/* PCR 13 after exactly that one extend from reset: SHA-256(32 zero bytes || gbl_epoch_digest). */
static const uint8_t gbl_epoch_pcr[32] = {
    0xf2, 0xe7, 0x4c, 0x40, 0x08, 0xf8, 0xd2, 0xa5, 0xa1, 0xef, 0xc8, 0x6a, 0x78, 0xfb, 0x27, 0x87,
    0x43, 0x62, 0x11, 0xfc, 0xdc, 0xe5, 0x1b, 0xae, 0x6c, 0x2b, 0x0c, 0x53, 0x76, 0x5e, 0xab, 0x15,
};

static uint16_t get16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] << 8 | p[1]);
}

static uint32_t get32(const uint8_t *p) {
    return (uint32_t)get16(p) << 16 | get16(p + 2);
}

static void put16(uint8_t *p, uint16_t value) {
    p[0] = (uint8_t)(value >> 8);
    p[1] = (uint8_t)value;
}

static void put32(uint8_t *p, uint32_t value) {
    put16(p, (uint16_t)(value >> 16));
    put16(p + 2, (uint16_t)value);
}

static bool equal(const uint8_t *a, const uint8_t *b, size_t length) {
    uint8_t different = 0;
    for (size_t i = 0; i < length; ++i)
        different |= a[i] ^ b[i];
    return different == 0;
}

static bool execute(const struct awai_tpm_nv_rollback *ctx, uint16_t tag, uint32_t op,
                    uint8_t *command, size_t size, uint8_t response[128]) {
    put16(command, tag);
    put32(command + 2, (uint32_t)size);
    put32(command + 6, op);
    for (size_t i = 0; i < 128; ++i)
        response[i] = 0;
    return ctx->submit(ctx->transport, command, size, response, 128)
        && get16(response) == tag && get32(response + 2) >= 10
        && get32(response + 2) <= 128 && get32(response + 6) == 0;
}

static const struct awai_tpm_nv_location *find_location(
    const struct awai_tpm_nv_rollback *ctx, unsigned location) {
    if (!ctx || !ctx->submit || !ctx->locations || !ctx->location_count
        || !(ctx->pcr_select[0] | ctx->pcr_select[1] | ctx->pcr_select[2]))
        return NULL;
    const struct awai_tpm_nv_location *found = NULL;
    for (size_t i = 0; i < ctx->location_count; ++i) {
        const struct awai_tpm_nv_location *entry = &ctx->locations[i];
        if (entry->avb_location == location) {
            if (found || (entry->nv_index >> 24) != 1)
                return NULL;
            found = entry;
        }
    }
    if (found) {
        for (size_t i = 0; i < ctx->location_count; ++i)
            if (&ctx->locations[i] != found && ctx->locations[i].nv_index == found->nv_index)
                return NULL;
    }
    return found;
}

static bool public_matches(const struct awai_tpm_nv_rollback *ctx,
                           const struct awai_tpm_nv_location *entry, uint16_t size,
                           uint32_t *attributes) {
    uint8_t command[14], response[128];
    put32(command + 10, entry->nv_index);
    if (!(execute(ctx, NO_SESSIONS, 0x169, command, sizeof(command), response)
        && get32(response + 2) == 94 && get16(response + 10) == 46
        && get32(response + 12) == entry->nv_index && get16(response + 16) == SHA256
        && (get32(response + 18) & ~(NV_WRITE_LOCKED | NV_WRITTEN)) == NV_INITIAL_ATTRIBUTES
        && get16(response + 22) == 32
        && equal(response + 24, entry->policy_digest, 32) && get16(response + 56) == size
        && get16(response + 58) == 34 && get16(response + 60) == SHA256))
        return false;
    *attributes = get32(response + 18);
    return true;
}

static bool flush(const struct awai_tpm_nv_rollback *ctx, uint32_t session) {
    uint8_t command[14], response[128];
    put32(command + 10, session);
    return execute(ctx, NO_SESSIONS, 0x165, command, sizeof(command), response)
        && get32(response + 2) == 10;
}

bool awai_tpm_get_random(const struct awai_tpm_nv_rollback *ctx, uint8_t *out, size_t size) {
    uint8_t command[12], response[128];
    if (!ctx || !ctx->submit || !out || !size || size > 32)
        return false;
    put16(command + 10, (uint16_t)size);
    if (!execute(ctx, NO_SESSIONS, 0x17b, command, sizeof(command), response)
        || get32(response + 2) != 12 + size || get16(response + 10) != size)
        return false;
    for (size_t i = 0; i < size; ++i)
        out[i] = response[12 + i];
    return true;
}

static bool read_pcr_pair(const struct awai_tpm_nv_rollback *ctx, uint8_t select0, uint8_t select1,
                          uint32_t *counter, uint8_t first[32], uint8_t second[32]) {
    const uint8_t bank_selection[] = {0, 0, 0, 1, 0, SHA256, 3, select0, select1, 0};
    uint8_t command[20], response[128];
    for (size_t i = 0; i < sizeof(bank_selection); ++i)
        command[10 + i] = bank_selection[i];
    if (!execute(ctx, NO_SESSIONS, 0x17e, command, sizeof(command), response)
        || get32(response + 2) != 96 || !equal(response + 14, bank_selection, sizeof(bank_selection))
        || get32(response + 24) != 2 || get16(response + 28) != 32 || get16(response + 62) != 32)
        return false;
    *counter = get32(response + 10);
    memcpy(first, response + 30, 32);
    memcpy(second, response + 64, 32);
    return true;
}

bool awai_tpm_read_boot_pcrs(const struct awai_tpm_nv_rollback *ctx, struct awai_tpm_boot_pcrs *out) {
    struct awai_tpm_boot_pcrs pcrs;
    uint8_t secure_boot_again[32];
    uint32_t counter;
    if (!ctx || !ctx->submit || !out
        || !read_pcr_pair(ctx, BOOT_PCR_MASK, 0, &pcrs.update_counter, pcrs.boot_manager, pcrs.secure_boot)
        || !read_pcr_pair(ctx, EPOCH_PCR_SELECT0, EPOCH_PCR_SELECT1, &counter, secure_boot_again, pcrs.gbl_epoch)
        || !equal(secure_boot_again, pcrs.secure_boot, 32))
        return false;
    *out = pcrs;
    return true;
}

bool awai_tpm_measure_gbl_epoch(const struct awai_tpm_nv_rollback *ctx) {
    static const uint8_t reset_value[32] = {0};
    struct awai_tpm_boot_pcrs pcrs;
    if (!awai_tpm_read_boot_pcrs(ctx, &pcrs))
        return false;
    /* Another start of this EFI in the same boot finds its own measurement; anything else is refused. */
    if (equal(pcrs.gbl_epoch, gbl_epoch_pcr, 32))
        return true;
    if (!equal(pcrs.gbl_epoch, reset_value, 32))
        return false;
    uint8_t command[65] = {0}, response[128];
    put32(command + 10, GBL_EPOCH_PCR);
    put32(command + 14, 9);
    put32(command + 18, PASSWORD_SESSION);
    put32(command + 27, 1);
    put16(command + 31, SHA256);
    memcpy(command + 33, gbl_epoch_digest, 32);
    return execute(ctx, SESSIONS, PCR_EXTEND, command, sizeof(command), response)
        && get32(response + 2) == 19 && get32(response + 10) == 0
        && awai_tpm_read_boot_pcrs(ctx, &pcrs) && equal(pcrs.gbl_epoch, gbl_epoch_pcr, 32);
}

static bool hash_policy_bytes(const struct awai_tpm_nv_rollback *ctx,
                              const uint8_t *data, uint16_t size, uint8_t digest[32]) {
    uint8_t command[118], response[128];
    if (size > sizeof(command) - 18)
        return false;
    put16(command + 10, size);
    memcpy(command + 12, data, size);
    put16(command + 12 + size, SHA256);
    put32(command + 14 + size, TPM_RH_NULL);
    if (!execute(ctx, NO_SESSIONS, TPM_HASH, command, 18u + size, response)
        || get32(response + 2) != 52 || get16(response + 10) != 32
        || get16(response + 44) != TPM_ST_HASHCHECK || get32(response + 46) != TPM_RH_NULL
        || get16(response + 50) != 0)
        return false;
    memcpy(digest, response + 12, 32);
    return true;
}

static bool derive_boot_policy(struct awai_tpm_nv_rollback *ctx,
                               struct awai_tpm_nv_location *entry, bool bind_gbl_epoch) {
    const uint8_t select0 = bind_gbl_epoch ? EPOCH_PCR_SELECT0 : BOOT_PCR_MASK;
    const uint8_t select1 = bind_gbl_epoch ? EPOCH_PCR_SELECT1 : 0;
    uint32_t counter;
    uint8_t selected[64], pcr[78] = {0}, branch[40], alternatives[100] = {0};

    if (!read_pcr_pair(ctx, select0, select1, &counter, selected, selected + 32)
        || (bind_gbl_epoch && !equal(selected + 32, gbl_epoch_pcr, 32)))
        return false;
    if (!hash_policy_bytes(ctx, selected, sizeof(selected), ctx->pcr_digest))
        return false;
    ctx->pcr_select[0] = select0;
    ctx->pcr_select[1] = select1;
    ctx->pcr_select[2] = 0;

    put32(pcr + 32, POLICY_PCR);
    put32(pcr + 36, 1);
    put16(pcr + 40, SHA256);
    pcr[42] = 3;
    memcpy(pcr + 43, ctx->pcr_select, 3);
    memcpy(pcr + 46, ctx->pcr_digest, 32);
    if (!hash_policy_bytes(ctx, pcr, sizeof(pcr), branch))
        return false;
    put32(branch + 32, POLICY_COMMAND_CODE);
    put32(branch + 36, NV_WRITE);
    if (!hash_policy_bytes(ctx, branch, sizeof(branch), entry->write_policy_digest))
        return false;
    put32(branch + 36, NV_WRITE_LOCK);
    if (!hash_policy_bytes(ctx, branch, sizeof(branch), entry->lock_policy_digest))
        return false;

    put32(alternatives + 32, POLICY_OR);
    memcpy(alternatives + 36, entry->write_policy_digest, 32);
    memcpy(alternatives + 68, entry->lock_policy_digest, 32);
    return hash_policy_bytes(ctx, alternatives, sizeof(alternatives), entry->policy_digest);
}

static bool policy_session(const struct awai_tpm_nv_rollback *ctx,
                           const struct awai_tpm_nv_location *entry, uint32_t op, uint32_t *session) {
    uint8_t start[59] = {0}, pcr[58] = {0}, code[18], alternatives[86], query[14], response[128];
    if (!awai_tpm_get_random(ctx, start + 20, 32))
        return false;
    put32(start + 10, 0x40000007); /* TPM_RH_NULL, no salt or bind. */
    put32(start + 14, 0x40000007);
    put16(start + 18, 32);
    start[54] = 1; /* TPM_SE_POLICY. */
    put16(start + 55, 0x0010); /* TPM_ALG_NULL. */
    put16(start + 57, SHA256);
    if (!execute(ctx, NO_SESSIONS, 0x176, start, sizeof(start), response)
        || get32(response + 2) != 48 || get16(response + 14) != 32)
        return false;
    *session = get32(response + 10);
    put32(pcr + 10, *session);
    put16(pcr + 14, 32);
    for (size_t i = 0; i < 32; ++i)
        pcr[16 + i] = ctx->pcr_digest[i];
    put32(pcr + 48, 1);
    put16(pcr + 52, SHA256);
    pcr[54] = 3;
    for (size_t i = 0; i < 3; ++i)
        pcr[55 + i] = ctx->pcr_select[i];
    put32(code + 10, *session);
    put32(code + 14, op);
    put32(alternatives + 10, *session);
    put32(alternatives + 14, 2);
    put16(alternatives + 18, 32);
    put16(alternatives + 52, 32);
    for (size_t i = 0; i < 32; ++i) {
        alternatives[20 + i] = entry->write_policy_digest[i];
        alternatives[54 + i] = entry->lock_policy_digest[i];
    }
    put32(query + 10, *session);
    if (execute(ctx, NO_SESSIONS, 0x17f, pcr, sizeof(pcr), response)
        && execute(ctx, NO_SESSIONS, 0x16c, code, sizeof(code), response)
        && execute(ctx, NO_SESSIONS, 0x171, alternatives, sizeof(alternatives), response)
        && execute(ctx, NO_SESSIONS, 0x189, query, sizeof(query), response)
        && get32(response + 2) == 44 && get16(response + 10) == 32
        && equal(response + 12, entry->policy_digest, 32))
        return true;
    flush(ctx, *session);
    return false;
}

static void nv_auth(uint8_t *command, uint32_t index, uint32_t session) {
    put32(command + 10, index);
    put32(command + 14, index);
    put32(command + 18, 9);
    put32(command + 22, session);
    put32(command + 26, 0);
    command[30] = 0;
}

static bool nv_modify(const struct awai_tpm_nv_rollback *ctx, uint32_t session,
                      uint32_t op, uint8_t *command, size_t size) {
    uint8_t response[128];
    if (execute(ctx, SESSIONS, op, command, size, response)
        && get32(response + 2) == 51 && get32(response + 10) == 0
        && get16(response + 14) == 32 && response[48] == 0 && get16(response + 49) == 0)
        return true;
    flush(ctx, session);
    return false;
}

static bool read_nv(const struct awai_tpm_nv_rollback *ctx,
                    const struct awai_tpm_nv_location *entry, uint8_t *value, uint16_t size) {
    uint8_t command[35], response[128];
    nv_auth(command, entry->nv_index, PASSWORD_SESSION);
    put16(command + 31, size);
    put16(command + 33, 0);
    if (!execute(ctx, SESSIONS, 0x14e, command, sizeof(command), response)
        || get32(response + 2) != 21u + size || get32(response + 10) != 2u + size
        || get16(response + 14) != size)
        return false;
    memcpy(value, response + 16, size);
    return true;
}

bool awai_tpm_nv_read(void *context, unsigned location, uint64_t *value) {
    const struct awai_tpm_nv_rollback *ctx = context;
    const struct awai_tpm_nv_location *entry = find_location(ctx, location);
    uint8_t bytes[8];
    uint32_t attributes;
    if (!value || !entry || !public_matches(ctx, entry, sizeof(bytes), &attributes)
        || !(attributes & NV_WRITTEN) || !read_nv(ctx, entry, bytes, sizeof(bytes)))
        return false;
    *value = (uint64_t)get32(bytes) << 32 | get32(bytes + 4);
    return true;
}

static bool write_nv(const struct awai_tpm_nv_rollback *ctx,
                     const struct awai_tpm_nv_location *entry, const uint8_t *value, uint16_t size) {
    uint32_t session, attributes;
    uint8_t command[35 + VERITY_NV_SIZE], after[VERITY_NV_SIZE];
    if (size > sizeof(after) || !public_matches(ctx, entry, size, &attributes)
        || (attributes & NV_WRITE_LOCKED) || !policy_session(ctx, entry, NV_WRITE, &session))
        return false;
    nv_auth(command, entry->nv_index, session);
    put16(command + 31, size);
    memcpy(command + 33, value, size);
    put16(command + 33 + size, 0);
    return nv_modify(ctx, session, NV_WRITE, command, 35u + size)
        && read_nv(ctx, entry, after, size) && equal(after, value, size);
}

static bool write_value(const struct awai_tpm_nv_rollback *ctx,
                        const struct awai_tpm_nv_location *entry, uint64_t value) {
    uint8_t bytes[8];
    put32(bytes, (uint32_t)(value >> 32));
    put32(bytes + 4, (uint32_t)value);
    return write_nv(ctx, entry, bytes, sizeof(bytes));
}

static bool verity_public(const struct awai_tpm_nv_rollback *ctx, uint32_t *attributes) {
    if (!find_location(ctx, 0) || !ctx->managed_verity
        || (ctx->managed_verity->nv_index >> 24) != 1)
        return false;
    for (size_t i = 0; i < ctx->location_count; ++i)
        if (ctx->locations[i].nv_index == ctx->managed_verity->nv_index)
            return false;
    return public_matches(ctx, ctx->managed_verity, VERITY_NV_SIZE, attributes);
}

bool awai_tpm_nv_read_verity(const struct awai_tpm_nv_rollback *ctx, uint8_t digest[32], size_t *size) {
    uint8_t bytes[VERITY_NV_SIZE];
    static const uint8_t empty_digest[32] = {0};
    uint32_t attributes;
    if (!size || !verity_public(ctx, &attributes) || !(attributes & NV_WRITTEN)
        || !read_nv(ctx, ctx->managed_verity, bytes, sizeof(bytes))
        || bytes[0] > 1 || (!bytes[0] && !equal(bytes + 1, empty_digest, 32)))
        return false;
    if (bytes[0] && digest)
        memcpy(digest, bytes + 1, 32);
    *size = bytes[0] ? 32 : 0;
    return true;
}

bool awai_tpm_nv_write_verity(const struct awai_tpm_nv_rollback *ctx, const uint8_t *digest, size_t size) {
    uint8_t bytes[VERITY_NV_SIZE] = {0};
    uint32_t attributes;
    if ((size && (size != 32 || !digest)) || !verity_public(ctx, &attributes)
        || !(attributes & NV_WRITTEN))
        return false;
    if (size) {
        bytes[0] = 1;
        memcpy(bytes + 1, digest, size);
    }
    return write_nv(ctx, ctx->managed_verity, bytes, sizeof(bytes));
}

bool awai_tpm_nv_advance(void *context, unsigned location, uint64_t expected, uint64_t value) {
    const struct awai_tpm_nv_rollback *ctx = context;
    const struct awai_tpm_nv_location *entry = find_location(ctx, location);
    uint64_t before;
    return entry && value > expected && awai_tpm_nv_read(context, location, &before)
        && before == expected && write_value(ctx, entry, value);
}

static bool initialize_values(const struct awai_tpm_nv_rollback *ctx,
                              const struct awai_tpm_nv_initial_value *values, size_t count,
                              const uint8_t verity_value[VERITY_NV_SIZE]) {
    if (!values || !find_location(ctx, 0) || count != ctx->location_count)
        return false;
    uint32_t verity_attributes = 0;
    if (ctx->managed_verity) {
        uint8_t existing[VERITY_NV_SIZE];
        if (!verity_public(ctx, &verity_attributes) || (verity_attributes & NV_WRITE_LOCKED)
            || ((verity_attributes & NV_WRITTEN)
                && (!read_nv(ctx, ctx->managed_verity, existing, sizeof(existing))
                    || !equal(existing, verity_value, sizeof(existing)))))
            return false;
    }
    /* Inspect the entire plan before writing. If power fails after one
     * index is initialized, only an exact replay can finish the rest. */
    for (size_t i = 0; i < count; ++i) {
        for (size_t j = 0; j < i; ++j)
            if (values[i].location == values[j].location)
                return false;
        const struct awai_tpm_nv_location *entry = find_location(ctx, values[i].location);
        uint32_t attributes;
        if (!entry || !public_matches(ctx, entry, 8, &attributes) || (attributes & NV_WRITE_LOCKED))
            return false;
        if (attributes & NV_WRITTEN) {
            uint64_t current;
            if (!awai_tpm_nv_read((void *)ctx, values[i].location, &current) || current != values[i].value)
                return false;
        }
    }
    for (size_t i = 0; i < count; ++i) {
        const struct awai_tpm_nv_location *entry = find_location(ctx, values[i].location);
        uint32_t attributes;
        if (!public_matches(ctx, entry, 8, &attributes) || (attributes & NV_WRITE_LOCKED))
            return false;
        if (attributes & NV_WRITTEN) {
            uint64_t current;
            if (!awai_tpm_nv_read((void *)ctx, values[i].location, &current) || current != values[i].value)
                return false;
        } else if (!write_value(ctx, entry, values[i].value)) {
            return false;
        }
    }
    return !ctx->managed_verity || (verity_attributes & NV_WRITTEN)
        || write_nv(ctx, ctx->managed_verity, verity_value, VERITY_NV_SIZE);
}

bool awai_tpm_nv_initialize(const struct awai_tpm_nv_rollback *ctx,
                            const struct awai_tpm_nv_initial_value *values, size_t count) {
    const uint8_t empty_verity[VERITY_NV_SIZE] = {0};
    return initialize_values(ctx, values, count, empty_verity);
}

enum factory_nv_status { FACTORY_NV_REJECTED, FACTORY_NV_ABSENT, FACTORY_NV_MATCHES };

static enum factory_nv_status inspect_factory_index(const struct awai_tpm_nv_rollback *ctx,
                                                     const struct awai_tpm_nv_location *entry,
                                                     uint16_t size) {
    uint32_t attributes;
    if (public_matches(ctx, entry, size, &attributes))
        return FACTORY_NV_MATCHES;

    /* NV_ReadPublic returned TPM_RC_HANDLE for its first handle only when
     * this index is absent. A mismatched definition cannot be replaced. */
    uint8_t command[14], response[128] = {0};
    put16(command, NO_SESSIONS);
    put32(command + 2, sizeof(command));
    put32(command + 6, 0x169);
    put32(command + 10, entry->nv_index);
    return ctx->submit(ctx->transport, command, sizeof(command), response, sizeof(response))
        && get16(response) == NO_SESSIONS && get32(response + 2) == 10
        && get32(response + 6) == 0x18b ? FACTORY_NV_ABSENT : FACTORY_NV_REJECTED;
}

static bool define_factory_index(const struct awai_tpm_nv_rollback *ctx,
                                  const struct awai_tpm_nv_location *entry, uint16_t size) {
    uint8_t command[77] = {0}, response[128];
    put32(command + 10, 0x40000001); /* TPM_RH_OWNER. */
    put32(command + 14, 9);
    put32(command + 18, PASSWORD_SESSION);
    /* Empty owner authorization and empty index authorization. TPM
     * authorization failures stay fatal and no owner credentials are stored. */
    put16(command + 29, 46);
    put32(command + 31, entry->nv_index);
    put16(command + 35, SHA256);
    put32(command + 37, NV_INITIAL_ATTRIBUTES);
    put16(command + 41, 32);
    memcpy(command + 43, entry->policy_digest, 32);
    put16(command + 75, size);
    uint32_t attributes;
    return execute(ctx, SESSIONS, 0x12a, command, sizeof(command), response)
        && get32(response + 2) == 19 && get32(response + 10) == 0
        && public_matches(ctx, entry, size, &attributes) && attributes == NV_INITIAL_ATTRIBUTES;
}

static bool prepare_factory_indexes(const struct awai_tpm_nv_rollback *ctx,
                                     const struct awai_tpm_nv_location *root,
                                     const struct awai_tpm_nv_location *verity) {
    enum factory_nv_status root_state = inspect_factory_index(ctx, root, 8);
    enum factory_nv_status verity_state = inspect_factory_index(ctx, verity, VERITY_NV_SIZE);
    if (root_state == FACTORY_NV_REJECTED || verity_state == FACTORY_NV_REJECTED)
        return false;
    return (root_state == FACTORY_NV_MATCHES || define_factory_index(ctx, root, 8))
        && (verity_state == FACTORY_NV_MATCHES || define_factory_index(ctx, verity, VERITY_NV_SIZE));
}

static bool attach_enrolled_policy(struct awai_tpm_nv_rollback *ctx,
                                  struct awai_tpm_nv_enrolled_policy *profile, bool commission) {
    if (!ctx || !ctx->submit || !profile || !profile->minimum_root_value
        || (profile->root_index >> 24) != 1 || (profile->verity_index >> 24) != 1
        || profile->root_index == profile->verity_index)
        return false;

    struct awai_tpm_nv_rollback candidate = *ctx;
    struct awai_tpm_nv_location root = {.nv_index = profile->root_index};
    if (!derive_boot_policy(&candidate, &root, profile->bind_gbl_epoch))
        return false;
    struct awai_tpm_nv_location verity = root;
    verity.nv_index = profile->verity_index;
    candidate.locations = &root;
    candidate.location_count = 1;
    candidate.managed_verity = &verity;
    if (commission) {
        if (profile->define_factory_indexes && !prepare_factory_indexes(&candidate, &root, &verity))
            return false;
        uint32_t root_attributes, verity_attributes;
        const struct awai_tpm_nv_initial_value initial = {0, profile->minimum_root_value};
        if (!public_matches(&candidate, &root, 8, &root_attributes)
            || !verity_public(&candidate, &verity_attributes)
            || (root_attributes & verity_attributes & NV_WRITTEN)
            || !awai_tpm_nv_initialize(&candidate, &initial, 1))
            return false;
    }

    uint64_t value;
    if (!awai_tpm_nv_ready(&candidate, NULL, 0) || !awai_tpm_nv_read(&candidate, 0, &value)
        || value < profile->minimum_root_value)
        return false;

    profile->root = root;
    profile->verity = verity;
    candidate.locations = &profile->root;
    candidate.managed_verity = &profile->verity;
    *ctx = candidate;
    return true;
}

bool awai_tpm_nv_attach_enrolled_policy(struct awai_tpm_nv_rollback *ctx,
                                        struct awai_tpm_nv_enrolled_policy *profile) {
    return attach_enrolled_policy(ctx, profile, false);
}

bool awai_tpm_nv_commission_enrolled_policy(struct awai_tpm_nv_rollback *ctx,
                                            struct awai_tpm_nv_enrolled_policy *profile) {
    return attach_enrolled_policy(ctx, profile, true);
}

bool awai_tpm_nv_migrate_enrolled_policy(struct awai_tpm_nv_rollback *ctx,
                                        struct awai_tpm_nv_enrolled_policy *profile,
                                        const struct awai_tpm_nv_migration *source) {
    if (!ctx || !ctx->submit || !profile || !source || !profile->minimum_root_value
        || (profile->root_index >> 24) != 1 || (profile->verity_index >> 24) != 1
        || (source->root_index >> 24) != 1 || (source->verity_index >> 24) != 1
        || profile->root_index == profile->verity_index || source->root_index == source->verity_index
        || profile->root_index == source->root_index || profile->root_index == source->verity_index
        || profile->verity_index == source->root_index || profile->verity_index == source->verity_index)
        return false;

    struct awai_tpm_nv_location old_root = {.nv_index = source->root_index};
    memcpy(old_root.policy_digest, source->policy_digest, 32);
    struct awai_tpm_nv_location old_verity = old_root;
    old_verity.nv_index = source->verity_index;
    uint8_t root_value[8], verity_value[VERITY_NV_SIZE];
    uint32_t attributes;
    if (!public_matches(ctx, &old_root, sizeof(root_value), &attributes) || !(attributes & NV_WRITTEN)
        || !public_matches(ctx, &old_verity, sizeof(verity_value), &attributes) || !(attributes & NV_WRITTEN)
        || !read_nv(ctx, &old_root, root_value, sizeof(root_value))
        || !read_nv(ctx, &old_verity, verity_value, sizeof(verity_value))
        || verity_value[0] > 1)
        return false;
    const uint8_t empty[VERITY_NV_SIZE] = {0};
    if (!verity_value[0] && !equal(verity_value, empty, sizeof(empty)))
        return false;
    uint64_t floor = (uint64_t)get32(root_value) << 32 | get32(root_value + 4);
    if (floor < profile->minimum_root_value)
        return false;

    struct awai_tpm_nv_rollback candidate = *ctx;
    struct awai_tpm_nv_location root = {.nv_index = profile->root_index};
    if (!derive_boot_policy(&candidate, &root, profile->bind_gbl_epoch))
        return false;
    struct awai_tpm_nv_location verity = root;
    verity.nv_index = profile->verity_index;
    candidate.locations = &root;
    candidate.location_count = 1;
    candidate.managed_verity = &verity;
    const struct awai_tpm_nv_initial_value initial = {0, floor};
    if (!prepare_factory_indexes(&candidate, &root, &verity)
        || !initialize_values(&candidate, &initial, 1, verity_value))
        return false;
    return awai_tpm_nv_attach_enrolled_policy(ctx, profile);
}

static bool location_ready(const struct awai_tpm_nv_rollback *ctx, unsigned location) {
    const struct awai_tpm_nv_location *entry = find_location(ctx, location);
    uint32_t session;
    uint32_t attributes;
    uint64_t value;
    if (!entry || !public_matches(ctx, entry, 8, &attributes) || attributes != (NV_INITIAL_ATTRIBUTES | NV_WRITTEN)
        || !awai_tpm_nv_read((void *)ctx, location, &value)
        || !policy_session(ctx, entry, NV_WRITE, &session) || !flush(ctx, session)
        || !policy_session(ctx, entry, NV_WRITE_LOCK, &session))
        return false;
    return flush(ctx, session);
}

static bool verity_ready(const struct awai_tpm_nv_rollback *ctx) {
    uint32_t attributes, session;
    size_t size;
    return verity_public(ctx, &attributes) && attributes == (NV_INITIAL_ATTRIBUTES | NV_WRITTEN)
        && awai_tpm_nv_read_verity(ctx, NULL, &size)
        && policy_session(ctx, ctx->managed_verity, NV_WRITE, &session) && flush(ctx, session)
        && policy_session(ctx, ctx->managed_verity, NV_WRITE_LOCK, &session) && flush(ctx, session);
}

bool awai_tpm_nv_ready(const void *context, const unsigned *locations, size_t count) {
    const struct awai_tpm_nv_rollback *ctx = context;
    if ((count && !locations) || !location_ready(ctx, 0)
        || (ctx->managed_verity && !verity_ready(ctx)))
        return false;
    for (size_t i = 0; i < count; ++i)
        if (locations[i] != 0 && !location_ready(ctx, locations[i]))
            return false;
    return true;
}

static bool lock_nv(const struct awai_tpm_nv_rollback *ctx,
                    const struct awai_tpm_nv_location *entry, uint16_t size) {
    uint32_t attributes, session;
    uint8_t command[31];
    if (!public_matches(ctx, entry, size, &attributes) || !(attributes & NV_WRITTEN))
        return false;
    if (attributes & NV_WRITE_LOCKED)
        return true;
    if (!policy_session(ctx, entry, NV_WRITE_LOCK, &session))
        return false;
    nv_auth(command, entry->nv_index, session);
    return nv_modify(ctx, session, NV_WRITE_LOCK, command, sizeof(command))
        && public_matches(ctx, entry, size, &attributes) && (attributes & NV_WRITE_LOCKED);
}

bool awai_tpm_nv_close_writer(const struct awai_tpm_nv_rollback *ctx) {
    if (!find_location(ctx, 0))
        return false;
    uint32_t attributes;
    if (ctx->managed_verity && !verity_public(ctx, &attributes))
        return false;
    for (size_t i = 0; i < ctx->location_count; ++i) {
        const struct awai_tpm_nv_location *entry = &ctx->locations[i];
        if (find_location(ctx, entry->avb_location) != entry || !lock_nv(ctx, entry, 8))
            return false;
    }
    return !ctx->managed_verity || lock_nv(ctx, ctx->managed_verity, VERITY_NV_SIZE);
}
