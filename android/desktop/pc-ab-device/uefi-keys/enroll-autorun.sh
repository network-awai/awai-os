#!/bin/sh
# AWAI-4316: /autorun.sh of the UEFI key enrollment UKI. Owner decision 2026-12-07: enroll the 7735HS product
# PK, KEK and db and run with Secure Boot enforced, because the factory GBL refuses Setup Mode.
#
# Reads the firmware's Secure Boot state and prints it. Writes only when the firmware is in Setup Mode, and
# only the three authenticated variables in /uefi, each checked against its pinned SHA-256 first. Order:
# db, KEK, then PK (writing PK leaves Setup Mode). Each one is read back and compared with its signature list.
# dbx is not touched. No disk is opened. The PXE allow list on gad decides which unit boots this.
set -eu
export PATH=/bin
GLOBAL=8be4df61-93ca-11d2-aa0d-00e098032b8c
IMAGE_DB=d719b2cb-3d3a-4596-a3bc-dad00e67656f
vars=/sys/firmware/efi/efivars
server=http://10.10.10.22:8777
mac=unknown
report() { echo "AWAI_UEFI $1"; wget -q -T 10 -O /dev/null "$server/report/uefi-$1?unit=$mac" 2>/dev/null || :; }
# Every refusal reports and restarts the unit, so a unit is never left waiting for a person; it then boots its
# next option unless the PXE list on gad still names it for enrollment.
stop() { report "$1"; sync; sleep 5; reboot -f; exit 1; }

# Network for the reports only; enrollment does not depend on it.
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
test "$(byte SetupMode)" = 1 || stop refused-not-setup-mode
(cd /uefi && sha256sum -c SHA256SUMS) || stop refused-bad-auth-files

enroll() {  # VAR GUID
    efivar-write "$1-$2" "/uefi/$1.auth" || stop "write-failed-$1"
    want=$(sha256sum < "/uefi/$1.esl" | cut -d' ' -f1)
    got=$(tail -c +5 "$vars/$1-$2" | sha256sum | cut -d' ' -f1)
    test "$want" = "$got" || stop "readback-mismatch-$1"
    report "enrolled-$1"
}
enroll db "$IMAGE_DB"
enroll KEK "$GLOBAL"
enroll PK "$GLOBAL"
state
# Some firmware (AMI on the 7735HS, 2026-12-07) still reports SetupMode=1 until the next reset, so this is
# reported, not treated as a failure; the variables themselves were read back above.
test "$(byte SetupMode)" = 0 || report setup-mode-until-reset
report done
sync
sleep 5
reboot -f
