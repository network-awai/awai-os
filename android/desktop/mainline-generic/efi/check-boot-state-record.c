/* SPDX-License-Identifier: Apache-2.0 */
#include "boot-state-record.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

struct disk {
    uint8_t stable[AWAI_STATE_BYTES];
    uint8_t cached[AWAI_STATE_BYTES];
    unsigned event;
    unsigned stop_at;
    bool fenced;
    bool ordered;
};

static bool read_block(void *context, size_t offset, void *block) {
    struct disk *disk = context;
    assert(offset < AWAI_STATE_BYTES && offset % AWAI_STATE_BLOCK == 0);
    memcpy(block, disk->cached + offset, AWAI_STATE_BLOCK);
    return true;
}

static bool write_block(void *context, size_t offset, const void *block) {
    struct disk *disk = context;
    assert(offset < AWAI_STATE_BYTES && offset % AWAI_STATE_BLOCK == 0);
    memcpy(disk->cached + offset, block, AWAI_STATE_BLOCK);
    return ++disk->event != disk->stop_at;
}

static bool flush(void *context) {
    struct disk *disk = context;
    memcpy(disk->stable, disk->cached, sizeof(disk->stable));
    return ++disk->event != disk->stop_at;
}

static void restart(struct disk *disk) {
    memcpy(disk->cached, disk->stable, sizeof(disk->cached));
    disk->event = disk->stop_at = 0;
}

static bool fenced(void *context) {
    return ((struct disk *)context)->fenced;
}

static bool ordered(void *context) {
    return ((struct disk *)context)->ordered;
}

int main(void) {
    static const char a[AWAI_SHARED_PERSIST_ENV_BYTES] = "slot=a";
    static const char b[AWAI_SHARED_PERSIST_ENV_BYTES] = "slot=b";
    const struct awai_shared_operation_id id = {{7}};
    for (unsigned interruption = 0; interruption < 5; ++interruption) {
        struct disk disk = {0};
        struct awai_state_backend backend = {
            .io = {&disk, read_block, write_block, flush},
            .media = &disk, .state_partition = disk.stable,
            .legacy_writers_fenced = fenced, .durable_ordering_proven = ordered,
        };
        struct awai_shared_persist shared;
        const struct awai_state_io *io = &backend.io;
        assert(awai_state_bind(&backend, &shared));
        assert(!awai_shared_persist_ready(&shared, &disk));
        disk.fenced = disk.ordered = true;
        assert(awai_shared_persist_ready(&shared, &disk));
        assert(!awai_shared_persist_ready(&shared, disk.cached));
        struct awai_shared_snapshot first, current;
        assert(!awai_state_read(io, &first));
        assert(awai_state_initialize(io, a) == AWAI_SHARED_COMMITTED);
        assert(awai_state_initialize(io, b) == AWAI_SHARED_REJECTED);
        assert(awai_shared_persist_read(&shared, &disk, &first) && first.generation == 1);
        restart(&disk);
        disk.stop_at = interruption;
        enum awai_shared_commit_result result = awai_shared_persist_commit(&shared, &disk, &id, &first, b);
        assert(result == (interruption ? AWAI_SHARED_UNCONFIRMED : AWAI_SHARED_COMMITTED));
        restart(&disk);
        assert(awai_state_read(io, &current));
        bool new_state = interruption == 0 || interruption == 4;
        assert(current.generation == (new_state ? 2u : 1u));
        assert(!memcmp(current.env, new_state ? b : a, sizeof(current.env)));
        assert(awai_state_commit(io, &id, &first, b) == AWAI_SHARED_COMMITTED);
        assert(awai_state_read(io, &current) && current.generation == 2);
        struct awai_shared_snapshot forged = first;
        forged.env[0] = 'x';
        unsigned before = disk.event;
        assert(awai_state_commit(io, &id, &forged, b) == AWAI_SHARED_REJECTED);
        assert(awai_state_commit(io, &id, &first, a) == AWAI_SHARED_REJECTED);
        assert(disk.event == before);
        /* A torn new record cannot invalidate the intact old record. */
        disk.stable[2 * AWAI_STATE_BLOCK + 64] ^= 1;
        restart(&disk);
        assert(awai_state_read(io, &current) && current.generation == 1);
        assert(!memcmp(current.env, a, sizeof(current.env)));
    }
    puts("Shared boot-state record passed four interruption points and exact replay checks");
    return 0;
}
