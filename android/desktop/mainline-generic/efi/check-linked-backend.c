/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"
#include <stdio.h>
#include <stdlib.h>

int main(void)
{
    const int handle = 1;
    const struct awai_efi_disk_identity disk = { .media = &handle, .gpt_guid = {1} };
    const uint8_t persist[16] = {2}, boot_state[16] = {3};
    const EfiSystemTable system = {0};
    struct awai_efi_registrar registrar = {0};
    if (awai_efi_register_linked_backend(&system, &disk, persist, boot_state, &registrar) || registrar.handle) {
        return EXIT_FAILURE;
    }
    puts("Unprovisioned reference checkout publishes no EFI protocol handle");
    return EXIT_SUCCESS;
}
