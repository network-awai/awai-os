#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Bazel test runner for Python >= 3.11 unittest suites (AWAI-3852, AWAI-4378).

The suites use hashlib.file_digest (Python 3.11+). Bazel is pinned by
.bazelversion but the host interpreter is not, so resolve one explicitly
instead of depending on which python3 PATH happens to put first.
"""

import os
import shutil
import subprocess
import sys

CANDIDATES = ("python3", "python3.15", "python3.14", "python3.13", "python3.12", "python3.11")


def is_python_311_plus(executable):
    try:
        proc = subprocess.run(
            [executable, "-c", "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return proc.returncode == 0
    except OSError:
        return False


def resolve_python():
    if sys.version_info >= (3, 11) and sys.executable:
        return sys.executable
    for candidate in CANDIDATES:
        resolved = shutil.which(candidate)
        if resolved and is_python_311_plus(resolved):
            return resolved
    return None


def main(argv):
    tmpdir = os.environ.get("TEST_TMPDIR")
    if not tmpdir:
        sys.stderr.write("run-python-test.py: Bazel test scratch directory missing (TEST_TMPDIR)\n")
        return 1
    srcdir = os.environ.get("TEST_SRCDIR")
    if not srcdir:
        sys.stderr.write("run-python-test.py: Bazel runfiles directory missing (TEST_SRCDIR)\n")
        return 1
    workspace = os.environ.get("TEST_WORKSPACE")
    if not workspace:
        sys.stderr.write("run-python-test.py: Bazel workspace name missing (TEST_WORKSPACE)\n")
        return 1
    if not argv or not argv[0]:
        sys.stderr.write("run-python-test.py: Python test filename missing\n")
        return 1

    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    os.environ["TMPDIR"] = tmpdir
    suite = os.path.join(srcdir, workspace, "android", "desktop", "pc-ab-device")
    target = os.path.join(suite, argv[0])

    python = resolve_python()
    if not python:
        sys.stderr.write(
            "run-python-test.py: Python >= 3.11 is required (hashlib.file_digest); "
            "no suitable python3 found in PATH\n"
        )
        return 1

    os.execv(python, [python, target] + list(argv[1:]))


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
