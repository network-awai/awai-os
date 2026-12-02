#ifndef AWAI_FAT16_SHARED_PERSIST_H
#define AWAI_FAT16_SHARED_PERSIST_H

/* Host-only test backend for the shared persist ABI over a disposable,
 * synthetic FAT16 image. It is not a product backend, declares no Awai disk
 * format and is never linked into GBL, HAL or Recovery.
 *
 * Two preallocated record files (AWAIST0.REC and AWAIST1.REC, one 2048-byte
 * extent each) hold the generation, the operation receipt and the 1024-byte
 * GRUB environment projection. A commit writes the slot that does not hold
 * the current record: payload, flush, then a separate commit sector that binds
 * the generation and payload CRC, then flush. The current record is never
 * written. Writes are queued until flush so that the tests can model power
 * loss as any subset of unflushed writes, including torn writes. */

#include "shared-persist.h"

#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

#define AWAI_FAT16_RECORD_BYTES 2048u
#define AWAI_FAT16_PAYLOAD_BYTES 1536u
#define AWAI_FAT16_MAX_QUEUE 4u

enum awai_fat16_point {
    AWAI_FAT16_NO_FAULT = 0,
    AWAI_FAT16_BEFORE_ANY_WRITE,
    AWAI_FAT16_PAYLOAD_HALF_QUEUED,
    AWAI_FAT16_PAYLOAD_QUEUED_BEFORE_FLUSH,
    AWAI_FAT16_PAYLOAD_FLUSHED_BEFORE_COMMIT,
    AWAI_FAT16_COMMIT_QUEUED_BEFORE_FLUSH,
    AWAI_FAT16_COMMIT_FLUSHED_BEFORE_ACK,
};

enum awai_fat16_mode {
    AWAI_FAT16_TRANSACTIONAL = 0,
    /* Writes and flushes the payload but never writes the commit sector. */
    AWAI_FAT16_FLUSH_ONLY,
    /* Mutant controls used only to prove that the oracle detects mixing. */
    AWAI_FAT16_MUTANT_SAME_SLOT,
    AWAI_FAT16_MUTANT_UNBOUND_COMMIT,
};

/* Legacy persist writers fenced by the AVB-only patches on the base tree. */
enum awai_fat16_legacy_writer {
    AWAI_LEGACY_GRUB = 1u << 0,
    AWAI_LEGACY_INSTALLER = 1u << 1,
    AWAI_LEGACY_ANDROID_HAL = 1u << 2,
    AWAI_LEGACY_RECOVERY_HAL = 1u << 3,
    AWAI_LEGACY_RECOVERY_EXEC = 1u << 4,
    AWAI_LEGACY_FASTBOOT_MISC = 1u << 5,
};
#define AWAI_LEGACY_ALL 0x3fu

struct awai_fat16_write {
    off_t offset;
    size_t length;
    uint8_t data[AWAI_FAT16_RECORD_BYTES];
};

struct awai_fat16_persist {
    int fd;
    off_t record[2];
    off_t legacy_env;
    unsigned fenced_writers;
    enum awai_fat16_mode mode;
    enum awai_fat16_point fault;
    int crashed;
    size_t queued;
    struct awai_fat16_write queue[AWAI_FAT16_MAX_QUEUE];
};

/* Opens the image, validates FAT16 geometry and locates both record extents
 * and the legacy GRUB environment block. Returns 0 on success. */
int awai_fat16_open(struct awai_fat16_persist *ctx, const char *image,
                    const uint8_t legacy_env[AWAI_SHARED_PERSIST_ENV_BYTES]);
/* Drops unflushed writes, as power loss would. */
void awai_fat16_close(struct awai_fat16_persist *ctx);

/* Binds the ABI to this context. `media` identifies the selected disk. */
void awai_fat16_bind(struct awai_fat16_persist *ctx, struct awai_shared_persist *shared,
                     const void *media);

/* Legacy writer entry. A fenced writer refuses without I/O, like the guard
 * scripts in the AVB build; an unfenced writer overwrites `length` bytes of
 * the GRUB environment in place and syncs. Returns 0 if written, 1 if refused. */
int awai_fat16_legacy_write(struct awai_fat16_persist *ctx, unsigned writer,
                            const uint8_t env[AWAI_SHARED_PERSIST_ENV_BYTES], size_t length);

uint32_t awai_fat16_crc32(const uint8_t *data, size_t length);

#ifdef __cplusplus
}
#endif

#endif
