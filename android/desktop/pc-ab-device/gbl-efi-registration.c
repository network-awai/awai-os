#include "gbl-efi-registration.h"

_Static_assert(sizeof(struct awai_gbl_guid) == 16, "EFI_GUID size");

bool awai_efi_publish_pair(void *context, const struct awai_gbl_guid *boot_guid,
                           void *boot_control, const struct awai_gbl_guid *avb_guid,
                           void *avb)
{
    struct awai_efi_registrar *registrar = context;
    void *interface = NULL;
    if (!registrar || !registrar->locate_protocol || !registrar->install_multiple
        || registrar->handle || !boot_guid || !avb_guid || !boot_control || !avb)
        return false;

    if (registrar->locate_protocol(boot_guid, NULL, &interface) != AWAI_EFI_NOT_FOUND
        || registrar->locate_protocol(avb_guid, NULL, &interface) != AWAI_EFI_NOT_FOUND)
        return false;

    void *handle = NULL;
    /* UEFI guarantees that failure rolls back interfaces installed by this call. */
    if (registrar->install_multiple(&handle, boot_guid, boot_control, avb_guid, avb,
                                    (void *)NULL) != 0 || !handle)
        return false;

    registrar->handle = handle;
    return true;
}
