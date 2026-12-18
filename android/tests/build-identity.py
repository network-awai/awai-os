#!/usr/bin/env python3
"""codex:AWAI-4497 item 1301: the Home APK records the commit it was built from (assets/build-identity.json), read
from git by android/build.py, so the Kiken-Saito device preflight reads it from the device instead of trusting an
operator's --apk-commit. Plain Python on throwaway git repositories; nothing is built or installed.

  python3 -I android/tests/build-identity.py
"""
import importlib.util, json, pathlib, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('build', ROOT / 'android/build.py')
assert spec is not None and spec.loader is not None
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)
results = []


def check(name, ok, detail=''):
    results.append({'check': name, 'ok': bool(ok)} | ({'detail': detail} if detail and not ok else {}))


def git(repo, *args):
    return subprocess.run(['git', '-C', str(repo), *args], check=True, text=True, capture_output=True).stdout.strip()


with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp) / 'repo'
    repo.mkdir()
    git(repo, 'init', '-q')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base')
    (repo / 'src.txt').write_text('a\n')
    git(repo, 'add', 'src.txt')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'src')
    head = git(repo, 'rev-parse', 'HEAD')

    clean = build.source_identity(repo)
    check('clean tree: commit is HEAD', clean['sourceCommit'] == head, str(clean))
    check('clean tree: sourceTreeClean true', clean['sourceTreeClean'] is True, str(clean))

    scratch = repo / '.agent-output/cljs'
    scratch.mkdir(parents=True)
    (scratch / 'main.js').write_text('x\n')
    check('.agent-output scratch is not source', build.source_identity(repo)['sourceTreeClean'] is True)
    out = repo / 'build-out'
    out.mkdir()
    (out / 'home-v1.apk').write_bytes(b'x')
    check('build output inside the checkout is not source', build.source_identity(repo, (out,))['sourceTreeClean'] is True)
    check('without naming it the output counts as untracked', build.source_identity(repo)['sourceTreeClean'] is False)

    (repo / 'src.txt').write_text('b\n')
    dirty = build.source_identity(repo, (out,))
    check('modified tracked file: not clean', dirty['sourceTreeClean'] is False and dirty['sourceCommit'] == head, str(dirty))
    git(repo, 'checkout', '-q', '--', 'src.txt')
    (repo / 'new.java').write_text('class X {}\n')
    check('untracked source file: not clean', build.source_identity(repo, (out,))['sourceTreeClean'] is False)

    outside = pathlib.Path(tmp) / 'not-git'
    outside.mkdir()
    unknown = build.source_identity(outside)
    check('outside git: commit unknown and not clean', unknown == {'sourceCommit': None, 'sourceTreeClean': False}, str(unknown))

record = build.build_identity('network.awai.home', 7, {'sourceCommit': 'a' * 40, 'sourceTreeClean': True})
check('record schema and fields', record == {
    'schema': 'awai.android.build-identity.v1', 'package': 'network.awai.home', 'versionCode': 7,
    'sourceCommit': 'a' * 40, 'sourceTreeClean': True}, json.dumps(record))
check('asset name matches the preflight', build.BUILD_IDENTITY_ASSET == 'build-identity.json'
      and "assets/build-identity.json" in (ROOT / 'scripts/ci/kiken-saito-device-preflight.mts').read_text())

print(json.dumps(results, indent=2))
sys.exit(0 if all(r['ok'] for r in results) else 1)
