/* SPDX-License-Identifier: Apache-2.0 */
#include <stdbool.h>

#include "secure-boot-efi.h"
#include "restore-product-esp-profile.h"
#include <uefi/protocols/loaded_image_protocol.h>
#include <uefi/protocols/simple_text_input_protocol.h>

/* Synchronous subset of EFI_FILE_PROTOCOL and EFI_SIMPLE_FILE_SYSTEM_PROTOCOL. */
struct efi_file {
    uint64_t revision;
    EfiStatus (*open)(struct efi_file *, struct efi_file **, EfiChar16 *, uint64_t, uint64_t);
    EfiStatus (*close)(struct efi_file *);
    EfiStatus (*delete)(struct efi_file *);
    EfiStatus (*read)(struct efi_file *, size_t *, void *);
    EfiStatus (*write)(struct efi_file *, size_t *, const void *);
    EfiStatus (*get_position)(struct efi_file *, uint64_t *);
    EfiStatus (*set_position)(struct efi_file *, uint64_t);
    EfiStatus (*get_info)(struct efi_file *, const EfiGuid *, size_t *, void *);
    EfiStatus (*set_info)(struct efi_file *, const EfiGuid *, size_t, const void *);
    EfiStatus (*flush)(struct efi_file *);
};

struct efi_filesystem {
    uint64_t revision;
    EfiStatus (*open_volume)(struct efi_filesystem *, struct efi_file **);
};

extern const uint8_t awai_recovery_payload[AWAI_RECOVERY_PAYLOAD_SIZE];

static const EfiGuid filesystem_guid = {
    0x964e5b22, 0x6459, 0x11d2, {0x8e, 0x39, 0, 0xa0, 0xc9, 0x69, 0x72, 0x3b},
};

/* Match the enrolled NVMe namespace and its exact GPT ESP, never a USB filesystem. */
static bool enrolled_esp(const uint8_t *path) {
    static const uint8_t start_lba[] = {0x00, 0x08, 0, 0, 0, 0, 0, 0};
    static const uint8_t block_count[] = {0, 0, 0x04, 0, 0, 0, 0, 0};
    bool enrolled_namespace = false;
    for (size_t offset = 0; offset + 4 <= 1024;) {
        const uint8_t *node = path + offset;
        size_t length = (size_t)node[2] | (size_t)node[3] << 8;
        if (length < 4 || length > 1024 - offset || node[0] == 0x7f)
            return false;
        if (node[0] == 3 && node[1] == 0x17 && length == 16)
            enrolled_namespace = awai_efi_read_le32(node + 4) == 1
                && (!memcmp(node + 8, awai_recovery_eui, 8)
                    || !memcmp(node + 8, awai_recovery_eui_reversed, 8));
        if (node[0] == 4 && node[1] == 1 && length == 42)
            return enrolled_namespace && awai_efi_read_le32(node + 4) == 1
                && !memcmp(node + 8, start_lba, sizeof(start_lba))
                && !memcmp(node + 16, block_count, sizeof(block_count))
                && !memcmp(node + 24, awai_recovery_esp_guid, 16)
                && node[40] == 2 && node[41] == 2
                && !memcmp(node + 42, "\x7f\xff\x04\x00", 4);
        offset += length;
    }
    return false;
}

static struct efi_filesystem *find_esp(EfiHandle image, EfiBootService *boot) {
    EfiLoadedImageProtocol *source = NULL;
    if (boot->handle_protocol(image, &EFI_LOADED_IMAGE_PROTOCOL_GUID, (void **)&source)
        || !source || !source->device_handle)
        return NULL;

    EfiHandle *handles = NULL;
    size_t count = 0;
    if (boot->locate_handle_buffer(EFI_LOCATE_HANDLE_SEARCH_TYPE_BY_PROTOCOL,
                                   &filesystem_guid, NULL, &count, &handles))
        return NULL;

    struct efi_filesystem *selected = NULL;
    for (size_t i = 0; i < count; ++i) {
        const uint8_t *path = NULL;
        if (boot->handle_protocol(handles[i], &EFI_DEVICE_PATH_PROTOCOL_GUID, (void **)&path)
            || !path || !enrolled_esp(path))
            continue;
        if (selected || handles[i] == source->device_handle
            || boot->handle_protocol(handles[i], &filesystem_guid, (void **)&selected)) {
            selected = NULL;
            break;
        }
    }
    boot->free_pool(handles);
    return selected;
}

static bool verify_file(struct efi_file *root, EfiChar16 *name) {
    struct efi_file *file = NULL;
    if (root->open(root, &file, name, 1, 0))
        return false;
    uint8_t buffer[1024];
    bool equal = true;
    for (size_t offset = 0; offset < sizeof(awai_recovery_payload);) {
        size_t remaining = sizeof(awai_recovery_payload) - offset;
        size_t expected = remaining < sizeof(buffer) ? remaining : sizeof(buffer);
        size_t size = expected;
        if (file->read(file, &size, buffer) || size != expected
            || memcmp(awai_recovery_payload + offset, buffer, expected)) {
            equal = false;
            break;
        }
        offset += size;
    }
    size_t size = 1;
    if (equal && (file->read(file, &size, buffer) || size))
        equal = false;
    return file->close(file) == 0 && equal;
}

static bool restore_file(struct efi_file *root, EfiChar16 *name) {
    if (verify_file(root, name))
        return true;

    const uint64_t read_write = 3;
    const uint64_t create = UINT64_C(1) << 63;
    struct efi_file *file = NULL;
    EfiStatus status = root->open(root, &file, name, read_write, 0);
    if (status == 0) {
        if (file->delete(file))
            return false;
    } else if (status != EFI_STATUS_NOT_FOUND) {
        return false;
    }
    if (root->open(root, &file, name, create | read_write, 0))
        return false;
    size_t size = sizeof(awai_recovery_payload);
    bool persisted = file->write(file, &size, awai_recovery_payload) == 0
        && size == sizeof(awai_recovery_payload) && file->flush(file) == 0;
    return file->close(file) == 0 && persisted && verify_file(root, name);
}

static void print(const EfiSystemTable *system, const EfiChar16 *message) {
    system->con_out->output_string(system->con_out, (EfiChar16 *)message);
}

static bool confirm_restore(EfiSystemTable *system) {
    EfiSimpleTextInputProtocol *input = system->con_in;
    if (!input || input->reset(input, false))
        return false;
    print(system, u"AWAI_ESP_RECOVERY_READY: R restores the two boot files. Esc exits.\r\n");
    for (;;) {
        EfiInputKey key;
        size_t event;
        if (system->boot_services->wait_for_event(1, &input->wait_for_key, &event)
            || input->read_key_stroke(input, &key))
            return false;
        if (key.unicode_char == 'r' || key.unicode_char == 'R')
            return true;
        if (key.scan_code == 0x17)
            return false;
    }
}

EfiStatus efi_main(EfiHandle image, EfiSystemTable *system) {
    if (awai_efi_secure_boot(system) != AWAI_SECURE_BOOT_ENFORCING) {
        print(system, u"AWAI_ESP_RECOVERY_REFUSED_POLICY\r\n");
        system->boot_services->stall(12000000);
        return EFI_STATUS_SECURITY_VIOLATION;
    }
    print(system, u"AWAI_ESP_RECOVERY_SECURE_BOOT_ON\r\n");
    struct efi_filesystem *filesystem = find_esp(image, system->boot_services);
    if (!filesystem) {
        print(system, u"AWAI_ESP_RECOVERY_REFUSED_TARGET\r\n");
        system->boot_services->stall(12000000);
        return EFI_STATUS_NOT_FOUND;
    }
    if (!awai_efi_predecessors_revoked(system, awai_recovery_predecessors,
                                       sizeof(awai_recovery_predecessors) / 32)) {
        print(system, u"AWAI_ESP_RECOVERY_PREFLIGHT_NO_WRITE: required dbx entries missing.\r\n");
        system->boot_services->stall(12000000);
        return EFI_STATUS_SECURITY_VIOLATION;
    }
    if (!confirm_restore(system))
        return EFI_STATUS_ABORTED;

    struct efi_file *root = NULL;
    if (filesystem->open_volume(filesystem, &root) || !root)
        return EFI_STATUS_DEVICE_ERROR;

    /* Keep the fallback copy until the normal path has been written and verified. */
    EfiChar16 normal[] = u"\\EFI\\BOOT\\AWAI-NVME-V4.EFI";
    EfiChar16 fallback[] = u"\\EFI\\BOOT\\BOOTX64.EFI";
    bool restored = restore_file(root, normal) && restore_file(root, fallback);
    if (root->close(root) || !restored) {
        print(system, u"AWAI_ESP_RECOVERY_WRITE_FAILED: boot this medium again to retry.\r\n");
        return EFI_STATUS_DEVICE_ERROR;
    }
    print(system, u"AWAI_ESP_RECOVERY_VERIFIED: detach this medium and restart.\r\n");
    system->boot_services->set_watchdog_timer(0, 0, 0, NULL);
    for (;;) __asm__ volatile("hlt");
}
