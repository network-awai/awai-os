"""Exercise one isolated TPM NV policy. This fixture never opens a host TPM."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import time
from tempfile import mkdtemp

NO_SESSIONS = 0x8001
SESSIONS = 0x8002
SHA256 = 0x000B
TPM_RH_OWNER = 0x40000001
TPM_RH_NULL = 0x40000007
TPM_RS_PW = 0x40000009
INDEX = 0x01500020
PCR = 16
PCR_SELECTION = struct.pack(">IHB3B", 1, SHA256, 3, 0, 0, 1)
# TPMA_NV: POLICYWRITE, WRITEALL, AUTHREAD, NO_DA.
ATTRIBUTES = (1 << 3) | (1 << 12) | (1 << 18) | (1 << 25)

def u32(value):
    return struct.pack(">I", value)

def b2(data):
    return struct.pack(">H", len(data)) + data

def session(handle):
    body = u32(handle) + b2(b"") + b"\0" + b2(b"")
    return u32(len(body)) + body

def exact(connection, size):
    out = bytearray()
    while len(out) < size:
        data = connection.recv(size - len(out))
        if not data:
            raise EOFError("TPM response truncated")
        out.extend(data)
    return bytes(out)

def call(command, data=b"", tag=NO_SESSIONS, succeeds=True):
    packet = struct.pack(">HII", tag, len(data)+10, command) + data
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(5)
        connection.connect("tpm-data.sock")
        connection.sendall(packet)
        response_tag, size, status = struct.unpack(">HII", exact(connection, 10))
        assert 10 <= size <= 4096
        response = exact(connection, size-10)
    if succeeds:
        assert status == 0 and response_tag == tag, (hex(command), hex(status), hex(response_tag))
    else:
        assert status != 0, hex(command)
    return status, response

def start_auth_session(trial):
    params = struct.pack(">II", TPM_RH_NULL, TPM_RH_NULL)
    data = params + b2(bytes(range(32))) + b2(b"") + bytes([3 if trial else 1]) + struct.pack(">HH", 0x0010, SHA256)
    _, out = call(0x176, data)
    handle, = struct.unpack_from(">I", out)
    return handle

def policy(trial, digest):
    handle = start_auth_session(trial)
    call(0x17F, u32(handle) + b2(digest) + PCR_SELECTION)
    call(0x16C, u32(handle) + u32(0x137))
    return handle

def auth_operation(op, credential, argument, succeeds=True):
    return call(op, struct.pack(">II", INDEX, INDEX) + session(credential) + argument,
                tag=SESSIONS, succeeds=succeeds)

def write(credential, value, succeeds=True):
    return auth_operation(0x137, credential, b2(struct.pack(">Q", value)) + b"\x00\x00", succeeds=succeeds)[0]

def read():
    _, response = auth_operation(0x14E, TPM_RS_PW, struct.pack(">HH", 8, 0))
    assert struct.unpack_from(">IH", response) == (10, 8)
    return struct.unpack_from(">Q", response, 6)[0]

def proven():
    digest = hashlib.sha256(bytes(32)).digest()
    trial = policy(True, digest)
    _, out = call(0x189, u32(trial))
    assert len(out) == 34 and out[:2] == b"\x00\x20"
    policy_digest = out[2:]
    call(0x165, u32(trial))
    public = struct.pack(">IHI", INDEX, SHA256, ATTRIBUTES) + b2(policy_digest) + struct.pack(">H", 8)
    call(0x12a, u32(TPM_RH_OWNER) + session(TPM_RS_PW) + b2(b"") + b2(public), tag=SESSIONS)
    _, out = call(0x169, u32(INDEX))
    assert out.startswith(b2(public))
    denied_without_policy = write(TPM_RS_PW, 1, succeeds=False)
    write(policy(False, digest), 3)
    assert read() == 3
    write(policy(False, digest), 4)
    assert read() == 4
    call(0x182, u32(PCR) + session(TPM_RS_PW) + u32(1) + struct.pack(">H", SHA256) + bytes(range(32)), tag=SESSIONS)
    # Creating a new policy instance with the approved digest must fail after PCR change.
    handle = start_auth_session(False)
    denied_after_pcr_change, _ = call(0x17f, u32(handle) + b2(digest) + PCR_SELECTION, succeeds=False)
    call(0x165, u32(handle))
    assert read() == 4
    return {
        "scope": "isolated swtpm with synthetic PCR and NV index",
        "nvPolicyDigest": policy_digest.hex(), "readBack": 4,
        "passwordWriteRejected": hex(denied_without_policy),
        "changedPcrRejected": hex(denied_after_pcr_change),
    }

@contextmanager
def emulator():
    socket_path = Path("tpm-data.sock")
    socket_path.unlink(missing_ok=True)
    with subprocess.Popen(["swtpm", "socket", "--tpm2", "--tpmstate", "dir=state",
                           "--server", "type=unixio,path=tpm-data.sock",
                           "--ctrl", "type=unixio,path=tpm-control.sock",
                           "--flags", "not-need-init,startup-clear"],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as tpm:
        try:
            for _ in range(50):
                if socket_path.exists():
                    break
                if tpm.poll() is not None:
                    raise RuntimeError("swtpm stopped early")
                time.sleep(0.05)
            else:
                raise TimeoutError("swtpm did not create its command socket")
            yield
        finally:
            if tpm.poll() is None:
                try:
                    subprocess.run(
                        ["swtpm_ioctl", "--unix", "tpm-control.sock", "-s"],
                        check=True, capture_output=True, timeout=5,
                    )
                    tpm.wait(timeout=5)
                except (subprocess.SubprocessError, FileNotFoundError):
                    tpm.kill()
                    tpm.wait()
                    raise

if not __debug__:
    raise SystemExit("Run the fixture without Python optimization")
os.chdir(mkdtemp(prefix="awai-swtpm.", dir="."))
Path("state").mkdir(mode=0o700)
with emulator():
    report = proven()
with emulator():
    assert read() == report["readBack"]
report["readBackAfterRestart"] = report["readBack"]
print(json.dumps(report))
