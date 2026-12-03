/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_FACTORY_SLOT_STATE_H
#define AWAI_FACTORY_SLOT_STATE_H

#include "grub-slot-state.h"
#include "shared-persist.h"
#include <string.h>

static inline bool awai_factory_snapshot_idle(const char env[AWAI_GRUBENV_SIZE]) {
    static const char key[] = "abootctrl_global_snapshot_merge_status=";
    static const char idle[] = "none";
    const char *end = env + AWAI_GRUBENV_SIZE;
    bool seen = false;
    for (const char *line = env; line < end;) {
        const char *newline = memchr(line, '\n', end - line);
        if (!newline)
            break;
        const size_t length = newline - line;
        if (length >= sizeof(key) - 1 && !memcmp(line, key, sizeof(key) - 1)) {
            if (seen || length != (sizeof(key) - 1) + (sizeof(idle) - 1)
                || memcmp(line + sizeof(key) - 1, idle, sizeof(idle) - 1))
                return false;
            seen = true;
        }
        line = newline + 1;
    }
    return seen;
}

static inline bool awai_factory_slot_state(const char env[AWAI_GRUBENV_SIZE]) {
    struct awai_slot_state state;
    return env && awai_read_slot_state(env, AWAI_GRUBENV_SIZE, &state)
        && awai_factory_snapshot_idle(env)
        && state.active == 0 && state.current == 0 && state.slot[0].bootable
        && !state.slot[0].successful && !state.slot[1].bootable
        && !state.slot[1].successful && state.slot[0].attempts == 0
        && state.slot[1].attempts == 0;
}

static inline bool awai_factory_snapshot_matches(const struct awai_shared_snapshot *snapshot,
                                                 const char expected[AWAI_GRUBENV_SIZE]) {
    return snapshot && expected && snapshot->generation == 1
        && awai_factory_slot_state(snapshot->env)
        && memcmp(snapshot->env, expected, sizeof(snapshot->env)) == 0;
}

#endif
