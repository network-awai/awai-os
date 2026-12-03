/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"
#include "release-avb-key.h"
#include <string.h>

bool awai_efi_register_linked_backend(const EfiSystemTable *system_table,
                                      const struct awai_efi_disk_identity *selected,
                                      const uint8_t persist_part_uuid[16],
                                      const uint8_t boot_state_part_uuid[16],
                                      struct awai_efi_registrar *registrar)
{
    const uint8_t zero_guid[16] = {0};
    struct awai_efi_backend_request request = {0};
    if (!system_table || !selected || !selected->media || !registrar || !persist_part_uuid || !boot_state_part_uuid ||
        !memcmp(selected->gpt_guid, zero_guid, 16) || !memcmp(persist_part_uuid, zero_guid, 16) ||
        !memcmp(boot_state_part_uuid, zero_guid, 16) ||
        !memcmp(boot_state_part_uuid, persist_part_uuid, 16) ||
        !awai_efi_get_linked_backend(system_table, selected, persist_part_uuid,
                                     boot_state_part_uuid, registrar, &request)) {
        return false;
    }
    struct awai_efi_provider *provider = &request.provider;
    const struct awai_efi_policy *policy = request.policy;
    if (!awai_efi_same_disk(selected, &provider->disk) || !provider->platform ||
        !awai_avb_key_matches(provider->platform, awai_7735hs_release_avb_key,
                              sizeof(awai_7735hs_release_avb_key)) || !provider->persist ||
        !provider->shared_persist || !request.boot_state_partition
        || provider->platform->shared_state != provider->shared_persist
        || !provider->platform->new_operation_id || provider->platform->read_persist
        || provider->platform->replace_persist
        || request.boot_state_partition == provider->persist
        || provider->shared_persist->state_partition != request.boot_state_partition
        || memcmp(boot_state_part_uuid, request.boot_state_part_uuid, 16) ||
        memcmp(persist_part_uuid, request.persist_part_uuid, 16) || !request.tables || !policy ||
        !policy->read_device_status || !policy->read_partition_attributes ||
        !policy->read_persistent_value || !policy->write_persistent_value ||
        !policy->handle_verification_result || !policy->write_lock_state ||
        !policy->factory_data_reset || !policy->get_one_shot_boot_mode || !policy->handle_loaded_os) {
        return false;
    }
    if (!awai_efi_tables_init(request.tables, provider->platform, policy)) return false;
    provider->boot_control = &request.tables->boot;
    provider->avb = &request.tables->avb;
    return awai_efi_start_provider(selected, provider, registrar, request.entries, request.entry_count,
                                   request.rollback_locations, request.rollback_location_count);
}
