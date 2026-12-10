/* SPDX-License-Identifier: Apache-2.0 */
#include "AwaiBootState.h"
#include <android-base/logging.h>

#include <fcntl.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cstring>
#include <string>
#include <utility>

namespace libgrub_boot_control {

bool AwaiBootState::Open(libgrub_editenv::GrubEnvMap* map) {
    // Generic init publishes this node only after checking PARTUUID and the
    // boot NVMe namespace. Do not use the generic by-name alias.
    fd_.reset(TEMP_FAILURE_RETRY(open("/dev/block/awai_boot_state", O_RDWR | O_CLOEXEC | O_NOFOLLOW)));
    struct stat details{};
    return fd_.ok() && fstat(fd_.get(), &details) == 0 && S_ISBLK(details.st_mode)
        && awai_state_android_bind(&state_, &io_, fd_.get(), details.st_rdev, 0)
        && Read(map);
}

bool AwaiBootState::Read(libgrub_editenv::GrubEnvMap* map) {
    awai_shared_snapshot snapshot{};
    libgrub_editenv::GrubEnvMap parsed;
    if (!awai_state_read(&io_, &snapshot) ||
        !libgrub_editenv::ParseStringToMap(std::string(snapshot.env, sizeof(snapshot.env)), &parsed))
        return false;
    current_ = snapshot;
    *map = std::move(parsed);
    return true;
}

bool AwaiBootState::Commit(libgrub_editenv::GrubEnvMap* map) {
    const auto next = libgrub_editenv::GenerateStringFromMap(*map);
    awai_shared_operation_id id{};
    if (next.size() == sizeof(current_.env)
        && TEMP_FAILURE_RETRY(getrandom(id.bytes, sizeof(id.bytes), 0)) == static_cast<ssize_t>(sizeof(id.bytes))) {
        const uint64_t generation = current_.generation;
        auto result = awai_state_commit(&io_, &id, &current_, next.data());
        if (result == AWAI_SHARED_UNCONFIRMED)
            result = awai_state_commit(&io_, &id, &current_, next.data());
        if (result == AWAI_SHARED_COMMITTED && Read(map) &&
            current_.generation == generation + 1 && next.compare(0, next.size(), current_.env,
                                                                  sizeof(current_.env)) == 0)
            return true;
    }
    // Re-sync the in-memory map rather than keep a failed mutation.
    CHECK(Read(map)) << "Shared boot state readback failed";
    return false;
}

}  // namespace libgrub_boot_control
