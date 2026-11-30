#ifndef AWAI_SHARED_PERSIST_HAL_H
#define AWAI_SHARED_PERSIST_HAL_H

#include "shared-persist.h"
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

#endif
