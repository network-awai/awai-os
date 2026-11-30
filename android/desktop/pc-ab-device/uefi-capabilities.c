/* Read-only firmware inventory for Awai Desktop AVB bring-up (GNU-EFI, x86_64). */
#include <efi.h>
#include <efigpt.h>
#include <efilib.h>
#include "grub-slot-state.h"

/* UEFI Partition Information Protocol, absent from GNU-EFI's headers. */
struct partition_info {
    UINT32 revision;
    UINT32 type;
    UINT8 system;
    UINT8 reserved[7];
    EFI_PARTITION_ENTRY gpt;
};

#define EFI_PARTITION_INFO_REVISION 0x1000
#define EFI_PARTITION_INFO_GPT 2

_Static_assert(offsetof(struct partition_info, gpt) == 16, "UEFI GPT entry offset");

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

static EFI_STATUS read_slot_file(EFI_BOOT_SERVICES *boot, EFI_HANDLE handle,
                                 struct awai_slot_state *state)
{
    EFI_GUID filesystem_guid = EFI_SIMPLE_FILE_SYSTEM_PROTOCOL_GUID;
    EFI_FILE_IO_INTERFACE *filesystem;
    EFI_FILE_HANDLE root, file;
    char block[AWAI_GRUBENV_SIZE + 1];
    UINTN size = sizeof(block);
    EFI_STATUS status = uefi_call_wrapper(boot->HandleProtocol, 3,
        handle, &filesystem_guid, (VOID **)&filesystem);

    if (EFI_ERROR(status))
        return status;
    status = uefi_call_wrapper(filesystem->OpenVolume, 2, filesystem, &root);
    if (EFI_ERROR(status))
        return status;
    status = uefi_call_wrapper(root->Open, 5, root, &file,
        L"\\grubenv_abootctrl", EFI_FILE_MODE_READ, 0);
    if (!EFI_ERROR(status)) {
        status = uefi_call_wrapper(file->Read, 3, file, &size, block);
        uefi_call_wrapper(file->Close, 1, file);
        if (!EFI_ERROR(status) && !awai_read_slot_state(block, size, state))
            status = EFI_COMPROMISED_DATA;
    }
    uefi_call_wrapper(root->Close, 1, root);
    return status;
}

static void report_slot_state(EFI_BOOT_SERVICES *boot)
{
    EFI_GUID partition_info_guid = {
        0x8cf2f62c, 0xbc9b, 0x4821, {0x80, 0x8d, 0xec, 0x9e, 0xc4, 0x21, 0xa1, 0xa0}
    };
    EFI_GUID linux_partition = {
        0x0fc63daf, 0x8483, 0x4772, {0x8e, 0x79, 0x3d, 0x69, 0xd8, 0x47, 0x7d, 0xe4}
    };
    EFI_HANDLE *handles;
    UINTN count;
    EFI_HANDLE persist = NULL;
    struct awai_slot_state state;
    EFI_STATUS status = uefi_call_wrapper(boot->LocateHandleBuffer, 5,
        ByProtocol, &partition_info_guid, NULL, &count, &handles);

    if (EFI_ERROR(status)) {
        Print(L"grub_slot_state=indeterminate (%r)\r\n", status);
        return;
    }
    for (UINTN i = 0; i < count; ++i) {
        struct partition_info *info;
        status = uefi_call_wrapper(boot->HandleProtocol, 3,
            handles[i], &partition_info_guid, (VOID **)&info);
        if (EFI_ERROR(status) || info->revision < EFI_PARTITION_INFO_REVISION ||
            info->type != EFI_PARTITION_INFO_GPT || info->system ||
            CompareGuid(&info->gpt.PartitionTypeGUID, &linux_partition) != 0 ||
            CompareMem(info->gpt.PartitionName, L"persist", sizeof(L"persist")) != 0)
            continue;
        if (persist != NULL) {
            uefi_call_wrapper(boot->FreePool, 1, handles);
            Print(L"grub_slot_state=ambiguous\r\n");
            return;
        }
        persist = handles[i];
    }
    uefi_call_wrapper(boot->FreePool, 1, handles);
    if (persist == NULL) {
        Print(L"grub_slot_state=absent\r\n");
        return;
    }
    status = read_slot_file(boot, persist, &state);
    if (EFI_ERROR(status)) {
        Print(L"grub_slot_state=unreadable (%r)\r\n", status);
        return;
    }
    Print(L"grub_active_slot=%c\r\n", (UINTN)('a' + state.active));
    Print(L"grub_current_slot=%c\r\n", (UINTN)('a' + state.current));
    Print(L"grub_no_auto_slot_switch=%d\r\n", (UINTN)state.no_auto_slot_switch);
    for (UINTN slot = 0; slot < 2; ++slot) {
        Print(L"grub_slot_%c=bootable:%d,successful:%d,attempts:%d\r\n",
            (UINTN)('a' + slot), (UINTN)state.slot[slot].bootable,
            (UINTN)state.slot[slot].successful, (UINTN)state.slot[slot].attempts);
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
    report_slot_state(table->BootServices);
    Print(L"AWAI_UEFI_CAPABILITIES_END\r\n");
    return EFI_SUCCESS;
}
