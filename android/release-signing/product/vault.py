"""1Password access of the product signing tools (AWAI-4885): keys stay in this process and in pipes.

A tool that imports this module never writes a private key to a file, an argument, an environment variable or a log. op's
output can be a key, so no message quotes it, and an unexpected error prints its type only. Rehearsal mode replaces op by
the fake in the rehearsal directory; the real one is then never started.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import subprocess
import sys

resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
PRIVATE_BLOCK = re.compile(rb"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----.+?-----END (?:RSA |EC )?PRIVATE KEY-----\n?", re.S)
CERTIFICATE_BLOCK = re.compile(rb"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----\n?", re.S)
MARK = "REHEARSAL"


class Refused(Exception):
    """A message that is safe to print."""


def sha(data):
    return hashlib.sha256(data).hexdigest()


def quiet_errors():
    """Any other exception could carry key bytes (a subprocess error holds its output): print where it happened only."""
    def hook(kind, error, trace):
        if issubclass(kind, Refused):
            print(f"REFUSED: {error}", file=sys.stderr)
            return
        while trace and trace.tb_next:
            trace = trace.tb_next
        at = f" at {Path(trace.tb_frame.f_code.co_filename).name}:{trace.tb_lineno}" if trace else ""
        print(f"FAILED: {kind.__name__}{at}. Nothing else is shown, because the error could hold key material.", file=sys.stderr)
    sys.excepthook = hook


def run(args, data=None, pass_fds=(), timeout=300, env=None):
    return subprocess.run([str(a) for a in args], input=data, capture_output=True, pass_fds=pass_fds, timeout=timeout, env=env)


def piped(data):
    """A pipe that already holds data (a key or a password; far below the pipe buffer). The caller closes the read end."""
    read_end, write_end = os.pipe()
    try:
        if len(data) > 16000:
            raise Refused("A key larger than a pipe buffer.")
        os.write(write_end, data)
    finally:
        os.close(write_end)
    return read_end


def with_key(args, key, data=None):
    """Run args with KEY replaced by a /dev/fd path from which the program reads the key."""
    fd = piped(key)
    try:
        return run([f"/dev/fd/{fd}" if a == "KEY" else a for a in args], data=data, pass_fds=(fd,))
    finally:
        os.close(fd)


def openssl(*args, data=None, key=None, what="openssl failed."):
    done = with_key(["openssl", *args], key, data) if key else run(["openssl", *args], data)
    if done.returncode or not done.stdout:
        raise Refused(what)
    return done.stdout


def private_block(document, what):
    """The one private key of a stored document: PEM, or an unencrypted DER PKCS#8 key (AOSP .pk8)."""
    blocks = PRIVATE_BLOCK.findall(document)
    if len(blocks) > 1:
        raise Refused(f"{what}: more than one private key in the document.")
    if blocks:
        return blocks[0]
    converted = run(["openssl", "pkcs8", "-inform", "DER", "-nocrypt"], document)
    if converted.returncode or not PRIVATE_BLOCK.search(converted.stdout):
        raise Refused(f"{what}: the document holds no private key.")
    return converted.stdout


def public_of(key, what):
    """The public key (DER) of a private key."""
    return openssl("pkey", "-pubout", "-outform", "DER", data=key, what=f"{what}: the private key cannot be read.")


def public_of_certificate(der):
    pem = openssl("x509", "-inform", "DER", "-noout", "-pubkey", data=der, what="A pinned certificate cannot be read.")
    return openssl("pkey", "-pubin", "-outform", "DER", data=pem, what="A pinned certificate cannot be read.")


class Vault:
    def __init__(self, rehearsal=None):
        self.op, self.rehearsal = "op", bool(rehearsal)
        if rehearsal:
            self.op = str(Path(rehearsal).resolve() / "op")
            if not os.access(self.op, os.X_OK):
                raise Refused(f"{self.op} is missing: a rehearsal needs its fake op.")

    def titles(self, vault):
        """{title: [item ID, vault ID]} of a vault. It is the first call of a run, so that its approval covers the rest."""
        listed = run([self.op, "item", "list", "--vault", vault, "--format", "json"], timeout=1800)
        if listed.returncode:
            raise Refused(f"1Password did not list the vault '{vault}' (approval declined, timed out, or the app is locked).")
        out = {}
        for item in json.loads(listed.stdout or b"[]"):
            name = item.get("title")
            out[name] = None if name in out else (item["id"], item["vault"]["id"])  # None: two items share the title
        return out

    def store(self, vault, title, file_name, data):
        return run([self.op, "document", "create", "-", "--title", title, "--vault", vault, "--file-name", file_name], data, timeout=1800).returncode == 0

    def document(self, vault, title):
        got = run([self.op, "document", "get", title, "--vault", vault, "--force"], timeout=1800)
        if got.returncode or not got.stdout:
            raise Refused(f"1Password did not return '{title}'.")
        return got.stdout

    def field(self, item, name):
        """A field or an attachment of a listed item. Titles hold characters a secret reference cannot carry, so it takes the IDs."""
        got = run([self.op, "read", "--no-newline", f"op://{item[1]}/{item[0]}/{name}"], timeout=1800)
        if got.returncode or not got.stdout:
            raise Refused(f"its item has no '{name}'. {self.holds(item)}")
        return got.stdout

    def holds(self, item):
        """What an item is made of, for a message: names only. The answer of op also has the values; they stay in this function."""
        files, fields = self.parts(item)
        return "1Password did not say what it has." if files is None else f"It has the attachments {files} and the fields {fields}."

    def parts(self, item):
        got = run([self.op, "item", "get", item[0], "--vault", item[1], "--format", "json"], timeout=1800)
        try:
            whole = json.loads(got.stdout)
            return tuple([str(e.get(k)) for e in whole.get(part) or []] for part, k in (("files", "name"), ("fields", "label")))
        except (ValueError, AttributeError):
            return None, None

    def keystore(self, item, file):
        """(private key PEM, certificate DER) of an item that holds its password and its keystore, for a key whose certificate is pinned
        by its SHA-256 only. The one attachment of the item is taken also when it has another name: the pin decides, not the name."""
        files, _ = self.parts(item)
        stored = self.field(item, files[0] if files and len(files) == 1 else file)
        password = self.field(item, "password")
        out = []
        for part, block in ((["-nocerts", "-nodes"], PRIVATE_BLOCK), (["-nokeys", "-clcerts"], CERTIFICATE_BLOCK)):
            for extra in ([], ["-legacy"]):
                fd = piped(password + b"\n")
                try:
                    opened = run(["openssl", "pkcs12", *part, "-passin", f"fd:{fd}", *extra], stored, pass_fds=(fd,))
                finally:
                    os.close(fd)
                if opened.returncode == 0 and len(found := block.findall(opened.stdout)) == 1:
                    out.append(found[0])
                    break
        if len(out) != 2:
            raise Refused("its keystore does not open with its password, or does not hold one key and one certificate.")
        return out[0], openssl("x509", "-outform", "DER", data=out[1])

    def key(self, vault, title, password_item=None, file=None):
        """The private key (PEM) of a document, or of a PKCS#12 keystore with its (listed) password item.

        With `file`, one item holds both: the password field and the keystore as an attachment of that name."""
        stored = self.field(password_item, file) if file else self.document(vault, title)
        if not password_item:
            return private_block(stored, title)
        password = self.field(password_item, "password")
        for extra in ([], ["-legacy"]):
            fd = piped(password + b"\n")
            try:
                opened = run(["openssl", "pkcs12", "-nocerts", "-nodes", "-passin", f"fd:{fd}", *extra], stored, pass_fds=(fd,))
            finally:
                os.close(fd)
            if opened.returncode == 0 and PRIVATE_BLOCK.search(opened.stdout):
                return private_block(opened.stdout, title)
        raise Refused(f"'{title}' does not open with its password item.")


def check_mark(subject, rehearsal):
    """A rehearsal uses marked keys only, and a real run never one of them."""
    if (MARK in subject) != rehearsal:
        raise Refused(f"'{subject}' is {'not ' if rehearsal else ''}a rehearsal key.")
