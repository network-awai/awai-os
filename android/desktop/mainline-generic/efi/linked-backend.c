/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"
#include "boot-pcr-evidence.h"
#include "release-avb-key.h"
#include "secure-boot-efi.h"
#include "tpm-nv-tcg2.h"
#include <string.h>

static const EfiChar16 linked_pcr_source[] =
    u"AWAI_EFI_SECURE_BOOT=ON\r\nAWAI_EFI_TPM2_PCR_SOURCE=LINKED_EFI\r\n";

static bool new_operation_id(void *context, struct awai_shared_operation_id *id) {
    struct awai_shared_operation_id candidate;
    if (!id || !awai_tpm_get_random(context, candidate.bytes, sizeof(candidate.bytes)))
        return false;
    uint8_t any = 0;
    for (size_t i = 0; i < sizeof(candidate.bytes); ++i)
        any |= candidate.bytes[i];
    if (!any)
        return false;
    *id = candidate;
    return true;
}

static EfiStatus close_rollback_writer(GblEfiBootControlProtocol *boot, const GblEfiLoadedOs *os) {
    if (!boot || !os)
        return EFI_STATUS_INVALID_PARAMETER;
    const struct awai_efi_tables *tables =
        (const void *)((const uint8_t *)boot - offsetof(struct awai_efi_tables, boot));
    if (tables->self != tables || !tables->platform || !tables->policy
        || !tables->policy->handle_loaded_os || !awai_tpm_nv_close_writer(tables->platform->rollback))
        return EFI_STATUS_ACCESS_DENIED;
    /* GBL permits optional handoff errors. A protected handoff must succeed. */
    return tables->policy->handle_loaded_os(tables->policy->context, os) == EFI_STATUS_SUCCESS
        ? EFI_STATUS_SUCCESS : EFI_STATUS_ACCESS_DENIED;
}

uint32_t awai_efi_register_linked_backend(const EfiSystemTable *system_table,
                                      const struct awai_efi_disk_identity *selected,
                                      const struct awai_efi_partition_identity *persist,
                                      const struct awai_efi_partition_identity *boot_state,
                                      struct awai_efi_registrar *registrar)
{
    const uint8_t zero_guid[16] = {0};
    struct awai_efi_backend_request request = {0};
    if (!system_table || !selected || !selected->media || !registrar || !persist || !boot_state ||
        !memcmp(selected->gpt_guid, zero_guid, 16) || !memcmp(persist->guid, zero_guid, 16) ||
        !memcmp(boot_state->guid, zero_guid, 16) ||
        !memcmp(boot_state->guid, persist->guid, 16) ||
        !persist->first_lba || persist->first_lba > persist->last_lba ||
        !boot_state->first_lba || boot_state->first_lba > boot_state->last_lba ||
        (persist->first_lba <= boot_state->last_lba && boot_state->first_lba <= persist->last_lba)) {
        return AWAI_EFI_DISK_BINDING;
    }
    switch (awai_efi_secure_boot(system_table)) {
        case AWAI_SECURE_BOOT_DISABLED: return AWAI_EFI_SECURE_BOOT_DISABLED;
        case AWAI_SECURE_BOOT_SETUP: return AWAI_EFI_SECURE_BOOT_UNPROVISIONED;
        case AWAI_SECURE_BOOT_ENFORCING: break;
        default: return AWAI_EFI_SECURE_BOOT_UNREADABLE;
    }
    if (!awai_efi_get_linked_backend(system_table, selected, persist, boot_state, registrar, &request)) {
        struct awai_tpm_nv_rollback transport = {0};
        if (awai_tpm_nv_bind_tcg2(registrar, &transport))
            report_boot_pcrs(system_table, &transport, linked_pcr_source);
        return AWAI_EFI_PROVIDER_ABSENT;
    }
    struct awai_efi_provider *provider = &request.provider;
    const struct awai_efi_policy *policy = request.policy;
    if (!awai_efi_same_disk(selected, &provider->disk) || !provider->platform ||
        !awai_avb_key_matches(provider->platform, awai_7735hs_release_avb_key,
                              sizeof(awai_7735hs_release_avb_key)) || !provider->persist ||
        provider->shared_persist || provider->platform->shared_state || !request.boot_state_storage
        || provider->platform->new_operation_id || provider->platform->operation_id_context
        || !provider->platform->rollback || provider->platform->read_persist
        || provider->platform->replace_persist
        || &request.boot_state_storage->partition == provider->persist
        || memcmp(persist->guid, request.persist_part_uuid, 16) || !request.tables || !policy ||
        !policy->read_device_status || !policy->read_partition_attributes ||
        !policy->read_persistent_value || !policy->write_persistent_value ||
        !policy->handle_verification_result || !policy->write_lock_state ||
        !policy->factory_data_reset || !policy->get_one_shot_boot_mode || !policy->handle_loaded_os) {
        return AWAI_EFI_PROVIDER_POLICY;
    }
    struct awai_avb_platform *platform = request.platform;
    if (!platform || platform != provider->platform || !request.rollback
        || platform->rollback != request.rollback
        || !!request.rollback_initial_values != !!request.rollback_initial_value_count)
        return AWAI_EFI_PROVIDER_POLICY;
    if (!awai_tpm_nv_bind_tcg2(registrar, request.rollback))
        return AWAI_EFI_TPM_TRANSPORT;
    if (!awai_state_efi_bind_partition(request.boot_state_storage, system_table, selected,
                                      boot_state, request.legacy_writers_fenced,
                                      request.durable_ordering_proven))
        return AWAI_EFI_SLOT_STORAGE;
    provider->shared_persist = &request.boot_state_storage->shared;
    platform->shared_state = provider->shared_persist;
    platform->operation_id_context = request.rollback;
    platform->new_operation_id = new_operation_id;
    if (!awai_efi_tables_init(request.tables, provider->platform, policy))
        return AWAI_EFI_PROTOCOL_PUBLISH;
    if (request.rollback_initial_values
        && !awai_tpm_nv_initialize(request.rollback, request.rollback_initial_values,
                                   request.rollback_initial_value_count))
        return AWAI_EFI_PROVIDER_POLICY;
    request.tables->boot.handle_loaded_os = close_rollback_writer;
    provider->boot_control = &request.tables->boot;
    provider->avb = &request.tables->avb;
    if (awai_efi_start_provider(selected, provider, registrar, request.entries, request.entry_count,
                               request.rollback_locations, request.rollback_location_count))
        return AWAI_EFI_REGISTERED;
    report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
    return AWAI_EFI_PROTOCOL_PUBLISH;
}
