#!/bin/sh
set -eu
if (sh -x /clear-misc.sh) >/run/clear-misc.log 2>&1; then status=0; else status=1; fi
tail -n 12 /run/clear-misc.log
if [ "$status" -eq 0 ]; then
    printf "AWAI MISC RECOVERY DONE. Restarting in 10 seconds.\n"
    sleep 10
    reboot -f
    printf "AWAI RESTART FAILED: power-cycle the device.\n"
fi
exit "$status"
