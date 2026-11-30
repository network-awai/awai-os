#include "gbl-efi-registration.h"

#include <assert.h>
#include <stdarg.h>
#include <stdio.h>

static const struct awai_gbl_guid boot = {.data1 = 0xd382db1b};
static const struct awai_gbl_guid avb = {.data1 = 0x6bc66b9a};
static int boot_table, avb_table, fake_handle;
static awai_efi_status locate_result = AWAI_EFI_NOT_FOUND;
static awai_efi_status install_result;
static unsigned installs;

static awai_efi_status AWAI_EFIAPI locate(const struct awai_gbl_guid *guid, void *registration,
                                          void **interface)
{
    assert((guid == &boot || guid == &avb) && !registration && interface);
    return locate_result;
}

static awai_efi_status AWAI_EFIAPI install(void **handle, ...)
{
    assert(handle && !*handle);
#if defined(__x86_64__)
    __builtin_ms_va_list args;
    __builtin_ms_va_start(args, handle);
#else
    va_list args;
    va_start(args, handle);
#endif
    assert(va_arg(args, const struct awai_gbl_guid *) == &boot);
    assert(va_arg(args, void *) == &boot_table);
    assert(va_arg(args, const struct awai_gbl_guid *) == &avb);
    assert(va_arg(args, void *) == &avb_table);
    assert(!va_arg(args, void *));
#if defined(__x86_64__)
    __builtin_ms_va_end(args);
#else
    va_end(args);
#endif
    ++installs;
    if (!install_result)
        *handle = &fake_handle;
    return install_result;
}

int main(void)
{
    struct awai_efi_registrar registrar = {.locate_protocol = locate, .install_multiple = install};
    locate_result = 0;
    assert(!awai_efi_publish_pair(&registrar, &boot, &boot_table, &avb, &avb_table));
    assert(!installs);
    locate_result = AWAI_EFI_NOT_FOUND;
    install_result = 1;
    assert(!awai_efi_publish_pair(&registrar, &boot, &boot_table, &avb, &avb_table));
    assert(!registrar.handle && installs == 1);
    install_result = 0;
    assert(awai_efi_publish_pair(&registrar, &boot, &boot_table, &avb, &avb_table));
    assert(registrar.handle == &fake_handle && installs == 2);
    assert(!awai_efi_publish_pair(&registrar, &boot, &boot_table, &avb, &avb_table));
    assert(installs == 2);
    puts("PASS EFI paired registration, conflicting provider, install error and duplicate call");
}
