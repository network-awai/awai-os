# SPDX-License-Identifier: Apache-2.0
"""The false internet of the virtual PC: what it answers, what it passes on and what it carries. No VM, no network."""
import contextlib
import importlib.util
import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest

PROGRAM = Path(__file__).with_name("pc_vm_net.py")
spec = importlib.util.spec_from_file_location("pc_vm_net", PROGRAM)
net = importlib.util.module_from_spec(spec)
spec.loader.exec_module(net)


def query(name, kind=1, port=53):
    labels = b"".join(bytes([len(p)]) + p.encode() for p in name.split("."))
    dns = b"\x12\x34\x01\x00" + struct.pack(">HHHH", 1, 0, 0, 0) + labels + b"\0" + struct.pack(">HH", kind, 1)
    udp = struct.pack(">HHHH", 40000, port, 8 + len(dns), 0) + dns
    ip = struct.pack(">BBHHHBBH", 0x45, 0, 20 + len(udp), 0, 0, 64, 17, 0) + socket.inet_aton("198.18.0.15") + socket.inet_aton(net.SERVER)
    return b"SERVER" + b"CLIENT" + b"\x08\x00" + ip + udp


class PcVmNet(unittest.TestCase):
    def test_answer(self):
        frame = query("Example.COM")
        asked = net.question(frame)
        self.assertEqual(asked[:2], ("example.com", 1))
        back = net.answer(frame, asked)
        self.assertEqual((back[:6], back[6:12], back[26:30], back[30:34]), (b"CLIENT", b"SERVER", socket.inet_aton(net.SERVER), socket.inet_aton("198.18.0.15")))
        self.assertEqual(net.checksum(back[14:34]), 0)
        self.assertEqual(net.checksum(back[26:34] + struct.pack(">BBH", 0, 17, len(back) - 34) + back[34:]), 0)
        self.assertTrue(back.endswith(socket.inet_aton(net.FRONT)))
        self.assertEqual(struct.unpack_from(">H", net.answer(query("a.b", 28), net.question(query("a.b", 28))), 14 + 28 + 6)[0], 0)  # no AAAA record
        for other in (query("a.b", port=123), b"\0" * 20, query("a.b")[:12] + b"\x08\x06" + b"\0" * 40):
            self.assertIsNone(net.question(other))

    def test_a_carried_host_shares_its_address_with_no_other_name(self):
        places = net.addresses(net.carried_hosts("check.example+www.example", "auth.awai.network"))
        self.assertEqual(len({*places.values(), net.FRONT, net.GATEWAY, net.SERVER, net.GUEST}), 7)
        for name in ("auth.awai.network", "awai.network", "www.awai.network", "other.example"):
            back = net.answer(query(name), net.question(query(name)), places)
            self.assertEqual(socket.inet_ntoa(back[-4:]), places.get(name, net.FRONT))

    def test_lease_names_gateway_and_dns(self):
        def ask(kind, port=67):
            dhcp = b"\x01\x01\x06\x00ABCD" + bytes(20) + b"CLIENT" + bytes(202) + b"\x63\x82\x53\x63" + b"\x00\x35\x01" + bytes([kind]) + b"\x37\x02\x03\x06\xff"
            return b"\xff" * 6 + b"CLIENT\x08\x00" + net.datagram(bytes(4), 68, b"\xff" * 4, port, dhcp)
        for kind, said in ((1, 2), (3, 5)):
            back = net.lease(ask(kind))
            self.assertEqual(net.checksum(back[14:34]), 0)
            dhcp = back[42:]
            self.assertEqual((dhcp[0], dhcp[4:8], dhcp[16:20], dhcp[28:34]), (2, b"ABCD", socket.inet_aton(net.GUEST), b"CLIENT"))
            self.assertEqual(dhcp[236:243], b"\x63\x82\x53\x63\x35\x01" + bytes([said]))
            self.assertIn(b"\x03\x04" + socket.inet_aton(net.GATEWAY) + b"\x06\x04" + socket.inet_aton(net.SERVER), dhcp)
            mask, near = struct.unpack(">I", dhcp[dhcp.index(b"\x01\x04", 243) + 2:][:4])[0], lambda a: struct.unpack(">I", socket.inet_aton(a))[0]
            self.assertTrue(near(net.GATEWAY) & mask == near(net.SERVER) & mask == near(net.GUEST) & mask != near(net.FRONT) & mask)
        for other in (ask(7), ask(1, 547), query("a.b"), b""):
            self.assertIsNone(net.lease(other))

    def test_only_dns_is_kept_back(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as directory:
            helper = subprocess.Popen([sys.executable, "-I", str(PROGRAM), "dns", directory, "check.example+www.example"])
            try:
                while not Path(directory, "net-back").exists() or not Path(directory, "net.jsonl").exists():
                    time.sleep(0.05)
                ends = []
                for name in ("net-from", "net-on", "net-back"):
                    end = socket.socket(socket.AF_UNIX)
                    end.settimeout(10)
                    end.connect(f"{directory}/{name}")
                    ends.append(end)
                source, onward, back = ends
                other = query("not.dns", port=5353)
                for frame in (other, query("one.example"), query("www.example")):
                    source.sendall(struct.pack(">I", len(frame)) + frame)
                self.assertEqual(onward.recv(65536), struct.pack(">I", len(other)) + other)
                got = b""
                while len(got) < 2 * (len(query("one.example")) + 16 + 4):
                    got += back.recv(65536)
                size = len(got) // 2  # both names have the same length
                self.assertEqual((got[size - 4:size], got[-4:]), (socket.inet_aton(net.FRONT), socket.inet_aton("198.18.0.102")))
                source.close()
                self.assertEqual(helper.wait(10), 0)
                for end in ends:
                    end.close()
                rows = [json.loads(l) for l in Path(directory, "net.jsonl").read_text().splitlines()]
                self.assertEqual([r.get("host") for r in rows], [None, "one.example", "www.example"])
            finally:
                helper.kill()
                helper.wait()

    def test_connection_is_noted_and_closed(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as directory:
            ours, theirs = socket.socketpair()
            with ours:
                done = subprocess.Popen([sys.executable, "-I", str(PROGRAM), "conn", "80", directory], stdin=theirs)
                theirs.close()
                ours.sendall(b"GET /generate_204 HTTP/1.1\r\nHost: Some.Example\r\n\r\n")
                self.assertTrue(ours.recv(100).startswith(b"HTTP/1.1 204"))
                self.assertEqual(done.wait(10), 0)
            self.assertEqual(json.loads(Path(directory, "net.jsonl").read_text())["host"], "some.example")

    def test_a_host_is_opened_only_on_request(self):
        always = "check.example+www.example"
        self.assertEqual(net.carried_hosts(always), ["check.example", "www.example"])
        self.assertEqual(net.carried_hosts(always, "auth.awai.network"), ["check.example", "www.example", "auth.awai.network"])
        self.assertEqual(net.carried_hosts(None), [])
        for network, host in ((always, "other.example"), (always, ""), (None, "auth.awai.network")):
            self.assertRaises(ValueError, net.carried_hosts, network, host)

    def test_only_a_named_host_is_carried(self):
        def hello(name):
            entry = b"\0" + struct.pack(">H", len(name)) + name
            extension = struct.pack(">HHH", 0, len(entry) + 2, len(entry)) + entry
            body = b"\3\3" + bytes(32) + b"\0" + b"\0\2\x13\1" + b"\1\0" + struct.pack(">H", len(extension)) + extension
            shake = b"\1" + struct.pack(">I", len(body))[1:] + body
            return b"\x16\3\1" + struct.pack(">H", len(shake)) + shake
        # "localhost" stands for the host that a run asked for. Nothing has to listen there.
        for name, host in (("localhost", ["localhost"]), ("auth.awai.network", ["localhost"]), ("x.localhost", ["localhost"]), ("localhost", []), ("", [])):
            carried = [name] == host
            with tempfile.TemporaryDirectory(dir="/tmp") as directory:
                ours, theirs = socket.socketpair()
                with ours:
                    done = subprocess.Popen([sys.executable, "-I", str(PROGRAM), "conn", "443", directory, *host], stdin=theirs)
                    theirs.close()
                    ours.sendall(hello(name.encode()))
                    if not carried:
                        self.assertEqual(ours.recv(100), b"")
                    with contextlib.suppress(OSError):  # the other end may be closed already
                        ours.shutdown(socket.SHUT_RDWR)
                    self.assertEqual(done.wait(10), 0)
                row = json.loads(Path(directory, "net.jsonl").read_text().splitlines()[0])
                self.assertEqual((row["kind"], row["host"], row["carried"]), ("tls", name, carried))


if __name__ == "__main__":
    unittest.main()
