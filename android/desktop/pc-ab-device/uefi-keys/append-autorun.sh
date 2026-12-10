#!/bin/sh
# AWAI-4316: /autorun.sh of the key append UKI. Appends authenticated entries to db and/or dbx while the firmware
# is in User Mode with Secure Boot on (2026-12-07: add db v2 after db v1 was exposed; later revoke db v1 in dbx).
#
# Writes only the files present in /uefi, each checked against its pinned SHA-256 first, in this order:
# db-append.auth (APPEND_WRITE to db), dbx-append.auth (APPEND_WRITE to dbx). The firmware checks the KEK
# signature. After each write the variable must contain the certificate from the matching .der file.
# PK and KEK are not touched. No disk is opened. The PXE allow list on gad decides which unit boots this.
set -eu
export PATH=/bin
GLOBAL=8be4df61-93ca-11d2-aa0d-00e098032b8c
IMAGE_DB=d719b2cb-3d3a-4596-a3bc-dad00e67656f
vars=/sys/firmware/efi/efivars
server=http://10.10.10.22:8777
mac=unknown
report() { echo "AWAI_UEFI $1"; wget -q -T 10 -O /dev/null "$server/report/uefi-$1?unit=$mac" 2>/dev/null || :; }
stop() { report "$1"; sync; sleep 5; reboot -f; exit 1; }

nic=
for dev in /sys/class/net/*; do
    test -e "$dev/device" || continue
    test ! -d "$dev/wireless" && test ! -e "$dev/phy80211" || continue
    nic=${dev##*/}; break
done
if test -n "$nic"; then
    ip link set "$nic" up || :
    for i in 1 2 3 4 5 6 7 8 9 10; do
        test "$(cat "/sys/class/net/$nic/carrier" 2>/dev/null || :)" != 1 || break
        sleep 1
    done
    mac=$(tr -d : < "/sys/class/net/$nic/address")
    last=$((0x${mac#??????????}))
    candidate=10.10.10.$((150 + last % 40))
    if arping -D -c 2 -w 4 -I "$nic" "$candidate"; then ip addr add "$candidate/24" dev "$nic" || :; fi
fi

mkdir -p /sys/firmware/efi/efivars 2>/dev/null || :
grep -q " $vars efivarfs" /proc/mounts || mount -t efivarfs efivarfs "$vars"
byte() { test -e "$vars/$1-$GLOBAL" && tail -c 1 "$vars/$1-$GLOBAL" | od -An -tu1 | tr -d ' ' || echo none; }
size() { test -e "$vars/$1" && echo $(( $(wc -c < "$vars/$1") - 4 )) || echo 0; }
state() {
    report "state-setup=$(byte SetupMode)-secureboot=$(byte SecureBoot)-pk=$(size PK-$GLOBAL)-kek=$(size KEK-$GLOBAL)-db=$(size db-$IMAGE_DB)-dbx=$(size dbx-$IMAGE_DB)"
}
state
test "$(byte SetupMode)" = 0 || stop refused-setup-mode
test "$(byte SecureBoot)" = 1 || stop refused-secure-boot-off
(cd /uefi && sha256sum -c SHA256SUMS) || stop refused-bad-auth-files

append() {  # VAR
    test -e "/uefi/$1-append.auth" || return 0
    efivar-write "$1-$IMAGE_DB" "/uefi/$1-append.auth" append || stop "write-failed-$1"
    efivar-write --contains "$1-$IMAGE_DB" "/uefi/$1-append.der" || stop "readback-missing-$1"
    report "appended-$1"
}
append db
append dbx
state
report done
sync
sleep 5
reboot -f
