#include "gbl-efi-provider.h"
#include <string.h>

bool awai_efi_same_disk(const struct awai_efi_disk_identity *selected,
                        const struct awai_efi_disk_identity *provider)
{
    static const uint8_t zero_guid[16];
    return selected && provider && selected->media && selected->media == provider->media
        && memcmp(selected->gpt_guid, zero_guid, sizeof(zero_guid)) != 0
        && memcmp(selected->gpt_guid, provider->gpt_guid, sizeof(zero_guid)) == 0;
}

static bool provider_bound(const struct awai_efi_disk_identity *selected,
                           const struct awai_efi_provider *provider)
{
    return provider && awai_efi_same_disk(selected, &provider->disk)
        && provider->platform && provider->platform->disk == selected->media;
}

bool awai_efi_read_selected(const struct awai_efi_disk_identity *selected,
                            const struct awai_efi_provider *provider, unsigned slot,
                            const char *partition, uint64_t offset, void *out, size_t size)
{
    return provider_bound(selected, provider)
        && awai_avb_read(provider->platform, slot, partition, offset, out, size);
}

static bool boot_control_valid(const GblEfiBootControlProtocol *boot)
{
    return boot && boot->revision == GBL_EFI_BOOT_CONTROL_PROTOCOL_REVISION
        && boot->get_slot_count && boot->get_slot_info && boot->get_current_slot
        && boot->set_active_slot && boot->get_one_shot_boot_mode && boot->handle_loaded_os;
}

static bool avb_valid(const GblEfiAvbProtocol *avb)
{
    return avb && avb->revision == GBL_EFI_AVB_PROTOCOL_REVISION
        && avb->read_partition_attributes && avb->read_device_status && avb->validate_vbmeta_public_key
        && avb->read_rollback_index && avb->write_rollback_index
        && avb->read_persistent_value && avb->write_persistent_value
        && avb->handle_verification_result && avb->write_lock_state && avb->factory_data_reset;
}

bool awai_efi_start_provider(const struct awai_efi_disk_identity *selected,
                             const struct awai_efi_provider *provider,
                             struct awai_efi_registrar *registrar,
                             const struct awai_gpt_entry *entries, size_t entry_count,
                             const unsigned *locations, size_t location_count)
{
    if (!registrar || (location_count && !locations) || !provider_bound(selected, provider)
        || !provider->persist || !provider->persist_has_atomic_replace
        || !provider->persist_has_atomic_replace(selected->media, provider->persist)
        || !awai_shared_persist_ready(provider->shared_persist, selected->media)
        || !provider->platform->rollback || !provider->platform->read_index
        || !provider->platform->advance_index || !provider->protected_nv_ready
        || !provider->protected_nv_ready(provider->platform->rollback, locations, location_count)
        || !boot_control_valid(provider->boot_control) || !avb_valid(provider->avb))
        return false;

    const struct awai_gbl_registration registration = {
        .context = registrar,
        .persist = provider->persist,
        .publish_pair = awai_efi_publish_pair,
        .boot_control = provider->boot_control,
        .avb = provider->avb,
    };
    return awai_gbl_publish(provider->platform, &registration, entries, entry_count,
                            locations, location_count);
}
