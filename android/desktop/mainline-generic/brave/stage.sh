#!/bin/sh
# AWAI-4094: stage the pinned signed Brave APK in an isolated development checkout.
set -eu

[ "$#" -eq 3 ] || {
    echo "usage: $0 LINEAGE_SOURCE_ROOT BRAVE_APK ANDROID_BUILD_TOOLS_DIR" >&2
    exit 2
}
src=$1
apk=$2
tools=$3
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
device="$src/device/mainline/generic"
target="$src/vendor/awai/brave-dev"
expected_revision=3d402dc58aa2086a960abd076204836259387a79
expected_sha256=e26b7605b90fedf153ddbb5a72d80fc76817dcc81343aadc8ea26be38a3f2791
expected_signer=9c2db70513515fdbfbbc585b3edf3d7123d4dc67c94ffd306361c1d79bbf18ac

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

verify() {
    verified_apk=$1
    digest=$(shasum -a 256 < "$verified_apk")
    [ "${digest%% *}" = "$expected_sha256" ] || fail "Unexpected Brave APK SHA-256"
    certs=$("$tools/apksigner" verify --print-certs "$verified_apk")
    signer=$(printf '%s\n' "$certs" | sed -n 's/^Signer #[0-9][0-9]* certificate SHA-256 digest: //p')
    [ "$signer" = "$expected_signer" ] || fail "Unexpected Brave APK signing certificate"
    badging=$("$tools/aapt2" dump badging "$verified_apk")
    printf '%s\n' "$badging" | grep -Fq "package: name='com.brave.browser' versionCode='430005908' versionName='1.100.59'" ||
        fail "Unexpected Brave package or version"
    printf '%s\n' "$badging" | grep -Fxq "native-code: 'x86_64'" ||
        fail "Expected the Brave x86_64 APK"
    "$tools/zipalign" -c -P 16 4 "$verified_apk"
}

[ "$(git -C "$device" rev-parse HEAD)" = "$expected_revision" ] ||
    fail "Expected the pinned LineageOS Mainline Generic revision"
[ -f "$apk" ] || fail "Missing Brave APK: $apk"

if git -C "$device" apply --reverse --check "$here/product.patch" 2>/dev/null; then
    apply_product=false
else
    git -C "$device" apply --check "$here/product.patch"
    apply_product=true
fi

if [ -e "$target" ]; then
    cmp -s "$here/Android.bp" "$target/Android.bp" &&
        cmp -s "$here/product.mk" "$target/product.mk" ||
        fail "Existing Brave staging directory has different build definitions: $target"
    verify "$target/Brave.apk"
    cmp -s "$apk" "$target/Brave.apk" || fail "Provided APK differs from the staged APK"
else
    mkdir -p "$(dirname -- "$target")"
    stage=$(mktemp -d "$target.XXXXXX")
    trap 'rm -f "$stage/Android.bp" "$stage/product.mk" "$stage/Brave.apk"; rmdir "$stage"' EXIT
    cp "$here/Android.bp" "$here/product.mk" "$stage/"
    cp "$apk" "$stage/Brave.apk"
    verify "$stage/Brave.apk"
    chmod 755 "$stage"
    chmod 644 "$stage/Android.bp" "$stage/product.mk" "$stage/Brave.apk"
    python3 - "$stage" "$target" <<'PY_RENAME'
import os
import sys

# Unlike mv, rename cannot place the staging directory inside an existing target.
os.rename(sys.argv[1], sys.argv[2])
PY_RENAME
    trap - EXIT
fi

if "$apply_product" && ! git -C "$device" apply "$here/product.patch"; then
    git -C "$device" apply --reverse --check "$here/product.patch"
fi
printf 'Staged verified Brave 1.100.59 for lineage_Generic_x86_64-userdebug.\n'
