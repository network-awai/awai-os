#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 || $# == 4 || $# > 5 )); then
    printf 'Usage: %s <authorized-adb-serial> <expected-incremental> [previous-slot [retained-file sha256]]\n' "$0" >&2
    exit 2
fi

serial=$1
expected_incremental=$2
previous_slot=${3:-}
retained_file=${4:-}
retained_sha256=${5:-}
if [[ ! $serial =~ ^[[:alnum:]][[:alnum:].:_-]*$ ||
      ! $expected_incremental =~ ^[[:alnum:]][[:alnum:]._-]*$ ||
      ( -n $previous_slot && $previous_slot != _a && $previous_slot != _b ) ]]; then
    printf 'Invalid ADB serial, incremental build, or A/B slot.\n' >&2
    exit 2
fi
if (( $# == 5 )) && [[ ! $retained_file =~ ^/sdcard/Documents/awai-ota-[[:alnum:]_.-]+\.txt$ ||
      ! $retained_sha256 =~ ^[[:xdigit:]]{64}$ ]]; then
    printf 'Expected an Awai OTA test marker in Documents and its SHA-256.\n' >&2
    exit 2
fi

if [[ $(adb -s "$serial" get-state) != device ]]; then
    printf 'The selected ADB transport is unavailable or unauthorized.\n' >&2
    exit 1
fi

properties=$(adb -s "$serial" shell '
    printf "%s|%s|%s|%s|%s\n" \
        "$(getprop ro.product.device)" \
        "$(getprop ro.build.version.incremental)" \
        "$(getprop ro.boot.slot_suffix)" \
        "$(getprop sys.boot_completed)" \
        "$(getprop ro.boot.verifiedbootstate)"
' | tr -d '\r')
IFS='|' read -r product incremental slot boot_completed verified_boot <<<"$properties"

if [[ $product != Generic_x86_64 ]]; then
    printf 'The selected device is not the Awai PC build target.\n' >&2
    exit 1
fi

printf 'captured_at_utc=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
printf 'product=%s\nincremental=%s\nslot=%s\nboot_completed=%s\nverified_boot=%s\n' \
    "$product" "$incremental" "$slot" "$boot_completed" "$verified_boot"
printf 'boot_id='
adb -s "$serial" shell cat /proc/sys/kernel/random/boot_id \
    | tr -d '\r' || printf 'unavailable\n'
printf '\nHOME role\n'
adb -s "$serial" shell cmd role get-role-holders --user 0 android.app.role.HOME \
    | tr -d '\r' || printf 'unavailable\n'
printf '\nHOME resolver\n'
adb -s "$serial" shell cmd package resolve-activity --brief --user 0 \
    -a android.intent.action.MAIN -c android.intent.category.HOME \
    | tr -d '\r' || printf 'unavailable\n'
printf '\nSetup state\n'
adb -s "$serial" shell '
    printf "device_provisioned=%s\n" "$(settings get global device_provisioned)"
    printf "user_setup_complete=%s\n" "$(settings --user 0 get secure user_setup_complete)"
' | tr -d '\r' || printf 'unavailable\n'
printf '\nResumed activities\n'
adb -s "$serial" shell dumpsys -t 10 activity activities \
    | grep -E '(topResumedActivity|mResumedActivity)[=:]' | tr -d '\r' || printf 'unavailable\n'
printf '\nWindow focus\n'
adb -s "$serial" shell dumpsys -t 10 window windows \
    | grep -E '(mCurrentFocus|mFocusedApp)=' | tr -d '\r' || printf 'unavailable\n'
printf '\nBoot success mark\n'
adb -s "$serial" logcat -d 2>/dev/null \
    | grep 'Marked slot as booted successfully' | tail -n 1 || printf 'unavailable\n'

if [[ $boot_completed != 1 || $incremental != "$expected_incremental" ||
      $verified_boot != green || ( $slot != _a && $slot != _b ) ]]; then
    printf 'The PC did not boot the expected build, verified, in a valid A/B slot.\n' >&2
    exit 1
fi
if [[ -n $previous_slot && $slot == "$previous_slot" ]]; then
    printf 'The active slot still matches the pre-update slot.\n' >&2
    exit 1
fi
if [[ -n $retained_file ]]; then
    if ! readback=$(adb -s "$serial" shell sha256sum "$retained_file" | tr -d '\r'); then
        printf 'The OTA test marker could not be read.\n' >&2
        exit 1
    fi
    read -r actual_sha256 _ <<<"$readback"
    if [[ $actual_sha256 != "$(printf '%s' "$retained_sha256" | tr 'A-F' 'a-f')" ]]; then
        printf 'The OTA test marker SHA-256 changed.\n' >&2
        exit 1
    fi
    printf 'retained_marker_sha256=%s\n' "$actual_sha256"
fi
