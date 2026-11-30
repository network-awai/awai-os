#ifndef AWAI_GBL_REGISTRATION_H
#define AWAI_GBL_REGISTRATION_H

#include "avb-platform.h"

struct awai_gpt_entry {
    const void *disk;
    const void *partition;
    const char *name;
    bool linux_data;
};

/* Entries have already been decoded and checked by the firmware GPT reader. */
const void *awai_gbl_find_persist(const struct awai_gpt_entry *entries, size_t count,
                                  const void *boot_disk);

struct awai_gbl_guid {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t data4[8];
};

/* The EFI adapter must provide ABI-compatible, live interface tables bound to
 * platform. publish_pair must reject existing providers and install both on the
 * same handle or leave neither installed. */
struct awai_gbl_registration {
    void *context;
    const void *persist;
    bool (*publish_pair)(void *context, const struct awai_gbl_guid *boot_guid,
                         void *boot_control, const struct awai_gbl_guid *avb_guid,
                         void *avb);
    void *boot_control;
    void *avb;
};

bool awai_gbl_publish(const struct awai_avb_platform *platform,
                      const struct awai_gbl_registration *registration,
                      const struct awai_gpt_entry *entries, size_t entry_count,
                      const unsigned *chain_locations, size_t count);

#endif
