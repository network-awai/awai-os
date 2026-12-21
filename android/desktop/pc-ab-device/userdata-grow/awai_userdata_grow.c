// SPDX-License-Identifier: Apache-2.0
//
// AWAI-4332: grow the mounted ext4 /data to the size of its block device.
//
//   awai_userdata_grow [--dry-run] [PATH]      (PATH defaults to /data/vendor)
//
// PATH is any directory on the mounted /data filesystem. The tool:
//   - refuses unless PATH and /data are on the same mounted filesystem and it is ext4 with 4 KiB blocks;
//   - reads the size of the block device under /data from sysfs (/sys/dev/block/MAJ:MIN/size), which
//     with metadata encryption is the dm-default-key device and so the whole userdata partition;
//   - waits for a block checkpoint: if a dm-bow device is under /data and its state is not 2
//     (committed), it does nothing and exits 0, so the next boot or the commit trigger retries;
//   - grows the filesystem online with EXT4_IOC_RESIZE_FS to the whole device. The kernel never
//     shrinks, never grows past the device, and does nothing when the size is already reached.
// It never formats, never writes the partition table, and never touches the block device itself.
// The result is printed as one line and, on Android, kept in vendor.awai.userdata_grow.result.
// Exit status: 0 grown / already full / skipped by a guard, 1 error, 2 usage.

#include <dirent.h>
#include <stdarg.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/sysmacros.h>
#include <unistd.h>

#ifdef __ANDROID__
#include <cutils/properties.h>
#endif

#ifndef EXT4_SUPER_MAGIC
#define EXT4_SUPER_MAGIC 0xEF53
#endif
#ifndef EXT4_IOC_RESIZE_FS
#define EXT4_IOC_RESIZE_FS _IOW('f', 16, uint64_t)
#endif

#define BLOCK_SIZE 4096u
#define SECTOR_SIZE 512u
#define MAX_DEPTH 8

static const char *g_sysfs = "/sys";
static char g_result[192];

static void finish(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void finish(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(g_result, sizeof(g_result), fmt, ap);
    va_end(ap);
    printf("awai_userdata_grow: %s\n", g_result);
    fflush(stdout);
#ifdef __ANDROID__
    property_set("vendor.awai.userdata_grow.result", g_result);
#endif
}

static int read_u64_file(const char *path, uint64_t *out) {
    char buf[64];
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return -1;
    ssize_t n = read(fd, buf, sizeof(buf) - 1);
    close(fd);
    if (n <= 0) return -1;
    buf[n] = '\0';
    char *end = NULL;
    errno = 0;
    unsigned long long v = strtoull(buf, &end, 10);
    if (errno || end == buf || (*end != '\n' && *end != '\0')) return -1;
    *out = (uint64_t)v;
    return 0;
}

// Returns 1 when a dm-bow device that is not committed sits under dir (a /sys/.../block/X
// directory), 0 when none, -1 when the stack cannot be read. Only dm slaves are followed:
// dm-bow is always a dm device, and a partition is a leaf.
static int bow_pending(const char *dir, int depth) {
    char path[512];
    if (depth > MAX_DEPTH) return -1;
    snprintf(path, sizeof(path), "%s/bow/state", dir);
    uint64_t state;
    if (access(path, F_OK) == 0) {
        if (read_u64_file(path, &state) != 0) return -1;
        if (state != 2) return 1;
    }
    snprintf(path, sizeof(path), "%s/slaves", dir);
    DIR *d = opendir(path);
    if (!d) return errno == ENOENT ? 0 : -1;
    int rc = 0;
    struct dirent *e;
    while ((e = readdir(d)) != NULL) {
        if (strncmp(e->d_name, "dm-", 3) != 0) continue;
        char child[512];
        snprintf(child, sizeof(child), "%s/slaves/%s", dir, e->d_name);
        int r = bow_pending(child, depth + 1);
        if (r != 0) {
            rc = r;
            if (r > 0) break;
        }
    }
    closedir(d);
    return rc;
}

int main(int argc, char **argv) {
    int dry_run = 0;
    const char *path = "/data/vendor";
    const char *mount_root = "/data";
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--dry-run") == 0) {
            dry_run = 1;
        } else if (strncmp(argv[i], "--sysfs=", 8) == 0) {  // tests only
            g_sysfs = argv[i] + 8;
        } else if (strncmp(argv[i], "--mount-root=", 13) == 0) {  // tests only
            mount_root = argv[i] + 13;
        } else if (argv[i][0] == '-') {
            fprintf(stderr, "usage: awai_userdata_grow [--dry-run] [PATH]\n");
            return 2;
        } else {
            path = argv[i];
        }
    }

    struct stat st_path, st_root;
    if (stat(path, &st_path) != 0 || stat(mount_root, &st_root) != 0) {
        finish("error:stat:%s", strerror(errno));
        return 1;
    }
    if (st_path.st_dev != st_root.st_dev) {
        finish("skip:not-on-%s", mount_root);
        return 0;
    }

    struct statfs sf;
    if (statfs(path, &sf) != 0) {
        finish("error:statfs:%s", strerror(errno));
        return 1;
    }
    if (sf.f_type != EXT4_SUPER_MAGIC) {
        finish("skip:fstype=0x%lx", (unsigned long)sf.f_type);
        return 0;
    }
    if ((uint64_t)sf.f_bsize != BLOCK_SIZE) {
        finish("skip:block-size=%lu", (unsigned long)sf.f_bsize);
        return 0;
    }

    char dev_dir[256], size_path[300];
    snprintf(dev_dir, sizeof(dev_dir), "%s/dev/block/%u:%u", g_sysfs, major(st_root.st_dev),
             minor(st_root.st_dev));
    snprintf(size_path, sizeof(size_path), "%s/size", dev_dir);
    uint64_t sectors = 0;
    if (read_u64_file(size_path, &sectors) != 0 || sectors == 0) {
        finish("error:device-size:%s", size_path);
        return 1;
    }
    uint64_t device_blocks = sectors * SECTOR_SIZE / BLOCK_SIZE;

    int bow = bow_pending(dev_dir, 0);
    if (bow < 0) {
        finish("error:checkpoint-state-unreadable");
        return 1;
    }
    if (bow > 0) {
        finish("skip:checkpoint-pending");
        return 0;
    }

    // statfs reports the size without the filesystem overhead, so it is always below the device
    // size. The kernel compares the real block count and returns 0 without change when equal.
    uint64_t before = (uint64_t)sf.f_blocks;
    if (device_blocks <= before) {
        finish("full:device=%" PRIu64 ",fs=%" PRIu64, device_blocks, before);
        return 0;
    }
    if (dry_run) {
        finish("dry-run:device=%" PRIu64 ",fs=%" PRIu64, device_blocks, before);
        return 0;
    }

    int fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) {
        finish("error:open:%s", strerror(errno));
        return 1;
    }
    uint64_t target = device_blocks;
    if (ioctl(fd, EXT4_IOC_RESIZE_FS, &target) != 0) {
        int err = errno;
        close(fd);
        finish("error:resize:%s", strerror(err));
        return 1;
    }
    struct statfs after;
    int rc = fstatfs(fd, &after);
    close(fd);
    if (rc != 0) {
        finish("error:statfs-after:%s", strerror(errno));
        return 1;
    }
    if ((uint64_t)after.f_blocks > before) {
        finish("grown:device=%" PRIu64 ",fs=%" PRIu64 "->%" PRIu64, device_blocks, before,
               (uint64_t)after.f_blocks);
    } else {
        finish("full:device=%" PRIu64 ",fs=%" PRIu64, device_blocks, (uint64_t)after.f_blocks);
    }
    return 0;
}
