/* SPDX-License-Identifier: Apache-2.0 */
#pragma once

#include <android-base/unique_fd.h>
#include <libgrub_editenv.h>
#include "boot-state-android.h"

namespace libgrub_boot_control {

class AwaiBootState {
  public:
    bool Open(libgrub_editenv::GrubEnvMap* map);
    bool Commit(libgrub_editenv::GrubEnvMap* map);

  private:
    bool Read(libgrub_editenv::GrubEnvMap* map);
    android::base::unique_fd fd_;
    awai_state_android state_{};
    awai_state_io io_{};
    awai_shared_snapshot current_{};
};

}  // namespace libgrub_boot_control
