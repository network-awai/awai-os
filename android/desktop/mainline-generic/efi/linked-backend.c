/* SPDX-License-Identifier: Apache-2.0 */
#include "linked-backend.h"
#include "boot-pcr-evidence.h"
#include "factory-slot-state.h"
#include "release-avb-key.h"
#include "secure-boot-efi.h"
#include "tpm-nv-tcg2.h"
#include <string.h>

static const EfiChar16 linked_pcr_source[] =
    u"AWAI_EFI_SECURE_BOOT=ON\r\nAWAI_EFI_TPM2_PCR_SOURCE=LINKED_EFI\r\n";

struct awai_efi_tpm_commission_trace {
    void *transport;
    bool (*submit)(void *, const uint8_t *, size_t, uint8_t *, size_t);
    uint32_t last_command;
    uint32_t first_failed_command;
    uint32_t first_error;
    bool allow_absent_indexes;
};

static uint32_t tpm_wire_u32(const uint8_t *bytes) {
    return (uint32_t)bytes[0] << 24 | (uint32_t)bytes[1] << 16 |
        (uint32_t)bytes[2] << 8 | bytes[3];
}

static bool trace_commission_command(void *context, const uint8_t *command, size_t size,
                                     uint8_t *response, size_t capacity) {
    struct awai_efi_tpm_commission_trace *trace = context;
    if (size < 10 || capacity < 10)
        return false;
    trace->last_command = tpm_wire_u32(command + 6);
    bool submitted = trace->submit(trace->transport, command, size, response, capacity);
    uint32_t error = submitted ? tpm_wire_u32(response + 6) : UINT32_MAX;
    bool expected_absence = trace->allow_absent_indexes && trace->last_command == 0x169 && error == 0x18b;
    if (error && !expected_absence && !trace->first_failed_command) {
        trace->first_failed_command = trace->last_command;
        trace->first_error = error;
    }
    return submitted;
}

static void print_tpm_trace_value(const EfiSystemTable *system, EfiChar16 *label, uint32_t value) {
    const EfiChar16 hex[] = u"0123456789abcdef";
    EfiChar16 digits[] = u"00000000\r\n";
    for (size_t i = 0; i < 8; ++i)
        digits[i] = hex[(value >> (28 - i * 4)) & 15];
    system->con_out->output_string(system->con_out, label);
    system->con_out->output_string(system->con_out, digits);
}

static bool commission_enrolled_policy(const EfiSystemTable *system,
                                        struct awai_tpm_nv_rollback *rollback,
                                        struct awai_tpm_nv_enrolled_policy *profile) {
    struct awai_efi_tpm_commission_trace trace = {
        .transport = rollback->transport, .submit = rollback->submit,
        .allow_absent_indexes = profile->define_factory_indexes,
    };
    rollback->transport = &trace;
    rollback->submit = trace_commission_command;
    bool ready = awai_tpm_nv_commission_enrolled_policy(rollback, profile);
    rollback->transport = trace.transport;
    rollback->submit = trace.submit;
    if (!ready && system->con_out && system->con_out->output_string) {
        print_tpm_trace_value(system, u"AWAI_EFI_TPM2_COMMISSION_LAST_CC=", trace.last_command);
        print_tpm_trace_value(system, u"AWAI_EFI_TPM2_COMMISSION_FIRST_FAILED_CC=", trace.first_failed_command);
        print_tpm_trace_value(system, u"AWAI_EFI_TPM2_COMMISSION_FIRST_RC=", trace.first_error);
    }
    return ready;
}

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

bool awai_efi_prepare_normal_backend(struct awai_efi_normal_backend *backend,
                                     const struct awai_efi_disk_identity *selected,
                                     bool (*legacy_writers_fenced)(void *context),
                                     bool (*durable_ordering_proven)(void *context),
                                     struct awai_efi_backend_request *request) {
    if (!backend || !selected || !selected->media || !request || backend->platform.disk
        || !legacy_writers_fenced || !durable_ordering_proven)
        return false;

    backend->platform = (struct awai_avb_platform) {
        .disk = (void *)selected->media,
        .expected_key = awai_7735hs_release_avb_key,
        .expected_key_size = sizeof(awai_7735hs_release_avb_key),
        .rollback = &backend->rollback,
    };
    *request = (struct awai_efi_backend_request) {
        .provider = {.disk = *selected, .platform = &backend->platform},
        .platform = &backend->platform,
        .rollback = &backend->rollback,
        .tables = &backend->tables,
        .policy = awai_efi_normal_boot_policy(),
        .enrolled_policy = &backend->enrolled,
        .factory_environment = backend->factory_environment,
        .migration = backend->migration,
        .allow_recommission = backend->allow_recommission,
        .boot_state_storage = &backend->boot_state,
        .legacy_writers_fenced = legacy_writers_fenced,
        .durable_ordering_proven = durable_ordering_proven,
    };
    return true;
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
                              sizeof(awai_7735hs_release_avb_key)) || provider->persist ||
        provider->shared_persist || provider->platform->shared_state || !request.boot_state_storage
        || provider->platform->new_operation_id || provider->platform->operation_id_context
        || !provider->platform->rollback || provider->platform->read_persist
        || provider->platform->replace_persist
        || !request.tables || !policy ||
        !policy->read_device_status || !policy->read_partition_attributes ||
        !policy->read_persistent_value || !policy->write_persistent_value ||
        !policy->handle_verification_result || !policy->write_lock_state ||
        !policy->factory_data_reset || !policy->get_one_shot_boot_mode || !policy->handle_loaded_os) {
        return AWAI_EFI_PROVIDER_POLICY;
    }
    struct awai_avb_platform *platform = request.platform;
    if (!platform || platform != provider->platform || !request.rollback
        || platform->rollback != request.rollback
        || (!request.enrolled_policy && !request.rollback->managed_verity)
        || (request.enrolled_policy && (request.rollback_initial_values || request.rollback_location_count))
        || (request.migration && (!request.enrolled_policy || request.factory_environment
            || policy != awai_efi_normal_boot_policy()
            || !awai_efi_predecessors_revoked(system_table, request.migration->revoked_images,
                                              request.migration->revoked_image_count)))
        || (request.factory_environment && (!request.enrolled_policy
            || policy != awai_efi_normal_boot_policy()))
        || !!request.rollback_initial_values != !!request.rollback_initial_value_count)
        return AWAI_EFI_PROVIDER_POLICY;
    if (!awai_tpm_nv_bind_tcg2(registrar, request.rollback))
        return AWAI_EFI_TPM_TRANSPORT;
    if (request.enrolled_policy && request.enrolled_policy->bind_gbl_epoch
        && !awai_tpm_measure_gbl_epoch(request.rollback)) {
        report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
        return AWAI_EFI_GBL_MEASUREMENT;
    }
    const bool needs_commissioning = request.enrolled_policy
        && !awai_tpm_nv_attach_enrolled_policy(request.rollback, request.enrolled_policy);
    if (needs_commissioning && !request.factory_environment && !request.migration) {
        report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
        return AWAI_EFI_PROVIDER_POLICY;
    }
    if (!awai_state_efi_bind_partition(request.boot_state_storage, system_table, selected,
                                      boot_state, request.legacy_writers_fenced,
                                      request.durable_ordering_proven))
        return AWAI_EFI_SLOT_STORAGE;
    if (needs_commissioning && request.migration) {
        if (!awai_tpm_nv_migrate_enrolled_policy(request.rollback, request.enrolled_policy,
                                                &request.migration->source)) {
            report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
            return AWAI_EFI_PROVIDER_POLICY;
        }
        if (system_table->con_out && system_table->con_out->output_string)
            system_table->con_out->output_string(system_table->con_out, u"AWAI_EFI_TPM_NV_MIGRATED\r\n");
    } else if (needs_commissioning) {
        struct awai_shared_snapshot snapshot;
        const bool snapshot_read =
            awai_shared_persist_read(&request.boot_state_storage->shared, selected->media, &snapshot);
        const uint32_t refusal = awai_efi_factory_commission_refusal(
            snapshot_read, snapshot_read && awai_factory_snapshot_matches(&snapshot, *request.factory_environment));
        if (refusal == AWAI_EFI_TPM_POLICY_MISMATCH)
            report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
        if (refusal != AWAI_EFI_REGISTERED)
            return refusal;
        if (!request.allow_recommission && !awai_efi_never_commissioned(system_table)) {
            report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
            return AWAI_EFI_ALREADY_COMMISSIONED;
        }
        if (!commission_enrolled_policy(system_table, request.rollback, request.enrolled_policy)) {
            report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
            return AWAI_EFI_PROVIDER_POLICY;
        }
    }
    if (request.enrolled_policy && !awai_efi_record_commissioned(system_table)
        && system_table->con_out && system_table->con_out->output_string)
        system_table->con_out->output_string(system_table->con_out,
                                             u"AWAI_EFI_TPM2_COMMISSION_RECORD=FAILED\r\n");
    const struct awai_gpt_entry persist_entry = {
        .disk = selected->media, .partition = persist, .name = "persist", .linux_data = true,
    };
    provider->persist = persist;
    provider->shared_persist = &request.boot_state_storage->shared;
    platform->shared_state = provider->shared_persist;
    platform->operation_id_context = request.rollback;
    platform->new_operation_id = new_operation_id;
    platform->read_index = awai_tpm_nv_read;
    platform->advance_index = awai_tpm_nv_advance;
    provider->protected_nv_ready = awai_tpm_nv_ready;
    /* The normal EFI path hands the same selected disk to Rust GBL for all
     * image I/O. The legacy C direct-reader path keeps its callback contract. */
    provider->gbl_owns_partition_io = policy == awai_efi_normal_boot_policy()
        && request.enrolled_policy != NULL;
    if (!awai_efi_verified_tables_init(request.tables, provider->platform, policy))
        return AWAI_EFI_PROTOCOL_PUBLISH;
    if (request.rollback_initial_values) {
        struct awai_shared_snapshot candidate;
        if (!awai_shared_persist_read(provider->shared_persist, selected->media, &candidate)
            || candidate.generation != 1 || !awai_factory_slot_state(candidate.env))
            return AWAI_EFI_SLOT_STORAGE;
        if (!platform->partition_size || !platform->read_partition
            || !awai_tpm_nv_initialize(request.rollback, request.rollback_initial_values,
                                       request.rollback_initial_value_count))
            return AWAI_EFI_PROVIDER_POLICY;
    }
    provider->boot_control = &request.tables->tables.boot;
    provider->avb = &request.tables->tables.avb;
    if (awai_efi_start_provider(selected, provider, registrar, &persist_entry, 1,
                               request.rollback_locations, request.rollback_location_count)) {
        if (system_table->con_out && system_table->con_out->output_string) {
            if (needs_commissioning && !request.migration)
                system_table->con_out->output_string(system_table->con_out,
                                                     u"AWAI_EFI_TPM2_NV=COMMISSIONED\r\n");
            system_table->con_out->output_string(system_table->con_out,
                                                 u"AWAI_EFI_BOOT_PROVIDERS=REGISTERED\r\n");
        }
        return AWAI_EFI_REGISTERED;
    }
    report_boot_pcrs(system_table, request.rollback, linked_pcr_source);
    return AWAI_EFI_PROTOCOL_PUBLISH;
}
