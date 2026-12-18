#include <stdio.h>
#include <string.h>

/* Synthetic Android transport peer. The Kotoba native query runs separately. */
int main(int argc, char **argv) {
    const char *version = "device-app-ontology/wire/v0.1";
    if (argc != 8 || strcmp(argv[1], "--wire") || strcmp(argv[2], version)
        || strcmp(argv[3], "example.invalid:fixture-device") || strcmp(argv[4], "personal")) {
        return 2;
    }
    if (!strcmp(argv[5], "unknown-version-fixture")) {
        printf("%s\terror\tunknown-version\n", version);
        return 0;
    }
    if (strcmp(argv[5], "synthetic-root")) return 2;
    printf("%s\tok\n", version);
    /* Nine hex cells. This synthetic app is outside Home's permitted target. */
    puts("row\t696e76616c69642e6578616d706c652e6e6f746573\t61\t62\t63\t64\t65\t66\t67\t68");
    return 0;
}
