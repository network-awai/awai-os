/* SPDX-License-Identifier: Apache-2.0 */
#define _POSIX_C_SOURCE 200809L
#include "boot-state-record.h"
#include "grub-slot-state.h"

#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define PARTITION_BYTES (1024 * 1024)

static bool raw_read(void *context, size_t offset, void *block) {
    memcpy(block, (uint8_t *)context + offset, AWAI_STATE_BLOCK);
    return true;
}

static bool raw_write(void *context, size_t offset, const void *block) {
    memcpy((uint8_t *)context + offset, block, AWAI_STATE_BLOCK);
    return true;
}

static bool raw_flush(void *context) {
    (void)context;
    return true; /* Only encode the complete record in memory. */
}

static bool factory_environment(const char *path, char env[AWAI_GRUBENV_SIZE]) {
    FILE *input = fopen(path, "rb");
    if (!input)
        return false;
    bool ok = fread(env, 1, AWAI_GRUBENV_SIZE, input) == AWAI_GRUBENV_SIZE
        && fgetc(input) == EOF && !ferror(input);
    if (fclose(input) != 0)
        return false;
    struct awai_slot_state state;
    return ok && awai_read_slot_state(env, AWAI_GRUBENV_SIZE, &state)
        && state.active == 0 && state.current == 0 && state.slot[0].bootable
        && !state.slot[0].successful && !state.slot[1].bootable
        && !state.slot[1].successful && state.slot[0].attempts == 0
        && state.slot[1].attempts == 0;
}

int main(int argc, char **argv) {
    if (argc != 3) {
        fprintf(stderr, "usage: %s factory-grubenv output-image\n", argv[0]);
        return 2;
    }
    char env[AWAI_GRUBENV_SIZE];
    if (!factory_environment(argv[1], env)) {
        fputs("Factory slot state must select pending A and disable B.\n", stderr);
        return 1;
    }
    uint8_t region[AWAI_STATE_BYTES] = {0};
    const struct awai_state_io io = {region, raw_read, raw_write, raw_flush};
    if (awai_state_initialize(&io, env) != AWAI_SHARED_COMMITTED)
        return 1;
    FILE *output = fopen(argv[2], "wbx");
    if (!output) {
        perror("open new state image");
        return 1;
    }
    int fd = fileno(output);
    bool ok = fwrite(region, 1, sizeof(region), output) == sizeof(region)
        && fflush(output) == 0 && ftruncate(fd, PARTITION_BYTES) == 0 && fsync(fd) == 0;
    if (fclose(output) != 0 || !ok) {
        fputs("Failed to persist state seed image.\n", stderr);
        return 1;
    }
    return 0;
}
