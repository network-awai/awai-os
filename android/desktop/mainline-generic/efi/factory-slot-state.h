/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_FACTORY_SLOT_STATE_H
#define AWAI_FACTORY_SLOT_STATE_H

#include "grub-slot-state.h"

static inline bool awai_factory_slot_state(const char env[AWAI_GRUBENV_SIZE]) {
    struct awai_slot_state state;
    return env && awai_read_slot_state(env, AWAI_GRUBENV_SIZE, &state)
        && state.active == 0 && state.current == 0 && state.slot[0].bootable
        && !state.slot[0].successful && !state.slot[1].bootable
        && !state.slot[1].successful && state.slot[0].attempts == 0
        && state.slot[1].attempts == 0;
}

#endif
