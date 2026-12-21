/* SPDX-License-Identifier: Apache-2.0 */
#include "boot-state-android.h"
#include <assert.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <unistd.h>

int main(int argc, char **argv) {
    assert(argc == 2);
    int fd = open(argv[1], O_RDWR);
    int second = open(argv[1], O_RDWR);
    assert(fd >= 0 && second >= 0);
    struct stat device;
    uint64_t capacity;
    assert(fstat(fd, &device) == 0 && S_ISBLK(device.st_mode) && major(device.st_rdev) == 7);
    assert(ioctl(fd, BLKGETSIZE64, &capacity) == 0 && capacity == 6 * AWAI_STATE_BLOCK);
    struct awai_state_android state = {0}, duplicate = {0};
    struct awai_state_io io, unused;
    assert(!awai_state_android_bind(&state, &io, fd, device.st_rdev + 1, AWAI_STATE_BLOCK));
    assert(!awai_state_android_bind(&state, &io, fd, device.st_rdev, 1));
    assert(awai_state_android_bind(&state, &io, fd, device.st_rdev, AWAI_STATE_BLOCK));
    assert(!awai_state_android_bind(&duplicate, &unused, second, device.st_rdev, AWAI_STATE_BLOCK));

    static const char initial[AWAI_SHARED_PERSIST_ENV_BYTES] = "slot=a";
    static const char updated[AWAI_SHARED_PERSIST_ENV_BYTES] = "slot=b";
    struct awai_shared_snapshot snapshot;
    const struct awai_shared_operation_id update = {{8}};
    assert(awai_state_initialize(&io, initial) == AWAI_SHARED_COMMITTED);
    assert(awai_state_read(&io, &snapshot) && snapshot.generation == 1);
    assert(awai_state_commit(&io, &update, &snapshot, updated) == AWAI_SHARED_COMMITTED);
    assert(!io.write(io.context, AWAI_STATE_BYTES, updated));
    assert(awai_state_android_release(&state));
    assert(close(fd) == 0);
    assert(awai_state_android_bind(&duplicate, &io, second, device.st_rdev, AWAI_STATE_BLOCK));
    assert(awai_state_read(&io, &snapshot) && snapshot.generation == 2);
    assert(memcmp(snapshot.env, updated, sizeof(snapshot.env)) == 0);
    assert(awai_state_android_release(&duplicate));
    assert(close(second) == 0);
    puts("Block device identity, range, writer lock, flush and reopen checks passed");
    return 0;
}
