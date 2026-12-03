#include <sys/mount.h>

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <set>
#include <string>

#include "first_stage_awai_ab.h"
#include "first_stage_awai_ab_persist.h"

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
    using android::init::AwaiAbPersistDeviceSelector;
    using android::init::AwaiAbRoute;
    using android::init::CheckAwaiAbFstab;
    using android::init::SelectAwaiAbRoute;
    using android::init::Uevent;
    CHECK(argc == 2);

    const AwaiAbBoot approved = {
        "generic_x86_64_v2", "generic_awai_ab", "_a", "41574149-0000-424f-8000-00000000000a",
        "green", "sha256", "4096", std::string(64, 'a'), "832eb8db-846d-4c51-9bcb-b5ba5c201d62",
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
                       &AwaiAbBoot::vbmeta_digest, &AwaiAbBoot::persist_part_uuid}) {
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
    for (const auto* uuid : {"00000000-0000-0000-0000-000000000000",
                            "832eb8db_846d-4c51-9bcb-b5ba5c201d62",
                            approved.boot_part_uuid.c_str()}) {
        bad = approved;
        bad.persist_part_uuid = uuid;
        CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    }
    bad = approved;
    bad.marker = "generic_x86_64_v1";
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    auto protected_boot = approved;
    protected_boot.marker = "generic_x86_64_v3";
    CHECK(SelectAwaiAbRoute(protected_boot, true, true) == AwaiAbRoute::Reject);
    protected_boot.boot_state_part_uuid = "17171717-1717-1717-1717-171717171717";
    CHECK(SelectAwaiAbRoute(protected_boot, true, true) == AwaiAbRoute::FirstStage);
    bad = protected_boot;
    bad.boot_state_part_uuid = approved.persist_part_uuid;
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    bad = protected_boot;
    bad.marker = "generic_x86_64_v2";
    CHECK(SelectAwaiAbRoute(bad, true, true) == AwaiAbRoute::Reject);
    std::cout << "PASS: explicit A/B handoff and negative controls\n";

    Uevent boot{};
    const std::string controller = "/devices/pci0000:00/0000:00:03.0/nvme/nvme0/";
    boot.device_name = "nvme0n1p9";
    boot.path = controller + "nvme0n1/" + boot.device_name;
    boot.action = "add";
    boot.subsystem = "block";
    boot.partition_name = "boot_a";
    boot.partition_uuid = approved.boot_part_uuid;
    boot.partition_num = 9;
    boot.major = 259;
    boot.minor = 9;
    Uevent persist = boot;
    persist.device_name = "nvme0n1p4";
    persist.path = controller + "nvme0n1/" + persist.device_name;
    persist.partition_name = "persist";
    persist.partition_uuid = approved.persist_part_uuid;
    persist.partition_num = 4;
    persist.minor = 4;
    Uevent other = persist;
    other.device_name = "nvme0n2p4";
    other.path = controller + "nvme0n2/" + other.device_name;
    other.minor = 21;
    Uevent userdata = boot;
    userdata.device_name = "nvme0n1p14";
    userdata.path = controller + "nvme0n1/" + userdata.device_name;
    userdata.partition_name = "userdata";
    userdata.partition_uuid = "55b05c5c-e323-46d1-b096-b6a5f730d048";
    userdata.partition_num = 14;
    userdata.minor = 14;
    const auto select = [&](std::initializer_list<Uevent> events) {
        AwaiAbPersistDeviceSelector selector(approved.boot_part_uuid, "boot_a",
                                            approved.persist_part_uuid);
        for (const auto& event : events) selector.Observe(event);
        return selector.Finish();
    };
    CHECK(select({persist, boot, userdata}).value_or(Uevent{}).minor == 4);
    CHECK(select({persist, boot, persist, userdata, userdata}).value_or(Uevent{}).minor == 4);
    CHECK(!select({persist, boot}));
    CHECK(!select({boot}));
    CHECK(!select({boot, other, userdata}));
    CHECK(!select({boot, persist, other, userdata}));
    other.partition_uuid = "55b05c5c-e323-46d1-b096-b6a5f730d047";
    CHECK(select({other, boot, persist, userdata}).value_or(Uevent{}).minor == 4);
    other.partition_name = "userdata";
    CHECK(!select({other, boot, persist, userdata}));
    CHECK(!select({other, boot, persist}));
    userdata.partition_num = 5;
    CHECK(!select({boot, persist, userdata}));
    persist.partition_name = "userdata";
    CHECK(!select({boot, persist, userdata}));
    userdata.partition_num = 14;
    Uevent state = persist;
    state.partition_uuid = protected_boot.boot_state_part_uuid;
    state.partition_name = "awai_boot_state";
    AwaiAbPersistDeviceSelector shared(approved.boot_part_uuid, "boot_a",
                                      protected_boot.boot_state_part_uuid, "awai_boot_state");
    shared.Observe(boot);
    shared.Observe(state);
    CHECK(!shared.Finish());
    shared.Observe(userdata);
    CHECK(shared.Finish().value_or(Uevent{}).minor == 4);
    state.path = controller + "nvme0n2/nvme0n2p4";
    state.device_name = "nvme0n2p4";
    shared.Observe(state);
    CHECK(!shared.Finish());
    std::cout << "PASS: verified state and persist use the boot NVMe namespace with late userdata\n";

    Fstab fstab;
    CHECK(!ReadFstabFromFile(argv[1], &fstab));
    CHECK(fstab.empty());
    std::cout << "PASS: missing boot slot rejected\n";
    for (const auto* suffix : {"_a", "_b"}) {
        slot_suffix = suffix;
        CHECK(ReadFstabFromFile(argv[1], &fstab));
        std::set<std::string> remaining = {
            "/metadata", "/system", "/vendor", "/system_dlkm", "/vendor_dlkm", "/data", "/misc",
        };
        for (const auto& entry : fstab) {
            const auto& flags = entry.fs_mgr_flags;
            CHECK(remaining.erase(entry.mount_point) == 1);
            CHECK(!flags.formattable && !flags.no_fail);
            CHECK(flags.first_stage_mount ==
                  (entry.mount_point != "/data" && entry.mount_point != "/misc"));
            if (entry.mount_point == "/metadata") {
                CHECK(entry.fs_type == "ext4");
                CHECK(entry.blk_device == "/dev/block/by-name/awai_ab_metadata");
                CHECK(!flags.logical && !flags.slot_select && !flags.avb);
            } else if (entry.mount_point == "/data") {
                CHECK(entry.blk_device == "/dev/block/by-name/userdata");
                CHECK(flags.late_mount && flags.file_encryption && flags.checkpoint_blk);
            } else if (entry.mount_point == "/misc") {
                CHECK(entry.blk_device == "/dev/block/by-name/misc");
                CHECK(entry.fs_type == "emmc");
                CHECK(!flags.late_mount && !flags.logical && !flags.slot_select && !flags.avb);
            } else {
                CHECK(entry.fs_type == "erofs" && (entry.flags & MS_RDONLY));
                CHECK(entry.blk_device == entry.mount_point.substr(1) + suffix);
                CHECK(entry.logical_partition_name == entry.blk_device);
                CHECK(flags.logical && flags.slot_select && flags.avb);
                CHECK(entry.vbmeta_partition == "vbmeta");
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
        system->avb_hashtree_digest.clear();
        system->vbmeta_partition.clear();
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        system->vbmeta_partition = "vbmeta_vendor";
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        unsafe_fstab = fstab;
        auto* data = android::fs_mgr::GetEntryForMountPoint(&unsafe_fstab, "/data");
        data->blk_device = "/dev/block/by-name/awai_ab_userdata";
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        data->blk_device = "/dev/block/by-name/userdata";
        data->fs_mgr_flags.file_encryption = false;
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        unsafe_fstab = fstab;
        auto* misc = android::fs_mgr::GetEntryForMountPoint(&unsafe_fstab, "/misc");
        misc->blk_device = "/dev/block/by-name/userdata";
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        misc->blk_device = "/dev/block/by-name/misc";
        misc->fs_mgr_flags.first_stage_mount = true;
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        unsafe_fstab.erase(std::remove_if(unsafe_fstab.begin(), unsafe_fstab.end(),
                                         [](const auto& entry) { return entry.mount_point == "/misc"; }),
                           unsafe_fstab.end());
        CHECK(!CheckAwaiAbFstab(unsafe_fstab, suffix));
        std::cout << "PASS: " << suffix << " logical partitions, AVB flags and isolated metadata\n";
    }
}
