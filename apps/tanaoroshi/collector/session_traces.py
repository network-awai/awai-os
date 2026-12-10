#!/usr/bin/env python3
"""Which agent session touched which path (AWAI-4392). Reads Claude Code and Codex session files on this machine and prints one
JSON per (path, session): {path, at, agent, session, issue, wrote}.

  session_traces.py --prefix /home/gad/ --prefix /mnt/awai- > traces.jsonl

Only commands and file tools that the agent ran are read. The record holds the path, the time and the session id: never the
command, the prompt, the output or any other text. "wrote" means the command would create that path; the scan confirms it
against the file's birth time before it counts as a record.
"""
import argparse, glob, json, os, re, sys
from multiprocessing import Pool

PREFIX = ()
END = r"[^\s'\"`;|&<>()$\\,:*?\[\]{}#!]"
MAKES = re.compile(r"(?:>>?|\btee(?:\s+-a)?|\bmkdir(?:\s+-\S+)*|\btouch|\btruncate\s+-s\s+\S+|--out(?:put)?[=\s]|\s-o|\bgit\s+clone\s+(?:-\S+\s+)*\S+|\bworktree\s+add\s+(?:-\S+\s+)*)\s*['\"]?$")
ISSUE = re.compile(r"(?<![a-z0-9])(awai|jun|kotoba|mithril|gft)-?(\d{2,5})(?!\d)", re.I)


def expand(cmd):
    """Fill in NAME=/abs/path assignments made in the same command, so mkdir "$B/x" is seen as a path."""
    var = dict(re.findall(r"(?:^|[\s;&(])([A-Za-z_]\w*)=['\"]?(/[^\s'\";&|)$]+)", cmd))
    for _ in range(3):
        new = re.sub(r"\$\{?([A-Za-z_]\w*)\}?", lambda m: var.get(m.group(1), m.group(0)), cmd)
        if new == cmd:
            break
        cmd = new
        var.update(re.findall(r"(?:^|[\s;&(])([A-Za-z_]\w*)=['\"]?(/[^\s'\";&|)$]+)", cmd))
    return cmd


def paths(cmd, prefixes):
    cmd = expand(cmd.replace("\\\"", "\"").replace("\\n", "\n"))
    out = {}
    for m in re.finditer("(?:" + "|".join(map(re.escape, prefixes)) + ")" + END + "*", cmd):
        p = os.path.normpath(m.group(0).rstrip("/.")) if m.group(0).rstrip("/.") else ""
        if p:
            before = cmd[max(0, m.start() - 160):m.start()]
            before = before.split("\n")[-1]
            out[p] = out.get(p, False) or bool(MAKES.search(before))
            # mkdir -p a b c: every word after it is made
            if re.search(r"\bmkdir(?:\s+-\S+)*(?:\s+[^\s;|&]+)*\s+['\"]?$", before):
                out[p] = True
    return out


def commands(j):
    """The inputs of tool calls in one session line, whichever agent wrote it."""
    msg = j.get("message")
    if isinstance(msg, dict) and isinstance(msg.get("content"), list):
        for c in msg["content"]:
            if isinstance(c, dict) and c.get("type") == "tool_use" and isinstance(c.get("input"), dict):
                for k in ("command", "file_path", "path"):
                    if isinstance(c["input"].get(k), str):
                        yield c["input"][k]
    p = j.get("payload")
    if isinstance(p, dict) and p.get("type") in ("custom_tool_call", "function_call", "local_shell_call"):
        for k in ("input", "arguments", "action"):
            v = p.get(k)
            if v:
                yield v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)


def one(args):
    f, prefixes = args
    needles = [p.encode() for p in prefixes]
    agent = "codex" if "/.codex/" in f else "claude"
    m = re.findall(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", f)
    sid = m[-1] if m else os.path.basename(f)[:-6]
    seen = {}
    try:
        with open(f, "rb") as h:
            for line in h:
                if len(line) > 8_000_000 or not any(n in line for n in needles):
                    continue
                try:
                    j = json.loads(line)
                except ValueError:
                    continue
                at = j.get("timestamp")
                if not at:
                    continue
                for c in commands(j):
                    for p, w in paths(c, prefixes).items():
                        o = seen.get((p, w))
                        if o is None or at < o:
                            seen[(p, w)] = at
    except OSError:
        return []
    out = []
    for (p, w), at in seen.items():
        i = ISSUE.search(p)
        out.append(dict(path=p, at=at[:19] + "Z", agent=agent, session=sid, issue=f"{i.group(1).upper()}-{i.group(2)}" if i else None, wrote=w))
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--prefix", action="append", required=True)
    ap.add_argument("--home", default=os.path.expanduser("~"))
    a = ap.parse_args()
    files = [f for g in (".claude/projects/**/*.jsonl", ".codex/sessions/**/*.jsonl", ".codex/archived_sessions/**/*.jsonl")
             for f in glob.glob(os.path.join(a.home, g), recursive=True)]
    n = 0
    with Pool(6) as pool:
        for rows in pool.imap_unordered(one, [(f, tuple(a.prefix)) for f in files], 8):
            for r in rows:
                print(json.dumps(r, ensure_ascii=False))
                n += 1
    print(f"{len(files)} session files, {n} traces", file=sys.stderr)
