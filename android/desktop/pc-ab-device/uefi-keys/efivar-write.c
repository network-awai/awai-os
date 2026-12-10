/* Write one authenticated UEFI variable through efivarfs (AWAI-4316).
 *
 *   efivar-write NAME-GUID FILE.auth [append]
 *   efivar-write --contains NAME-GUID FILE     exit 0 when the variable's data contains FILE's bytes
 *
 * Writes the 4-byte attributes (NV|BS|RT|TIME_BASED_AUTH, plus APPEND_WRITE with "append") and FILE.auth in
 * one write(2), as efivarfs requires. An existing variable file is immutable; its flag is cleared first. Built static for the
 * installer initrd: gcc -static -Os -o efivar-write efivar-write.c
 */
#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>

static unsigned char *slurp(const char *file, long *size) {
    int fd = open(file, O_RDONLY);
    struct stat st;
    if (fd < 0 || fstat(fd, &st) || st.st_size <= 0 || st.st_size > (1 << 20))
        return NULL;
    unsigned char *data = malloc(st.st_size);
    if (!data || read(fd, data, st.st_size) != st.st_size)
        return NULL;
    close(fd);
    *size = st.st_size;
    return data;
}

static int contains(const char *name, const char *file) {
    char path[512];
    snprintf(path, sizeof path, "/sys/firmware/efi/efivars/%s", name);
    long have = 0, want = 0;
    unsigned char *var = slurp(path, &have), *needle = slurp(file, &want);
    if (!var || !needle || have < 4) {
        fprintf(stderr, "EFIVAR_CONTAINS_UNREADABLE %s\n", name);
        return 1;
    }
    for (long at = 4; at + want <= have; at++)
        if (!memcmp(var + at, needle, want)) {
            printf("EFIVAR_CONTAINS %s %s\n", name, file);
            return 0;
        }
    printf("EFIVAR_MISSING %s %s\n", name, file);
    return 1;
}

int main(int argc, char **argv) {
    if (argc == 4 && !strcmp(argv[1], "--contains") && !strchr(argv[2], '/'))
        return contains(argv[2], argv[3]);
    if (argc < 3 || argc > 4 || strchr(argv[1], '/') || (argc == 4 && strcmp(argv[3], "append"))) {
        fprintf(stderr, "usage: efivar-write NAME-GUID FILE.auth [append] | --contains NAME-GUID FILE\n");
        return 2;
    }
    char path[512];
    snprintf(path, sizeof path, "/sys/firmware/efi/efivars/%s", argv[1]);

    int in = open(argv[2], O_RDONLY);
    struct stat st;
    if (in < 0 || fstat(in, &st) || st.st_size <= 0 || st.st_size > (1 << 20)) {
        fprintf(stderr, "EFIVAR_INPUT_BAD %s\n", argv[2]);
        return 1;
    }
    unsigned char *buf = malloc(4 + st.st_size);
    const unsigned int attributes = argc == 4 ? 0x67 : 0x27;
    memcpy(buf, &attributes, 4);
    if (read(in, buf + 4, st.st_size) != st.st_size) {
        fprintf(stderr, "EFIVAR_INPUT_SHORT %s\n", argv[2]);
        return 1;
    }
    close(in);

    int existing = open(path, O_RDONLY);
    if (existing >= 0) {
        int flags = 0;
        if (ioctl(existing, FS_IOC_GETFLAGS, &flags) == 0 && (flags & FS_IMMUTABLE_FL)) {
            flags &= ~FS_IMMUTABLE_FL;
            if (ioctl(existing, FS_IOC_SETFLAGS, &flags)) {
                fprintf(stderr, "EFIVAR_IMMUTABLE_NOT_CLEARED %s: %s\n", argv[1], strerror(errno));
                return 1;
            }
        }
        close(existing);
    }
    int out = open(path, O_WRONLY | O_CREAT, 0644);
    if (out < 0) {
        fprintf(stderr, "EFIVAR_OPEN_FAILED %s: %s\n", argv[1], strerror(errno));
        return 1;
    }
    ssize_t written = write(out, buf, 4 + st.st_size);
    if (written != 4 + st.st_size) {
        fprintf(stderr, "EFIVAR_WRITE_FAILED %s: %s\n", argv[1], written < 0 ? strerror(errno) : "short write");
        close(out);
        return 1;
    }
    close(out);
    printf("EFIVAR_WRITTEN %s %lld\n", argv[1], (long long)st.st_size);
    return 0;
}
