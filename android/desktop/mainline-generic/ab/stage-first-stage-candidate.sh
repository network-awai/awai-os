#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    echo "Usage: $0 ISOLATED_LINEAGE_SOURCE" >&2
    exit 2
fi

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
vendor=$1/vendor/mainline
expected=a3baa61e40ab74294ca0063b81155f259c855e6b
init=services/generic_init
header=$init/first_stage_awai_ab.h
persist_header=$init/first_stage_awai_ab_persist.h

if [[ $(git -C "$vendor" rev-parse HEAD) != "$expected" ]] ||
   [[ -n $(git -C "$vendor" status --porcelain -- "$init/first_stage_init.cpp" "$init/dynamic_mount_handler.cpp" "$header" "$persist_header") ]] ||
   [[ -e "$vendor/$header" || -e "$vendor/$persist_header" ]]; then
    echo "Use a clean Generic init checkout at $expected." >&2
    exit 1
fi

git -C "$vendor" apply --check "$here/generic-init-first-stage.patch"
git -C "$vendor" apply "$here/generic-init-first-stage.patch"
install -m 0644 "$here/first_stage_awai_ab.h" "$vendor/$header"
install -m 0644 "$here/first_stage_awai_ab_persist.h" "$vendor/$persist_header"
