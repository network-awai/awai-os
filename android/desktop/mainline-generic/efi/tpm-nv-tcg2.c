/* SPDX-License-Identifier: Apache-2.0 */
#include "tpm-nv-tcg2.h"

struct tcg2_protocol {
    const void *get_capability;
    const void *get_event_log;
    const void *hash_log_extend_event;
    awai_efi_status (AWAI_EFIAPI *submit_command)(struct tcg2_protocol *,
                                                  uint32_t, uint8_t *, uint32_t, uint8_t *);
};

static const struct awai_gbl_guid tcg2_guid = {
    0x607f766c, 0x7455, 0x42be, {0x93, 0x0b, 0xe4, 0xd7, 0x6d, 0xb2, 0x72, 0x0f},
};

static bool tcg2_submit(void *transport, const uint8_t *command, size_t size,
                        uint8_t *response, size_t capacity) {
    struct tcg2_protocol *tcg2 = transport;
    uint8_t input[128];
    if (!tcg2 || !tcg2->submit_command || !command || !response || size < 10
        || size > sizeof(input) || capacity < 10 || capacity > UINT32_MAX)
        return false;
    for (size_t i = 0; i < size; ++i)
        input[i] = command[i];
    return tcg2->submit_command(tcg2, (uint32_t)size, input, (uint32_t)capacity, response) == 0;
}

bool awai_tpm_nv_bind_tcg2(const struct awai_efi_registrar *registrar,
                           struct awai_tpm_nv_rollback *rollback) {
    if (!registrar || !registrar->locate_protocol || !rollback
        || rollback->submit || rollback->transport)
        return false;
    void *interface = NULL;
    if (registrar->locate_protocol(&tcg2_guid, NULL, &interface) != 0 || !interface)
        return false;
    const struct tcg2_protocol *tcg2 = interface;
    if (!tcg2->submit_command)
        return false;
    rollback->transport = interface;
    rollback->submit = tcg2_submit;
    return true;
}
