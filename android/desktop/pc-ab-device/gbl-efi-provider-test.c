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

static int nv_context, state_partition;
static unsigned nv_checks, nv_reads;

static bool shares_state(void *context)
{
    return context == &state_partition;
}

static bool atomic_replace_ready(const void *media, const void *persist)
{
    return media && persist == &state_partition;
}

static bool read_unused_snapshot(void *context, struct awai_shared_snapshot *output)
{
    assert(shares_state(context) && output);
    return false;
}

static enum awai_shared_commit_result reject_unused_commit(
    void *context, const struct awai_shared_operation_id *id,
    const struct awai_shared_snapshot *expected, const char *replacement)
{
    assert(shares_state(context) && id && expected && replacement);
    return AWAI_SHARED_REJECTED;
}

static bool read_index_for_test(void *context, unsigned location, uint64_t *value)
{
    assert(context == &nv_context && value);
    ++nv_reads;
    *value = location;
    return true;
}

static bool advance_index_for_test(void *context, unsigned location, uint64_t expected,
                                   uint64_t value)
{
    (void)context;
    (void)location;
    (void)expected;
    (void)value;
    assert(false);
    return false;
}

static bool refuse_nv_registration(const void *context, const unsigned *locations, size_t count)
{
    assert(context == &nv_context);
    assert(count == 2 && locations[0] == 7 && locations[1] == 31);
    ++nv_checks;
    return false;
}

static void test_protected_nv_gate(void)
{
    int media;
    const struct awai_efi_disk_identity disk = {&media, {1}};
    const struct awai_shared_persist shared = {
        .abi = AWAI_SHARED_PERSIST_ABI, .media = &media,
        .state_partition = &state_partition, .context = &state_partition,
        .legacy_writers_fenced = shares_state, .durable_commit_order_proven = shares_state,
        .read_committed = read_unused_snapshot, .commit = reject_unused_commit,
    };
    struct awai_avb_platform platform = {
        .disk = &media, .rollback = &nv_context,
        .read_index = read_index_for_test, .advance_index = advance_index_for_test,
    };
    struct awai_efi_provider provider = {
        .disk = disk, .platform = &platform, .persist = &state_partition,
        .shared_persist = &shared, .persist_has_atomic_replace = atomic_replace_ready,
    };
    struct awai_efi_registrar registrar = {0};
    const unsigned locations[] = {7, 31};
    assert(!awai_efi_start_provider(&disk, &provider, &registrar, NULL, 0, locations, 2));
    provider.protected_nv_ready = refuse_nv_registration;
    assert(!awai_efi_start_provider(&disk, &provider, &registrar, NULL, 0, NULL, 2));
    platform.rollback = NULL;
    assert(!awai_efi_start_provider(&disk, &provider, &registrar, NULL, 0, locations, 2));
    platform.rollback = &nv_context;
    platform.read_index = NULL;
    assert(!awai_efi_start_provider(&disk, &provider, &registrar, NULL, 0, locations, 2));
    platform.read_index = read_index_for_test;
    platform.advance_index = NULL;
    assert(!awai_efi_start_provider(&disk, &provider, &registrar, NULL, 0, locations, 2));
    assert(!nv_checks);
    platform.advance_index = advance_index_for_test;
    assert(!awai_efi_start_provider(&disk, &provider, &registrar, NULL, 0, locations, 2));
    assert(nv_checks == 1 && !nv_reads && !registrar.handle);
    puts("PASS absent or denied protected NV and malformed chain cannot publish");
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
    test_protected_nv_gate();
}
