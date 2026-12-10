/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"

/* A product build must explicitly replace this source with the reviewed
 * backend. The reference build refuses boot before publishing protocols. */
bool awai_efi_get_linked_backend(const EfiSystemTable *system_table,
                                 const struct awai_efi_disk_identity *selected,
                                 const struct awai_efi_partition_identity *persist,
                                 const struct awai_efi_partition_identity *boot_state,
                                 const struct awai_efi_registrar *registrar,
                                 struct awai_efi_backend_request *request)
{
    (void)system_table;
    (void)selected;
    (void)persist;
    (void)boot_state;
    (void)registrar;
    (void)request;
    return false;
}
