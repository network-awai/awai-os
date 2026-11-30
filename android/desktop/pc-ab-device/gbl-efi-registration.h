#ifndef AWAI_GBL_EFI_REGISTRATION_H
#define AWAI_GBL_EFI_REGISTRATION_H

#include "gbl-registration.h"

/* UEFI x86_64 uses Microsoft ABI even when the host C ABI is System V. */
#if defined(__x86_64__)
#define AWAI_EFIAPI __attribute__((ms_abi))
#else
#define AWAI_EFIAPI
#endif

typedef uintptr_t awai_efi_status;
#define AWAI_EFI_NOT_FOUND ((UINTPTR_MAX / 2 + 1) | 14u)

struct awai_efi_registrar {
    awai_efi_status (AWAI_EFIAPI *locate_protocol)(const struct awai_gbl_guid *guid,
                                                   void *registration, void **interface);
    awai_efi_status (AWAI_EFIAPI *install_multiple)(void **handle, ...);
    void *handle;
};

/* Use as awai_gbl_registration.publish_pair after binding the real service
 * pointers and revision-matched provider tables. Boot services must be live. */
bool awai_efi_publish_pair(void *context, const struct awai_gbl_guid *boot_guid,
                           void *boot_control, const struct awai_gbl_guid *avb_guid,
                           void *avb);

#endif
