# SPDX-License-Identifier: Apache-2.0
"""The EFI trusts only the released AVB key (v2). The lost v1 key is trusted nowhere."""
import base64
import hashlib
from pathlib import Path
import re
import subprocess
import unittest

REPO = Path(__file__).resolve().parents[3]
KEY_HEADER = Path(__file__).with_name("efi") / "release-avb-key.h"
V2_SHA256 = "e6eb615b44047545298b56859dde6b65108b663bb46354e949ee3cd71a317546"
V2_SHA1 = "401ba8350c86b6f735921af6ce7ca4146cec1a63"
V1_DIGESTS = ("d637b5d7d0c95a5b2e0891a3bb664c1f9945e2422e503ae6f97ad67057231906",
              "e735d4d02f7f31de03b79e238ce7160c0e84c6eb",
              "fd6e74a7ad44e10c1c7b943dc24a5e39ed73c54cc666f09e90e18e07e86e3c4f")
# The first 32 bytes of the v1 RSA modulus. They are the same in libavb, SPKI and X.509 form.
V1_MODULUS_HEAD = bytes.fromhex("b3d56d4511256477665cdd7de8ffbac8aeaf55c2f7497b086dd0701c20b09e82")


def hex_array(text):
    return bytes(int(value, 16) for value in re.findall(r"0x([0-9a-fA-F]{1,2})\b", text))


def keys_in(data):
    """Yield the file itself and every PEM body and byte array in it."""
    yield data
    text = data.decode("utf-8", "replace")
    for body in re.findall(r"-----BEGIN [A-Z0-9 ]+-----([A-Za-z0-9+/=\s]+)-----END", text):
        yield base64.b64decode("".join(body.split()))
    if text.count("0x") >= 32:
        yield hex_array(text)
    for run in re.findall(r"(?:[0-9a-fA-F]{2}[\s:]?){64,}", text):
        yield bytes.fromhex(re.sub(r"[\s:]", "", run))


class ReleaseAvbKeyTest(unittest.TestCase):
    def test_efi_trusts_the_released_v2_key(self):
        body = re.search(r"awai_7735hs_release_avb_key\[\]\s*=\s*\{(.*?)\};", KEY_HEADER.read_text(), re.DOTALL)
        key = hex_array(body[1])
        self.assertEqual(len(key), 1032)
        self.assertEqual(hashlib.sha256(key).hexdigest(), V2_SHA256)
        self.assertEqual(hashlib.sha1(key).hexdigest(), V2_SHA1)

    def test_efi_has_one_trusted_key(self):
        sources = [path for path in KEY_HEADER.parent.iterdir()
                   if path.suffix in (".c", ".h", ".py", ".rs", ".patch") and not path.name.startswith("check-")]
        pins = [line.strip() for path in sources for line in path.read_text().splitlines()
                if re.search(r"\.expected_key\s*=", line)]
        self.assertEqual(pins, [".expected_key = awai_7735hs_release_avb_key,"])
        self.assertEqual([path.name for path in sources if "release_avb_key[]" in path.read_text()],
                         [KEY_HEADER.name])

    def test_no_file_carries_the_v1_key(self):
        listed = subprocess.check_output(["git", "-C", str(REPO), "ls-files", "-z", "--", "android"])
        found = []
        for name in filter(None, listed.decode().split("\0")):
            path = REPO / name
            if path == Path(__file__).resolve() or not path.is_file() or path.stat().st_size > 1 << 20:
                continue
            data = path.read_bytes()
            if any(V1_MODULUS_HEAD in key for key in keys_in(data)) or any(d.encode() in data for d in V1_DIGESTS):
                found.append(name)
        self.assertEqual(found, [])

    def test_the_scan_finds_the_v1_key(self):
        der = b"\x30\x82" + V1_MODULUS_HEAD + bytes(32)
        pem = b"-----BEGIN PUBLIC KEY-----\n" + base64.encodebytes(der) + b"-----END PUBLIC KEY-----\n"
        array = (", ".join(f"0x{byte:02x}" for byte in der)).encode()
        for data in (der, pem, array, der.hex().encode()):
            self.assertTrue(any(V1_MODULUS_HEAD in key for key in keys_in(data)))


if __name__ == "__main__":
    unittest.main()
