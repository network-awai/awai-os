#ifndef AWAI_SHARED_PERSIST_H
#define AWAI_SHARED_PERSIST_H

#include <stdbool.h>
#include <stdint.h>

/* The consumer-facing ABI projects a committed record as the existing
 * 1024-byte GRUB environment. Generation and operation receipts belong to
 * the transaction, not to the GRUB file. This declares no on-disk format. */
#define AWAI_SHARED_PERSIST_ABI 1
#define AWAI_SHARED_PERSIST_ENV_BYTES 1024

struct awai_shared_snapshot {
    uint64_t generation;
    char env[AWAI_SHARED_PERSIST_ENV_BYTES];
};

struct awai_shared_operation_id {
    uint8_t bytes[16];
};

enum awai_shared_commit_result {
    AWAI_SHARED_REJECTED,
    AWAI_SHARED_UNCONFIRMED,
    AWAI_SHARED_COMMITTED,
};

struct awai_shared_persist {
    unsigned abi;
    const void *media;
    const void *state_partition;
    void *context;
    bool (*legacy_writers_fenced)(void *context);
    bool (*durable_commit_order_proven)(void *context);
    bool (*read_committed)(void *context, struct awai_shared_snapshot *out);
    /* Commit state and operation receipt together at expected generation + 1. A repeated ID must match
     * the original full request; a stale/conflicting request must not write. */
    enum awai_shared_commit_result (*commit)(
        void *context, const struct awai_shared_operation_id *id,
        const struct awai_shared_snapshot *expected, const char *replacement);
};

static inline bool awai_shared_persist_ready(const struct awai_shared_persist *shared,
                                               const void *selected_media)
{
    return shared && selected_media && shared->media == selected_media
        && shared->abi == AWAI_SHARED_PERSIST_ABI && shared->state_partition
        && shared->legacy_writers_fenced && shared->durable_commit_order_proven
        && shared->read_committed && shared->commit
        && shared->legacy_writers_fenced(shared->context)
        && shared->durable_commit_order_proven(shared->context);
}

static inline bool awai_shared_persist_read(const struct awai_shared_persist *shared,
                                              const void *media, struct awai_shared_snapshot *out)
{
    return out && awai_shared_persist_ready(shared, media)
        && shared->read_committed(shared->context, out);
}

static inline enum awai_shared_commit_result awai_shared_persist_commit(
    const struct awai_shared_persist *shared, const void *media,
    const struct awai_shared_operation_id *id, const struct awai_shared_snapshot *expected,
    const char *replacement)
{
    if (!id || !expected || !replacement || !awai_shared_persist_ready(shared, media))
        return AWAI_SHARED_REJECTED;
    return shared->commit(shared->context, id, expected, replacement);
}

#endif
