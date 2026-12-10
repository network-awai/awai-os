/* SPDX-License-Identifier: Apache-2.0 */
#include <stddef.h>

void *memcpy(void *destination, const void *source, size_t size) {
    unsigned char *out = destination;
    const unsigned char *in = source;
    for (size_t i = 0; i < size; ++i)
        out[i] = in[i];
    return destination;
}

void *memset(void *destination, int value, size_t size) {
    unsigned char *out = destination;
    for (size_t i = 0; i < size; ++i)
        out[i] = (unsigned char)value;
    return destination;
}

int memcmp(const void *left, const void *right, size_t size) {
    const unsigned char *x = left, *y = right;
    for (size_t i = 0; i < size; ++i)
        if (x[i] != y[i])
            return (int)x[i] - y[i];
    return 0;
}
