#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4953: the false internet of the virtual PC, without root and without a network namespace.

QEMU's own network stays closed (restrict=on). Two things are added to it, and nothing else leaves the VM:
  dns DIR HOSTS       gets every packet of the guest from a QEMU filter, answers DNS itself and passes the rest on. It answers DHCP
                      too: a closed QEMU network names no gateway and no DNS server, and Android then asks nobody anything
  conn PORT DIR HOST  one connection of the guest (QEMU starts it, stdin is the connection). It writes down the host name
                      of the TLS hello or of the HTTP request. Only HOST is carried to its real address
Each host that is carried has an address of its own, and every other name has FRONT, where nothing is carried. A browser uses an open
connection again for another name with the same address and certificate, and this program sees only the first name.
DIR/net.jsonl has one line for each name and each connection. A connection to a bare address is not carried and not written down here;
DIR/net.pcap has it."""
import json
import os
import socket
import struct
import sys
import threading
import time

NET, GATEWAY, SERVER, GUEST, FRONT = "198.18.0.0/24", "198.18.0.2", "198.18.0.3", "198.18.0.15", "198.18.0.100"  # not a private range: Android would call the network a portal
ON_REQUEST = ("auth.awai.network",)  # closed, unless the start of a run names it


def carried_hosts(always, allow=None):
    """The hosts that a run reaches, on port 443: those of its network, and the one that it asked for."""
    if allow is not None and (allow not in ON_REQUEST or not always):
        raise ValueError(f"this network does not open {allow}")
    return [*always.split("+"), *([allow] if allow else [])] if always else []


def addresses(hosts):
    """Carried host -> its address in the VM."""
    return {host: f"198.18.0.{101 + i}" for i, host in enumerate(hosts)}


def note(directory, **row):
    with open(os.path.join(directory, "net.jsonl"), "a") as log:
        log.write(json.dumps(dict(row, t=round(time.time(), 1))) + "\n")


def checksum(data):
    total = sum(struct.unpack(f">{len(data) // 2}H", data[:len(data) & ~1])) + (data[-1] << 8 if len(data) & 1 else 0)
    while total >> 16:
        total = (total & 0xFFFF) + (total >> 16)
    return ~total & 0xFFFF


def question(frame):
    """(name, type, header bytes, query) of a DNS question to SERVER in an Ethernet frame, or None."""
    if len(frame) < 42 or frame[12:14] != b"\x08\x00" or frame[23] != 17 or frame[30:34] != socket.inet_aton(SERVER):
        return None
    udp = 14 + (frame[14] & 15) * 4
    if struct.unpack_from(">H", frame, udp + 2)[0] != 53:
        return None
    query = frame[udp + 8:udp + struct.unpack_from(">H", frame, udp + 4)[0]]
    try:
        labels, i = [], 12
        while query[i]:
            labels.append(query[i + 1:i + 1 + query[i]].decode("latin-1"))
            i += 1 + query[i]
        return ".".join(labels).lower(), struct.unpack_from(">H", query, i + 1)[0], udp, query[:i + 5]
    except (IndexError, struct.error):
        return None


def datagram(source, port, target, to, payload):
    """An IPv4 packet with one UDP datagram; the addresses are 4 bytes."""
    segment = struct.pack(">HHHH", port, to, 8 + len(payload), 0) + payload
    pseudo = source + target + struct.pack(">BBH", 0, 17, len(segment))
    segment = segment[:6] + struct.pack(">H", checksum(pseudo + segment) or 0xFFFF) + segment[8:]
    head = struct.pack(">BBHHHBBH", 0x45, 0, 20 + len(segment), 0, 0, 64, 17, 0) + source + target
    return head[:10] + struct.pack(">H", checksum(head)) + head[12:] + segment


def answer(frame, asked, places={}):
    """The frame that goes back: an A question gets the address of the host or FRONT, any other type no record."""
    name, kind, udp, query = asked
    record = b"\xc0\x0c" + struct.pack(">HHIH", 1, 1, 60, 4) + socket.inet_aton(places.get(name, FRONT)) if kind == 1 else b""
    reply = query[:2] + b"\x81\x80" + struct.pack(">HHHH", 1, bool(record), 0, 0) + query[12:] + record
    port = struct.unpack_from(">H", frame, udp)[0]
    return frame[6:12] + frame[:6] + b"\x08\x00" + datagram(socket.inet_aton(SERVER), 53, frame[26:30], port, reply)


def lease(frame):
    """The answer to a DHCP discover or request in an Ethernet frame, or None."""
    udp = 14 + (frame[14] & 15) * 4 if len(frame) > 14 else 0
    if len(frame) < udp + 252 or frame[12:14] != b"\x08\x00" or frame[23] != 17 or frame[udp + 2:udp + 4] != b"\0\x43":
        return None
    ask, options, i = frame[udp + 8:], {}, 240
    while i + 1 < len(ask) and ask[i] != 255:
        if ask[i]:
            options[ask[i]] = ask[i + 2:i + 2 + ask[i + 1]]
            i += 1 + ask[i + 1]
        i += 1
    kind = {b"\1": 2, b"\3": 5}.get(options.get(53))
    if not kind or ask[236:240] != b"\x63\x82\x53\x63":
        return None
    # The mask leaves FRONT outside: Android lets no app connect to an address of its own network without a permission.
    gateway, day = socket.inet_aton(GATEWAY), struct.pack(">I", 86400)
    told = {53: bytes([kind]), 54: gateway, 51: day, 1: b"\xff\xff\xff\xe0", 3: gateway, 6: socket.inet_aton(SERVER)}
    reply = b"\2" + ask[1:12] + bytes(4) + socket.inet_aton(GUEST) + gateway + bytes(4) + ask[28:44] + bytes(192) + ask[236:240]
    reply += b"".join(bytes([k, len(v)]) + v for k, v in told.items()) + b"\xff"
    return b"\xff" * 6 + b"\x52\x55" + gateway + b"\x08\0" + datagram(gateway, 67, b"\xff" * 4, 68, reply)


def dns(directory, places):
    """QEMU connects three times: the guest's packets, those that go on, those that go back. Ends with QEMU."""
    listeners = []
    os.chdir(directory)
    for name in ("net-from", "net-on", "net-back"):
        if os.path.exists(name):
            os.unlink(name)
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(name)
        listener.listen(1)
        listener.settimeout(60)
        listeners.append(listener)
    note(directory, kind="ready")
    source, onward, back = (l.accept()[0] for l in listeners)
    source.settimeout(None)
    stream = source.makefile("rb")
    while len(size := stream.read(4)) == 4:
        frame = stream.read(struct.unpack(">I", size)[0])
        asked = question(frame)
        if asked:
            note(directory, kind="dns", host=asked[0], type=asked[1])
        own = answer(frame, asked, places) if asked else lease(frame)
        frame = own or frame
        (back if own else onward).sendall(struct.pack(">I", len(frame)) + frame)


def server_name(hello):
    """The SNI of a TLS ClientHello, or None."""
    try:
        i = 43
        i += 1 + hello[i]
        i += 2 + struct.unpack_from(">H", hello, i)[0]
        i += 1 + hello[i]
        end = i + 2 + struct.unpack_from(">H", hello, i)[0]
        i += 2
        while i < end:
            kind, size = struct.unpack_from(">HH", hello, i)
            if kind == 0:
                return hello[i + 9:i + 4 + size].decode("latin-1").lower()
            i += 4 + size
    except (IndexError, struct.error):
        return None


def pump(source, target):
    try:
        for data in iter(lambda: source.recv(65536), b""):
            target.sendall(data)
        target.shutdown(socket.SHUT_WR)
    except OSError:
        pass


def conn(port, directory, carried=None):
    guest = socket.socket(fileno=0)
    guest.settimeout(20)
    data = guest.recv(65536)
    if port == 80:
        lines = data.decode("latin-1").split("\r\n")
        host = next((l[5:].strip().lower() for l in lines if l.lower().startswith("host:")), None)
        note(directory, kind="http", host=host, request=lines[0][:200], bytes=len(data))
        guest.sendall((b"HTTP/1.1 204 No Content" if "generate_204" in lines[0] else b"HTTP/1.1 503 Unavailable") + b"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        return
    while len(data) > 5 and data[0] == 22 and len(data) < 5 + struct.unpack_from(">H", data, 3)[0]:
        more = guest.recv(65536)
        if not more:
            break
        data += more
    name = server_name(data)
    note(directory, kind="tls", host=name, carried=bool(name) and name == carried)
    if name and name == carried:
        with socket.create_connection((name, 443), timeout=10) as server:
            server.settimeout(90)  # the relay for account links is silent for up to 30 s
            guest.settimeout(90)
            server.sendall(data)
            threading.Thread(target=pump, args=(guest, server), daemon=True).start()
            pump(server, guest)


if __name__ == "__main__":
    if sys.argv[1] == "dns":
        dns(sys.argv[2], addresses(sys.argv[3].split("+")))
    else:
        try:
            conn(int(sys.argv[2]), *sys.argv[3:])
        except OSError as error:
            note(sys.argv[3], kind="error", port=int(sys.argv[2]), error=str(error)[:80])
