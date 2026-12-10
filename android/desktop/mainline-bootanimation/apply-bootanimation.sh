#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
    echo "Usage: $0 AOSP_ROOT" >&2
    exit 2
fi
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
device="$(cd "$1/device/mainline/generic" && pwd -P)"
patch="$here/mainline-awai-bootanimation.patch"
destination="$device/awai-bootanimation"

if [[ "$(git -C "$device" rev-parse --show-toplevel)" != "$device" ]]; then
    echo "Expected a separate Git project at device/mainline/generic" >&2
    exit 1
fi

if git -C "$device" apply --reverse --check "$patch" 2>/dev/null; then
    applied=true
else
    git -C "$device" apply --check "$patch"
    applied=false
fi

if [[ -L "$destination" ]]; then
    echo "Expected a local directory at $destination" >&2
    exit 1
fi
for file in product.mk bootanimation.zip; do
    if [[ -L "$destination/$file" ]] ||
        { [[ -e "$destination/$file" ]] && ! cmp -s "$here/$file" "$destination/$file"; }; then
        echo "Existing $destination/$file differs from the Awai bootanimation input" >&2
        exit 1
    fi
done

mkdir -p "$destination"
for file in product.mk bootanimation.zip; do
    if [[ ! -e "$destination/$file" ]]; then
        install -m 0644 "$here/$file" "$destination/$file"
    fi
done
if [[ "$applied" == false ]]; then
    git -C "$device" apply "$patch"
fi
