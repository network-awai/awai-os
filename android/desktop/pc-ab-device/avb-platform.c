#include "avb-platform.h"
#include <string.h>

bool awai_boot_get_state(const struct awai_avb_platform *platform, struct awai_slot_state *state)
{
    char block[AWAI_GRUBENV_SIZE];
    return state && platform->read_persist && platform->read_persist(platform->disk, block)
        && awai_read_slot_state(block, sizeof(block), state);
}

bool awai_boot_slot_info(const struct awai_slot_state *state, unsigned slot,
                         struct awai_boot_slot *info)
{
    if (slot > 1 || !info || state->slot[slot].attempts > 3)
        return false;
    const struct awai_slot *entry = &state->slot[slot];
    bool selectable = entry->bootable && (entry->successful || entry->attempts < 3);
    *info = (struct awai_boot_slot){
        .priority = selectable ? (slot == state->active ? 2 : 1) : 0,
        .remaining_tries = entry->bootable ? 3 - entry->attempts : 0,
        .successful = entry->bootable && entry->successful,
    };
    return true;
}

static bool append(char *output, size_t *used, const char *data, size_t size)
{
    if (size > AWAI_GRUBENV_SIZE - *used)
        return false;
    memcpy(output + *used, data, size);
    *used += size;
    return true;
}

enum awai_persist_result awai_boot_update_active(const struct awai_avb_platform *platform,
                                                  unsigned slot)
{
    char before[AWAI_GRUBENV_SIZE], after[AWAI_GRUBENV_SIZE];
    struct awai_slot_state state;
    if (!platform || slot > 1 || !platform->read_persist || !platform->replace_persist
        || !platform->read_persist(platform->disk, before)
        || !awai_read_slot_state(before, sizeof(before), &state))
        return AWAI_PERSIST_REJECTED;

    char bootable[] = "abootctrl_slot_a_is_bootable";
    char successful[] = "abootctrl_slot_a_is_successful";
    char retries[] = "abootctrl_slot_a_retry_count";
    const char suffix = 'a' + slot;
    bootable[15] = successful[15] = retries[15] = suffix;
    bool merge_none = false;
    size_t used = 0;
    const char *cursor = before;
    const char *end = before + sizeof(before);
    while (cursor < end) {
        const char *newline = memchr(cursor, '\n', end - cursor);
        if (!newline) {
            /* GRUB pads the remainder with hashes. Preserve complete lines. */
            while (cursor < end && *cursor == '#')
                ++cursor;
            if (cursor != end)
                return AWAI_PERSIST_REJECTED;
            break;
        }
        const char *equal = memchr(cursor, '=', newline - cursor);
        const char *value = NULL;
        size_t value_length = 0;
        if (equal) {
            size_t key_length = equal - cursor;
            if (awai_text_equals(cursor, key_length, "abootctrl_global_snapshot_merge_status")) {
                if (merge_none || !awai_text_equals(equal + 1, newline - equal - 1, "none"))
                    return AWAI_PERSIST_REJECTED;
                merge_none = true;
            } else if (awai_text_equals(cursor, key_length, "abootctrl_global_active_slot")) {
                value = &suffix;
                value_length = 1;
            } else if (awai_text_equals(cursor, key_length, bootable)) {
                value = "true";
                value_length = 4;
            } else if (awai_text_equals(cursor, key_length, successful)) {
                value = "false";
                value_length = 5;
            } else if (awai_text_equals(cursor, key_length, retries)) {
                value = "";
            }
        }
        if (value) {
            if (!append(after, &used, cursor, equal + 1 - cursor)
                || !append(after, &used, value, value_length)
                || !append(after, &used, "\n", 1))
                return AWAI_PERSIST_REJECTED;
        } else if (!append(after, &used, cursor, newline + 1 - cursor)) {
            return AWAI_PERSIST_REJECTED;
        }
        cursor = newline + 1;
    }
    memset(after + used, '#', sizeof(after) - used);
    if (!merge_none || !awai_read_slot_state(after, sizeof(after), &state)
        || state.active != slot || !state.slot[slot].bootable || state.slot[slot].successful
        || state.slot[slot].attempts)
        return AWAI_PERSIST_REJECTED;

    if (!platform->replace_persist(platform->disk, before, after)
        || !platform->read_persist(platform->disk, before)
        || memcmp(before, after, sizeof(after)) != 0)
        return AWAI_PERSIST_UNCONFIRMED;
    return AWAI_PERSIST_COMMITTED;
}

bool awai_boot_set_active(const struct awai_avb_platform *platform, unsigned slot)
{
    return awai_boot_update_active(platform, slot) == AWAI_PERSIST_COMMITTED;
}

bool awai_avb_read(const struct awai_avb_platform *platform, unsigned slot, const char *partition,
                   uint64_t offset, void *data, size_t size)
{
    static const char *const allowed[] = {
        "vbmeta", "boot", "vendor_boot", "odm", "product", "system",
        "system_dlkm", "system_ext", "vendor", "vendor_dlkm",
    };
    if (slot > 1 || !partition || (!data && size) || !platform->partition_size
        || !platform->read_partition)
        return false;
    for (size_t i = 0; i < sizeof(allowed) / sizeof(allowed[0]); ++i) {
        if (strcmp(partition, allowed[i]) != 0)
            continue;
        char name[sizeof("vendor_dlkm_a")];
        size_t length = strlen(allowed[i]);
        memcpy(name, allowed[i], length);
        name[length] = '_';
        name[length + 1] = 'a' + slot;
        name[length + 2] = '\0';
        uint64_t limit;
        return platform->partition_size(platform->disk, name, &limit) && limit
            && offset <= limit && size <= limit - offset
            && (!size || platform->read_partition(platform->disk, name, offset, data, size));
    }
    return false;
}

bool awai_avb_key_matches(const struct awai_avb_platform *platform, const unsigned char *key,
                          size_t size)
{
    if (!key || !platform->expected_key || !size || size != platform->expected_key_size)
        return false;
    unsigned char diff = 0;
    for (size_t i = 0; i < size; ++i)
        diff |= key[i] ^ platform->expected_key[i];
    return diff == 0;
}

bool awai_avb_read_index(const struct awai_avb_platform *platform, unsigned location,
                         uint64_t *value)
{
    return value && platform->read_index && platform->advance_index
        && platform->read_index(platform->rollback, location, value);
}

bool awai_avb_advance_index(const struct awai_avb_platform *platform, unsigned location,
                            uint64_t value)
{
    uint64_t current;
    if (!awai_avb_read_index(platform, location, &current) || value < current)
        return false;
    if (value == current)
        return true;
    return platform->advance_index(platform->rollback, location, current, value)
        && awai_avb_read_index(platform, location, &current) && current >= value;
}
