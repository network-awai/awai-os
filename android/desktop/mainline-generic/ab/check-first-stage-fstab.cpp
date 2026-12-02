#include <sys/mount.h>

#include <cstdlib>
#include <iostream>
#include <set>
#include <string>

#include "fstab/fstab.h"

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
    CHECK(argc == 2);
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
        std::cout << "PASS: " << suffix << " logical partitions, AVB flags and isolated metadata\n";
    }
}
