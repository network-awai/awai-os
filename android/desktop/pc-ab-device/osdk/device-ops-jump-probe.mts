// device-ops-jump-probe.mts: fixed read-only Python probe executed on allowlisted `gad` (AWAI-4683).
// Zero subnet sweeps; raw adb serials are SHA-256 hashed on the jump host (ADR-0093).
/** Fixed read-only Python probe executed on `gad` over sshRunner stdin JSON (zero subnet sweeps, ADR-0093 hashing). */
export const GAD_REACHABILITY_PROBE_PROGRAM = String.raw`
import hashlib, json, os, re, select, socket, struct, subprocess, sys, time

a = json.load(sys.stdin)
live = a["live"]
pxe_path = a["pxeHosts"]
comet_ip = a["cometIp"]
units = list(a.get("units", []))
unit_macs = {k: str(v).lower() for k, v in (a.get("unitMacs") or {}).items() if re.fullmatch(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}", str(v).lower())}
recorded_endpoints = {k: str(v) for k, v in (a.get("recordedEndpoints") or {}).items()}
known_serials = {str(k).lower(): str(v) for k, v in (a.get("knownSerialSha256s") or {}).items() if re.fullmatch(r"[0-9a-f]{64}", str(k).lower())}

def run_json(cmd, timeout=8):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else []
    except Exception:
        return []

def if_addrs(ifname):
    out = []
    for item in run_json(["ip", "-4", "-j", "addr", "show", ifname]):
        for ai in item.get("addr_info", []):
            if ai.get("family") == "inet" and ai.get("local"):
                out.append(ai["local"])
    return out

def proc_running(needle):
    for p in os.listdir("/proc"):
        if not p.isdigit():
            continue
        try:
            cmd = open(f"/proc/{p}/cmdline", "rb").read().decode("utf-8", "replace")
            if needle in cmd:
                return True
        except Exception:
            pass
    return False

def read_pxe_hosts():
    rows = []
    if not os.path.exists(pxe_path):
        return rows
    for raw in open(pxe_path, "r", encoding="utf-8", errors="replace"):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [x.strip() for x in line.split(",")]
        if len(parts) >= 3 and re.fullmatch(r"[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}", parts[0]):
            rows.append({"mac": parts[0].lower(), "tag": parts[1], "ip": parts[-1]})
    return rows

def read_leases():
    conf = os.path.join(live, "pxe", "dnsmasq.conf")
    if not os.path.exists(conf):
        return []
    lease_file = None
    for line in open(conf, "r", encoding="utf-8", errors="replace"):
        if line.startswith("dhcp-leasefile="):
            lease_file = line.split("=", 1)[1].strip()
    if not lease_file or not os.path.exists(lease_file):
        return []
    out = []
    for raw in open(lease_file, "r", encoding="utf-8", errors="replace"):
        f = raw.split()
        if len(f) >= 3:
            out.append({"expires": f[0], "mac": f[1].lower(), "ip": f[2], "name": f[3] if len(f) >= 4 else ""})
    return out

def parse_neigh():
    out = []
    for row in run_json(["ip", "-4", "-j", "neigh", "show"]):
        dst = row.get("dst")
        if not dst:
            continue
        states = row.get("state") or []
        out.append({"ip": dst, "dev": row.get("dev", ""), "lladdr": str(row.get("lladdr", "")).lower(), "state": ",".join(states)})
    return out

def decode_dns_name(buf, off, seen=None):
    if seen is None:
        seen = set()
    labels = []
    jumped = False
    end = off
    while off < len(buf):
        if off in seen:
            break
        seen.add(off)
        ln = buf[off]
        if ln == 0:
            if not jumped:
                end = off + 1
            break
        if (ln & 0xC0) == 0xC0:
            if off + 1 >= len(buf):
                break
            ptr = ((ln & 0x3F) << 8) | buf[off + 1]
            if not jumped:
                end = off + 2
                jumped = True
            off = ptr
            continue
        off += 1
        labels.append(buf[off:off + ln].decode("utf-8", "replace"))
        off += ln
        if not jumped:
            end = off
    return ".".join(labels), end

def encode_qname(name):
    out = b""
    for label in name.strip(".").split("."):
        b = label.encode("ascii")
        out += bytes([len(b)]) + b
    return out + b"\x00"

def parse_mdns_packet(buf):
    if len(buf) < 12:
        return [], {}, {}
    _, flags, qd, an, ns, ar = struct.unpack("!HHHHHH", buf[:12])
    if (flags & 0x8000) == 0:
        return [], {}, {}
    off = 12
    for _ in range(qd):
        _, off = decode_dns_name(buf, off)
        off += 4
    ptrs, srvs, addrs = [], {}, {}
    for _ in range(an + ns + ar):
        name, off = decode_dns_name(buf, off)
        if off + 10 > len(buf):
            break
        rtype, _rclass, ttl, rdlen = struct.unpack("!HHIH", buf[off:off + 10])
        rdata_off = off + 10
        off = rdata_off + rdlen
        if off > len(buf) or ttl == 0:
            continue
        lname = name.lower()
        if rtype == 12:
            target, _ = decode_dns_name(buf, rdata_off)
            if "_adb-tls-connect._tcp" in lname or "_adb-tls-pairing._tcp" in lname:
                ptrs.append((lname, target))
        elif rtype == 33 and rdlen >= 6:
            _, _, port = struct.unpack("!HHH", buf[rdata_off:rdata_off + 6])
            host, _ = decode_dns_name(buf, rdata_off + 6)
            srvs[lname] = (host.lower(), port)
        elif rtype == 1 and rdlen == 4:
            addrs[lname] = socket.inet_ntoa(buf[rdata_off:rdata_off + 4])
    return ptrs, srvs, addrs

def hash_service(svc_name, svc_type, endpoint, iface, source):
    m = re.match(r"^adb-([A-Za-z0-9]+)-", svc_name)
    if not m:
        return None
    sh = hashlib.sha256(m.group(1).encode("utf-8")).hexdigest()
    return {
        "serviceType": svc_type,
        "endpoint": endpoint,
        "serialSha256": sh,
        "matchedDeviceId": known_serials.get(sh),
        "iface": iface,
        "source": source,
    }

def probe_mdns_iface(iface, ip_addr, wait_s=2.5):
    hits = {}
    errors = []
    socks = []
    try:
        for svc in ("_adb-tls-connect._tcp.local", "_adb-tls-pairing._tcp.local"):
            pkt = struct.pack("!HHHHHH", 0, 0, 1, 0, 0, 0) + encode_qname(svc) + struct.pack("!HH", 12, 0x8001)
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
            s.setblocking(False)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((ip_addr, 0))
                s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(ip_addr))
                s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
                s.sendto(pkt, ("224.0.0.251", 5353))
                socks.append(s)
            except Exception as exc:
                s.close()
                errors.append(f"{iface}:qu:{type(exc).__name__}:{exc}")
        try:
            ms = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
            ms.setblocking(False)
            ms.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            if hasattr(socket, "SO_REUSEPORT"):
                try:
                    ms.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
                except Exception:
                    pass
            ms.bind(("", 5353))
            mreq = struct.pack("4s4s", socket.inet_aton("224.0.0.251"), socket.inet_aton(ip_addr))
            ms.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
            ms.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(ip_addr))
            for svc in ("_adb-tls-connect._tcp.local", "_adb-tls-pairing._tcp.local"):
                pkt = struct.pack("!HHHHHH", 0, 0, 1, 0, 0, 0) + encode_qname(svc) + struct.pack("!HH", 12, 0x0001)
                ms.sendto(pkt, ("224.0.0.251", 5353))
            socks.append(ms)
        except Exception as exc:
            errors.append(f"{iface}:qm:{type(exc).__name__}:{exc}")
        all_ptrs, all_srvs, all_addrs = [], {}, {}
        deadline = time.monotonic() + wait_s
        while socks and time.monotonic() < deadline:
            ready, _, _ = select.select(socks, [], [], max(0.05, deadline - time.monotonic()))
            for rs in ready:
                try:
                    data, _ = rs.recvfrom(9000)
                except Exception:
                    continue
                ptrs, srvs, addrs = parse_mdns_packet(data)
                all_ptrs.extend(ptrs)
                all_srvs.update(srvs)
                all_addrs.update(addrs)
        for qname, inst in all_ptrs:
            svc_type = "_adb-tls-connect._tcp" if "_adb-tls-connect._tcp" in qname else "_adb-tls-pairing._tcp"
            srv = all_srvs.get(inst.lower())
            if not srv:
                continue
            host, port = srv
            ip = all_addrs.get(host)
            if not ip:
                continue
            h = hash_service(inst, svc_type, f"{ip}:{port}", iface, "udp-mdns")
            if h:
                hits[(h["serviceType"], h["endpoint"], h["serialSha256"])] = h
    finally:
        for s in socks:
            try:
                s.close()
            except Exception:
                pass
    return list(hits.values()), errors

def probe_adb_mdns():
    hits, errors = [], []
    try:
        env = dict(os.environ, ADB_MDNS_OPENSCREEN="1")
        r = subprocess.run(["/usr/bin/adb", "mdns", "services"], capture_output=True, text=True, timeout=6, env=env)
        for raw in (r.stdout or "").splitlines():
            m = re.match(r"^(adb-[A-Za-z0-9]+-\S*)\s+(_adb-tls-(?:connect|pairing)\._tcp)\.?\s+(\d{1,3}(?:\.\d{1,3}){3}:\d{1,5})\s*$", raw.strip())
            if m:
                h = hash_service(m.group(1), m.group(2), m.group(3), "adb", "adb-mdns")
                if h:
                    hits.append(h)
    except Exception as exc:
        errors.append(f"adb-mdns:{type(exc).__name__}:{exc}")
    return hits, errors

def tcp_open(endpoint, timeout_s=2.0):
    host, port_s = endpoint.rsplit(":", 1)
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(timeout_s)
    try:
        s.connect((host, int(port_s)))
        return {"endpoint": endpoint, "open": True}
    except Exception as exc:
        return {"endpoint": endpoint, "open": False, "error": type(exc).__name__}
    finally:
        s.close()

ifaces = {name: if_addrs(name) for name in ("eno1", "wlp195s0")}
pxe_rows = read_pxe_hosts()
leases = read_leases()
neigh_before = parse_neigh()

for u in units:
    if u in unit_macs:
        continue
    m = re.search(r"([0-9a-f]{6})$", u)
    if m:
        suf = m.group(1)
        for row in pxe_rows:
            if row["mac"].replace(":", "").endswith(suf):
                unit_macs[u] = row["mac"]
                break

unit_ips = {}
ping_targets = set()
if comet_ip:
    ping_targets.add(comet_ip)
for u in units:
    mac = unit_macs.get(u)
    ips = []
    if mac:
        for row in pxe_rows:
            if row["mac"] == mac:
                ips.append(row["ip"])
        for row in leases:
            if row["mac"] == mac:
                ips.append(row["ip"])
        for row in neigh_before:
            if row.get("lladdr") == mac:
                ips.append(row["ip"])
    rec = recorded_endpoints.get(u)
    if rec and ":" in rec:
        ips.append(rec.rsplit(":", 1)[0])
    uniq = sorted(set(ips))
    unit_ips[u] = uniq
    ping_targets.update(uniq)

pings = {}
for ip in sorted(ping_targets):
    try:
        r = subprocess.run(["ping", "-c", "1", "-W", "1", ip], capture_output=True, timeout=3)
        pings[ip] = (r.returncode == 0)
    except Exception:
        pings[ip] = False

neigh_after = parse_neigh()

mdns_map = {}
mdns_errors = []
for ifname, addrs in ifaces.items():
    for ip_addr in addrs:
        hlist, errs = probe_mdns_iface(ifname, ip_addr)
        mdns_errors.extend(errs)
        for h in hlist:
            mdns_map[(h["serviceType"], h["endpoint"], h["serialSha256"])] = h
ahits, aerrs = probe_adb_mdns()
mdns_errors.extend(aerrs)
for h in ahits:
    mdns_map.setdefault((h["serviceType"], h["endpoint"], h["serialSha256"]), h)
mdns_hits = list(mdns_map.values())

tcp_targets = set()
if comet_ip:
    tcp_targets.add(f"{comet_ip}:443")
for ep in recorded_endpoints.values():
    if ":" in ep:
        tcp_targets.add(ep)
for h in mdns_hits:
    tcp_targets.add(h["endpoint"])
reachable_ips = {ip for ip, ok in pings.items() if ok}
for row in neigh_after:
    if "REACHABLE" in row.get("state", ""):
        reachable_ips.add(row["ip"])
for u, ips in unit_ips.items():
    for ip in ips:
        if ip in reachable_ips:
            tcp_targets.add(f"{ip}:5555")

tcp_results = [tcp_open(ep) for ep in sorted(tcp_targets)]
print(json.dumps({
    "ok": True,
    "observedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "interfaces": ifaces,
    "services": {"dnsmasqRunning": proc_running("dnsmasq"), "fleetServerRunning": proc_running("fleet-server.py")},
    "pxeHosts": pxe_rows,
    "leases": leases,
    "neighbors": neigh_after,
    "pings": pings,
    "mdns": mdns_hits,
    "mdnsErrors": mdns_errors,
    "tcp": tcp_results,
    "unitIps": unit_ips,
    "unitMacs": unit_macs,
}))
`;
