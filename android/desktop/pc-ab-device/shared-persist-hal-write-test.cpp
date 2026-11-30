#include "shared-persist-hal.h"
#include <cassert>
#include <cstring>

struct Backend {
    awai_shared_snapshot snapshot{1, {}};
    awai_shared_operation_id operation{};
    awai_shared_snapshot expected_snapshot{};
    unsigned writes{};
    bool readable{true};
    bool lose{true};
};

static bool proof(void *) { return true; }

static bool load(void *context, awai_shared_snapshot *out)
{
    const auto &backend = *static_cast<Backend *>(context);
    if (!backend.readable) return false;
    *out = backend.snapshot;
    return true;
}

static awai_shared_commit_result apply(void *context, const awai_shared_operation_id *operation,
                                       const awai_shared_snapshot *expected, const char *replacement)
{
    auto &backend = *static_cast<Backend *>(context);
    if (backend.writes && std::memcmp(&backend.operation, operation, sizeof(*operation)) == 0)
        return expected->generation == backend.expected_snapshot.generation
            && std::memcmp(expected->env, backend.expected_snapshot.env, sizeof(expected->env)) == 0
            && std::memcmp(backend.snapshot.env, replacement, sizeof(backend.snapshot.env)) == 0
            ? AWAI_SHARED_COMMITTED : AWAI_SHARED_REJECTED;
    if (backend.snapshot.generation != expected->generation
        || std::memcmp(backend.snapshot.env, expected->env, sizeof(expected->env)))
        return AWAI_SHARED_REJECTED;
    ++backend.writes;
    backend.operation = *operation;
    backend.expected_snapshot = *expected;
    ++backend.snapshot.generation;
    std::memcpy(backend.snapshot.env, replacement, sizeof(backend.snapshot.env));
    return backend.lose ? AWAI_SHARED_UNCONFIRMED : AWAI_SHARED_COMMITTED;
}

int main()
{
    int media = 0, part = 0;
    Backend backend;
    awai_shared_persist shared{1, &media, &part, &backend, proof, proof, load, apply};
    awai_shared_operation_id id{{1}};
    const auto prior = backend.snapshot;
    const std::string next(AWAI_SHARED_PERSIST_ENV_BYTES, 'x');
    assert(!awai_hal_commit_confirmed(nullptr, &media, id, prior, next));
    assert(awai_hal_commit_confirmed(&shared, &media, id, prior, next));
    assert(awai_hal_commit_confirmed(&shared, &media, id, prior, next));
    assert(backend.writes == 1 && backend.snapshot.generation == 2);
    assert(!awai_hal_commit_confirmed(&shared, &media, id, backend.snapshot, next));
    const awai_shared_operation_id next_id{{2}};
    assert(!awai_hal_commit_confirmed(&shared, &media, next_id, prior, next));
    const auto second = backend.snapshot;
    backend.readable = false;
    assert(!awai_hal_commit_confirmed(&shared, &media, next_id, second, next));
    backend.readable = true;
    assert(awai_hal_commit_confirmed(&shared, &media, next_id, second, next));
    assert(backend.writes == 2 && backend.snapshot.generation == 3);
}
