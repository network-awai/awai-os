/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_START_GUARD_H
#define AWAI_START_GUARD_H

#include "grub-slot-state.h"
#include <stdbool.h>
#include <stdint.h>
#include <uefi/protocols/gbl_efi_boot_control_protocol.h>
#include <uefi/system_table.h>

/* An image that dm-verity cannot repair restarts the PC a few seconds after the kernel starts, for ever, because a slot
 * that once worked no longer uses up its tries (AWAI-3612). The loader is the only part that is certain to run in such
 * a loop, so it counts starts that follow each other quickly. It never loosens a check: it only chooses between the
 * normal verified start, the other slot's verified start, and no start. */

/* Loader to loader. Long enough for firmware that tries the network first. */
#define AWAI_QUICK_SECONDS 300u
/* So many quick restarts in a row are still a normal start. */
#define AWAI_QUICK_RESTARTS 5u
#define AWAI_START_RECORD_VERSION 1u

/* Kept in a boot-services variable, which the operating system can neither read nor change. */
struct awai_start_record {
    uint8_t version;
    uint8_t quick;       /* quick restarts in a row on the present slot */
    uint8_t other_tried; /* the guard has already changed the slot once */
    uint8_t first_slot;  /* the slot in use before that */
    uint32_t reserved;
    uint64_t at;         /* seconds, from the PC's clock */
};

enum awai_start_action {
    AWAI_START_NORMAL,
    AWAI_START_OTHER_SLOT,
    AWAI_START_STOP,
};

/* `before` is NULL without a usable record, `now` 0 without a clock: both mean a normal start, never a stop. */
static inline enum awai_start_action awai_start_decide(const struct awai_start_record *before, uint64_t now,
                                                       const struct awai_slot_state *slots,
                                                       struct awai_start_record *after)
{
    const unsigned active = slots->active;
    *after = (struct awai_start_record){.version = AWAI_START_RECORD_VERSION, .first_slot = (uint8_t)active, .at = now};
    if (!before || before->version != AWAI_START_RECORD_VERSION || before->first_slot > 1 || !now || !before->at
        || now < before->at || now - before->at > AWAI_QUICK_SECONDS)
        return AWAI_START_NORMAL;

    *after = *before;
    after->at = now;
    if (after->quick < UINT8_MAX)
        ++after->quick;
    /* The other slot gets one start. Android marks a slot that works, and then it is counted like any other. */
    if (after->other_tried && !slots->slot[active].successful)
        return AWAI_START_STOP;
    if (after->quick <= AWAI_QUICK_RESTARTS)
        return AWAI_START_NORMAL;
    const struct awai_slot *other = &slots->slot[active ^ 1];
    if (after->other_tried || slots->no_auto_slot_switch || !other->bootable
        || !(other->successful || other->attempts < 3))
        return AWAI_START_STOP;
    after->quick = 0;
    after->other_tried = 1;
    after->first_slot = (uint8_t)active;
    return AWAI_START_OTHER_SLOT;
}

/* Seconds since 1970 of a plausible date, otherwise 0. */
static inline uint64_t awai_clock_seconds(unsigned year, unsigned month, unsigned day, unsigned hour, unsigned minute,
                                          unsigned second)
{
    if (year < 1998 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59
        || second > 59)
        return 0;
    const unsigned y = year - (month <= 2), m = month > 2 ? month - 3 : month + 9;
    const uint64_t days = 365ull * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day - 1 - 719468;
    return days * 86400 + hour * 3600ull + minute * 60ull + second;
}

/* Active 32-bit framebuffer, copied from the firmware's graphics mode. Mirrors `Screen` in efi/src/ops.rs. */
struct awai_screen {
    uint64_t base;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
};

/* Counts this start and chooses the slot. False means: do not start, call awai_efi_stop_start. */
bool awai_efi_start_guard(const EfiSystemTable *system, GblEfiBootControlProtocol *boot);
/* Says on the screen that the PC stays off and what to do next. Enter gives the first slot new tries and restarts. */
void awai_efi_stop_start(const EfiSystemTable *system, GblEfiBootControlProtocol *boot, const struct awai_screen *screen);

/* Black background, white text, centred and enlarged by a whole number. False when the picture does not fit. */
bool awai_draw_stop_message(const struct awai_screen *screen);

#endif
