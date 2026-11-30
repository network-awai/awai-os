#include "gbl-registration.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

struct fixture {
    char block[AWAI_GRUBENV_SIZE];
    bool conflict;
    bool discard;
    bool lose_completion;
    bool lose_readback;
    unsigned writes;
    uint64_t rollback[2];
};

static bool persist_read(void *disk, char *out)
{
    struct fixture *fixture = disk;
    if (fixture->lose_readback && fixture->writes)
        return false;
    memcpy(out, fixture->block, sizeof(fixture->block));
    return true;
}

static bool persist_replace(void *disk, const char *expected, const char *replacement)
{
    struct fixture *fixture = disk;
    ++fixture->writes;
    if (fixture->conflict || memcmp(fixture->block, expected, sizeof(fixture->block)) != 0)
        return false;
    if (!fixture->discard)
        memcpy(fixture->block, replacement, sizeof(fixture->block));
    return !fixture->lose_completion;
}

static bool partition_size(void *disk, const char *name, uint64_t *out)
{
    (void)disk;
    if (strcmp(name, "boot_b") != 0)
        return false;
    *out = 6;
    return true;
}

static bool partition_read(void *disk, const char *name, uint64_t offset, void *out, size_t size)
{
    uint64_t limit;
    assert(partition_size(disk, name, &limit) && offset <= limit && size <= limit - offset);
    memcpy(out, &"slot B"[offset], size);
    return true;
}

static bool index_read(void *store, unsigned location, uint64_t *value)
{
    struct fixture *fixture = store;
    if (location >= 2)
        return false;
    *value = fixture->rollback[location];
    return true;
}

static bool index_advance(void *store, unsigned location, uint64_t expected, uint64_t value)
{
    struct fixture *fixture = store;
    if (fixture->conflict || location >= 2 || fixture->rollback[location] != expected)
        return false;
    if (!fixture->discard)
        fixture->rollback[location] = value;
    return true;
}

static void initialize(struct fixture *fixture)
{
    const char *contents = "# GRUB Environment Block\n"
        "abootctrl_global_active_slot=a\n"
        "abootctrl_global_current_slot=a\n"
        "abootctrl_global_no_auto_slot_switch=false\n"
        "abootctrl_global_snapshot_merge_status=none\n"
        "abootctrl_slot_a_is_bootable=true\n"
        "abootctrl_slot_a_is_successful=false\n"
        "abootctrl_slot_a_retry_count=XX\n"
        "abootctrl_slot_b_is_bootable=false\n"
        "abootctrl_slot_b_is_successful=false\n"
        "abootctrl_slot_b_retry_count=XXX\n"
        "preserve_future_field=ok\n";
    memset(fixture->block, '#', sizeof(fixture->block));
    memcpy(fixture->block, contents, strlen(contents));
}

static bool publish_pair(void *context, const struct awai_gbl_guid *boot_guid,
                         void *boot_control, const struct awai_gbl_guid *avb_guid, void *avb)
{
    unsigned *calls = context;
    assert(boot_control && avb);
    assert(boot_guid->data1 == 0xd382db1b && avb_guid->data1 == 0x6bc66b9a);
    ++*calls;
    return *calls == 1;
}

int main(void)
{
    struct fixture fixture = {.rollback = {7, 42}};
    initialize(&fixture);
    const unsigned char expected[] = {1, 4, 2};
    struct awai_avb_platform platform = {
        .disk = &fixture, .read_persist = persist_read, .replace_persist = persist_replace,
        .partition_size = partition_size, .read_partition = partition_read,
        .expected_key = expected, .expected_key_size = sizeof(expected),
    };
    struct awai_slot_state state;
    struct awai_boot_slot info;
    assert(awai_boot_get_state(&platform, &state));
    assert(awai_boot_slot_info(&state, 0, &info) && info.priority == 2 && info.remaining_tries == 1);
    assert(awai_boot_slot_info(&state, 1, &info) && info.priority == 0 && info.remaining_tries == 0);

    char original[AWAI_GRUBENV_SIZE];
    memcpy(original, fixture.block, sizeof(original));
    fixture.conflict = true;
    assert(awai_boot_update_active(&platform, 1) == AWAI_PERSIST_UNCONFIRMED);
    assert(fixture.writes == 1 && memcmp(original, fixture.block, sizeof(original)) == 0);
    fixture.conflict = false;

    fixture.lose_completion = true;
    assert(awai_boot_update_active(&platform, 1) == AWAI_PERSIST_UNCONFIRMED);
    assert(fixture.writes == 2 && awai_boot_get_state(&platform, &state) && state.active == 1);
    fixture.lose_completion = false;
    fixture.writes = 0;
    fixture.lose_readback = true;
    assert(awai_boot_update_active(&platform, 0) == AWAI_PERSIST_UNCONFIRMED);
    assert(fixture.writes == 1);
    fixture.lose_readback = false;
    assert(awai_boot_get_state(&platform, &state) && state.active == 0 && state.current == 0);
    puts("PASS interruption before commit and lost completion/readback; fresh read recovers state");

    initialize(&fixture);
    fixture.conflict = true;
    assert(!awai_boot_set_active(&platform, 1));
    fixture.conflict = false;
    fixture.discard = true;
    assert(!awai_boot_set_active(&platform, 1));
    fixture.discard = false;
    assert(awai_boot_set_active(&platform, 1));
    assert(awai_boot_get_state(&platform, &state) && state.current == 0 && state.active == 1);
    assert(awai_boot_slot_info(&state, 1, &info) && info.priority == 2 && info.remaining_tries == 3);
    char text[AWAI_GRUBENV_SIZE + 1] = {0};
    memcpy(text, fixture.block, sizeof(fixture.block));
    assert(strstr(text, "preserve_future_field=ok\n"));
    const char *merge = strstr(text, "snapshot_merge_status=none");
    assert(merge);
    const size_t merge_value = (size_t)(merge - text) + strlen("snapshot_merge_status=");
    memcpy(&fixture.block[merge_value], "busy", 4);
    unsigned writes = fixture.writes;
    assert(awai_boot_update_active(&platform, 0) == AWAI_PERSIST_REJECTED);
    assert(fixture.writes == writes && memcmp(&fixture.block[merge_value], "busy", 4) == 0);
    fixture.block[0] = '!';
    assert(!awai_boot_get_state(&platform, &state));
    assert(!awai_boot_set_active(&platform, 0));
    puts("PASS Boot Control state, retry conversion, active change, conflict, readback, merge and corruption");

    char bytes[6];
    assert(awai_avb_read(&platform, 1, "boot", 0, bytes, sizeof(bytes)));
    assert(memcmp(bytes, "slot B", sizeof(bytes)) == 0);
    assert(!awai_avb_read(&platform, 0, "boot", 0, bytes, sizeof(bytes)));
    assert(!awai_avb_read(&platform, 1, "boot", 1, bytes, sizeof(bytes)));
    assert(!awai_avb_read(&platform, 1, "boot", UINT64_MAX, bytes, sizeof(bytes)));
    assert(!awai_avb_read(&platform, 1, "boot_a", 0, bytes, sizeof(bytes)));
    assert(awai_avb_key_matches(&platform, expected, sizeof(expected)));
    const unsigned char wrong[] = {1, 4, 9};
    assert(!awai_avb_key_matches(&platform, wrong, sizeof(wrong)));
    assert(!awai_avb_key_matches(&platform, expected, sizeof(expected) - 1));
    puts("PASS AVB exact slot and bounds, expected-key comparison");

    uint64_t value;
    assert(!awai_avb_read_index(&platform, 0, &value));
    assert(!awai_avb_advance_index(&platform, 0, 8));
    platform.rollback = &fixture;
    platform.read_index = index_read;
    platform.advance_index = index_advance;
    assert(!awai_avb_advance_index(&platform, 0, 6));
    assert(!awai_avb_read_index(&platform, 2, &value));
    fixture.discard = true;
    assert(!awai_avb_advance_index(&platform, 0, 8));
    fixture.discard = false;
    fixture.conflict = true;
    assert(!awai_avb_advance_index(&platform, 0, 8));
    fixture.conflict = false;
    assert(awai_avb_advance_index(&platform, 0, 8));
    assert(awai_avb_advance_index(&platform, 0, 8));
    assert(awai_avb_read_index(&platform, 0, &value) && value == 8);
    assert(awai_avb_read_index(&platform, 1, &value) && value == 42);
    puts("PASS simulated rollback floor, missing backend, unknown location and conflicting write");

    const struct awai_gpt_entry entries[] = {
        {&fixture, &value, "persist", false},
        {&fixture, &state, "persist", true},
        {&platform, &value, "persist", true},
    };
    assert(!awai_gbl_find_persist(entries, 1, &fixture));
    assert(awai_gbl_find_persist(entries, 2, &fixture) == &state);
    assert(!awai_gbl_find_persist(entries, 3, &fixture));
    assert(!awai_gbl_find_persist(entries, 2, &platform));
    initialize(&fixture);
    unsigned calls = 0;
    const struct awai_gbl_registration registration = {
        .context = &calls, .persist = &state, .publish_pair = publish_pair,
        .boot_control = &state, .avb = &value,
    };
    const unsigned locations[] = {1, 2};
    assert(!awai_gbl_publish(&platform, &registration, entries, 3, locations, 1) && calls == 0);
    platform.advance_index = NULL;
    assert(!awai_gbl_publish(&platform, &registration, entries, 2, locations, 1) && calls == 0);
    platform.advance_index = index_advance;
    assert(!awai_gbl_publish(&platform, &registration, entries, 2, locations, 2) && calls == 0);
    assert(awai_gbl_publish(&platform, &registration, entries, 2, locations, 1) && calls == 1);
    assert(!awai_gbl_publish(&platform, &registration, entries, 2, locations, 1) && calls == 2);
    puts("PASS bound GPT persist, missing and unprovisioned rollback, paired publication");

}
