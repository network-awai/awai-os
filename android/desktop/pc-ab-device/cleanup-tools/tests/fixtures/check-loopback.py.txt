"""Exercise the release feed validator against one signed OTA over loopback."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import runpy
import sys
from threading import Thread
from urllib.request import build_opener

PACKAGE = Path(sys.argv[1])
SHA = "1d028f2565dc047c317894d15af2e32937f581abd5aa139fdb53e04d9d58eb27"
SIZE = 965147186
assert PACKAGE.stat().st_size == SIZE
ROOT = Path(__file__).resolve().parent
release = runpy.run_path(str(ROOT / "deploy/ota-feed/scripts/publish-index.py"))
checks = []


class Artifact(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path not in (f"/{PACKAGE.name}", f"/ignore-range/{PACKAGE.name}",
                             f"/bad-range/{PACKAGE.name}"):
            self.send_error(404)
            return
        if self.path.startswith("/ignore-range/"):
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        header = self.headers.get("Range")
        start, end = 0, SIZE - 1
        if header:
            parsed = re.fullmatch(r"bytes=(\d+)-(\d+)", header)
            if not parsed:
                self.send_error(416)
                return
            start, end = map(int, parsed.groups())
            if not 0 <= start <= end < SIZE:
                self.send_error(416)
                return
        count = end - start + 1
        self.send_response(206 if header else 200)
        self.send_header("Content-Length", str(count))
        if header:
            self.send_header("Content-Range", f"bytes {start}-{end}/{SIZE}")
        self.end_headers()
        with PACKAGE.open("rb") as stream:
            stream.seek(start)
            while count:
                chunk = stream.read(min(count, 1024 * 1024))
                if not chunk:
                    raise ValueError("short read of the verified artifact")
                count -= len(chunk)
                if self.path.startswith("/bad-range/"):
                    chunk = bytes((chunk[0] ^ 1,)) + chunk[1:]
                self.wfile.write(chunk)


with ThreadingHTTPServer(("127.0.0.1", 0), Artifact) as server:
    worker = Thread(target=server.serve_forever, daemon=True)
    worker.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    url = f"{origin}/{PACKAGE.name}"
    try:
        offer, = release["updater"].make_index(PACKAGE, url, SHA, "virtio_x86_64",
                                            "UNOFFICIAL", "24.0", None,
                                            require_streaming=True, installed_build="eng.ubuntu")
        entry, = offer["files"]
        assert offer["datetime"] == 1796004420 and entry["size"] == SIZE
        release["verify_asset"](PACKAGE, url, SHA, SIZE, entry["ota_property_files"])
        checks.append("4 real ZIP/metadata/payload ranges and full HTTP readback")
        for route, message in (("ignore-range", "expected byte range"),
                               ("bad-range", "differs from the signed ZIP")):
            with PACKAGE.open("rb") as stream:
                try:
                    release["verify_range"](build_opener(), f"{origin}/{route}/{PACKAGE.name}",
                                             stream, SIZE, "negative case", 0, 32)
                except ValueError as exc:
                    assert message in str(exc), str(exc)
                else:
                    raise AssertionError(f"incorrect acceptance for {route}")
            checks.append(f"rejected {route}")
    finally:
        server.shutdown()
        worker.join()
for check in checks:
    print(check)
print(f"Loopback OTA readback passed: {PACKAGE.name} {SIZE} bytes SHA-256 {SHA}")
