/* Read-only firmware inventory for Awai Desktop AVB bring-up (GNU-EFI, x86_64). */
#include <efi.h>
#include <efilib.h>

static EFI_GUID global_variables = {
    0x8be4df61, 0x93ca, 0x11d2, {0xaa, 0x0d, 0x00, 0xe0, 0x98, 0x03, 0x2b, 0x8c}
};

static struct {
    CHAR16 *name;
    EFI_GUID guid;
} protocols[] = {
    {L"efi_rng", {0x3152bca5, 0xeade, 0x433d, {0x86, 0x2e, 0xc0, 0x1c, 0xdc, 0x29, 0x1f, 0x44}}},
    {L"efi_tcg2", {0x607f766c, 0x7455, 0x42be, {0x93, 0x0b, 0xe4, 0xd7, 0x6d, 0xb2, 0x72, 0x0f}}},
    {L"gbl_avb", {0x6bc66b9a, 0xd5c9, 0x4c02, {0x9d, 0xa9, 0x50, 0xaf, 0x19, 0x8d, 0x91, 0x2c}}},
    {L"gbl_boot_control", {0xd382db1b, 0x9ac2, 0x11f0, {0x84, 0xc7, 0x04, 0x7b, 0xcb, 0xa9, 0x60, 0x19}}},
};

static void report_boolean_variable(EFI_RUNTIME_SERVICES *runtime, CHAR16 *name)
{
    UINT8 value = 0;
    UINTN size = sizeof(value);
    EFI_STATUS status = uefi_call_wrapper(
        runtime->GetVariable, 5, name, &global_variables, NULL, &size, &value);

    if (status == EFI_SUCCESS && size == sizeof(value) && value <= 1) {
        Print(L"%s=%d\r\n", name, (UINTN)value);
    } else if (status == EFI_NOT_FOUND) {
        Print(L"%s=absent\r\n", name);
    } else {
        Print(L"%s=indeterminate (%r)\r\n", name, status);
    }
}

EFI_STATUS efi_main(EFI_HANDLE image, EFI_SYSTEM_TABLE *table)
{
    InitializeLib(image, table);
    Print(L"AWAI_UEFI_CAPABILITIES=1\r\n");
    report_boolean_variable(table->RuntimeServices, L"SecureBoot");
    report_boolean_variable(table->RuntimeServices, L"SetupMode");
    for (UINTN index = 0; index < sizeof(protocols) / sizeof(protocols[0]); ++index) {
        VOID *interface = NULL;
        EFI_STATUS status = uefi_call_wrapper(table->BootServices->LocateProtocol, 3,
            &protocols[index].guid, NULL, &interface);
        CHAR16 *result = status == EFI_NOT_FOUND ? L"absent" : L"indeterminate";
        if (status == EFI_SUCCESS && interface != NULL) {
            result = L"present";
        }
        Print(L"%s=%s\r\n", protocols[index].name, result);
    }
    Print(L"AWAI_UEFI_CAPABILITIES_END\r\n");
    return EFI_SUCCESS;
}
