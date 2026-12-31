#!/usr/bin/env python3
"""Set up a rehearsal of the product signing with throw-away keys (AWAI-4885).

  rehearsal.py DIR [--signers READING.json --target T]... [--create T] [--names TITLES.json]

DIR is new and private. It gets DIR/op, which stands in for the 1Password CLI and knows only the calls that vault.py makes; a
vault with one throw-away key for each OS and publisher role and for each product but the one of --create, in the two forms the real items have (a PKCS#12 keystore with a password item,
or one PEM document); and DIR/roles.json, the role table with the public parts of these keys. The keys of the --create target are
not made here: create_target_keys.py --rehearsal DIR does that, as in the real run. Every subject, title and file name says
REHEARSAL. These private keys are files, which is why they must never sign anything that leaves the rehearsal. Delete DIR at
the end.

--names takes the output of `signing_agent.py titles` of a real run: the vault then holds the Awai items under their real names and in
their real forms, and roles.json keeps the titles it has on record. So the rehearsal also shows that each role finds its item. That
directory names real items; it stays out of Git and is deleted with the rest.

--signers takes the signers of the unsigned archive: a module that is signed by its publisher keeps the certificate it has
there, so that the rehearsal does not depend on an APK that is still to come.
"""
import argparse
import base64
import concurrent.futures
import json
import os
from pathlib import Path
import re
import secrets
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import signing_agent  # noqa: E402
from signer_check import avb_public_key, modulus  # noqa: E402
from vault import MARK, Refused, openssl, piped, public_of, quiet_errors, run, sha  # noqa: E402

OP = '''#!/usr/bin/env python3
"""The stand-in for op in a rehearsal (AWAI-4885). REHEARSAL_OP_FAIL="create:2" lets the second create call fail, and says so with the key on stderr."""
import fcntl, json, os, sys, uuid
from pathlib import Path
root, args, option = Path(__file__).resolve().parent / "vault", sys.argv[1:], lambda n: sys.argv[sys.argv.index(n) + 1]
with open(root / "lock", "a+") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    index = json.loads((root / "index.json").read_text())
    calls = index["calls"]; kind = args[1] if args[0] in ("item", "document") else args[0]
    calls[kind] = calls.get(kind, 0) + 1
    data = sys.stdin.buffer.read() if kind == "create" else b""
    fail = f"{kind}:{calls[kind]}" in os.environ.get("REHEARSAL_OP_FAIL", "").split(",")
    if kind == "create" and not fail:
        item = {"id": uuid.uuid4().hex[:26], "title": option("--title"), "vault": option("--vault"), "file": option("--file-name")}
        (root / item["id"]).write_bytes(data); index["items"].append(item)
    (root / "index.json").write_text(json.dumps(index))
if fail:
    sys.stderr.buffer.write(b"[ERROR] the item was not saved: " + data); raise SystemExit(1)
if args[:2] == ["item", "list"]:
    print(json.dumps([{"id": i["id"], "title": i["title"], "vault": {"id": i["vault"], "name": i["vault"]}} for i in index["items"] if i["vault"] == option("--vault")]))
elif args[:2] == ["item", "get"]:
    print(json.dumps({"files": [{"name": f.name.split(".", 1)[1]} for f in root.glob(args[2] + ".*")], "fields": [{"label": "password", "value": (root / args[2]).read_bytes().hex()}]}))
elif args[:2] == ["document", "create"]:
    print(json.dumps({"uuid": item["id"]}))
elif args[:2] == ["document", "get"]:
    found = [i for i in index["items"] if i["title"] == args[2] and i["vault"] == option("--vault")]
    if len(found) != 1:
        raise SystemExit("[ERROR] not one item")
    sys.stdout.buffer.write((root / found[0]["id"]).read_bytes())
elif args[0] == "read":
    vault, item, field = args[-1].removeprefix("op://").split("/")
    assert "/" not in item
    sys.stdout.buffer.write((root / (item if field == "password" else f"{item}.{field}")).read_bytes())
else:
    raise SystemExit("[ERROR] unknown command")
'''


def throwaway(name, role):
    """(private key, certificate PEM or None, public DER) in the size of the real key."""
    if role["kind"] == "keystore":
        bits, common = 4096, "Repository"
    else:
        bits, common = modulus(base64.b64decode(role["public"]) if role["kind"] == "public-key" else certificate_key(role)).bit_length(), None
    key = openssl("genpkey", "-algorithm", "RSA", "-pkeyopt", f"rsa_keygen_bits:{bits}")
    if role["kind"] == "public-key":
        return key, None, public_of(key, name)
    certificate = openssl("req", "-new", "-x509", "-sha256", "-key", "KEY", "-days", "30", "-utf8", "-subj", f"/CN={common or common_name(role)}/O=Awai OS {MARK}", key=key)
    return key, certificate, openssl("x509", "-outform", "DER", data=certificate)


def common_name(role):
    """The name in the real certificate: the session finds the item of an OS role by it."""
    subject = openssl("x509", "-inform", "DER", "-noout", "-subject", "-nameopt", "multiline,utf8,-esc_msb", data=base64.b64decode(role["public"])).decode()
    return re.search(r"commonName\s*=\s*(.+)", subject)[1].replace("/", "-")


def self_signed(key):
    return openssl("req", "-new", "-x509", "-sha256", "-key", "KEY", "-days", "30", "-subj", f"/CN=payload/O=Awai OS {MARK}", key=key)


def certificate_key(role):
    from vault import public_of_certificate
    return public_of_certificate(base64.b64decode(role["public"]))


def keystore(key, certificate, password):
    fds = piped(password + b"\n"), piped(key), piped(certificate)
    try:
        done = run(["openssl", "pkcs12", "-export", "-inkey", f"/dev/fd/{fds[1]}", "-in", f"/dev/fd/{fds[2]}", "-name", "key", "-passout", f"fd:{fds[0]}"], pass_fds=fds)
    finally:
        for fd in fds:
            os.close(fd)
    if done.returncode:
        raise Refused("The rehearsal keystore could not be made.")
    return done.stdout


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("dir", type=Path)
    parser.add_argument("--signers", type=Path, action="append", default=[])
    parser.add_argument("--target", action="append", default=[], help="the product of each --signers, in the same order")
    parser.add_argument("--create", default="vm-arm64", help="the product whose keys create_target_keys.py makes later")
    parser.add_argument("--names", type=Path, help="the output of `titles` of a real run")
    parser.add_argument("--os-roles", help="only these OS roles (for the tests)")
    args = parser.parse_args(argv)
    table = json.loads((HERE / "roles.json").read_text())
    if args.os_roles:
        table["os"] = {n: table["os"][n] for n in args.os_roles.split(",")}
    args.dir.mkdir(mode=0o700)
    vault = args.dir / "vault"
    vault.mkdir()
    (args.dir / "op").write_text(OP)
    (args.dir / "op").chmod(0o700)
    items = []

    def add(title, data, file_name, attachment=None):
        item = {"id": sha(title.encode())[:26], "title": title, "vault": "Private", "file": file_name}
        (vault / item["id"]).write_bytes(data)
        if attachment:
            (vault / f"{item['id']}.{signing_agent.PUBLISHER_FILE}").write_bytes(attachment)
        items.append(item)

    made = {**table["os"], **table.get("publishers", {}), **table.get("index", {}), **{f"{t}-{n}": r for t, e in table["targets"].items() if t != args.create for n, r in e["roles"].items() if r["public"]}}
    places = {}
    if args.names:
        real = json.loads(args.names.read_text())
        known = {title: (title, "Private") for title in [*real["matched"].values(), *real["otherSigningTitles"]] if title.startswith("Awai")}
        known.update({r[k]: (r[k], "Private") for r in made.values() for k in ("title", "passwordTitle") if r.get(k)})
        decoded = {n: {**r, "public": r["public"] and base64.b64decode(r["public"])} for n, r in made.items()}
        places, missing, _ = signing_agent.match_titles(decoded, type("Names", (), {"titles": lambda self, where: known})())
        if missing:
            raise Refused(f"These roles have no item among the real names: {', '.join(missing)}.")
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for (name, role), (key, certificate, public) in zip(made.items(), pool.map(lambda r: throwaway(*r), made.items())):
            role.update(sha256=sha(public), public=base64.b64encode(public).decode())
            if role["kind"] == "keystore":
                role.update(public=None, **({} if args.names else {"title": f"Awai OS {name} {MARK}"}))
                add(role["title"], password := secrets.token_urlsafe(24).encode(), "note", keystore(key, certificate, password))
                continue
            if args.names:
                title, password_item, attachment = places[name]
                password = secrets.token_urlsafe(24).encode()
                if attachment:
                    add(title, password, "note", keystore(key, certificate, password))
                elif password_item:
                    add(title, keystore(key, certificate or self_signed(key), password), f"{name}.p12")
                    add(password_item[0], password, "password")
                else:
                    add(title, key + (certificate or b""), f"{name}.pem")
                if "avbKey" in role:
                    role["avbKey"] = avb_public_key(public).hex()
                continue
            role.update(title=f"Awai OS {name} {MARK}", passwordTitle=None)
            if "avbKey" in role:
                role["avbKey"] = avb_public_key(public).hex()
            if certificate and name != "agent-access":
                password = secrets.token_urlsafe(24).encode()
                role["passwordTitle"] = f"Awai OS {name} Password {MARK}"
                add(role["title"], keystore(key, certificate, password), f"{name}-{MARK}.p12")
                add(role["passwordTitle"], password, "password")
            else:
                add(role["title"], key + (certificate or b""), f"{name}-{MARK}.pem")
    for title in {t for t in known if t not in {i["title"] for i in items}} if args.names else ():
        add(title, b"not a key of these products", "other")
    for role in table["targets"][args.create]["roles"].values():
        role.update(sha256=None, public=None, title=None, passwordTitle=None, **({"avbKey": None} if "avbKey" in role else {}))
    for target, signers in zip(args.target or ["vm-arm64"], args.signers, strict=bool(args.signers)):
        presigned = table["targets"][target]["presigned"]
        for name, entry in json.loads(signers.read_text())["apk"].items():
            if name.rsplit("/", 1)[1] in presigned:
                presigned[name.rsplit("/", 1)[1]] = entry["cert"]
    (vault / "index.json").write_text(json.dumps({"calls": {}, "items": items}))
    (args.dir / "roles.json").write_text(json.dumps({**table, "source": f"{MARK}: throw-away keys"}, indent=1, ensure_ascii=False) + "\n")
    print(json.dumps({"roles": len(made), "items": len(items)}))


if __name__ == "__main__":
    quiet_errors()
    main(sys.argv[1:])
