#ifndef AWAI_SHARED_PERSIST_HAL_H
#define AWAI_SHARED_PERSIST_HAL_H

#include "shared-persist.h"
#include <algorithm>
#include <string>
#include <utility>

/* The platform supplies an independently selected media identity together
 * with the shared backend. Failure never falls back to the legacy file. */
template <typename Map, typename Parse>
bool awai_hal_load_committed(const awai_shared_persist *shared, const void *media,
                             Map *out, Parse parse)
{
    awai_shared_snapshot snapshot{};
    if (!out || !awai_shared_persist_read(shared, media, &snapshot) || !snapshot.generation)
        return false;
    Map parsed;
    if (!parse(std::string(snapshot.env, sizeof(snapshot.env)), &parsed))
        return false;
    *out = std::move(parsed);
    return true;
}

/* Re-issue only the identical request. A read by itself does not prove
 * which caller committed an otherwise identical projection. */
inline bool awai_hal_commit_confirmed(const awai_shared_persist *shared, const void *media,
                                      const awai_shared_operation_id &id,
                                      const awai_shared_snapshot &expected,
                                      const std::string &replacement)
{
    if (std::all_of(id.bytes, id.bytes + sizeof(id.bytes), [](uint8_t byte) { return byte == 0; })
        || !expected.generation || expected.generation == UINT64_MAX
        || replacement.size() != AWAI_SHARED_PERSIST_ENV_BYTES)
        return false;

    auto result = awai_shared_persist_commit(shared, media, &id, &expected, replacement.data());
    awai_shared_snapshot current{};
    if (result == AWAI_SHARED_UNCONFIRMED) {
        if (!awai_shared_persist_read(shared, media, &current))
            return false;
        result = awai_shared_persist_commit(shared, media, &id, &expected, replacement.data());
    }
    return result == AWAI_SHARED_COMMITTED
        && awai_shared_persist_read(shared, media, &current)
        && current.generation == expected.generation + 1
        && replacement.compare(0, replacement.size(), current.env, sizeof(current.env)) == 0;
}

#endif
