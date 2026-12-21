#!/bin/sh
# AWAI-4316: read one PC's identity and print it as awai.pc.probe.v1 JSON.
#
#   probe-unit.sh > unit.probe.json
#
# Read only: it reads sysfs and /proc, and runs `sgdisk -p` (print) when sgdisk exists. It writes
# nothing to any disk or firmware variable. The OSDK Function unit-device-json (osdk/device-procedures.mts)
# turns the output into a device file.
# PROBE_ROOT prefixes every path, so tests can run it against a fake tree.
set -u
root=${PROBE_ROOT:-}
disk=${PROBE_DISK:-nvme0n1}

# One line of a file, without quotes, backslashes, control characters or surrounding blanks.
rd() {
  [ -r "$root$1" ] || return 0
  head -n 1 "$root$1" | tr -d '"\\' | tr -d '\000-\037' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'
}

cpu=$(grep -m 1 '^model name' "$root/proc/cpuinfo" 2>/dev/null | cut -d: -f2- | tr -d '"\\' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
sectors=$(rd "/sys/block/$disk/size")
disk_guid=
if [ -z "$root" ] && command -v sgdisk >/dev/null 2>&1 && [ -b "/dev/$disk" ]; then
  disk_guid=$(sgdisk -p "/dev/$disk" 2>/dev/null | sed -n 's/^Disk identifier (GUID): //p')
fi

nics=
for path in "$root"/sys/class/net/*; do
  [ -e "$path/device" ] || continue          # virtual interfaces have no device
  name=${path##*/}
  kind=wired
  [ -d "$path/wireless" ] || [ -e "$path/phy80211" ] && kind=wireless
  driver=$(readlink "$path/device/driver" 2>/dev/null)
  driver=${driver##*/}
  mac=$(rd "/sys/class/net/$name/address")
  nics="$nics${nics:+,}
    {\"name\": \"$name\", \"kind\": \"$kind\", \"mac\": \"$mac\", \"driver\": \"$driver\"}"
done

cat <<EOF
{
  "schema": "awai.pc.probe.v1",
  "smbiosUuid": "$(rd /sys/class/dmi/id/product_uuid)",
  "boardName": "$(rd /sys/class/dmi/id/board_name)",
  "biosVendor": "$(rd /sys/class/dmi/id/bios_vendor)",
  "biosVersion": "$(rd /sys/class/dmi/id/bios_version)",
  "biosDate": "$(rd /sys/class/dmi/id/bios_date)",
  "cpu": "$cpu",
  "disk": {
    "name": "$disk",
    "model": "$(rd "/sys/block/$disk/device/model")",
    "wwid": "$(rd "/sys/block/$disk/wwid")",
    "sectors512": "${sectors}",
    "logicalSectorBytes": "$(rd "/sys/block/$disk/queue/logical_block_size")",
    "diskGuid": "$disk_guid"
  },
  "nics": [$nics
  ]
}
EOF
