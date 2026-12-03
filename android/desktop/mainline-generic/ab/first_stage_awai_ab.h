/* SPDX-License-Identifier: Apache-2.0 */
#pragma once

#include <sys/mount.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <string>
#include <string_view>

#include <fstab/fstab.h>

namespace android::init {

inline constexpr char kAwaiAbFstab[] = "/system/etc/fstab.generic_awai_ab";
inline constexpr char kAwaiAbNestedFstab[] = "/first_stage_ramdisk/system/etc/fstab.generic_awai_ab";

enum class AwaiAbRoute { Legacy, FirstStage, Reject };

struct AwaiAbBoot {
    std::string marker;
    std::string fstab_suffix;
    std::string slot;
    std::string boot_part_uuid;
    std::string verified_boot_state;
    std::string vbmeta_hash_alg;
    std::string vbmeta_size;
    std::string vbmeta_digest;
    std::string persist_part_uuid;
    std::string boot_state_part_uuid{};
};

inline bool AwaiAbIsHex(std::string_view value) {
    return value.find_first_not_of("0123456789abcdefABCDEF") == std::string_view::npos;
}

inline bool AwaiAbIsPartitionUuid(std::string_view uuid) {
    if (uuid.size() != 36 || uuid == "00000000-0000-0000-0000-000000000000") return false;
    constexpr std::string_view shape = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx";
    for (size_t i = 0; i < shape.size(); ++i) {
        constexpr std::string_view digits = "0123456789abcdef";
        if (shape[i] == '-' ? uuid[i] != '-' : digits.find(uuid[i]) == std::string_view::npos) {
            return false;
        }
    }
    return true;
}

inline AwaiAbRoute SelectAwaiAbRoute(const AwaiAbBoot& boot, bool has_candidate_fstab,
                                    bool normal_boot) {
    constexpr std::string_view kSuffix = "generic_awai_ab";
    if (boot.marker.empty() && boot.fstab_suffix != kSuffix && !has_candidate_fstab) {
        return AwaiAbRoute::Legacy;
    }
    // These are the boot_a and boot_b GUIDs shared by the planner and EFI handoff.
    const char* const expected_boot_uuid = boot.slot == "_a" ? "41574149-0000-424f-8000-00000000000a"
                                                            : "41574149-0000-424f-8000-00000000000b";
    const bool shared_state = boot.marker == "generic_x86_64_v3";
    if (shared_state ? (!AwaiAbIsPartitionUuid(boot.boot_state_part_uuid) ||
                        boot.boot_state_part_uuid == boot.boot_part_uuid ||
                        boot.boot_state_part_uuid == boot.persist_part_uuid)
                     : !boot.boot_state_part_uuid.empty()) {
        return AwaiAbRoute::Reject;
    }
    if ((!shared_state && boot.marker != "generic_x86_64_v2") || boot.fstab_suffix != kSuffix || !has_candidate_fstab ||
        !normal_boot || (boot.slot != "_a" && boot.slot != "_b") ||
        boot.boot_part_uuid != expected_boot_uuid || boot.verified_boot_state != "green" ||
        !AwaiAbIsPartitionUuid(boot.persist_part_uuid) || boot.persist_part_uuid == boot.boot_part_uuid ||
        boot.vbmeta_hash_alg != "sha256" || boot.vbmeta_digest.size() != 64 ||
        !AwaiAbIsHex(boot.vbmeta_digest)) {
        return AwaiAbRoute::Reject;
    }
    size_t vbmeta_size = 0;
    const char* const size_end = boot.vbmeta_size.data() + boot.vbmeta_size.size();
    const auto parsed = std::from_chars(boot.vbmeta_size.data(), size_end, vbmeta_size);
    if (parsed.ec != std::errc{} || parsed.ptr != size_end || vbmeta_size == 0) {
        return AwaiAbRoute::Reject;
    }
    return AwaiAbRoute::FirstStage;
}

inline bool CheckAwaiAbFstab(const fs_mgr::Fstab& fstab, const std::string& slot) {
    constexpr std::array<std::string_view, 4> kPartitions = {
            "system", "vendor", "system_dlkm", "vendor_dlkm",
    };
    if (fstab.size() != kPartitions.size() + 3) return false;
    const auto* misc = fs_mgr::GetEntryForMountPoint(&fstab, "/misc");
    if (!misc || misc->blk_device != "/dev/block/by-name/misc" || misc->fs_type != "emmc" ||
        misc->flags != 0 || !misc->fs_options.empty() || misc->fs_mgr_flags.first_stage_mount ||
        misc->fs_mgr_flags.late_mount || misc->fs_mgr_flags.logical || misc->fs_mgr_flags.avb ||
        misc->fs_mgr_flags.slot_select || misc->fs_mgr_flags.slot_select_other ||
        misc->fs_mgr_flags.formattable || misc->fs_mgr_flags.no_fail) {
        return false;
    }
    const auto* metadata = fs_mgr::GetEntryForMountPoint(&fstab, "/metadata");
    if (!metadata || metadata->fs_type != "ext4" ||
        metadata->blk_device != "/dev/block/by-name/awai_ab_metadata" ||
        !metadata->fs_mgr_flags.first_stage_mount || !metadata->fs_mgr_flags.wait ||
        !metadata->fs_mgr_flags.check || !metadata->fs_mgr_flags.ext_meta_csum ||
        metadata->fs_mgr_flags.logical || metadata->fs_mgr_flags.slot_select ||
        metadata->fs_mgr_flags.slot_select_other || !metadata->avb_keys.empty() ||
        !metadata->avb_hashtree_digest.empty() || !metadata->vbmeta_partition.empty() ||
        metadata->fs_mgr_flags.avb || metadata->fs_mgr_flags.formattable ||
        metadata->fs_mgr_flags.no_fail) {
        return false;
    }

    const auto* data = fs_mgr::GetEntryForMountPoint(&fstab, "/data");
    if (!data || data->fs_type != "ext4" || data->blk_device != "/dev/block/by-name/userdata" ||
        (data->flags & MS_RDONLY) || !data->fs_mgr_flags.late_mount ||
        !data->fs_mgr_flags.wait || !data->fs_mgr_flags.check || !data->fs_mgr_flags.quota ||
        !data->fs_mgr_flags.file_encryption || !data->fs_mgr_flags.checkpoint_blk ||
        data->encryption_options != "aes-256-xts:aes-256-cts:v2" ||
        data->metadata_key_dir != "/metadata/vold/metadata_encryption" ||
        data->fs_mgr_flags.first_stage_mount || data->fs_mgr_flags.logical ||
        data->fs_mgr_flags.slot_select || data->fs_mgr_flags.slot_select_other ||
        data->fs_mgr_flags.avb || data->fs_mgr_flags.no_fail || data->fs_mgr_flags.formattable) {
        return false;
    }

    return std::all_of(kPartitions.begin(), kPartitions.end(), [&](std::string_view name) {
        const std::string path = std::string(name);
        const std::string device = path + slot;
        const auto* entry = fs_mgr::GetEntryForMountPoint(&fstab, "/" + path);
        return entry && entry->fs_type == "erofs" && (entry->flags & MS_RDONLY) &&
               entry->blk_device == device && entry->logical_partition_name == device &&
               entry->fs_mgr_flags.first_stage_mount && entry->fs_mgr_flags.logical &&
               entry->fs_mgr_flags.slot_select && entry->fs_mgr_flags.avb &&
               !entry->fs_mgr_flags.slot_select_other && entry->avb_keys.empty() &&
               entry->avb_hashtree_digest.empty() &&
               !entry->fs_mgr_flags.formattable && !entry->fs_mgr_flags.no_fail &&
               entry->vbmeta_partition == "vbmeta";
    });
}

}  // namespace android::init
