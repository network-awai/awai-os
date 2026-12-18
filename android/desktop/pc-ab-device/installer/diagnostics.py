"""Private evidence for the Awai OS installer. Serial mirroring is opt-in."""
import json
import os
from pathlib import Path
import stat
import time


EVENT_FILE = "diagnostics.jsonl"
EVENT_PREFIX = b"AWAI_INSTALL_EVENT "
SCHEMA = "awai.installer.event.v1"


def append_file(path):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError("installer diagnostics require a regular file")
        os.fchmod(fd, 0o600)
        return os.fdopen(fd, "ab", buffering=0)
    except BaseException:
        os.close(fd)
        raise


def serial_enabled():
    try:
        return "awai.installer.diagnostics=serial" in Path("/proc/cmdline").read_text().split()
    except OSError:
        return False


def serial_write(line):
    import termios

    fd = os.open("/dev/ttyS0", os.O_WRONLY | os.O_NOCTTY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        try:
            attrs = termios.tcgetattr(fd)
            attrs[0] &= ~(termios.IXON | termios.IXOFF)
            attrs[1] = 0
            attrs[2] &= ~(termios.CSIZE | termios.PARENB | termios.CSTOPB | getattr(termios, "CRTSCTS", 0))
            attrs[2] |= termios.CLOCAL | termios.CS8 | termios.CREAD
            attrs[4] = attrs[5] = termios.B115200
            termios.tcsetattr(fd, termios.TCSANOW, attrs)
        except termios.error as exc:
            raise OSError("could not configure diagnostic serial port") from exc
        os.write(fd, EVENT_PREFIX + line.rstrip(b"\n") + b"\r\n")
    finally:
        os.close(fd)


def emit(work, stage, **fields):
    event = {"schema": SCHEMA, "medium": "usb", "at": int(time.time()), "stage": stage, **fields}
    line = (json.dumps(event, separators=(",", ":"), ensure_ascii=True) + "\n").encode()
    try:
        with append_file(Path(work) / EVENT_FILE) as out:
            out.write(line)
    except OSError:
        # Fall back to the operator-side sink without leaking paths or command output.
        try:
            with open("/dev/kmsg", "wb", buffering=0) as out:
                out.write(b"<4>" + EVENT_PREFIX + line)
        except OSError:
            pass
    # A maintenance launch can mirror milestones to a separate support volume.
    # The normal boot uses the RAM work directory unless a collector is configured.
    support = os.environ.get("AWAI_DIAGNOSTICS_DIR")
    if support:
        try:
            with append_file(Path(support) / EVENT_FILE) as out:
                out.write(line)
                os.fsync(out.fileno())
        except OSError:
            pass
    if serial_enabled():
        try:
            serial_write(line)
        except OSError:
            pass


if __name__ == "__main__":
    import sys

    emit(sys.argv[1], "started")
