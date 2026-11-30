#include "gbl-registration.h"
#include <string.h>

const void *awai_gbl_find_persist(const struct awai_gpt_entry *entries, size_t count,
                                  const void *boot_disk)
{
    if (!entries || !boot_disk)
        return NULL;
    const void *selected = NULL;
    for (size_t i = 0; i < count; ++i) {
        const struct awai_gpt_entry *entry = &entries[i];
        if (!entry->linux_data || !entry->name || strcmp(entry->name, "persist") != 0)
            continue;
        /* Never fall through to another disk or select by enumeration order. */
        if (entry->disk != boot_disk || !entry->partition || selected)
            return NULL;
        selected = entry->partition;
    }
    return selected;
}

bool awai_gbl_publish(const struct awai_avb_platform *platform,
                      const struct awai_gbl_registration *registration,
                      const struct awai_gpt_entry *entries, size_t entry_count,
                      const unsigned *chain_locations, size_t count)
{
    static const struct awai_gbl_guid boot_guid = {
        0xd382db1b, 0x9ac2, 0x11f0, {0x84, 0xc7, 0x04, 0x7b, 0xcb, 0xa9, 0x60, 0x19}
    };
    static const struct awai_gbl_guid avb_guid = {
        0x6bc66b9a, 0xd5c9, 0x4c02, {0x9d, 0xa9, 0x50, 0xaf, 0x19, 0x8d, 0x91, 0x2c}
    };
    struct awai_slot_state state;
    uint64_t index;
    if (!platform || !registration || !registration->publish_pair
        || !registration->boot_control || !registration->avb || (count && !chain_locations)
        || !registration->persist
        || awai_gbl_find_persist(entries, entry_count, platform->disk) != registration->persist
        || !platform->rollback || !platform->replace_persist
        || !platform->partition_size || !platform->read_partition
        || !platform->expected_key || !platform->expected_key_size
        || !awai_boot_get_state(platform, &state) || !awai_avb_read_index(platform, 0, &index))
        return false;
    for (size_t i = 0; i < count; ++i) {
        if (!awai_avb_read_index(platform, chain_locations[i], &index))
            return false;
    }
    return registration->publish_pair(registration->context, &boot_guid, registration->boot_control,
                                      &avb_guid, registration->avb);
}
