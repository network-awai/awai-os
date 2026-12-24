import json, os, sqlite3, subprocess, sys, tempfile, time, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../collector"))
import tanaoroshi_scan as t


def build(root):
    db = sqlite3.connect(":memory:")
    db.executescript(t.SCHEMA)
    s = t.Scan(root, db)
    s.walk()
    s.collect()
    db.execute("INSERT INTO volume VALUES('v','h',?,?,'x',1,1,'',0,0,0,NULL)", (root, root))
    t.grade(db)
    return db


class Scan(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.r = os.path.realpath(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, p, body="x"):
        f = os.path.join(self.r, p)
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w") as h:
            h.write(body)
        return f

    def g(self, db, p):
        return db.execute("SELECT e.grade,c.source,c.origin,c.issue FROM entry e LEFT JOIN claim c ON c.id=e.claim WHERE e.id=?", (t.find(db, os.path.join(self.r, p)),)).fetchone()

    def test_unknown_stays_unknown(self):
        self.put("misc/a.bin")
        self.assertEqual(self.g(build(self.r), "misc/a.bin")[0], t.UNKNOWN)

    def test_layout_is_only_inferred_however_deep(self):
        self.put("workspaces/claude/awai-4349-rc-131/staging/x.zip")
        self.assertEqual(self.g(build(self.r), "workspaces/claude/awai-4349-rc-131/staging/x.zip"), (t.INFERRED, "layout", "claude の作業「awai-4349-rc-131」", "AWAI-4349"))

    def test_git_tracked_is_recorded_and_untracked_is_inherited(self):
        f = self.put("repo/a.txt")
        d = os.path.dirname(f)
        e = dict(os.environ, GIT_CONFIG_GLOBAL="/dev/null")
        for c in (["init", "-q"], ["remote", "add", "origin", "https://user:secret@example.test/x.git"], ["add", "a.txt"],
                  ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "m"]):
            subprocess.run(["git", "-C", d, *c], check=True, env=e)
        self.put("repo/out/new.o")
        db = build(self.r)
        self.assertEqual(self.g(db, "repo/a.txt")[:2], (t.RECORDED, "git"))
        self.assertEqual(self.g(db, "repo/out/new.o")[0], t.INHERITED)
        self.assertNotIn("secret", json.dumps(db.execute("SELECT * FROM claim").fetchall()))

    def test_a_weak_claim_does_not_hide_an_ancestors_record(self):
        self.put("repo/.cache/pip/x")
        self.put("repo/pyvenv.cfg", "command = /usr/bin/python3 -m venv repo\n")
        self.assertEqual(self.g(build(self.r), "repo/.cache/pip/x")[0], t.INHERITED)

    def test_npm_model_and_checksum(self):
        self.put("p/node_modules/left/package.json", '{"name":"left","version":"1.2.3"}')
        self.put("hub/models--org--name/blobs/abc")
        self.put("w/SHA256SUMS", "0" * 64 + "  out.img\n")
        self.put("w/out.img")
        db = build(self.r)
        self.assertEqual(self.g(db, "p/node_modules/left/package.json")[2], "npm package left 1.2.3")
        self.assertIn("org/name", self.g(db, "hub/models--org--name/blobs/abc")[2])
        self.assertEqual(self.g(db, "w/out.img")[:2], (t.TRACED, "sha256"))

    def test_hard_links_count_once_and_tree_totals_add_up(self):
        a = self.put("d/a", "x" * 100000)
        os.link(a, os.path.join(self.r, "d/b"))
        db = build(self.r)
        one = db.execute("SELECT max(alloc) FROM entry WHERE kind='f'").fetchone()[0]
        self.assertEqual(db.execute("SELECT sum(alloc) FROM entry WHERE kind='f'").fetchone()[0], one)
        self.assertEqual(db.execute("SELECT tree_files FROM entry WHERE id=1").fetchone()[0], 2)

    def test_session_evidence_needs_the_birth_time_to_count_as_a_record(self):
        self.put("x/made.txt"); self.put("x/old.txt"); self.put("x/seen.txt")
        db = build(self.r)
        db.execute("UPDATE entry SET btime=? WHERE name IN ('made.txt','seen.txt','old.txt')", (1796904000,))
        at = t.iso(1796904000)
        rows = [json.dumps(dict(path=os.path.join(self.r, "x", n), at=w, agent="claude", session="s1", issue="AWAI-1", wrote=wr))
                for n, w, wr in (("made.txt", at, True), ("seen.txt", at, False), ("old.txt", "2026-11-01T00:00:00Z", True), ("gone.txt", at, True))]
        self.assertEqual(t.add_traces(db, rows), (3, 1))
        self.assertEqual([self.g(db, "x/" + n)[0] for n in ("made.txt", "seen.txt", "old.txt")], [t.RECORDED, t.TRACED, t.TRACED])

    def test_reads_paths_from_a_command_but_not_its_text(self):
        import session_traces as st
        got = st.paths('B=/home/gad/w/awai-1; mkdir -p "$B/out" && TOKEN=hunter2 cp /home/gad/in.zip "$B/out/" ; echo x > $B/log.txt', ("/home/gad/",))
        self.assertEqual(got, {"/home/gad/w/awai-1": False, "/home/gad/w/awai-1/out": True, "/home/gad/in.zip": False, "/home/gad/w/awai-1/log.txt": True})
        self.assertNotIn("hunter2", json.dumps(got))

    def test_touching_a_directory_says_nothing_about_its_contents(self):
        self.put("home/a/b.bin")
        db = build(self.r)
        t.add_traces(db, [json.dumps(dict(path=os.path.join(self.r, "home"), at="x", agent="codex", session="s", wrote=False))])
        self.assertEqual(self.g(db, "home")[0], t.TRACED)
        self.assertEqual(self.g(db, "home/a/b.bin")[0], t.UNKNOWN)

    def test_touching_a_task_directory_does_not_hide_its_naming_rule(self):
        self.put("workspaces/codex/awai-3064-x/out/a.img")
        db = build(self.r)
        t.add_traces(db, [json.dumps(dict(path=os.path.join(self.r, "workspaces/codex/awai-3064-x"), at="x", agent="codex", session="s", wrote=False))])
        self.assertEqual(self.g(db, "workspaces/codex/awai-3064-x")[0], t.TRACED)
        self.assertEqual(self.g(db, "workspaces/codex/awai-3064-x/out/a.img")[:2], (t.INFERRED, "layout"))

    def test_ollama_blob(self):
        self.put("models/manifests/registry/library/qwen/8b", json.dumps({"config": {"digest": "sha256:aa"}, "layers": [{"digest": "sha256:bb"}]}))
        self.put("models/blobs/sha256-bb"); self.put("models/blobs/sha256-cc")
        db = build(self.r)
        self.assertEqual(self.g(db, "models/blobs/sha256-bb")[:3], (t.RECORDED, "ollama", "Ollama model registry/library/qwen:8b"))
        self.assertEqual(self.g(db, "models/blobs/sha256-cc")[0], t.UNKNOWN)

    def test_history(self):
        keep, mv, rm = self.put("keep", "1"), self.put("mv", "2"), self.put("rm", "3")
        a = build(self.r)
        time.sleep(1.1)
        self.put("new", "4"); self.put("keep", "longer")
        # unlink after creating, so a filesystem that reuses inodes at once cannot make "new" look like "rm" moved
        os.rename(mv, os.path.join(self.r, "mv2")); os.unlink(rm)
        ev = {(e[1], os.path.basename(e[2])) for e in t.diff(a, build(self.r), "now")}
        self.assertEqual(ev, {("changed", "keep"), ("moved", "mv2"), ("removed", "rm"), ("created", "new")})

    def test_rotated_names_are_moves(self):
        log = self.put("log", "a"); old = self.put("log.1", "bb")
        a = build(self.r)
        os.rename(old, os.path.join(self.r, "log.2")); os.rename(log, os.path.join(self.r, "log.1")); self.put("log", "ccc")
        ev = {(e[1], os.path.basename(e[2]), e[3] and os.path.basename(e[3])) for e in t.diff(a, build(self.r), "now")}
        self.assertEqual(ev, {("moved", "log.1", "log"), ("moved", "log.2", "log.1"), ("changed", "log", None)})

    def test_secrets_in_a_url_are_dropped(self):
        self.assertEqual(t.strip_url("https://u:p@h/x.bin?token=abc#f"), "https://h/x.bin")


import warnings; warnings.simplefilter('ignore', ResourceWarning)
unittest.main(warnings='ignore')
