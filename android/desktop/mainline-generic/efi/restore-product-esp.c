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

static void print(const EfiSystemTable *system, const EfiChar16 *message) {
    system->con_out->output_string(system->con_out, (EfiChar16 *)message);
}

struct file_failure {
    const EfiChar16 *operation;
    EfiStatus status;
    size_t offset;
};

static bool failed(struct file_failure *failure, const EfiChar16 *operation,
                   EfiStatus status, size_t offset) {
    failure->operation = operation;
    failure->status = status;
    failure->offset = offset;
    return false;
}

static void print_hex(const EfiSystemTable *system, uint64_t value) {
    EfiChar16 digits[17];
    digits[16] = 0;
    for (size_t i = 16; i > 0; --i) {
        digits[i - 1] = u"0123456789ABCDEF"[value & 15];
        value >>= 4;
    }
    print(system, digits);
}

/* Report the actual firmware return separately from length/content mismatches. */
static void print_failure(const EfiSystemTable *system, const EfiChar16 *name,
                          const struct file_failure *failure) {
    print(system, u"AWAI_ESP_RECOVERY_WRITE_FAILED\r\n");
    print(system, u"File: ");
    print(system, name);
    print(system, u"\r\nOperation: ");
    print(system, failure->operation);
    print(system, u"\r\nEFI_STATUS=0x");
    print_hex(system, failure->status);
    print(system, u"  offset=0x");
    print_hex(system, failure->offset);
    print(system, u"\r\n");
}

enum file_match { MATCH, DIFFERENT, IO_ERROR };
enum { FILE_IO_PAGE_BYTES = 4096 };

static enum file_match compare_file(struct efi_file *root, EfiChar16 *name,
                                    uint8_t *buffer, struct file_failure *failure) {
    struct efi_file *file = NULL;
    EfiStatus status = root->open(root, &file, name, 1, 0);
    if (status) {
        failed(failure, u"open for readback", status, 0);
        return status == EFI_STATUS_NOT_FOUND ? DIFFERENT : IO_ERROR;
    }
    size_t offset = 0;
    enum file_match result = MATCH;
    while (result == MATCH) {
        size_t remaining = sizeof(awai_recovery_payload) - offset;
        size_t requested = remaining < FILE_IO_PAGE_BYTES ? remaining : FILE_IO_PAGE_BYTES;
        /* One last read must reach EOF at exactly the payload length. */
        if (!remaining)
            requested = 1;
        size_t size = requested;
        status = file->read(file, &size, buffer);
        if (status || size > requested) {
            failed(failure, u"readback read", status, offset);
            result = IO_ERROR;
        } else if (!remaining && !size) {
            break;
        } else if (!size || !remaining) {
            failed(failure, u"readback length differs", status, offset);
            result = DIFFERENT;
        } else if (memcmp(awai_recovery_payload + offset, buffer, size)) {
            failed(failure, u"readback bytes differ in block", status, offset);
            result = DIFFERENT;
        } else {
            offset += size;
        }
    }
    status = file->close(file);
    if (status && result != IO_ERROR) {
        failed(failure, u"close readback", status, offset);
        result = IO_ERROR;
    }
    return result;
}

static bool write_payload(struct efi_file *file, uint8_t *buffer, struct file_failure *failure) {
    size_t offset = 0;
    while (offset < sizeof(awai_recovery_payload)) {
        size_t remaining = sizeof(awai_recovery_payload) - offset;
        size_t requested = remaining < FILE_IO_PAGE_BYTES ? remaining : FILE_IO_PAGE_BYTES;
        memcpy(buffer, awai_recovery_payload + offset, requested);
        size_t written = requested;
        EfiStatus status = file->write(file, &written, buffer);
        if (status || !written || written > requested)
            return failed(failure, u"write payload", status, offset);
        offset += written;
    }
    EfiStatus status = file->flush(file);
    return !status || failed(failure, u"flush payload", status, offset);
}

static bool restore_file(struct efi_file *root, EfiChar16 *name,
                         uint8_t *buffer, struct file_failure *failure) {
    enum file_match current = compare_file(root, name, buffer, failure);
    if (current != DIFFERENT)
        return current == MATCH;

    const uint64_t read_write = 3;
    const uint64_t create = UINT64_C(1) << 63;
    struct efi_file *file = NULL;
    EfiStatus status = root->open(root, &file, name, read_write, 0);
    if (status == EFI_STATUS_NOT_FOUND) {
        status = root->open(root, &file, name, create | read_write, 0);
        if (status)
            return failed(failure, u"create missing file", status, 0);
    } else if (status) {
        return failed(failure, u"open for update", status, 0);
    }

    /* Reuse the directory entry on firmware that restricts file deletion.
     * Only an overlong predecessor needs replacing to remove its trailing bytes. */
    uint64_t old_length = 0;
    status = file->set_position(file, UINT64_MAX);
    if (status) {
        file->close(file);
        return failed(failure, u"seek to end", status, 0);
    }
    status = file->get_position(file, &old_length);
    if (status) {
        file->close(file);
        return failed(failure, u"read existing length", status, 0);
    }
    if (old_length > sizeof(awai_recovery_payload)) {
        status = file->delete(file); /* Delete also closes the handle, even on warning. */
        if (status)
            return failed(failure, u"delete overlong file", status, 0);
        status = root->open(root, &file, name, create | read_write, 0);
        if (status)
            return failed(failure, u"recreate overlong file", status, 0);
    } else {
        status = file->set_position(file, 0);
        if (status) {
            file->close(file);
            return failed(failure, u"seek to start", status, 0);
        }
    }
    bool written = write_payload(file, buffer, failure);
    status = file->close(file);
    if (!written)
        return false;
    if (status)
        return failed(failure, u"close updated file", status, sizeof(awai_recovery_payload));
    return compare_file(root, name, buffer, failure) == MATCH;
}

static bool restore_boot_files(EfiSystemTable *system, struct efi_file *root,
                               const EfiChar16 **target, struct file_failure *failure) {
    /* The enrolled 7735HS firmware's FAT and NVMe paths support an aligned
     * transfer page below 4 GiB. Use that page for every read, write and EOF probe. */
    EfiBootService *boot = system->boot_services;
    EfiPhysicalAddr page = UINT32_MAX;
    *target = u"file I/O buffer";
    EfiStatus status = boot->allocate_pages(EFI_ALLOCATOR_TYPE_ALLOCATE_MAX_ADDRESS,
                                             EFI_MEMORY_TYPE_LOADER_DATA, 1, &page);
    if (status)
        return failed(failure, u"allocate low transfer page", status, 0);

    bool restored = false;
    if (!page || (page & (FILE_IO_PAGE_BYTES - 1)) || page > UINT32_MAX - (FILE_IO_PAGE_BYTES - 1)) {
        failed(failure, u"invalid transfer page range", status, 0);
    } else {
        print(system, u"AWAI_ESP_RECOVERY_IO_BUFFER=LOW_4K\r\n");
        uint8_t *buffer = (uint8_t *)(uintptr_t)page;
        EfiChar16 normal[] = u"\\EFI\\BOOT\\AWAI-NVME-V4.EFI";
        EfiChar16 fallback[] = u"\\EFI\\BOOT\\BOOTX64.EFI";
        *target = u"AWAI-NVME-V4.EFI";
        restored = restore_file(root, normal, buffer, failure);
        if (restored) {
            *target = u"BOOTX64.EFI";
            restored = restore_file(root, fallback, buffer, failure);
        }
    }
    status = boot->free_pages(page, 1);
    if (restored && status) {
        *target = u"file I/O buffer";
        return failed(failure, u"free transfer page", status, 0);
    }
    return restored;
}

/* Esc exits either prompt. Flush old keystrokes so a previous R/Enter cannot
 * authorize a new restore or restart. */
static bool wait_for_key(EfiSystemTable *system, const EfiChar16 *prompt,
                         EfiChar16 accepted, EfiChar16 alternate) {
    EfiSimpleTextInputProtocol *input = system->con_in;
    if (!input || input->reset(input, false))
        return false;
    print(system, prompt);
    for (;;) {
        EfiInputKey key;
        size_t event;
        if (system->boot_services->wait_for_event(1, &input->wait_for_key, &event))
            return false;
        EfiStatus status = input->read_key_stroke(input, &key);
        if (status == EFI_STATUS_NOT_READY)
            continue;
        if (status || key.scan_code == 0x17)
            return false;
        if (key.unicode_char == accepted || key.unicode_char == alternate)
            return true;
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
    if (!wait_for_key(system, u"AWAI_ESP_RECOVERY_READY: R restores the two boot files. Esc exits.\r\n",
                      'r', 'R'))
        return EFI_STATUS_ABORTED;

    struct file_failure failure = {0};
    struct efi_file *root = NULL;
    EfiStatus status = filesystem->open_volume(filesystem, &root);
    const EfiChar16 *target = u"ESP root";
    bool restored = false;
    if (status || !root) {
        failed(&failure, u"open volume", status, 0);
    } else {
        restored = restore_boot_files(system, root, &target, &failure);
        status = root->close(root);
        if (restored && status) {
            target = u"ESP root";
            restored = failed(&failure, u"close volume", status, 0);
        }
    }

    system->boot_services->set_watchdog_timer(0, 0, 0, NULL);
    if (!restored) {
        print_failure(system, target, &failure);
        wait_for_key(system, u"Press Enter or Esc to return to firmware.\r\n", '\r', '\r');
        return EFI_STATUS_DEVICE_ERROR;
    }
    print(system, u"AWAI_ESP_RECOVERY_VERIFIED: detach this medium and restart.\r\n");
    if (wait_for_key(system, u"After detaching this medium, press Enter to restart or Esc to exit.\r\n",
                     '\r', '\r'))
        system->runtime_services->reset_system(EFI_RESET_TYPE_WARM, EFI_STATUS_SUCCESS, 0, NULL);
    return EFI_STATUS_SUCCESS;
}
