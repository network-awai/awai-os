/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_BOOT_STATE_ANDROID_H
#define AWAI_BOOT_STATE_ANDROID_H

#include "boot-state-record.h"
#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

struct awai_state_android {
    int fd;
    dev_t expected_device;
    uint64_t base;
    bool locked;
};

/* Zero-initialize state. The caller opens and owns a validated GPT partition descriptor. It must
 * bind expected_device to the selected boot disk and PARTUUID before calling.
 * Keep the descriptor open and unshared until release returns. */
bool awai_state_android_bind(struct awai_state_android *state, struct awai_state_io *out,
                              int fd, dev_t expected_device, uint64_t region_offset);
bool awai_state_android_release(struct awai_state_android *state);

#ifdef __cplusplus
}
#endif
#endif
