"""Host-only exec transport control. The test launcher is the trust boundary."""
import fcntl
import hashlib
import json
import os
import stat
import subprocess
import sys
import tempfile

FIXTURE = b"ZIP:payload:footer"
PROPERTIES = "FILE_SIZE=7"
MAX_FRAME = 512


def read_frame(fd):
    if fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE != os.O_RDONLY:
        raise ValueError("read-only handle required")
    if not stat.S_ISFIFO(os.fstat(fd).st_mode):
        raise ValueError("expected inherited frame pipe")
    with os.fdopen(fd, "rb") as stream:
        frame = stream.read(MAX_FRAME + 1)
    if not frame or len(frame) > MAX_FRAME:
        raise ValueError("missing or oversized frame")
    return frame


def child(snapshot_fd, proof_fd):
    try:
        snapshot = read_frame(snapshot_fd)
        proof = json.loads(read_frame(proof_fd))
        offset, length = proof["offset"], proof["length"]
        if offset < 0 or length <= 0 or offset + length > len(snapshot):
            return 1
        payload = snapshot[offset:offset + length]
        if (hashlib.sha256(payload).hexdigest() != proof["digest"]
                or proof["properties"] != "FILE_SIZE=" + str(length)):
            return 1
    except (KeyError, OSError, TypeError, ValueError):
        return 1
    print("apply admitted")
    return 0


def closed_frame(data):
    assert len(data) <= MAX_FRAME
    read_fd, write_fd = os.pipe()
    try:
        assert os.write(write_fd, data) == len(data)
    finally:
        os.close(write_fd)
    return read_fd


def host_control():
    with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR")) as scratch:
        path = os.path.join(scratch, "input")
        with open(path, "wb") as stream:
            stream.write(FIXTURE)
        with open(path, "rb") as stream:
            snapshot = stream.read()
        assert snapshot == FIXTURE  # Synthetic signature-success predicate.
        proof = dict(offset=4, length=7, digest=hashlib.sha256(snapshot[4:11]).hexdigest(),
                     properties=PROPERTIES)

        def run(read_fd, evidence):
            proof_fd = closed_frame(evidence)
            try:
                return subprocess.run(
                    [sys.executable, __file__, "--child", str(read_fd), str(proof_fd)],
                    pass_fds=(read_fd, proof_fd), capture_output=True, check=False,
                )
            finally:
                os.close(read_fd)
                os.close(proof_fd)

        sealed_input = closed_frame(snapshot)
        replacement = path + ".replacement"
        with open(replacement, "wb") as stream:
            stream.write(b"ZIP:changed:footer")
        os.replace(replacement, path)
        encode = lambda value: json.dumps(value).encode()
        admitted = run(sealed_input, encode(proof))
        assert admitted.returncode == 0 and admitted.stdout == b"apply admitted\n"
        for source, evidence in (
            (closed_frame(snapshot), b""),
            (closed_frame(b"ZIP:changed:footer"), encode(proof)),
            (closed_frame(snapshot), encode(dict(proof, length=8))),
            (closed_frame(snapshot), encode(dict(proof, properties="FILE_SIZE=8"))),
            (os.open(path, os.O_RDONLY), encode(proof)),
            (os.open(path, os.O_RDWR), encode(proof)),
        ):
            rejected = run(source, evidence)
            assert rejected.returncode == 1 and rejected.stdout == b""
    print("PASS exec handoff, path replacement, missing proof, input/range/properties and writable FD")


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--child":
        sys.exit(child(int(sys.argv[2]), int(sys.argv[3])))
    host_control()
