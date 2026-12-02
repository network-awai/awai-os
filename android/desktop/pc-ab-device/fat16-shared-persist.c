/* Host-only synthetic FAT16 backend for the shared persist ABI. See the header. */
#include "fat16-shared-persist.h"

#include <fcntl.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static const char payload_magic[8] = {'A', 'W', 'A', 'I', 'S', 'P', '0', '1'};
static const char commit_magic[8] = {'A', 'W', 'A', 'I', 'C', 'M', 'T', '1'};

uint32_t awai_fat16_crc32(const uint8_t *data, size_t length)
{
    uint32_t crc = 0xffffffffu;
    for (size_t i = 0; i < length; ++i) {
        crc ^= data[i];
        for (int bit = 0; bit < 8; ++bit)
            crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1u)));
    }
    return ~crc;
}

static uint16_t le16(const uint8_t *p) { return (uint16_t)(p[0] | p[1] << 8); }
static uint32_t le32(const uint8_t *p) { return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24; }
static uint64_t le64(const uint8_t *p) { return (uint64_t)le32(p) | (uint64_t)le32(p + 4) << 32; }
static void put32(uint8_t *p, uint32_t v) { for (int i = 0; i < 4; ++i) p[i] = (uint8_t)(v >> (8 * i)); }
static void put64(uint8_t *p, uint64_t v) { for (int i = 0; i < 8; ++i) p[i] = (uint8_t)(v >> (8 * i)); }

static bool read_exact(int fd, off_t offset, void *out, size_t length)
{
    return pread(fd, out, length, offset) == (ssize_t)length;
}

static bool durable_sync(int fd)
{
#ifdef F_FULLFSYNC
    if (fcntl(fd, F_FULLFSYNC) == 0)
        return true;
#endif
    return fsync(fd) == 0;
}

/* Locates a root-directory 8.3 file of exactly one record and requires a
 * single contiguous cluster run that ends the FAT chain. */
static off_t locate_record(int fd, const uint8_t *bpb, const char name[11])
{
    const uint32_t sector = le16(bpb + 11), per_cluster = bpb[13], reserved = le16(bpb + 14);
    const uint32_t fats = bpb[16], roots = le16(bpb + 17), fat_sectors = le16(bpb + 22);
    const uint32_t root_start = reserved + fats * fat_sectors;
    const uint32_t data_start = root_start + (roots * 32 + sector - 1) / sector;
    const uint32_t cluster_bytes = sector * per_cluster;
    for (uint32_t i = 0; i < roots; ++i) {
        uint8_t entry[32];
        if (!read_exact(fd, (off_t)root_start * sector + i * 32, entry, sizeof(entry)) || !entry[0])
            return -1;
        if (entry[0] == 0xe5 || entry[11] == 0x0f || memcmp(entry, name, 11))
            continue;
        uint32_t cluster = le16(entry + 26);
        if (le32(entry + 28) != AWAI_FAT16_RECORD_BYTES || cluster < 2)
            return -1;
        const uint32_t first = cluster;
        for (uint32_t used = cluster_bytes;; used += cluster_bytes) {
            uint8_t next_bytes[2];
            if (!read_exact(fd, (off_t)reserved * sector + cluster * 2, next_bytes, 2))
                return -1;
            const uint16_t next = le16(next_bytes);
            if (used >= AWAI_FAT16_RECORD_BYTES) {
                if (next < 0xfff8)
                    return -1;
                break;
            }
            if (next != cluster + 1)
                return -1; /* fragmented */
            cluster = next;
        }
        return ((off_t)data_start + (off_t)(first - 2) * per_cluster) * sector;
    }
    return -1;
}

int awai_fat16_open(struct awai_fat16_persist *ctx, const char *image,
                    const uint8_t legacy_env[AWAI_SHARED_PERSIST_ENV_BYTES])
{
    memset(ctx, 0, sizeof(*ctx));
    ctx->fd = open(image, O_RDWR);
    if (ctx->fd < 0)
        return -1;
    uint8_t bpb[512];
    if (!read_exact(ctx->fd, 0, bpb, sizeof(bpb)) || le16(bpb + 11) != 512 || !bpb[13]
        || !le16(bpb + 22) || bpb[510] != 0x55 || bpb[511] != 0xaa)
        goto fail;
    const uint32_t total = le16(bpb + 19) ? le16(bpb + 19) : le32(bpb + 32);
    const uint32_t meta = le16(bpb + 14) + bpb[16] * le16(bpb + 22) + (le16(bpb + 17) * 32 + 511) / 512;
    const uint32_t clusters = (total - meta) / bpb[13];
    if (total <= meta || clusters < 4085 || clusters >= 65525)
        goto fail; /* not FAT16 */
    ctx->record[0] = locate_record(ctx->fd, bpb, "AWAIST0 REC");
    ctx->record[1] = locate_record(ctx->fd, bpb, "AWAIST1 REC");
    if (ctx->record[0] < 0 || ctx->record[1] < 0)
        goto fail;
    /* The legacy block is found by content, exactly once and sector aligned,
     * like persist-fat-fault-test.py. It is read only for cutover. */
    off_t size = lseek(ctx->fd, 0, SEEK_END);
    uint8_t *all = malloc((size_t)size);
    if (!all || !read_exact(ctx->fd, 0, all, (size_t)size)) {
        free(all);
        goto fail;
    }
    ctx->legacy_env = -1;
    for (off_t at = 0; at + AWAI_SHARED_PERSIST_ENV_BYTES <= size; at += 512) {
        if (!memcmp(all + at, legacy_env, AWAI_SHARED_PERSIST_ENV_BYTES)) {
            if (ctx->legacy_env >= 0) {
                ctx->legacy_env = -1;
                break;
            }
            ctx->legacy_env = at;
        }
    }
    free(all);
    if (ctx->legacy_env < 0)
        goto fail;
    return 0;
fail:
    close(ctx->fd);
    ctx->fd = -1;
    return -1;
}

void awai_fat16_close(struct awai_fat16_persist *ctx)
{
    if (ctx->fd >= 0)
        close(ctx->fd);
    ctx->fd = -1;
    ctx->queued = 0;
}

struct record {
    bool valid;
    uint64_t generation, expected;
    uint8_t id[16];
    char env[AWAI_SHARED_PERSIST_ENV_BYTES];
};

static bool unbound(const struct awai_fat16_persist *ctx)
{
    return ctx->mode == AWAI_FAT16_MUTANT_UNBOUND_COMMIT;
}

static void parse(const struct awai_fat16_persist *ctx, const uint8_t *raw, struct record *out)
{
    memset(out, 0, sizeof(*out));
    const uint8_t *commit = raw + AWAI_FAT16_PAYLOAD_BYTES;
    if (memcmp(raw, payload_magic, 8) || le32(raw + 8) != AWAI_SHARED_PERSIST_ABI
        || memcmp(commit, commit_magic, 8) || le64(commit + 8) != le64(raw + 16) || !le64(raw + 16))
        return;
    if (!unbound(ctx) && (le32(commit + 16) != awai_fat16_crc32(raw, AWAI_FAT16_PAYLOAD_BYTES)
                          || le32(commit + 20) != awai_fat16_crc32(commit, 20)))
        return;
    out->valid = true;
    out->generation = le64(raw + 16);
    out->expected = le64(raw + 24);
    memcpy(out->id, raw + 32, 16);
    memcpy(out->env, raw + 64, AWAI_SHARED_PERSIST_ENV_BYTES);
}

/* Reads both slots. Returns the index of the current record, 2 when none is
 * committed (legacy state), or -1 when the slots are ambiguous. */
static int load(struct awai_fat16_persist *ctx, struct record slot[2])
{
    for (int i = 0; i < 2; ++i) {
        uint8_t raw[AWAI_FAT16_RECORD_BYTES];
        if (!read_exact(ctx->fd, ctx->record[i], raw, sizeof(raw)))
            return -1;
        parse(ctx, raw, &slot[i]);
    }
    if (slot[0].valid && slot[1].valid) {
        if (slot[0].generation == slot[1].generation)
            return -1;
        return slot[1].generation > slot[0].generation;
    }
    return slot[0].valid ? 0 : slot[1].valid ? 1 : 2;
}

static bool fenced(void *context)
{
    return ((struct awai_fat16_persist *)context)->fenced_writers == AWAI_LEGACY_ALL;
}

static bool ordered(void *context)
{
    /* Only the host queue model is proven here, never a physical medium. */
    return ((struct awai_fat16_persist *)context)->mode == AWAI_FAT16_TRANSACTIONAL;
}

static bool read_committed(void *context, struct awai_shared_snapshot *out)
{
    struct awai_fat16_persist *ctx = context;
    struct record slot[2];
    const int current = load(ctx, slot);
    if (current < 0 || current > 1)
        return false;
    out->generation = slot[current].generation;
    memcpy(out->env, slot[current].env, sizeof(out->env));
    return true;
}

static void enqueue(struct awai_fat16_persist *ctx, off_t offset, const uint8_t *data, size_t length)
{
    struct awai_fat16_write *write = &ctx->queue[ctx->queued++];
    write->offset = offset;
    write->length = length;
    memcpy(write->data, data, length);
}

static bool flush(struct awai_fat16_persist *ctx)
{
    for (size_t i = 0; i < ctx->queued; ++i) {
        const struct awai_fat16_write *w = &ctx->queue[i];
        if (pwrite(ctx->fd, w->data, w->length, w->offset) != (ssize_t)w->length)
            return false;
    }
    ctx->queued = 0;
    return durable_sync(ctx->fd);
}

static bool hit(struct awai_fat16_persist *ctx, enum awai_fat16_point point)
{
    if (ctx->fault != point)
        return false;
    ctx->crashed = 1; /* stop here; the queue holds exactly the unflushed writes */
    return true;
}

static enum awai_shared_commit_result commit(void *context, const struct awai_shared_operation_id *id,
                                             const struct awai_shared_snapshot *expected,
                                             const char *replacement)
{
    struct awai_fat16_persist *ctx = context;
    static const uint8_t zero_id[16];
    if (!memcmp(id->bytes, zero_id, 16) || ctx->queued)
        return AWAI_SHARED_REJECTED;
    struct record slot[2];
    const int current = load(ctx, slot);
    if (current < 0)
        return AWAI_SHARED_REJECTED;

    /* A repeated ID must match the original request in full. */
    for (int i = 0; i < 2; ++i) {
        if (!slot[i].valid || memcmp(slot[i].id, id->bytes, 16))
            continue;
        return slot[i].expected == expected->generation
                && !memcmp(slot[i].env, replacement, AWAI_SHARED_PERSIST_ENV_BYTES)
            ? AWAI_SHARED_COMMITTED : AWAI_SHARED_REJECTED;
    }

    uint64_t generation = 0;
    char env[AWAI_SHARED_PERSIST_ENV_BYTES];
    if (current == 2) {
        if (!read_exact(ctx->fd, ctx->legacy_env, env, sizeof(env)))
            return AWAI_SHARED_REJECTED;
    } else {
        generation = slot[current].generation;
        memcpy(env, slot[current].env, sizeof(env));
    }
    if (expected->generation != generation || generation == UINT64_MAX
        || memcmp(expected->env, env, sizeof(env)))
        return AWAI_SHARED_REJECTED; /* stale or conflicting: no write */

    int target = current == 2 ? 0 : 1 - current;
    if (ctx->mode == AWAI_FAT16_MUTANT_SAME_SLOT && current != 2)
        target = current;

    uint8_t raw[AWAI_FAT16_RECORD_BYTES] = {0};
    memcpy(raw, payload_magic, 8);
    put32(raw + 8, AWAI_SHARED_PERSIST_ABI);
    put64(raw + 16, generation + 1);
    put64(raw + 24, generation);
    memcpy(raw + 32, id->bytes, 16);
    memcpy(raw + 64, replacement, AWAI_SHARED_PERSIST_ENV_BYTES);
    uint8_t *seal = raw + AWAI_FAT16_PAYLOAD_BYTES;
    memcpy(seal, commit_magic, 8);
    put64(seal + 8, generation + 1);
    put32(seal + 16, awai_fat16_crc32(raw, AWAI_FAT16_PAYLOAD_BYTES));
    put32(seal + 20, awai_fat16_crc32(seal, 20));

    const off_t base = ctx->record[target];
    const size_t half = AWAI_FAT16_PAYLOAD_BYTES / 2;
    if (hit(ctx, AWAI_FAT16_BEFORE_ANY_WRITE))
        return AWAI_SHARED_UNCONFIRMED;
    enqueue(ctx, base, raw, half);
    if (hit(ctx, AWAI_FAT16_PAYLOAD_HALF_QUEUED))
        return AWAI_SHARED_UNCONFIRMED;
    enqueue(ctx, base + (off_t)half, raw + half, AWAI_FAT16_PAYLOAD_BYTES - half);
    if (hit(ctx, AWAI_FAT16_PAYLOAD_QUEUED_BEFORE_FLUSH))
        return AWAI_SHARED_UNCONFIRMED;
    if (!unbound(ctx) && !flush(ctx))
        return AWAI_SHARED_UNCONFIRMED;
    if (hit(ctx, AWAI_FAT16_PAYLOAD_FLUSHED_BEFORE_COMMIT))
        return AWAI_SHARED_UNCONFIRMED;
    if (ctx->mode == AWAI_FAT16_FLUSH_ONLY)
        return AWAI_SHARED_UNCONFIRMED; /* flushed, never committed */
    enqueue(ctx, base + AWAI_FAT16_PAYLOAD_BYTES, seal, AWAI_FAT16_RECORD_BYTES - AWAI_FAT16_PAYLOAD_BYTES);
    if (hit(ctx, AWAI_FAT16_COMMIT_QUEUED_BEFORE_FLUSH))
        return AWAI_SHARED_UNCONFIRMED;
    if (!flush(ctx))
        return AWAI_SHARED_UNCONFIRMED;
    if (hit(ctx, AWAI_FAT16_COMMIT_FLUSHED_BEFORE_ACK))
        return AWAI_SHARED_UNCONFIRMED;
    return AWAI_SHARED_COMMITTED;
}

void awai_fat16_bind(struct awai_fat16_persist *ctx, struct awai_shared_persist *shared,
                     const void *media)
{
    shared->abi = AWAI_SHARED_PERSIST_ABI;
    shared->media = media;
    shared->state_partition = &ctx->record[0];
    shared->context = ctx;
    shared->legacy_writers_fenced = fenced;
    shared->durable_commit_order_proven = ordered;
    shared->read_committed = read_committed;
    shared->commit = commit;
}

int awai_fat16_legacy_write(struct awai_fat16_persist *ctx, unsigned writer,
                            const uint8_t env[AWAI_SHARED_PERSIST_ENV_BYTES], size_t length)
{
    if (ctx->fenced_writers & writer)
        return 1; /* guard: refuse without touching the medium */
    if (length > AWAI_SHARED_PERSIST_ENV_BYTES
        || pwrite(ctx->fd, env, length, ctx->legacy_env) != (ssize_t)length)
        return -1;
    return durable_sync(ctx->fd) ? 0 : -1;
}
