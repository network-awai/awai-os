#!/bin/bash
# AWAI-4392: read-only scan of gad's 2 TB SSD (sda1) and every disk image on it. Own mount points; everything is unmounted at the end.
set -u
B=/home/gad/github/workspaces/claude/awai-4392-tanaoroshi; M=$B/mnt/sda; I=$B/mnt/img; P="nice -n 15 ionice -c3 python3 -u $B/tanaoroshi_scan.py"
mkdir -p "$M" "$I"
cleanup(){ for d in "$I"/*; do mountpoint -q "$d" && umount "$d"; done; mountpoint -q "$M" && umount "$M"; }
trap cleanup EXIT; trap "exit 1" TERM INT
grep -q '^/dev/sda1 ' /proc/mounts && { echo "sda1 is mounted by someone else"; exit 1; }
[ "$(blkid -s UUID -o value /dev/sda1)" = 7E0B-CD04 ] || { echo "wrong disk"; exit 1; }
mount -t exfat -o ro,noatime,nodev,nosuid,noexec /dev/sda1 "$M" || exit 1
$P scan --root "$M" --volume gad:sda1 --display-root /sda1 --out "$B/gad-sda1.db"
for f in "$M"/*.ext4 "$M"/*.img "$M"/*.btrfs; do
  [ -f "$f" ] || continue
  n=$(basename "$f"); d="$I/$n"; mkdir -p "$d"
  t=$(blkid -p -s TYPE -o value "$f"); u=$(blkid -p -s UUID -o value "$f")
  # a second copy of a mounted btrfs UUID can confuse the kernel about which device is which: leave it alone
  if [ "$t" = btrfs ] && lsblk -no UUID | grep -qx "$u"; then echo "SKIP $n: btrfs UUID already in use"; continue; fi
  case "$t" in btrfs) o=ro,rescue=nologreplay;; ext4) o=ro,noload;; *) echo "SKIP $n: type '$t'"; continue;; esac
  mount -o loop,nodev,nosuid,noexec,noatime,$o "$f" "$d" || { echo "FAIL $n"; continue; }
  $P scan --root "$d" --volume "gad:sda1/$n" --display-root "/sda1/$n" --container "/sda1/$n" --out "$B/gad-sda1-$n.db"
  umount "$d"
done
X=/home/gad/github/workspaces/claude/awai-4258-arm64-avd/btrfs
$P scan --root "$X" --volume gad:awai-4258-out.btrfs --container /home/gad/github/workspaces/claude/awai-4258-arm64-avd/out.btrfs --out "$B/gad-awai-4258-out.db"
echo ALLDONE
