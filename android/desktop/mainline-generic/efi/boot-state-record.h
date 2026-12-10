/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_BOOT_STATE_RECORD_H
#define AWAI_BOOT_STATE_RECORD_H

#include "shared-persist.h"
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

#define AWAI_STATE_BLOCK 4096u
#define AWAI_STATE_BYTES (4u * AWAI_STATE_BLOCK)

/* Offsets are relative to an exclusive, preallocated, 4 KiB-aligned region.
 * Callers serialize the entire transaction across writers and must validate
 * media identity, writer fencing and the transport's durable ordering. */
struct awai_state_io {
    void *context;
    bool (*read)(void *context, size_t offset, void *block);
    bool (*write)(void *context, size_t offset, const void *block);
    bool (*flush)(void *context);
};

bool awai_state_read(const struct awai_state_io *io, struct awai_shared_snapshot *out);
enum awai_shared_commit_result awai_state_initialize(const struct awai_state_io *io,
                                                      const char *environment);
enum awai_shared_commit_result awai_state_commit(const struct awai_state_io *io,
                                                 const struct awai_shared_operation_id *id,
                                                 const struct awai_shared_snapshot *expected,
                                                 const char *replacement);

struct awai_state_backend {
    struct awai_state_io io;
    const void *media;
    const void *state_partition;
    bool (*legacy_writers_fenced)(void *context);
    bool (*durable_ordering_proven)(void *context);
};

bool awai_state_bind(struct awai_state_backend *backend,
                     struct awai_shared_persist *shared);

#ifdef __cplusplus
}
#endif

#endif
