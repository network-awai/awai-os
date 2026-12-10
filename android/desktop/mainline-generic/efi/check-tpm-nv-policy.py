"""Exercise one isolated TPM NV policy. This fixture never opens a host TPM."""
from contextlib import contextmanager
import ctypes
import hashlib
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import time
from tempfile import mkdtemp

from tpm_nv_policy import NV_INITIAL_ATTRIBUTES, rollback_policy

NO_SESSIONS = 0x8001
SESSIONS = 0x8002
SHA256 = 0x000B
TPM_RH_OWNER = 0x40000001
TPM_RH_NULL = 0x40000007
TPM_RS_PW = 0x40000009
INDEX = 0x01500020
PCR = 16
PCR_SELECTION = struct.pack(">IHB3B", 1, SHA256, 3, 0x90, 0, 1)
# TPMA_NV: POLICYWRITE, WRITEALL, WRITE_STCLEAR, AUTHREAD, NO_DA.
ATTRIBUTES = (1 << 3) | (1 << 12) | (1 << 14) | (1 << 18) | (1 << 25)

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

def submit(packet):
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(5)
        connection.connect("tpm-data.sock")
        connection.sendall(packet)
        header = exact(connection, 10)
        size, = struct.unpack_from(">I", header, 2)
        assert 10 <= size <= 4096
        return header + exact(connection, size-10)

def call(command, data=b"", tag=NO_SESSIONS, succeeds=True):
    packet = struct.pack(">HII", tag, len(data)+10, command) + data
    message = submit(packet)
    response_tag, _, status = struct.unpack_from(">HII", message)
    response = message[10:]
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

def policy(trial, digest, operation, alternatives=()):
    handle = start_auth_session(trial)
    call(0x17F, u32(handle) + b2(digest) + PCR_SELECTION)
    call(0x16C, u32(handle) + u32(operation))
    if alternatives:
        call(0x171, u32(handle) + u32(len(alternatives)) + b"".join(map(b2, alternatives)))
    return handle


def trial_digest(digest, operation, alternatives=()):
    handle = policy(True, digest, operation, alternatives)
    _, response = call(0x189, u32(handle))
    assert len(response) == 34 and response[:2] == b"\x00\x20"
    call(0x165, u32(handle))
    return response[2:]

def auth_operation(op, credential, argument, succeeds=True):
    return call(op, struct.pack(">II", INDEX, INDEX) + session(credential) + argument,
                tag=SESSIONS, succeeds=succeeds)

def write(credential, value, succeeds=True):
    return auth_operation(0x137, credential, b2(struct.pack(">Q", value)) + b"\x00\x00", succeeds=succeeds)[0]

def read():
    _, response = auth_operation(0x14E, TPM_RS_PW, struct.pack(">HH", 8, 0))
    assert struct.unpack_from(">IH", response) == (10, 8)
    return struct.unpack_from(">Q", response, 6)[0]

# PCR 13 after the GBL's single policy-epoch extend: SHA-256(zeros || SHA-256("AWAI-GBL-TPM-POLICY-EPOCH:1")).
GBL_EPOCH_PCR = hashlib.sha256(bytes(32) + hashlib.sha256(b"AWAI-GBL-TPM-POLICY-EPOCH:1").digest()).digest()

U8 = ctypes.c_uint8
SUBMIT = ctypes.CFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.POINTER(U8),
                         ctypes.c_size_t, ctypes.POINTER(U8), ctypes.c_size_t)

class Location(ctypes.Structure):
    _fields_ = [("avb_location", ctypes.c_uint), ("nv_index", ctypes.c_uint32),
                ("policy_digest", U8 * 32), ("write_policy_digest", U8 * 32),
                ("lock_policy_digest", U8 * 32)]

class Rollback(ctypes.Structure):
    _fields_ = [("transport", ctypes.c_void_p), ("submit", SUBMIT),
                ("locations", ctypes.POINTER(Location)), ("location_count", ctypes.c_size_t),
                ("pcr_select", U8 * 3), ("pcr_digest", U8 * 32),
                ("managed_verity", ctypes.POINTER(Location))]


class BootPcrs(ctypes.Structure):
    _fields_ = [("update_counter", ctypes.c_uint32), ("boot_manager", U8 * 32),
                ("secure_boot", U8 * 32), ("gbl_epoch", U8 * 32)]


class EnrolledPolicy(ctypes.Structure):
    _fields_ = [("root_index", ctypes.c_uint32), ("verity_index", ctypes.c_uint32),
                ("minimum_root_value", ctypes.c_uint64), ("define_factory_indexes", ctypes.c_bool), ("bind_gbl_epoch", ctypes.c_bool),
                ("root", Location), ("verity", Location)]


class MigrationSource(ctypes.Structure):
    _fields_ = [("root_index", ctypes.c_uint32), ("verity_index", ctypes.c_uint32),
                ("policy_digest", U8 * 32)]


class InitialValue(ctypes.Structure):
    _fields_ = [("location", ctypes.c_uint), ("value", ctypes.c_uint64)]

@SUBMIT
def adapter_transport(_, command, size, response, capacity):
    try:
        received = submit(ctypes.string_at(command, size))
        if len(received) > capacity:
            return False
        ctypes.memmove(response, received, len(received))
        return True
    except (OSError, EOFError):
        return False

def build_adapter(source_dir):
    target = Path("rollback.so").resolve()
    subprocess.run([os.environ.get("CC", "cc"), "-std=c11", "-fPIC", "-shared", "-Wall", "-Wextra",
                    "-Werror", source_dir / "tpm-nv-rollback.c", "-o", target], check=True)
    library = ctypes.CDLL(str(target))
    for name, arguments in (
        ("ready", [ctypes.POINTER(ctypes.c_uint), ctypes.c_size_t]),
        ("read", [ctypes.c_uint, ctypes.POINTER(ctypes.c_uint64)]),
        ("advance", [ctypes.c_uint, ctypes.c_uint64, ctypes.c_uint64]),
        ("initialize", [ctypes.POINTER(InitialValue), ctypes.c_size_t]),
        ("close_writer", []),
        ("read_verity", [ctypes.POINTER(U8), ctypes.POINTER(ctypes.c_size_t)]),
        ("write_verity", [ctypes.POINTER(U8), ctypes.c_size_t]),
    ):
        function = getattr(library, "awai_tpm_nv_" + name)
        function.argtypes = [ctypes.POINTER(Rollback), *arguments]
        function.restype = ctypes.c_bool
    library.awai_tpm_get_random.argtypes = [ctypes.POINTER(Rollback), ctypes.POINTER(U8), ctypes.c_size_t]
    library.awai_tpm_get_random.restype = ctypes.c_bool
    library.awai_tpm_read_boot_pcrs.argtypes = [ctypes.POINTER(Rollback), ctypes.POINTER(BootPcrs)]
    library.awai_tpm_read_boot_pcrs.restype = ctypes.c_bool
    library.awai_tpm_measure_gbl_epoch.argtypes = [ctypes.POINTER(Rollback)]
    library.awai_tpm_measure_gbl_epoch.restype = ctypes.c_bool
    library.awai_tpm_nv_attach_enrolled_policy.argtypes = [
        ctypes.POINTER(Rollback), ctypes.POINTER(EnrolledPolicy)]
    library.awai_tpm_nv_attach_enrolled_policy.restype = ctypes.c_bool
    library.awai_tpm_nv_commission_enrolled_policy.argtypes = [
        ctypes.POINTER(Rollback), ctypes.POINTER(EnrolledPolicy)]
    library.awai_tpm_nv_commission_enrolled_policy.restype = ctypes.c_bool
    library.awai_tpm_nv_migrate_enrolled_policy.argtypes = [
        ctypes.POINTER(Rollback), ctypes.POINTER(EnrolledPolicy), ctypes.POINTER(MigrationSource)]
    library.awai_tpm_nv_migrate_enrolled_policy.restype = ctypes.c_bool
    return library


def boot_pcr_readback(adapter):
    context = Rollback(None, adapter_transport)
    result = BootPcrs()
    assert adapter.awai_tpm_read_boot_pcrs(ctypes.byref(context), ctypes.byref(result))
    assert bytes(result.boot_manager) == bytes(result.secure_boot) == bytes(result.gbl_epoch) == bytes(32)

    # Read real TPM responses but replace the reported selection of one snapshot in the fixture: PCR 4 and 7
    # or PCR 7 and 13.
    for selected, clear in (((0x90, 0), (21, 0x10)), ((0x80, 0x20), (22, 0x20))):
        @SUBMIT
        def wrong_selection(_, command, size, response, capacity):
            packet = ctypes.string_at(command, size)
            reply = bytearray(submit(packet))
            if struct.unpack_from(">I", packet, 6)[0] == 0x17e and tuple(packet[17:19]) == selected:
                assert len(reply) == 96 and capacity >= len(reply)
                reply[clear[0]] &= ~clear[1]
            ctypes.memmove(response, bytes(reply), len(reply))
            return True

        malformed = Rollback(None, wrong_selection)
        before = bytes(result)
        assert not adapter.awai_tpm_read_boot_pcrs(ctypes.byref(malformed), ctypes.byref(result))
        assert not adapter.awai_tpm_measure_gbl_epoch(ctypes.byref(malformed))
        assert bytes(result) == before
    assert adapter.awai_tpm_read_boot_pcrs(ctypes.byref(context), ctypes.byref(result))
    assert bytes(result.gbl_epoch) == bytes(32)  # A failed read never extends PCR 13.

    measurement = bytes(range(32))
    call(0x182, u32(4) + session(TPM_RS_PW) + u32(1) + struct.pack(">H", SHA256) + measurement, tag=SESSIONS)
    assert adapter.awai_tpm_read_boot_pcrs(ctypes.byref(context), ctypes.byref(result))
    assert bytes(result.boot_manager) == hashlib.sha256(bytes(32) + measurement).digest()
    assert bytes(result.secure_boot) == bytes(result.gbl_epoch) == bytes(32)

    # The GBL measures its policy epoch into PCR 13 once; a second start in the same boot accepts it.
    for _ in range(2):
        assert adapter.awai_tpm_measure_gbl_epoch(ctypes.byref(context))
        assert adapter.awai_tpm_read_boot_pcrs(ctypes.byref(context), ctypes.byref(result))
        assert bytes(result.gbl_epoch) == GBL_EPOCH_PCR

def proven(adapter):
    digest = hashlib.sha256(bytes(96)).digest()
    alternatives = (trial_digest(digest, 0x137), trial_digest(digest, 0x138))
    policy_digest = trial_digest(digest, 0x137, alternatives)
    assert policy_digest == trial_digest(digest, 0x138, alternatives)
    # Supply out-of-order input so the offline planner must sort the PCRs.
    plan = rollback_policy({16: bytes(32), 7: bytes(32), 4: bytes(32)})
    assert bytes.fromhex(plan["pcrSelection"]) == PCR_SELECTION[-3:]
    assert bytes.fromhex(plan["pcrDigest"]) == digest and NV_INITIAL_ATTRIBUTES == ATTRIBUTES
    assert [bytes.fromhex(plan[name]) for name in ("writePolicyDigest", "lockPolicyDigest")] == list(alternatives)
    assert bytes.fromhex(plan["policyDigest"]) == policy_digest
    public = struct.pack(">IHI", INDEX, SHA256, ATTRIBUTES) + b2(policy_digest) + struct.pack(">H", 8)
    call(0x12a, u32(TPM_RH_OWNER) + session(TPM_RS_PW) + b2(b"") + b2(public), tag=SESSIONS)
    _, out = call(0x169, u32(INDEX))
    assert out.startswith(b2(public))
    denied_without_policy = write(TPM_RS_PW, 1, succeeds=False)
    entry = Location(0, INDEX, *((U8 * 32).from_buffer_copy(value)
                               for value in (policy_digest, *alternatives)))
    context = Rollback(None, adapter_transport, ctypes.pointer(entry), 1,
                       (U8 * 3).from_buffer_copy(PCR_SELECTION[-3:]), (U8 * 32).from_buffer_copy(digest))
    value = ctypes.c_uint64()
    initial = InitialValue(0, 3)
    rejected = InitialValue(1, 3)
    assert not adapter.awai_tpm_nv_ready(ctypes.byref(context), None, 0)
    assert not adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(value))
    assert not adapter.awai_tpm_nv_initialize(ctypes.byref(context), ctypes.byref(rejected), 1)
    assert not adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(value))
    assert adapter.awai_tpm_nv_initialize(ctypes.byref(context), ctypes.byref(initial), 1)
    assert adapter.awai_tpm_nv_initialize(ctypes.byref(context), ctypes.byref(initial), 1)
    assert read() == 3
    verity_index = INDEX + 2
    verity_entry = Location(0, verity_index, entry.policy_digest,
                            entry.write_policy_digest, entry.lock_policy_digest)
    verity_area = u32(verity_index) + public[4:-2] + struct.pack(">H", 33)
    call(0x12a, u32(TPM_RH_OWNER) + session(TPM_RS_PW) + b2(b"") + b2(verity_area), tag=SESSIONS)
    context.managed_verity = ctypes.pointer(verity_entry)
    size = ctypes.c_size_t()
    digest_bytes = (U8 * 32).from_buffer_copy(bytes(range(32)))
    received = (U8 * 32)()
    assert not adapter.awai_tpm_nv_read_verity(ctypes.byref(context), received, ctypes.byref(size))
    assert not adapter.awai_tpm_nv_ready(ctypes.byref(context), None, 0)
    assert adapter.awai_tpm_nv_initialize(ctypes.byref(context), ctypes.byref(initial), 1)
    assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), None, ctypes.byref(size)) and size.value == 0
    assert not adapter.awai_tpm_nv_write_verity(ctypes.byref(context), digest_bytes, 31)
    assert adapter.awai_tpm_nv_write_verity(ctypes.byref(context), digest_bytes, 32)
    assert not adapter.awai_tpm_nv_initialize(ctypes.byref(context), ctypes.byref(initial), 1)
    assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), received, ctypes.byref(size))
    assert size.value == 32 and bytes(received) == bytes(digest_bytes)
    assert adapter.awai_tpm_nv_write_verity(ctypes.byref(context), None, 0)
    assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), None, ctypes.byref(size)) and size.value == 0
    context.managed_verity = ctypes.pointer(entry)  # Cannot alias AVB rollback.
    assert not adapter.awai_tpm_nv_ready(ctypes.byref(context), None, 0)
    context.managed_verity = ctypes.pointer(verity_entry)
    second_index = INDEX + 1
    second_public = u32(second_index) + public[4:]
    call(0x12a, u32(TPM_RH_OWNER) + session(TPM_RS_PW) + b2(b"") + b2(second_public), tag=SESSIONS)
    entries = (Location * 2)(entry, Location(1, second_index, entry.policy_digest,
                                             entry.write_policy_digest, entry.lock_policy_digest))
    dual = Rollback(None, adapter_transport, entries, 2, context.pcr_select, context.pcr_digest)
    approved = (InitialValue * 2)(InitialValue(0, 3), InitialValue(1, 2))
    # If the second index is still unwritten, a plan with a different value
    # for the first index must leave both indexes as they were.
    wrong = (InitialValue * 2)(InitialValue(0, 1), InitialValue(1, 2))
    assert not adapter.awai_tpm_nv_initialize(ctypes.byref(dual), wrong, 2)
    assert read() == 3 and not adapter.awai_tpm_nv_read(ctypes.byref(dual), 1, ctypes.byref(value))
    assert adapter.awai_tpm_nv_initialize(ctypes.byref(dual), approved, 2)
    assert adapter.awai_tpm_nv_read(ctypes.byref(dual), 1, ctypes.byref(value)) and value.value == 2
    first_id = (U8 * 16)()
    second_id = (U8 * 16)()
    assert adapter.awai_tpm_get_random(ctypes.byref(context), first_id, len(first_id))
    assert adapter.awai_tpm_get_random(ctypes.byref(context), second_id, len(second_id))
    assert any(first_id) and any(second_id) and bytes(first_id) != bytes(second_id)

    @SUBMIT
    def short_random_response(_, command, size, response, capacity):
        request = ctypes.string_at(command, size)
        assert request == bytes.fromhex("80010000000c0000017b0010") and capacity >= 27
        short_reply = bytes.fromhex("80010000001b00000000000f") + bytes(15)
        ctypes.memmove(response, short_reply, len(short_reply))
        return True

    short_context = Rollback(None, short_random_response)
    previous = bytes(first_id)
    assert not adapter.awai_tpm_get_random(ctypes.byref(short_context), first_id, len(first_id))
    assert bytes(first_id) == previous
    root = (ctypes.c_uint * 1)(0)
    assert adapter.awai_tpm_nv_ready(ctypes.byref(context), root, 1)
    assert adapter.awai_tpm_nv_ready(ctypes.byref(context), None, 0)
    unknown = (ctypes.c_uint * 1)(1)
    assert not adapter.awai_tpm_nv_ready(ctypes.byref(context), unknown, 1)
    assert not adapter.awai_tpm_nv_advance(ctypes.byref(context), 0, 2, 4)
    assert not adapter.awai_tpm_nv_advance(ctypes.byref(context), 0, 3, 2)
    assert adapter.awai_tpm_nv_advance(ctypes.byref(context), 0, 3, 4)
    assert adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(value))
    assert value.value == read() == 4
    assert not adapter.awai_tpm_nv_initialize(ctypes.byref(context), ctypes.byref(initial), 1)
    assert read() == 4
    # Keep the approved measurement unchanged to exercise the TPM write lock itself.
    assert adapter.awai_tpm_nv_write_verity(ctypes.byref(context), digest_bytes, 32)
    assert adapter.awai_tpm_nv_close_writer(ctypes.byref(context))
    assert not adapter.awai_tpm_nv_write_verity(ctypes.byref(context), None, 0)
    assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), received, ctypes.byref(size))
    assert size.value == 32 and bytes(received) == bytes(digest_bytes)
    assert adapter.awai_tpm_nv_close_writer(ctypes.byref(context))
    assert not adapter.awai_tpm_nv_initialize(ctypes.byref(context), ctypes.byref(InitialValue(0, 4)), 1)
    locked_session = policy(False, digest, 0x137, alternatives)
    denied_while_locked = write(locked_session, 5, succeeds=False)
    call(0x165, u32(locked_session))
    assert denied_while_locked == 0x148 and read() == 4
    assert not adapter.awai_tpm_nv_ready(ctypes.byref(context), root, 1)
    assert adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(value)) and value.value == 4
    call(0x182, u32(PCR) + session(TPM_RS_PW) + u32(1) + struct.pack(">H", SHA256) + bytes(range(32)), tag=SESSIONS)
    # Creating a new policy instance with the approved digest must fail after PCR change.
    handle = start_auth_session(False)
    denied_after_pcr_change, _ = call(0x17f, u32(handle) + b2(digest) + PCR_SELECTION, succeeds=False)
    call(0x165, u32(handle))
    assert not adapter.awai_tpm_nv_ready(ctypes.byref(context), root, 1)
    assert not adapter.awai_tpm_nv_advance(ctypes.byref(context), 0, 4, 5)
    assert read() == 4
    return {
        "scope": "isolated swtpm with synthetic PCR and NV index",
        "nvPolicyDigest": policy_digest.hex(), "readBack": 4,
        "passwordWriteRejected": hex(denied_without_policy),
        "changedPcrRejected": hex(denied_after_pcr_change),
        "writeAfterHandoffRejected": hex(denied_while_locked), "adapterVerified": True,
        "offlineDigestsMatchTpmTrial": True, "firstWriteAndExactReplayVerified": True,
        "partialInitializationRecoveryVerified": True, "managedVerityWriteLockVerified": True,
    }

def define_index(index, size, policy_digest):
    public = struct.pack(">IHI", index, SHA256, ATTRIBUTES) + b2(policy_digest) + struct.pack(">H", size)
    call(0x12a, u32(TPM_RH_OWNER) + session(TPM_RS_PW) + b2(b"") + b2(public), tag=SESSIONS)


def extend(pcr, digest):
    call(0x182, u32(pcr) + session(TPM_RS_PW) + u32(1) + struct.pack(">H", SHA256) + digest, tag=SESSIONS)


def enrolled_boot_policy(adapter, epoch):
    base = INDEX + (0x40 if epoch else 0)
    commands = []

    @SUBMIT
    def traced_transport(context, command, size, response, capacity):
        commands.append(struct.unpack_from(">I", ctypes.string_at(command, size), 6)[0])
        return adapter_transport(context, command, size, response, capacity)

    boot_pcrs = BootPcrs()
    context = Rollback(None, traced_transport)
    assert adapter.awai_tpm_read_boot_pcrs(ctypes.byref(context), ctypes.byref(boot_pcrs))
    assert bytes(boot_pcrs.gbl_epoch) == GBL_EPOCH_PCR
    plan = rollback_policy(
        {7: bytes(boot_pcrs.secure_boot), 13: bytes(boot_pcrs.gbl_epoch)} if epoch
        else {4: bytes(boot_pcrs.boot_manager), 7: bytes(boot_pcrs.secure_boot)})
    assert plan["pcrSelection"] == ("802000" if epoch else "900000")
    root_index, verity_index = base + 4, base + 5
    profile = EnrolledPolicy(root_index, verity_index, 5, False, epoch)
    attach = adapter.awai_tpm_nv_attach_enrolled_policy
    assert not attach(ctypes.byref(context), ctypes.byref(profile))
    assert not context.locations and profile.root.nv_index == 0
    digests = [(U8 * 32).from_buffer_copy(bytes.fromhex(plan[name]))
               for name in ("policyDigest", "writePolicyDigest", "lockPolicyDigest")]
    root, verity = (Location(0, index, *digests) for index in (root_index, verity_index))
    for index, size in ((root_index, 8), (verity_index, 33)):
        define_index(index, size, digests[0])
    assert not attach(ctypes.byref(context), ctypes.byref(profile))
    provisioner = Rollback(None, adapter_transport, ctypes.pointer(root), 1,
                           (U8 * 3).from_buffer_copy(bytes.fromhex(plan["pcrSelection"])),
                           (U8 * 32).from_buffer_copy(bytes.fromhex(plan["pcrDigest"])),
                           ctypes.pointer(verity))
    initial = InitialValue(0, 4)
    assert adapter.awai_tpm_nv_initialize(ctypes.byref(provisioner), ctypes.byref(initial), 1)
    assert not attach(ctypes.byref(context), ctypes.byref(profile))
    assert not context.locations and profile.root.nv_index == 0
    assert adapter.awai_tpm_nv_advance(ctypes.byref(provisioner), 0, 4, 5)
    assert attach(ctypes.byref(context), ctypes.byref(profile))
    assert bytes(profile.root) == bytes(root) and bytes(profile.verity) == bytes(verity)
    assert bytes(context.pcr_digest).hex() == plan["pcrDigest"]
    observed = ctypes.c_uint64()
    assert adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(observed)) and observed.value == 5
    assert not set(commands) & {0x122, 0x12a, 0x137, 0x138}
    # Indexes of one policy do not attach under the other.
    other_policy = EnrolledPolicy(root_index, verity_index, 5, False, not epoch)
    assert not attach(ctypes.byref(Rollback(None, adapter_transport)), ctypes.byref(other_policy))
    commission_enrolled_policy(adapter, bytes.fromhex(plan["policyDigest"]), epoch, base)
    define_factory_indexes(adapter, epoch, base)
    return profile


def secure_boot_change(adapter, profiles):
    """Both policies bind PCR 7."""
    extend(7, b"p" * 32)
    for profile in profiles:
        other_boot = Rollback(None, adapter_transport)
        root = bytes(profile.root)
        assert not adapter.awai_tpm_nv_attach_enrolled_policy(ctypes.byref(other_boot), ctypes.byref(profile))
        assert not other_boot.locations and bytes(profile.root) == root


def boot_order_change(adapter, default, profile):
    """A firmware boot attempt before this one (PCR 4) closes the default policy, not the 7+13 one (AWAI-4327)."""
    extend(4, b"x" * 32)
    assert not adapter.awai_tpm_nv_attach_enrolled_policy(
        ctypes.byref(Rollback(None, adapter_transport)), ctypes.byref(default))
    assert adapter.awai_tpm_measure_gbl_epoch(ctypes.byref(Rollback(None, adapter_transport)))
    context = Rollback(None, adapter_transport)
    assert adapter.awai_tpm_nv_attach_enrolled_policy(ctypes.byref(context), ctypes.byref(profile))
    observed = ctypes.c_uint64()
    assert adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(observed)) and observed.value == 5
    assert adapter.awai_tpm_nv_advance(ctypes.byref(context), 0, 5, 6)


def unmeasured_or_foreign_epoch(adapter, default, profile):
    """Without this EFI's own epoch in PCR 13 the 7+13 indexes stay closed and nothing is defined."""
    context = Rollback(None, adapter_transport)
    assert not adapter.awai_tpm_nv_attach_enrolled_policy(ctypes.byref(context), ctypes.byref(profile))
    fresh = EnrolledPolicy(INDEX + 30, INDEX + 31, 5, True, True)
    assert not adapter.awai_tpm_nv_commission_enrolled_policy(ctypes.byref(context), ctypes.byref(fresh))
    rc, _ = call(0x169, u32(INDEX + 30), succeeds=False)
    assert rc == 0x18b
    # Another EFI (or another epoch) extended PCR 13 first: refuse, and leave the indexes closed.
    extend(13, b"o" * 32)
    assert not adapter.awai_tpm_measure_gbl_epoch(ctypes.byref(context))
    assert not adapter.awai_tpm_nv_attach_enrolled_policy(ctypes.byref(context), ctypes.byref(profile))
    result = BootPcrs()
    assert adapter.awai_tpm_read_boot_pcrs(ctypes.byref(context), ctypes.byref(result))
    assert bytes(result.gbl_epoch) == hashlib.sha256(bytes(32) + b"o" * 32).digest()
    # The default policy ignores PCR 13: the same PCR 4 and 7 as at commissioning still attach.
    extend(4, bytes(range(32)))
    assert adapter.awai_tpm_nv_attach_enrolled_policy(ctypes.byref(context), ctypes.byref(default))


def commission_enrolled_policy(adapter, policy_digest, epoch, base):
    root, verity = base + 6, base + 7
    reject_verity_write = True
    attempted = []

    @SUBMIT
    def interrupt_second_write(context, command, size, response, capacity):
        payload = ctypes.string_at(command, size)
        operation, = struct.unpack_from(">I", payload, 6)
        if operation == 0x137:
            index, = struct.unpack_from(">I", payload, 10)
            attempted.append(index)
            if index == verity and reject_verity_write:
                return False
        return adapter_transport(context, command, size, response, capacity)

    context = Rollback(None, interrupt_second_write)
    profile = EnrolledPolicy(root, verity, 5, False, epoch)
    commission = adapter.awai_tpm_nv_commission_enrolled_policy
    attach = adapter.awai_tpm_nv_attach_enrolled_policy
    define_index(root, 8, policy_digest)
    assert not commission(ctypes.byref(context), ctypes.byref(profile))
    assert not attempted  # The missing second definition leaves the root unmodified.
    define_index(verity, 33, policy_digest)
    assert not commission(ctypes.byref(context), ctypes.byref(profile))
    assert attempted == [root, verity] and not context.locations
    assert not attach(ctypes.byref(context), ctypes.byref(profile))

    reject_verity_write = False
    different_floor = EnrolledPolicy(root, verity, 6, False, epoch)
    assert not commission(ctypes.byref(context), ctypes.byref(different_floor))
    assert attempted == [root, verity]  # Never raise or lower an initialized root here.
    assert commission(ctypes.byref(context), ctypes.byref(profile))
    assert attempted == [root, verity, verity]
    actual = ctypes.c_uint64()
    size = ctypes.c_size_t()
    assert adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(actual)) and actual.value == 5
    assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), None, ctypes.byref(size)) and size.value == 0
    assert not commission(ctypes.byref(context), ctypes.byref(profile))
    assert attach(ctypes.byref(context), ctypes.byref(profile))
    assert attempted == [root, verity, verity]


def define_factory_indexes(adapter, epoch, base):
    attach = adapter.awai_tpm_nv_attach_enrolled_policy
    commission = adapter.awai_tpm_nv_commission_enrolled_policy
    root, verity = base + 8, base + 9
    context = Rollback(None, adapter_transport)
    profile = EnrolledPolicy(root, verity, 5, True, epoch)
    assert not attach(ctypes.byref(context), ctypes.byref(profile))
    for index in (root, verity):
        rc, _ = call(0x169, u32(index), succeeds=False)
        assert rc == 0x18b
    assert commission(ctypes.byref(context), ctypes.byref(profile))
    assert attach(ctypes.byref(context), ctypes.byref(profile))
    actual = ctypes.c_uint64()
    assert adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(actual))
    assert actual.value == 5

    root, verity = base + 10, base + 11
    define_index(verity, 33, bytes(32))
    context = Rollback(None, adapter_transport)
    collision = EnrolledPolicy(root, verity, 5, True, epoch)
    assert not commission(ctypes.byref(context), ctypes.byref(collision))
    rc, _ = call(0x169, u32(root), succeeds=False)
    assert rc == 0x18b  # Do not create the first index when the second is occupied.


def migrate_enrolled_policy(adapter, epoch):
    """From the default policy (a commissioned unit) to the successor's default or 7+13 policy."""
    base = INDEX + (0x40 if epoch else 0)
    predecessor = EnrolledPolicy(base + 20, base + 21, 5, True)
    successor = EnrolledPolicy(base + 22, base + 23, 5, False, epoch)
    old = Rollback(None, adapter_transport)
    assert adapter.awai_tpm_nv_commission_enrolled_policy(ctypes.byref(old), ctypes.byref(predecessor))
    assert adapter.awai_tpm_nv_advance(ctypes.byref(old), 0, 5, 9)
    verity = (U8 * 32).from_buffer_copy(bytes(range(32)))
    assert adapter.awai_tpm_nv_write_verity(ctypes.byref(old), verity, len(verity))
    source = MigrationSource(predecessor.root_index, predecessor.verity_index,
                             predecessor.root.policy_digest)

    # Booting the successor (signed under a new db, the predecessor in dbx) changes PCR 7. The old indices
    # remain readable, but writes under their existing policy must fail from this boot.
    extend(7, b"m" * 32)
    current = Rollback(None, adapter_transport)
    assert not adapter.awai_tpm_nv_attach_enrolled_policy(ctypes.byref(current), ctypes.byref(predecessor))
    assert not adapter.awai_tpm_nv_advance(ctypes.byref(old), 0, 9, 10)
    migrate = adapter.awai_tpm_nv_migrate_enrolled_policy

    wrong = MigrationSource(source.root_index, source.verity_index, (U8 * 32)())
    assert not migrate(ctypes.byref(current), ctypes.byref(successor), ctypes.byref(wrong))
    for index in (successor.root_index, successor.verity_index):
        rc, _ = call(0x169, u32(index), succeeds=False)
        assert rc == 0x18b

    interrupt = True
    @SUBMIT
    def interrupt_verity_write(context, command, size, response, capacity):
        packet = ctypes.string_at(command, size)
        operation, = struct.unpack_from(">I", packet, 6)
        if operation == 0x137 and struct.unpack_from(">I", packet, 10)[0] == successor.verity_index and interrupt:
            return False
        return adapter_transport(context, command, size, response, capacity)

    current = Rollback(None, interrupt_verity_write)
    assert not migrate(ctypes.byref(current), ctypes.byref(successor), ctypes.byref(source))
    assert not adapter.awai_tpm_nv_attach_enrolled_policy(ctypes.byref(current), ctypes.byref(successor))
    interrupt = False
    assert migrate(ctypes.byref(current), ctypes.byref(successor), ctypes.byref(source))

    observed = ctypes.c_uint64()
    digest = (U8 * 32)()
    size = ctypes.c_size_t()
    for context in (old, current):
        assert adapter.awai_tpm_nv_read(ctypes.byref(context), 0, ctypes.byref(observed))
        assert observed.value == 9
        assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), digest, ctypes.byref(size))
        assert size.value == 32 and bytes(digest) == bytes(verity)

    assert adapter.awai_tpm_nv_advance(ctypes.byref(current), 0, 9, 10)
    assert not migrate(ctypes.byref(current), ctypes.byref(successor), ctypes.byref(source))
    assert adapter.awai_tpm_nv_read(ctypes.byref(current), 0, ctypes.byref(observed))
    assert observed.value == 10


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
source_dir = Path(__file__).resolve().parent
os.chdir(mkdtemp(prefix="awai-swtpm.", dir="."))
Path("state").mkdir(mode=0o700)
adapter = build_adapter(source_dir)
with emulator():
    report = proven(adapter)
with emulator():
    assert read() == report["readBack"]
    _, public = call(0x169, u32(INDEX))
    attributes, = struct.unpack_from(">I", public, 8)
    assert not attributes & (1 << 11)
    digest = hashlib.sha256(bytes(96)).digest()
    branches = (trial_digest(digest, 0x137), trial_digest(digest, 0x138))
    write(policy(False, digest, 0x137, branches), 5)
    assert read() == 5
    policy_digest = bytes.fromhex(report["nvPolicyDigest"])
    root, verity = (Location(0, index, *((U8 * 32).from_buffer_copy(value)
                    for value in (policy_digest, *branches))) for index in (INDEX, INDEX + 2))
    context = Rollback(None, adapter_transport, ctypes.pointer(root), 1,
                       (U8 * 3).from_buffer_copy(PCR_SELECTION[-3:]),
                       (U8 * 32).from_buffer_copy(digest), ctypes.pointer(verity))
    size = ctypes.c_size_t()
    value = (U8 * 32)()
    assert adapter.awai_tpm_nv_ready(ctypes.byref(context), None, 0)
    assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), value, ctypes.byref(size))
    assert size.value == 32 and bytes(value) == bytes(range(32))
    assert adapter.awai_tpm_nv_write_verity(ctypes.byref(context), None, 0)
    assert adapter.awai_tpm_nv_read_verity(ctypes.byref(context), None, ctypes.byref(size)) and size.value == 0
    boot_pcr_readback(adapter)
    default, enrolled = (enrolled_boot_policy(adapter, epoch) for epoch in (False, True))
    secure_boot_change(adapter, (default, enrolled))
    for epoch in (False, True):
        migrate_enrolled_policy(adapter, epoch)
with emulator():
    unmeasured_or_foreign_epoch(adapter, default, enrolled)
with emulator():
    boot_order_change(adapter, default, enrolled)
report["readBackAfterRestart"] = report["readBack"]
report["lockClearedAfterRestart"] = True
report["newBootWriteVerified"] = True
report["bootPcrReadVerified"] = True
report["livePcrEnrolledPolicyVerifiedWithoutNvWrites"] = True
report["enrolledCommissioningCompletesInterruptedWriteAtExactFloor"] = True
report["managedVerityPersistedAndClearedAfterRestart"] = True
report["protectedMigrationPreservesFloorAndVerityAfterInterruptedWrite"] = True
report["gblEpochPcr13MeasuredOnceAndRequired"] = True
report["foreignPcr13RefusedWithoutNvWrites"] = True
report["defaultPolicyIsPcr4And7"] = True
report["bootOrderChangeKeepsOptInPolicy"] = True
print(json.dumps(report))
