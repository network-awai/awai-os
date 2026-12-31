# SPDX-License-Identifier: Apache-2.0
# A false internet for a VM in a network namespace: LOG RELAY-SOCKET CARRIED-HOSTS. Used by osdk/vm-network-step.mts and pc_vm.py.
import json, os, socket, struct, sys, threading, time
log = open(sys.argv[1], "a", buffering=1); relay_path = sys.argv[2]; carried = set(sys.argv[3].split(","))
names, lock = {}, threading.Lock()
def note(**row):
    with lock: log.write(json.dumps(dict(row, t=round(time.time(), 1))) + chr(10))
def address(name):
    with lock: return names.setdefault(name, "198.18.%d.%d" % divmod(len(names) + 1, 256))
def host_of(ip):
    with lock: return next((n for n, i in names.items() if i == ip), ip)
def dns():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(socket.IPPROTO_IP, 8, 1); s.bind(("0.0.0.0", 53))
    while True:
        q, extra, _, peer = s.recvmsg(4096, 256) # IP_PKTINFO: the answer has to come from the address that was asked
        try:
            labels, i = [], 12
            while q[i]: labels.append(q[i + 1:i + 1 + q[i]].decode("latin-1")); i += 1 + q[i]
            kind = struct.unpack_from(">H", q, i + 1)[0]; question = q[12:i + 5]; name = ".".join(labels).lower()
        except (IndexError, struct.error): continue
        note(kind="dns", host=name, type=kind)
        answer = b"\xc0\x0c" + struct.pack(">HHIH", 1, 1, 60, 4) + socket.inet_aton(address(name)) if kind == 1 else b""
        asked = next(d[8:12] for level, what, d in extra if what == 8)
        s.sendmsg([q[:2] + b"\x81\x80" + struct.pack(">HHHH", 1, 1 if answer else 0, 0, 0) + question + answer], [(socket.IPPROTO_IP, 8, struct.pack("=I", 0) + asked + bytes(4))], 0, peer)
def server_name(hello):
    """The SNI of a TLS ClientHello, or None."""
    try:
        i = 43; i += 1 + hello[i]; i += 2 + struct.unpack_from(">H", hello, i)[0]; i += 1 + hello[i]
        end = i + 2 + struct.unpack_from(">H", hello, i)[0]; i += 2
        while i < end:
            kind, size = struct.unpack_from(">HH", hello, i)
            if kind == 0: return hello[i + 9:i + 4 + size].decode("latin-1").lower()
            i += 4 + size
    except (IndexError, struct.error): pass
def pump(src, dst):
    try:
        for data in iter(lambda: src.recv(65536), b""): dst.sendall(data)
    except OSError: pass
    try: dst.shutdown(socket.SHUT_WR)
    except OSError: pass
def serve(c, port):
    c.settimeout(20); host = host_of(c.getsockname()[0])
    try:
        data = c.recv(65536)
        if port == 80:
            head = data.decode("latin-1").split("\r\n"); path = head[0][:200]
            note(kind="http", host=host, request=path, bytes=len(data))
            c.sendall(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" if "generate_204" in path else b"HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return
        while len(data) > 5 and data[0] == 22 and len(data) < 5 + struct.unpack_from(">H", data, 3)[0]:
            more = c.recv(65536)
            if not more: break
            data += more
        name = server_name(data[0:]) or host
        note(kind="tls", host=name, carried=name in carried)
        if name in carried:
            r = socket.socket(socket.AF_UNIX); r.connect(relay_path); r.sendall(name.encode() + b"\n" + data); r.settimeout(90); c.settimeout(90) # the relay is silent for up to 30 s
            t = threading.Thread(target=pump, args=(c, r), daemon=True); t.start(); pump(r, c); r.close()
    except OSError as e: note(kind="error", host=host, port=port, error=str(e)[:80])
    finally: c.close()
def listen(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("0.0.0.0", port)); s.listen(64)
    while True: threading.Thread(target=serve, args=(s.accept()[0], port), daemon=True).start()
for target, args in ((dns, ()), (listen, (80,)), (listen, (443,))): threading.Thread(target=target, args=args, daemon=True).start()
note(kind="ready"); threading.Event().wait()
