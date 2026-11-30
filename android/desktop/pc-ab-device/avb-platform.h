#ifndef AWAI_AVB_PLATFORM_H
#define AWAI_AVB_PLATFORM_H

#include "grub-slot-state.h"
#include <stdint.h>

/* All callbacks are bound to the same boot disk. The firmware adapter must
 * reject missing or ambiguous GPT bindings, including a duplicate persist. */
struct awai_avb_platform {
    void *disk;
    bool (*read_persist)(void *disk, char *block);
    /* Atomically compare the whole block and durably replace it. False may
     * mean the completion was lost. The caller must not undo it blindly. */
    bool (*replace_persist)(void *disk, const char *expected, const char *replacement);
    bool (*partition_size)(void *disk, const char *name, uint64_t *size);
    bool (*read_partition)(void *disk, const char *name, uint64_t offset,
                           void *data, size_t size);
    const unsigned char *expected_key;
    size_t expected_key_size;

    /* Firmware-owned, protected records. Reads of unprovisioned locations fail.
     * Advance must compare the current value and persist atomically. */
    void *rollback;
    bool (*read_index)(void *store, unsigned location, uint64_t *value);
    bool (*advance_index)(void *store, unsigned location, uint64_t expected, uint64_t value);
};

struct awai_boot_slot {
    unsigned priority;
    unsigned remaining_tries;
    bool successful;
};

bool awai_boot_get_state(const struct awai_avb_platform *platform, struct awai_slot_state *state);
bool awai_boot_slot_info(const struct awai_slot_state *state, unsigned slot,
                         struct awai_boot_slot *info);
enum awai_persist_result {
    AWAI_PERSIST_REJECTED,
    AWAI_PERSIST_COMMITTED,
    AWAI_PERSIST_UNCONFIRMED,
};

enum awai_persist_result awai_boot_update_active(const struct awai_avb_platform *platform,
                                                  unsigned slot);
bool awai_boot_set_active(const struct awai_avb_platform *platform, unsigned slot);
bool awai_avb_read(const struct awai_avb_platform *platform, unsigned slot, const char *partition,
                   uint64_t offset, void *data, size_t size);
bool awai_avb_key_matches(const struct awai_avb_platform *platform, const unsigned char *key,
                          size_t size);
bool awai_avb_read_index(const struct awai_avb_platform *platform, unsigned location,
                         uint64_t *value);
bool awai_avb_advance_index(const struct awai_avb_platform *platform, unsigned location,
                            uint64_t value);

#endif
