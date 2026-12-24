// The network part of the vm-boot-test step (AWAI-3684 ADB lockdown, AWAI-4093 upstream statistics).
//
// A VM boot with a recorded network runs QEMU inside its own network namespace, where every address is local. The guest gets
// DHCP, DNS and a working connectivity check, so its jobs that wait for a validated network do run, but whatever it sends ends
// in the sink below: names are answered with addresses of 198.18.0.0/15, a TLS connection is read for its server name and
// closed. Only the connectivity check itself is carried to the real host. The packets are captured on QEMU's side of the card.

/** Host names the sink carries to the real server; without them Android never calls the network validated. */
export const CONNECTIVITY_HOSTS = ["connectivitycheck.gstatic.com", "www.google.com"] as const;

/** Runs inside the namespace: DNS on 53, HTTP on 80, TLS on 443. One JSON line per request on the log. */
export const SINK = String.raw`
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
            r = socket.socket(socket.AF_UNIX); r.connect(relay_path); r.sendall(name.encode() + b"\n" + data); r.settimeout(20)
            t = threading.Thread(target=pump, args=(c, r), daemon=True); t.start(); pump(r, c); r.close()
    except OSError as e: note(kind="error", host=host, port=port, error=str(e)[:80])
    finally: c.close()
def listen(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("0.0.0.0", port)); s.listen(64)
    while True: threading.Thread(target=serve, args=(s.accept()[0], port), daemon=True).start()
for target, args in ((dns, ()), (listen, (80,)), (listen, (443,))): threading.Thread(target=target, args=args, daemon=True).start()
note(kind="ready"); threading.Event().wait()
`;

/**
 * Spliced into VM_STEP. network_open(name) prepares the namespace and returns the QEMU arguments; network_probe(name) tries ADB
 * from outside the guest; network_close(name) stops it all and returns the NET_ lines.
 */
export const VM_NETWORK = String.raw`
NS = "awai-" + hashlib.sha256(a["workdir"].encode()).hexdigest()[:8]
SINK = ${JSON.stringify(SINK)}
CARRIED = ${JSON.stringify(CONNECTIVITY_HOSTS)}
ADB_FORWARD = 15555
# "ip netns exec" gives each process its own mounts; without /dev/bus/usb this adb cannot take a phone plugged into the host.
ADB_ALONE = "import os,subprocess,sys; subprocess.run(['mount','-t','tmpfs','none','/dev/bus/usb'],check=True); os.execvp('adb',['adb']+sys.argv[1:])"
PROP_NAMES = (b"ro.debuggable", b"ro.adb.secure", b"ro.secure", b"ro.build.type", b"ro.build.version.incremental", b"init.svc.adbd", b"service.adb.tcp.port", b"ro.crypto.state", b"ro.boot.verifiedbootstate")
# Android's binary XML of the user's restrictions, in the page cache: attribute token with its boolean type, then a name that is new
# to the file (0xffff) with its length. The same words in code or in a string table have no such token before them.
RESET_REFUSED = {b"\xcf": "true", b"\xdf": "false"}
PROPS_SEEN = {}
def see_props(window):
    """Running property values: bionic keeps serial (length in its top byte), a 92-byte value and the name side by side."""
    for token, value in RESET_REFUSED.items():
        if token + b"\xff\xff\x00\x10no_factory_reset" in window: PROPS_SEEN.setdefault("restriction.no_factory_reset", set()).add(value)
    for name in PROP_NAMES:
        at = window.find(name + b"\x00")
        while at >= 0:
            if at >= 96:
                size = window[at - 93]; raw = window[at - 92:at]
                value = raw[:size]
                if 0 < size < 92 and raw[size:size + 1] == b"\x00" and all(32 <= c < 127 for c in value):
                    PROPS_SEEN.setdefault(name.decode(), set()).add(value.decode())
            at = window.find(name + b"\x00", at + 1)
class Relay:
    """Outside the namespace: carries the connectivity check, and nothing else, to its real host."""
    def __init__(self, path):
        import threading
        self.path = path
        if os.path.exists(path): os.remove(path)
        self.s = socket.socket(socket.AF_UNIX); self.s.bind(path); self.s.listen(16)
        def pump(src, dst):
            try:
                for data in iter(lambda: src.recv(65536), b""): dst.sendall(data)
            except OSError: pass
            try: dst.shutdown(socket.SHUT_WR)
            except OSError: pass
        def one(c):
            try:
                data = c.recv(65536); name, _, rest = data.partition(b"\n")
                if name.decode("latin-1") not in CARRIED: return
                r = socket.create_connection((name.decode(), 443), timeout=10); r.settimeout(20); r.sendall(rest)
                threading.Thread(target=pump, args=(c, r), daemon=True).start(); pump(r, c); r.close()
            except OSError: pass
            finally: c.close()
        def loop():
            while True:
                try: c = self.s.accept()[0]
                except OSError: return
                threading.Thread(target=one, args=(c,), daemon=True).start()
        threading.Thread(target=loop, daemon=True).start()
    def close(self): self.s.close()
NET = {}
def network_open(name):
    subprocess.run(["ip", "netns", "del", NS], capture_output=True)
    run(["ip", "netns", "add", NS]); NET["ns"] = True
    for argv in (["ip", "link", "set", "lo", "up"], ["ip", "route", "add", "local", "0.0.0.0/0", "dev", "lo"]): run(["ip", "netns", "exec", NS] + argv)
    NET["relay"] = Relay(os.path.join(a["workdir"], "relay.sock")); NET["log"] = os.path.join(a["workdir"], "net-" + name + ".jsonl")
    open("sink.py", "w").write(SINK)
    NET["sink"] = subprocess.Popen(["ip", "netns", "exec", NS, sys.executable, "-I", "sink.py", NET["log"], NET["relay"].path, ",".join(CARRIED)], stderr=open("sink.log", "a"))
    NET["pcap"] = os.path.join(a["workdir"], "net-" + name + ".pcap"); PROPS_SEEN.clear()
    return ["-netdev", "user,id=wan,ipv6=off,hostfwd=tcp:127.0.0.1:%d-:5555" % ADB_FORWARD, "-device", "virtio-net-pci,netdev=wan,mac=0c:47:a9:61:00:0b,romfile=",
            "-object", "filter-dump,id=cap,netdev=wan,file=" + NET["pcap"]]
def adb(*args, timeout=20):
    where = os.path.join(a["workdir"], "adb-home"); os.makedirs(where, exist_ok=True)
    try:
        p = subprocess.run(["ip", "netns", "exec", NS, sys.executable, "-I", "-c", ADB_ALONE] + list(args), env=dict(os.environ, HOME=where), capture_output=True, timeout=timeout)
        return clean_match(p.stdout + p.stderr) + " rc=%d" % p.returncode
    except subprocess.TimeoutExpired: return "timeout"
def network_probe():
    """What another host on the LAN gets from the guest's ADB port."""
    to = "127.0.0.1:%d" % ADB_FORWARD
    out = ["ADB_VERSION=" + adb("version")[:80], "ADB_CONNECT=" + adb("connect", to)]
    time.sleep(3)
    for label, argv in (("STATE", ["get-state"]), ("SHELL", ["shell", "id; getprop ro.debuggable; getprop ro.build.type"]), ("TRADEIN", ["shell", "tradeinmode", "getstatus"])):
        out.append("ADB_%s=%s" % (label, adb("-s", to, *argv)))
    adb("disconnect", to); adb("kill-server")
    return out
def flows(path):
    """The guest's side of a capture: every (protocol, address, port) it opened, and its answers on port 5555."""
    data = open(path, "rb").read(); order = "<" if data[:4] == b"\xd4\xc3\xb2\xa1" else ">"; at, sent, adb_answers, other = 24, {}, {}, {}
    while at + 16 <= len(data):
        size = struct.unpack_from(order + "I", data, at + 8)[0]; frame = data[at + 16:at + 16 + size]; at += 16 + size
        if frame[6:12] != bytes.fromhex("0c47a961000b"): continue
        kind = struct.unpack_from(">H", frame, 12)[0]
        if kind != 0x0800: other["0x%04x" % kind] = other.get("0x%04x" % kind, 0) + 1; continue
        head = (frame[14] & 15) * 4; proto = frame[23]; dst = socket.inet_ntoa(frame[30:34]); body = frame[14 + head:]
        if proto == 6:
            sport, dport = struct.unpack_from(">HH", body); flags = body[13]
            if sport == 5555:
                answer = "RST" if flags & 4 else "SYN-ACK" if flags & 0x12 == 0x12 else None
                if answer: adb_answers[answer] = adb_answers.get(answer, 0) + 1
            if flags & 0x12 == 2: key = ("tcp", dst, dport)
            else: continue
        elif proto == 17: key = ("udp", dst, struct.unpack_from(">H", body, 2)[0])
        else: key = ("ip%d" % proto, dst, 0)
        sent[key] = sent.get(key, 0) + 1
    return sent, adb_answers, other
def network_close():
    out = []
    if NET.get("sink"):
        NET["sink"].terminate(); NET["sink"].wait(timeout=30); NET["relay"].close()
        rows = [json.loads(line) for line in open(NET["log"])]
        for kind in ("dns", "http", "tls"):
            for host in sorted({r["host"] for r in rows if r["kind"] == kind}):
                hits = [r for r in rows if r["kind"] == kind and r["host"] == host]
                out.append("NET_%s=%s x%d%s" % (kind.upper(), host, len(hits), " carried" if any(r.get("carried") for r in hits) else ""))
        sent, answers, other = flows(NET["pcap"])
        out += ["NET_SENT=%s %s:%d x%d" % (key + (n,)) for key, n in sorted(sent.items())]
        out += ["NET_OTHER=%s x%d" % kv for kv in sorted(other.items())]
        out += ["ADB_PORT=" + (",".join("%s x%d" % kv for kv in sorted(answers.items())) or "no answer"), "NET_PCAP_SHA256=" + sha256_file(NET["pcap"])]
        out += ["PROP=%s=%s" % (k, "|".join(sorted(v))) for k, v in sorted(PROPS_SEEN.items())]
    if NET.get("ns"): subprocess.run(["ip", "netns", "del", NS], capture_output=True)
    NET.clear()
    return out
`;
