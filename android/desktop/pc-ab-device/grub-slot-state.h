/* Fixed-size GRUB environment used by Awai PC's existing A/B boot control. */
#ifndef AWAI_GRUB_SLOT_STATE_H
#define AWAI_GRUB_SLOT_STATE_H

#include <stdbool.h>
#include <stddef.h>

#define AWAI_GRUBENV_SIZE 1024

struct awai_slot {
    bool bootable;
    bool successful;
    unsigned attempts;
};

struct awai_slot_state {
    unsigned active;
    unsigned current;
    bool no_auto_slot_switch;
    struct awai_slot slot[2];
};

static bool awai_text_equals(const char *text, size_t count, const char *expected)
{
    for (size_t i = 0; i < count; ++i) {
        if (expected[i] == '\0' || text[i] != expected[i])
            return false;
    }
    return expected[count] == '\0';
}

static bool awai_parse_boolean(const char *text, size_t count, bool *value)
{
    if (awai_text_equals(text, count, "true")) {
        *value = true;
        return true;
    }
    if (awai_text_equals(text, count, "false")) {
        *value = false;
        return true;
    }
    return false;
}

static bool awai_read_slot_state(const char *block, size_t size,
                                 struct awai_slot_state *out)
{
    static const char header[] = "# GRUB Environment Block\n";
    static const char *const keys[] = {
        "abootctrl_global_active_slot",
        "abootctrl_global_current_slot",
        "abootctrl_global_no_auto_slot_switch",
        "abootctrl_slot_a_is_bootable",
        "abootctrl_slot_a_is_successful",
        "abootctrl_slot_a_retry_count",
        "abootctrl_slot_b_is_bootable",
        "abootctrl_slot_b_is_successful",
        "abootctrl_slot_b_retry_count",
    };
    const unsigned key_count = sizeof(keys) / sizeof(keys[0]);
    const size_t header_size = sizeof(header) - 1;
    struct awai_slot_state state = {0};
    unsigned seen = 0;

    if (size != AWAI_GRUBENV_SIZE ||
        !awai_text_equals(block, header_size, header))
        return false;

    size_t next = header_size;
    while (next < size) {
        size_t start = next;
        size_t equal = size;
        bool comment = block[start] == '#';

        while (next < size && block[next] != '\n') {
            if (block[next] == '=' && equal == size)
                equal = next;
            ++next;
        }
        if (comment) {
            ++next;
            continue;
        }
        if (next == size || equal >= next || equal == start)
            return false;

        unsigned key = 0;
        while (key < key_count &&
               !awai_text_equals(block + start, equal - start, keys[key]))
            ++key;
        const char *value = block + equal + 1;
        size_t count = next - equal - 1;
        ++next;
        if (key == key_count)
            continue;
        if ((seen & (1u << key)) != 0)
            return false;
        seen |= 1u << key;

        if (key <= 1) {
            if (count != 1 || (value[0] != 'a' && value[0] != 'b'))
                return false;
            if (key == 0)
                state.active = value[0] - 'a';
            else
                state.current = value[0] - 'a';
        } else if (key == 2) {
            if (!awai_parse_boolean(value, count, &state.no_auto_slot_switch))
                return false;
        } else {
            struct awai_slot *slot = &state.slot[(key - 3) / 3];
            switch ((key - 3) % 3) {
            case 0:
                if (!awai_parse_boolean(value, count, &slot->bootable))
                    return false;
                break;
            case 1:
                if (!awai_parse_boolean(value, count, &slot->successful))
                    return false;
                break;
            case 2:
                if (count > 3)
                    return false;
                for (size_t i = 0; i < count; ++i) {
                    if (value[i] != 'X')
                        return false;
                }
                slot->attempts = count;
                break;
            }
        }
    }

    if (seen != (1u << key_count) - 1)
        return false;
    *out = state;
    return true;
}

#endif
