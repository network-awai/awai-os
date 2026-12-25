/* SPDX-License-Identifier: Apache-2.0 */
#include "start-guard.h"
#include "stop-message.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const uint64_t noon = 1798200000;

static struct awai_slot_state slots_of(bool other)
{
    return (struct awai_slot_state){.slot = {{.bootable = true, .successful = true}, {.bootable = other}}};
}

/* Starts `count` times, `gap` seconds apart, and does what the guard says. Returns the start that was stopped, or 0. */
static unsigned loop(struct awai_slot_state *slots, unsigned count, uint64_t gap, bool android_marks_slot, char *seen)
{
    struct awai_start_record record, after;
    for (unsigned i = 1; i <= count; ++i) {
        switch (awai_start_decide(i > 1 ? &record : NULL, noon + i * gap, slots, &after)) {
        case AWAI_START_STOP:
            return i;
        case AWAI_START_OTHER_SLOT:
            slots->active ^= 1;
            slots->slot[slots->active] = (struct awai_slot){.bootable = true};
            break;
        case AWAI_START_NORMAL:
            break;
        }
        record = after;
        if (android_marks_slot)
            slots->slot[slots->active].successful = true;
        seen[i - 1] = (char)('a' + slots->active);
        seen[i] = '\0';
    }
    return 0;
}

static void check_loops(void)
{
    char seen[64];
    struct awai_slot_state slots = slots_of(true);
    assert(loop(&slots, 40, 40, false, seen) == 8 && !strcmp(seen, "aaaaaab"));
    /* a factory image has nothing in the other slot */
    slots = slots_of(false);
    assert(loop(&slots, 40, 40, false, seen) == 7 && !strcmp(seen, "aaaaaa"));
    slots = slots_of(true);
    slots.no_auto_slot_switch = true;
    assert(loop(&slots, 40, 40, false, seen) == 7 && !strcmp(seen, "aaaaaa"));
    /* the other slot has used up its own tries */
    slots = slots_of(true);
    slots.slot[1].attempts = 3;
    assert(loop(&slots, 40, 40, false, seen) == 7);
    /* both slots come far enough for Android to mark them: the slot still changes only once, and it ends */
    slots = slots_of(true);
    assert(loop(&slots, 40, 40, true, seen) == 13 && !strcmp(seen, "aaaaaabbbbbb"));
    slots = slots_of(true);
    slots.active = slots.current = 1;
    slots.slot[1].successful = true;
    assert(loop(&slots, 40, 40, false, seen) == 8 && !strcmp(seen, "bbbbbba"));
    /* restarts that are not quick never count */
    slots = slots_of(true);
    assert(loop(&slots, 40, AWAI_QUICK_SECONDS + 1, false, seen) == 0 && slots.active == 0);
}

static void check_records(void)
{
    const struct awai_slot_state slots = slots_of(true);
    struct awai_start_record after;
    const struct awai_start_record worn = {
        .version = AWAI_START_RECORD_VERSION, .quick = AWAI_QUICK_RESTARTS, .at = noon,
    };
    assert(awai_start_decide(&worn, noon + 1, &slots, &after) == AWAI_START_OTHER_SLOT);
    assert(after.other_tried && after.first_slot == 0 && after.quick == 0 && after.at == noon + 1);
    /* whatever cannot be read or compared starts normally and begins to count again */
    struct awai_start_record odd[4] = {worn, worn, worn, worn};
    odd[0].version = 2;
    odd[1].first_slot = 2;
    odd[2].at = 0;
    odd[3].at = noon + 100;
    for (unsigned i = 0; i < 4; ++i)
        assert(awai_start_decide(&odd[i], noon + 1, &slots, &after) == AWAI_START_NORMAL && after.quick == 0);
    assert(awai_start_decide(&worn, 0, &slots, &after) == AWAI_START_NORMAL && after.at == 0);
    assert(awai_start_decide(NULL, noon, &slots, &after) == AWAI_START_NORMAL && after.at == noon);
    /* one long start clears the count */
    assert(awai_start_decide(&worn, noon + AWAI_QUICK_SECONDS + 1, &slots, &after) == AWAI_START_NORMAL
           && after.quick == 0 && !after.other_tried);
}

static void check_clock(void)
{
    assert(awai_clock_seconds(2026, 12, 25, 12, 0, 0) == noon);
    assert(awai_clock_seconds(2028, 3, 1, 0, 0, 0) - awai_clock_seconds(2028, 2, 28, 0, 0, 0) == 2 * 86400);
    assert(awai_clock_seconds(2027, 1, 1, 0, 0, 0) - awai_clock_seconds(2026, 12, 31, 23, 59, 59) == 1);
    assert(!awai_clock_seconds(0, 0, 0, 0, 0, 0) && !awai_clock_seconds(2026, 13, 1, 0, 0, 0));
}

static void check_picture(void)
{
    size_t total = 0;
    for (size_t i = 0; i < sizeof(awai_stop_runs); ++i)
        total += awai_stop_runs[i];
    assert(total == (size_t)AWAI_STOP_WIDTH * AWAI_STOP_HEIGHT);

    static const uint32_t sizes[][3] = {{800, 600, 800}, {1920, 1080, 2048}, {AWAI_STOP_WIDTH, AWAI_STOP_HEIGHT, AWAI_STOP_WIDTH}};
    for (unsigned i = 0; i < 3; ++i) {
        const uint32_t width = sizes[i][0], height = sizes[i][1], line = sizes[i][2];
        uint32_t *pixels = malloc((size_t)(height + 1) * line * 4);
        memset(pixels, 0x5a, (size_t)(height + 1) * line * 4);
        const struct awai_screen screen = {(uint64_t)(uintptr_t)pixels, width, height, line * 4};
        assert(awai_draw_stop_message(&screen));
        size_t light = 0;
        for (uint32_t y = 0; y <= height; ++y)
            for (uint32_t x = 0; x < line; ++x) {
                const uint32_t p = pixels[(size_t)y * line + x];
                assert(x < width && y < height ? p == 0 || p == 0xffffff : p == 0x5a5a5a5a);
                light += p == 0xffffff;
            }
        assert(light > 5000);
        free(pixels);
    }
    uint32_t one = 7;
    const struct awai_screen small = {(uint64_t)(uintptr_t)&one, 640, 480, 640 * 4};
    assert(!awai_draw_stop_message(&small) && one == 7 && !awai_draw_stop_message(NULL));
}

int main(void)
{
    check_loops();
    check_records();
    check_clock();
    check_picture();
    puts("A loop of quick restarts tries the other slot once and stops; anything unreadable starts normally");
    return 0;
}
