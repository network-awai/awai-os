/* SPDX-License-Identifier: Apache-2.0 */
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "boot-state-android.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <sys/file.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>

static bool same_device(int fd, dev_t expected_device) {
    struct stat info;
    return fstat(fd, &info) == 0 && S_ISBLK(info.st_mode) && info.st_rdev == expected_device;
}

static bool valid_offset(const struct awai_state_android *state, size_t offset) {
    return state->locked && offset < AWAI_STATE_BYTES && offset % AWAI_STATE_BLOCK == 0
        && same_device(state->fd, state->expected_device);
}

static bool state_read(void *context, size_t offset, void *block) {
    struct awai_state_android *state = context;
    if (!block || !valid_offset(state, offset))
        return false;
    ssize_t bytes;
    do {
        bytes = pread(state->fd, block, AWAI_STATE_BLOCK, (off_t)(state->base + offset));
    } while (bytes < 0 && errno == EINTR);
    return bytes == AWAI_STATE_BLOCK;
}

static bool state_write(void *context, size_t offset, const void *block) {
    struct awai_state_android *state = context;
    if (!block || !valid_offset(state, offset))
        return false;
    ssize_t bytes;
    do {
        bytes = pwrite(state->fd, block, AWAI_STATE_BLOCK, (off_t)(state->base + offset));
    } while (bytes < 0 && errno == EINTR);
    return bytes == AWAI_STATE_BLOCK;
}

static bool state_flush(void *context) {
    struct awai_state_android *state = context;
    if (!state->locked || !same_device(state->fd, state->expected_device))
        return false;
    int result;
    do {
        result = fsync(state->fd);
    } while (result < 0 && errno == EINTR);
    return result == 0;
}

bool awai_state_android_bind(struct awai_state_android *state, struct awai_state_io *out,
                              int fd, dev_t expected_device, uint64_t region_offset) {
    if (!state || !out || state->locked || region_offset % AWAI_STATE_BLOCK
        || region_offset > INT64_MAX - AWAI_STATE_BYTES || !same_device(fd, expected_device))
        return false;
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0 || (flags & O_ACCMODE) != O_RDWR || (flags & (O_APPEND | O_DIRECT)))
        return false;
    uint64_t capacity;
    int sector_size;
    if (ioctl(fd, BLKGETSIZE64, &capacity) != 0 || ioctl(fd, BLKSSZGET, &sector_size) != 0
        || (sector_size != 512 && sector_size != AWAI_STATE_BLOCK)
        || capacity < region_offset + AWAI_STATE_BYTES || flock(fd, LOCK_EX | LOCK_NB) != 0)
        return false;
    *state = (struct awai_state_android){
        .fd = fd, .expected_device = expected_device, .base = region_offset, .locked = true,
    };
    *out = (struct awai_state_io){state, state_read, state_write, state_flush};
    return true;
}

bool awai_state_android_release(struct awai_state_android *state) {
    if (!state || !state->locked || flock(state->fd, LOCK_UN) != 0)
        return false;
    state->locked = false;
    return true;
}
