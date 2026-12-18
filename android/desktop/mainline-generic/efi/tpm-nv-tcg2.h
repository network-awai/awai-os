/* SPDX-License-Identifier: Apache-2.0 */
#ifndef AWAI_TPM_NV_TCG2_H
#define AWAI_TPM_NV_TCG2_H

#include "gbl-efi-registration.h"
#include "tpm-nv-rollback.h"

bool awai_tpm_nv_bind_tcg2(const struct awai_efi_registrar *registrar,
                           struct awai_tpm_nv_rollback *rollback);

#endif
