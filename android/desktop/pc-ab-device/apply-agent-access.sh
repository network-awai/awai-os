#!/bin/sh
# AWAI-4341: add Agent access to a source tree.
# Usage: apply-agent-access.sh [--check] <source tree root>
#
#   - copies agent-access/ to packages/apps/AwaiAgentAccess (refuses if a different copy is there);
#   - applies patches/frameworks-base-adb-ethernet.patch to frameworks/base (wireless debugging on an
#     Ethernet-only unit).
# The product still has to list AwaiAgentAccess in PRODUCT_PACKAGES. For an RC staged from target
# files, the APK and its allowlist are added like the standard apps instead (see agent-access/README.md).
#
# --check reports what would happen and changes nothing. Everything is checked before anything changes.
set -eu
check_only=false
if [ "${1:-}" = "--check" ]; then check_only=true; shift; fi
src=${1:?usage: apply-agent-access.sh [--check] <source tree root>}
here=$(cd "$(dirname "$0")" && pwd)
app_dst="$src/packages/apps/AwaiAgentAccess"
fw="$src/frameworks/base"
patch="$here/patches/frameworks-base-adb-ethernet.patch"

[ -d "$fw" ] || { echo "frameworks/base: no such project" >&2; exit 1; }
if git -C "$fw" apply --reverse --check "$patch" 2>/dev/null; then fw_state=applied
elif git -C "$fw" apply --check "$patch" 2>/dev/null; then fw_state=pending
else echo "frameworks/base: $patch does not apply; nothing changed" >&2; exit 1; fi
echo "frameworks/base: frameworks-base-adb-ethernet.patch: $fw_state"

if [ -e "$app_dst" ]; then
  if diff -r "$here/agent-access" "$app_dst" >/dev/null; then app_state=present
  else echo "packages/apps/AwaiAgentAccess exists and differs from agent-access/; nothing changed" >&2; exit 1; fi
else app_state=pending; fi
echo "packages/apps/AwaiAgentAccess: $app_state"

[ "$check_only" = true ] && exit 0
[ "$fw_state" = pending ] && git -C "$fw" apply "$patch" && echo "frameworks/base: applied"
if [ "$app_state" = pending ]; then
  cp -R "$here/agent-access" "$app_dst"
  echo "packages/apps/AwaiAgentAccess: copied"
fi
