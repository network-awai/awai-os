/* SPDX-License-Identifier: Apache-2.0 */
#pragma once

#include <optional>
#include <string_view>

#include "uevent.h"

namespace android::init {

inline constexpr char kAwaiAbBootStateDevice[] = "/dev/block/awai_boot_state";
inline constexpr char kAwaiAbPersistDevice[] = "/dev/block/awai_ab_persist";

// ueventd's NVMe by-name links are scoped to the controller. The immediate
// parent of a partition's kernel device path identifies its namespace.
inline std::string_view AwaiAbNvmeNamespace(const Uevent& event) {
    const std::string_view path(event.path);
    const size_t slash = path.rfind('/');
    if (!path.starts_with("/devices/") || slash == std::string_view::npos ||
        event.partition_num <= 0 || event.major <= 0 || event.minor < 0 ||
        path.substr(slash + 1) != event.device_name) {
        return {};
    }
    const auto parent = path.substr(0, slash);
    const auto disk = parent.substr(parent.rfind('/') + 1);
    const auto separator = disk.find('n', 4);
    if (!disk.starts_with("nvme") || separator <= 4 || separator == std::string_view::npos ||
        separator + 1 == disk.size() ||
        disk.substr(4, separator - 4).find_first_not_of("0123456789") != std::string_view::npos ||
        disk.substr(separator + 1).find_first_not_of("0123456789") != std::string_view::npos) {
        return {};
    }
    const std::string_view name(event.device_name);
    if (!name.starts_with(disk) || name.size() <= disk.size() + 1 || name[disk.size()] != 'p' ||
        name.substr(disk.size() + 1).find_first_not_of("0123456789") != std::string_view::npos) {
        return {};
    }
    return parent;
}

class AwaiAbPersistDeviceSelector {
  public:
    AwaiAbPersistDeviceSelector(std::string_view boot_uuid, std::string_view boot_label,
                                std::string_view persist_uuid, std::string_view label = "persist")
        : boot_uuid_(boot_uuid), boot_label_(boot_label), persist_uuid_(persist_uuid), label_(label) {}

    void Observe(const Uevent& event) {
        if (event.action != "add" || event.subsystem != "block") return;
        if (event.partition_uuid == boot_uuid_) {
            Remember(event, boot_label_, boot_);
        } else if (event.partition_uuid == persist_uuid_) {
            Remember(event, label_, persist_);
        } else if (event.partition_name == "userdata" && !AwaiAbNvmeNamespace(event).empty()) {
            Remember(event, "userdata", userdata_);
        }
    }

    std::optional<Uevent> Finish() const {
        if (invalid_ || !boot_ || !persist_ || !userdata_ ||
            AwaiAbNvmeNamespace(*boot_) != AwaiAbNvmeNamespace(*persist_) ||
            AwaiAbNvmeNamespace(*boot_) != AwaiAbNvmeNamespace(*userdata_) ||
            userdata_->partition_num <= boot_->partition_num ||
            boot_->path == persist_->path ||
            (boot_->major == persist_->major && boot_->minor == persist_->minor)) {
            return std::nullopt;
        }
        return persist_;
    }

  private:
    void Remember(const Uevent& event, std::string_view label, std::optional<Uevent>& previous) {
        if (event.partition_name != label || AwaiAbNvmeNamespace(event).empty() ||
            (previous && (previous->path != event.path || previous->major != event.major ||
                          previous->minor != event.minor))) {
            invalid_ = true;
        } else {
            previous = event;
        }
    }

    std::string_view boot_uuid_;
    std::string_view boot_label_;
    std::string_view persist_uuid_;
    std::string_view label_;
    std::optional<Uevent> boot_;
    std::optional<Uevent> persist_;
    std::optional<Uevent> userdata_;
    bool invalid_ = false;
};

}  // namespace android::init
