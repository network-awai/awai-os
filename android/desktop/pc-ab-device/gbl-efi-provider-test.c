#include "gbl-efi-provider.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static unsigned reads;

static bool size_b(void *media, const char *name, uint64_t *size)
{
    assert(media);
    *size = 1;
    return strcmp(name, "boot_b") == 0;
}

static bool read_b(void *media, const char *name, uint64_t offset, void *out, size_t size)
{
    assert(media && strcmp(name, "boot_b") == 0 && offset == 0 && size == 1);
    ++reads;
    *(unsigned char *)out = 42;
    return true;
}

static bool flush_only(const void *media, const void *persist)
{
    assert(media && persist);
    return false;
}

int main(void)
{
    int media, different_media;
    const struct awai_efi_disk_identity selected = {&media, {1, 2, 3}};
    struct awai_efi_provider provider = {.disk = selected};
    struct awai_efi_registrar registrar = {0};

    assert(awai_efi_same_disk(&selected, &provider.disk));
    provider.disk.media = &different_media;
    assert(!awai_efi_same_disk(&selected, &provider.disk));
    provider.disk = selected;
    ++provider.disk.gpt_guid[15];
    assert(!awai_efi_same_disk(&selected, &provider.disk));
    const struct awai_efi_disk_identity zero = {.media = &media};
    assert(!awai_efi_same_disk(&zero, &zero));

    provider.disk = selected;
    struct awai_avb_platform platform = {
        .disk = &different_media, .partition_size = size_b, .read_partition = read_b,
    };
    provider.platform = &platform;
    const unsigned locations[] = {1};
    assert(!awai_efi_start_provider(&selected, &provider, &registrar, NULL, 0, locations, 1));
    unsigned char byte = 0;
    assert(!awai_efi_read_selected(&selected, &provider, 1, "boot", 0, &byte, 1) && reads == 0);
    platform.disk = &media;
    assert(!awai_efi_read_selected(&selected, &provider, 0, "boot", 0, &byte, 1) && reads == 0);
    assert(!awai_efi_read_selected(&selected, &provider, 1, "boot", 1, &byte, 1) && reads == 0);
    assert(awai_efi_read_selected(&selected, &provider, 1, "boot", 0, &byte, 1));
    assert(reads == 1 && byte == 42);
    provider.persist = &media;
    provider.persist_has_atomic_replace = flush_only;
    assert(!awai_efi_start_provider(&selected, &provider, &registrar, NULL, 0, locations, 1));
    assert(!registrar.handle);
    puts("PASS selected-media slot read; flush-only persist refuses publication");
    provider.persist_has_atomic_replace = NULL;
    GblEfiBootControlProtocol boot = {.revision = GBL_EFI_BOOT_CONTROL_PROTOCOL_REVISION};
    GblEfiAvbProtocol avb = {.revision = GBL_EFI_AVB_PROTOCOL_REVISION};
    provider.boot_control = &boot;
    provider.avb = &avb;
    assert(!awai_efi_start_provider(&selected, &provider, &registrar, NULL, 0, locations, 1));
    assert(!registrar.handle);
    puts("PASS disk identity, missing backend and incomplete EFI provider stay unpublished");
}
