/* SPDX-License-Identifier: Apache-2.0 */
#include "boot-state-record.h"
#include <string.h>

static const uint8_t payload_magic[8] = {'A','W','A','I','S','T','0','1'};
static const uint8_t seal_magic[8] = {'A','W','A','I','O','K','0','1'};
_Static_assert(64 + 2 * AWAI_SHARED_PERSIST_ENV_BYTES <= AWAI_STATE_BLOCK,
               "both request environments must fit one payload block");

struct state_record {
    struct awai_shared_snapshot current;
    struct awai_shared_snapshot expected;
    struct awai_shared_operation_id id;
};

static bool is_zero(const void *data, size_t size) {
    const uint8_t *bytes = data;
    for (size_t i = 0; i < size; ++i)
        if (bytes[i])
            return false;
    return true;
}

static uint64_t read_uint(const uint8_t *data, size_t size) {
    uint64_t value = 0;
    for (size_t i = 0; i < size; ++i)
        value = value << 8 | data[i];
    return value;
}

static void write_uint(uint8_t *data, size_t size, uint64_t value) {
    while (size) {
        data[--size] = (uint8_t)value;
        value >>= 8;
    }
}

static uint32_t crc32(const uint8_t *data, size_t size) {
    uint32_t crc = UINT32_MAX;
    for (size_t i = 0; i < size; ++i) {
        crc ^= data[i];
        for (unsigned bit = 0; bit < 8; ++bit)
            crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320u : 0);
    }
    return ~crc;
}

enum slot_state { SLOT_IO_ERROR, SLOT_BLANK, SLOT_INVALID, SLOT_VALID };

static enum slot_state read_slot(const struct awai_state_io *io, unsigned slot,
                                struct state_record *record) {
    uint8_t data[AWAI_STATE_BLOCK], seal[AWAI_STATE_BLOCK];
    size_t offset = slot * 2 * AWAI_STATE_BLOCK;
    if (!io->read(io->context, offset, data) ||
        !io->read(io->context, offset + AWAI_STATE_BLOCK, seal))
        return SLOT_IO_ERROR;
    if (is_zero(data, sizeof(data)) && is_zero(seal, sizeof(seal)))
        return SLOT_BLANK;
    const uint64_t generation = read_uint(data + 8, 8);
    const uint64_t expected = read_uint(data + 16, 8);
    const bool initial = generation == 1;
    if (memcmp(data, payload_magic, sizeof(payload_magic))
        || memcmp(seal, seal_magic, sizeof(seal_magic))
        || !generation || expected != generation - 1
        || read_uint(seal + 8, 8) != generation
        || read_uint(seal + 16, 4) != crc32(data, sizeof(data))
        || read_uint(seal + 20, 4) != crc32(seal, 20)
        || is_zero(data + 24, 16) != initial)
        return SLOT_INVALID;
    record->current.generation = generation;
    record->expected.generation = expected;
    memcpy(record->id.bytes, data + 24, sizeof(record->id.bytes));
    memcpy(record->current.env, data + 64, sizeof(record->current.env));
    memcpy(record->expected.env, data + 64 + AWAI_SHARED_PERSIST_ENV_BYTES,
           sizeof(record->expected.env));
    return SLOT_VALID;
}

static bool same_snapshot(const struct awai_shared_snapshot *a,
                          const struct awai_shared_snapshot *b) {
    return a->generation == b->generation && !memcmp(a->env, b->env, sizeof(a->env));
}

/* Return 0/1 for the current record, 2 for virgin storage, -1 for failure. */
static int load(const struct awai_state_io *io, struct state_record records[2]) {
    if (!io || !io->read)
        return -1;
    enum slot_state a = read_slot(io, 0, &records[0]);
    enum slot_state b = read_slot(io, 1, &records[1]);
    if (a == SLOT_IO_ERROR || b == SLOT_IO_ERROR)
        return -1;
    if (a == SLOT_VALID && b == SLOT_VALID) {
        if (records[0].current.generation == records[1].current.generation)
            return -1;
        int latest = records[1].current.generation > records[0].current.generation;
        return same_snapshot(&records[latest].expected, &records[1 - latest].current)
            && memcmp(records[latest].id.bytes, records[1 - latest].id.bytes, 16)
            ? latest : -1;
    }
    if (a == SLOT_VALID)
        return 0;
    if (b == SLOT_VALID)
        return 1;
    return a == SLOT_BLANK && b == SLOT_BLANK ? 2 : -1;
}

bool awai_state_read(const struct awai_state_io *io, struct awai_shared_snapshot *out) {
    struct state_record records[2];
    const int current = load(io, records);
    if (!out || current < 0 || current > 1)
        return false;
    *out = records[current].current;
    return true;
}

static enum awai_shared_commit_result store(const struct awai_state_io *io, unsigned slot,
                                            const struct awai_shared_operation_id *id,
                                            const struct awai_shared_snapshot *expected,
                                            const char *replacement) {
    uint8_t data[AWAI_STATE_BLOCK] = {0}, seal[AWAI_STATE_BLOCK] = {0};
    const uint64_t generation = expected->generation + 1;
    memcpy(data, payload_magic, sizeof(payload_magic));
    write_uint(data + 8, 8, generation);
    write_uint(data + 16, 8, expected->generation);
    memcpy(data + 24, id->bytes, sizeof(id->bytes));
    memcpy(data + 64, replacement, AWAI_SHARED_PERSIST_ENV_BYTES);
    memcpy(data + 64 + AWAI_SHARED_PERSIST_ENV_BYTES, expected->env, sizeof(expected->env));
    memcpy(seal, seal_magic, sizeof(seal_magic));
    write_uint(seal + 8, 8, generation);
    write_uint(seal + 16, 4, crc32(data, sizeof(data)));
    write_uint(seal + 20, 4, crc32(seal, 20));
    const size_t offset = slot * 2 * AWAI_STATE_BLOCK;
    if (!io->write(io->context, offset, data) || !io->flush(io->context)
        || !io->write(io->context, offset + AWAI_STATE_BLOCK, seal) || !io->flush(io->context))
        return AWAI_SHARED_UNCONFIRMED;
    return AWAI_SHARED_COMMITTED;
}

enum awai_shared_commit_result awai_state_initialize(const struct awai_state_io *io,
                                                      const char *environment) {
    struct state_record records[2];
    static const struct awai_shared_snapshot empty;
    static const struct awai_shared_operation_id seed;
    if (!environment || !io || !io->write || !io->flush || load(io, records) != 2)
        return AWAI_SHARED_REJECTED;
    return store(io, 0, &seed, &empty, environment);
}

enum awai_shared_commit_result awai_state_commit(const struct awai_state_io *io,
                                                 const struct awai_shared_operation_id *id,
                                                 const struct awai_shared_snapshot *expected,
                                                 const char *replacement) {
    if (!id || !expected || !expected->generation || expected->generation == UINT64_MAX
        || !replacement || !io || !io->write || !io->flush || is_zero(id->bytes, sizeof(id->bytes)))
        return AWAI_SHARED_REJECTED;
    struct state_record records[2] = {0};
    const int current = load(io, records);
    if (current < 0 || current > 1)
        return AWAI_SHARED_REJECTED;
    for (unsigned i = 0; i < 2; ++i) {
        if (records[i].current.generation && !memcmp(records[i].id.bytes, id->bytes, sizeof(id->bytes))) {
            /* Retry the durability barrier even when the first ack was lost.
             * Cached reads alone are insufficient to confirm a commit. */
            if (!same_snapshot(&records[i].expected, expected) ||
                memcmp(records[i].current.env, replacement, sizeof(records[i].current.env)))
                return AWAI_SHARED_REJECTED;
            return io->flush(io->context) ? AWAI_SHARED_COMMITTED : AWAI_SHARED_UNCONFIRMED;
        }
    }
    if (!same_snapshot(&records[current].current, expected))
        return AWAI_SHARED_REJECTED;
    return store(io, (unsigned)(1 - current), id, expected, replacement);
}

static bool backend_fenced(void *context) {
    struct awai_state_backend *backend = context;
    return backend->legacy_writers_fenced(backend->io.context);
}

static bool backend_ordered(void *context) {
    struct awai_state_backend *backend = context;
    return backend->durable_ordering_proven(backend->io.context);
}

static bool backend_read(void *context, struct awai_shared_snapshot *out) {
    struct awai_state_backend *backend = context;
    return awai_state_read(&backend->io, out);
}

static enum awai_shared_commit_result backend_commit(
    void *context, const struct awai_shared_operation_id *id,
    const struct awai_shared_snapshot *expected, const char *replacement) {
    struct awai_state_backend *backend = context;
    return awai_state_commit(&backend->io, id, expected, replacement);
}

bool awai_state_bind(struct awai_state_backend *backend,
                     struct awai_shared_persist *shared) {
    if (!backend || !shared || !backend->media || !backend->state_partition
        || !backend->io.read || !backend->io.write || !backend->io.flush
        || !backend->legacy_writers_fenced || !backend->durable_ordering_proven)
        return false;
    *shared = (struct awai_shared_persist){
        .abi = AWAI_SHARED_PERSIST_ABI,
        .media = backend->media,
        .state_partition = backend->state_partition,
        .context = backend,
        .legacy_writers_fenced = backend_fenced,
        .durable_commit_order_proven = backend_ordered,
        .read_committed = backend_read,
        .commit = backend_commit,
    };
    return true;
}
