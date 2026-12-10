/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_LOCKED_BOOT_POLICY_H
#define AWAI_LOCKED_BOOT_POLICY_H

#include "gbl-efi-tables.h"

struct awai_efi_verified_tables {
    struct awai_efi_tables tables;
    bool boot_verified;
};

/* The backend supplies the platform and policy. These tables add the
 * locked-launch checks and retain verification state for this boot. */
bool awai_efi_verified_tables_init(struct awai_efi_verified_tables *verified,
                                    const struct awai_avb_platform *platform,
                                    const struct awai_efi_policy *policy);

/* Product normal boot uses mandatory libavb verification, keeps the lock
 * immutable, and lets Android own data reset and reboot into recovery. */
const struct awai_efi_policy *awai_efi_normal_boot_policy(void);

#endif
