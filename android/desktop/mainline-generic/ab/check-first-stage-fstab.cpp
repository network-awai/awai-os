#include <sys/mount.h>

#include <cstdlib>
#include <iostream>
#include <set>
#include <string>

#include "first_stage_awai_ab.h"

bool FixtureBootConfig(const std::string& key, std::string* value)
        asm("__wrap__Z22fs_mgr_get_boot_configRKNSt3__112basic_stringIcNS_11char_traitsIcEENS_9allocatorIcEEEEPS5_");

static std::string slot_suffix;

bool FixtureBootConfig(const std::string& key, std::string* value) {
    if (key != "slot_suffix" || slot_suffix.empty()) {
        return false;
    }
    *value = slot_suffix;
    return true;
}

#define CHECK(condition)                                                     \
    do {                                                                     \
        if (!(condition)) {                                                  \
            std::cerr << "Failed: " << #condition << '\n';                    \
            return EXIT_FAILURE;                                             \
        }                                                                    \
    } while (false)

int main(int argc, char** argv) {
    using android::fs_mgr::Fstab;
    using android::fs_mgr::ReadFstabFromFile;
    using android::init::AwaiAbBoot;
    using android::init::AwaiAbRoute;
    using android::init::CheckAwaiAbFstab;
    using android::init::SelectAwaiAbRoute;
    CHECK(argc == 2);

    const AwaiAbBoot approved = {
        "generic_x86_64_v1", "generic_awai_ab", "_a", "41574149-0000-424f-8000-00000000000a",
        "green", "sha256", "4096", std::string(64, 'a'),
    };
    CHECK(SelectAwaiAbRoute({}, false, true) == AwaiAbRoute::Legacy);
    CHECK(SelectAwaiAbRoute({}, true, true) == AwaiAbRoute::Reject);
    CHECK(SelectAwaiAbRoute(approved, false, true) == AwaiAbRoute::Reject);
    CHECK(SelectAwaiAbRoute(approved, true, false) == AwaiAbRoute::Reject);
    CHECK(SelectAwaiAbRoute(approved, true, true) == AwaiAbRoute::FirstStage);

    auto bad = approved;
    for (auto field : {&AwaiAbBoot::marker, &AwaiAbBoot::fstab_suffix, &AwaiAbBoot::slot,
                       &AwaiAbBoot::boot_part_uuid, &AwaiAbBoot::verified_boot_state,
                       &AwaiAbBoot::vbmeta_hash_alg, &AwaiAbBoot::vbmeta_size,
                       &AwaiAbBoot::vbmeta_digest}) {
        bad = approved;
        (bad.*field).clear();
        CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    }
    bad = approved;
    bad.slot = "_c";
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    bad = approved;
    bad.slot = "_b";
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    bad.boot_part_uuid = "41574149-0000-424f-8000-00000000000b";
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::FirstStage);
    bad = approved;
    bad.boot_part_uuid = "00000000-0000-0000-0000-000000000000";
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    bad = approved;
    bad.verified_boot_state = "orange";
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    std::cout << "PASS: explicit A/B handoff and negative controls\n";
    Fstab fstab;
    CHECK(!ReadFstabFromFile(argv[1], &fstab));
    CHECK(fstab.empty());
    std::cout << "PASS: missing boot slot rejected\n";
    for (const auto* suffix : {"_a", "_b"}) {
        slot_suffix = suffix;
        CHECK(ReadFstabFromFile(argv[1], &fstab));
        std::set<std::string> remaining = {
            "/metadata", "/system", "/vendor", "/system_dlkm", "/vendor_dlkm",
        };
        for (const auto& entry : fstab) {
            const auto& flags = entry.fs_mgr_flags;
            CHECK(remaining.erase(entry.mount_point) == 1);
            CHECK(flags.first_stage_mount && !flags.formattable && !flags.no_fail);
            if (entry.mount_point == "/metadata") {
                CHECK(entry.fs_type == "ext4");
                CHECK(entry.blk_device == "/dev/block/by-name/awai_ab_metadata");
                CHECK(!flags.logical && !flags.slot_select && !flags.avb);
            } else {
                CHECK(entry.fs_type == "erofs" && (entry.flags & MS_RDONLY));
                CHECK(entry.blk_device == entry.mount_point.substr(1) + suffix);
                CHECK(entry.logical_partition_name == entry.blk_device);
                CHECK(flags.logical && flags.slot_select && flags.avb);
                CHECK(entry.vbmeta_partition.empty());
            }
        }
        CHECK(remaining.empty());
        CHECK(CheckAwaiAbFstab(fstab, suffix));
        CHECK(!CheckAwaiAbFstab(fstab, suffix == std::string("_a") ? "_b" : "_a"));
        auto unsafe_fstab = fstab;
        unsafe_fstab.front().blk_device = "/dev/block/by-name/metadata";
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        unsafe_fstab = fstab;
        auto* system = android::fs_mgr::GetEntryForMountPoint(&unsafe_fstab, "/system");
        system->fs_mgr_flags.avb = false;
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        system->fs_mgr_flags.avb = true;
        system->avb_keys = "/avb/other-key.avbpubkey";
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        system->avb_keys.clear();
        system->avb_hashtree_digest = std::string(64, 'a');
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        unsafe_fstab = fstab;
        unsafe_fstab.emplace_back().mount_point = "/data";
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        std::cout << "PASS: " << suffix << " logical partitions, AVB flags and isolated metadata\n";
    }
}
