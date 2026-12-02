/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"

/* A product build must explicitly replace this source with the reviewed
 * backend. The reference build refuses boot before publishing protocols. */
bool awai_efi_get_linked_backend(const struct awai_efi_disk_identity *selected,
                                 const uint8_t persist_part_uuid[16],
                                 struct awai_efi_backend_request *request)
{
    (void)selected;
    (void)persist_part_uuid;
    (void)request;
    return false;
}
