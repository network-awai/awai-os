"""Signing with Store trust keys held in the 21mbp host keychain (codex:awai-pkg-wamei, ADR-0093).

The private keys never leave the keychain: android/store-keychain/AwaiStoreKeychain.swift creates them
non-extractable, signs inside the keychain and writes only public keys and signatures. This module only
runs that program. Labels are non-secret key references; key IDs are SHA-256 of the SubjectPublicKeyInfo.
"""
import os, pathlib, re, shutil, subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'android/store-keychain/AwaiStoreKeychain.swift'
# Built once to a fixed path, so the keychain's access list keeps naming the same program.
BINARY = pathlib.Path(os.environ.get('AWAI_STORE_KEYCHAIN', pathlib.Path.home() / '.local/libexec/awai-store-keychain'))
LABEL = re.compile(r'awai-store-(root|catalog|pointer)-[0-9]{8}')
# The keys published in store/latest/keys-envelope.json since key list sequence 3 (2026-12-17).
DEFAULT_LABELS = {'root': 'awai-store-root-20261217', 'catalog': 'awai-store-catalog-20261217',
                  'pointer': 'awai-store-pointer-20261217'}


def default_java():
    """The JDK of the Mac (Homebrew), else the one on the path of the Linux build host."""
    mac = pathlib.Path('/opt/homebrew/opt/openjdk/bin')
    javac = None if mac.is_dir() else shutil.which('javac')
    return pathlib.Path(javac).parent if javac else mac


def catalog_end(now, chosen, key_list_end):
    """30 days unless an end was given. The Store refuses every catalog after its key list ended, so no end is later."""
    end = now + 30 * 86400 if chosen is None else chosen
    if not now < end <= key_list_end:
        raise SystemExit(f'the catalog must end in the future and not after the key list ({key_list_end})')
    return end


def label(value):
    if not LABEL.fullmatch(value or ''):
        raise SystemExit('a keychain label is awai-store-<root|catalog|pointer>-<yyyymmdd>')
    return value


def binary():
    if not BINARY.is_file():
        raise SystemExit(f'missing {BINARY}: build it with swiftc -O -o {BINARY} {SOURCE.relative_to(ROOT)}')
    return BINARY


def public(name, out):
    """Writes the key's SubjectPublicKeyInfo DER to out and returns its key ID."""
    r = subprocess.run([binary(), 'public', label(name), out], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(r.stderr.strip() or 'keychain public key read failed')
    return r.stdout.strip()


def sign(name, data, key_out, sig_out, expected_id=None):
    """Signs data (SHA256withRSA) with the keychain key; writes its public key and the signature. Returns the key ID."""
    key_id = public(name, key_out)
    if expected_id is not None and key_id != expected_id:
        raise SystemExit(f'keychain key {name} has ID {key_id}, not the expected {expected_id}')
    r = subprocess.run([binary(), 'sign', name, key_id, data, sig_out], capture_output=True, text=True)
    if r.returncode or r.stdout.strip() != key_id:
        raise SystemExit(r.stderr.strip() or 'keychain signing failed')
    return key_id
