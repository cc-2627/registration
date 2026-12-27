#!/usr/bin/env python3
"""Run the site locally, signed in as you, without pasting a token.

    python3 scripts/dev_server.py YOUR-ORG/registration
    python3 scripts/dev_server.py YOUR-ORG/registration --view evaluate --port 8765

Serves web/ on 127.0.0.1 and prints the link to open. The page, opened with
?dev, sends its GitHub calls here (/gh/...), and this server forwards them to
api.github.com signed with `gh auth token` - your own login, with everything it
can do, so it only listens on this machine. For trying things out; the real
site never does this.

    python3 scripts/dev_server.py YOUR-ORG/registration --local ../evaluation --local ../peers/repos

--local serves repositories from local clones instead of GitHub, which spends
none of your API requests (5000 an hour, which the Evaluate page can use up):
a clone, or a folder of clones, each named after its repository. Files are read
from the working tree (or at the commit asked for), and the page's saves are
written there, for you to commit. Once GitHub says you are out of requests,
calls it can't answer from them get an empty answer, so the page still opens.

    python3 scripts/dev_server.py YOUR-ORG/registration --offline --local demo

--offline never calls GitHub and needs no login: everything comes from the
clones, the calls the page opens with get those same empty answers, and
anything else is "not found".
"""
import base64
import json
import re
import argparse
import getpass
import http.server
import os
import subprocess
import urllib.error
import urllib.parse
import urllib.request

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")
API = "https://api.github.com"


def local_clones(dirs):
    """{repository name: clone} for --local: each a clone, or a folder of them."""
    out = {}
    for d in map(os.path.abspath, map(os.path.expanduser, dirs)):
        if os.path.exists(os.path.join(d, ".git")):
            url = subprocess.run(["git", "-C", d, "remote", "get-url", "origin"], capture_output=True, text=True).stdout.strip()
            out[url.removesuffix(".git").rsplit("/", 1)[-1] or os.path.basename(d)] = d
        else:
            out.update({n: os.path.join(d, n) for n in os.listdir(d) if os.path.exists(os.path.join(d, n, ".git"))})
    return out


# Blob sha -> file, for the working tree's files listed (they may not be committed).
WORKING = {}


def git(clone, *args, input=None):
    r = subprocess.run(["git", "-C", clone, *args], capture_output=True, input=input.encode() if input else None)
    return r.stdout if r.returncode == 0 else None


def commit_of(clone, ref):
    """A ref as GitHub names it (a sha or a branch) in a clone, where a branch may only be origin's."""
    for r in (ref, f"origin/{ref}"):
        if (c := git(clone, "rev-parse", "--verify", "--quiet", r + "^{commit}")):
            return c.decode().strip()
    return None


def from_clone(clones, method, path, body, raw=False):
    """(status, body) for a call a local clone answers, or None to ask GitHub. `raw`:
    the caller asked for a file's bytes (Accept: application/vnd.github.raw), not JSON."""
    m = re.match(r"/repos/[^/]+/([^/]+)/(contents|git/trees|git/blobs)/?([^?]*)\??(.*)", path)
    if not m or m[1] not in clones:
        return None
    clone, kind, rest = clones[m[1]], m[2], urllib.parse.unquote(m[3])
    query = urllib.parse.parse_qs(m[4])
    if kind == "git/blobs":
        data = open(WORKING[rest], "rb").read() if rest in WORKING else git(clone, "cat-file", "blob", rest)
        if data is None:
            return 404, {"message": "Not Found"}
        return 200, {"sha": rest, "encoding": "base64", "content": base64.b64encode(data).decode()}
    if kind == "git/trees" and rest == "HEAD":
        # The working tree, files not committed yet included: what the page would see once they are.
        paths = git(clone, "ls-files", "-co", "--exclude-standard").decode().splitlines()
        shas = git(clone, "hash-object", "--stdin-paths", input="\n".join(os.path.join(clone, p) for p in paths)).decode().split()
        WORKING.update({sha: os.path.join(clone, p) for p, sha in zip(paths, shas)})
        return 200, {"sha": "HEAD", "tree": [{"path": p, "type": "blob", "sha": sha} for p, sha in zip(paths, shas)], "truncated": False}
    if kind == "git/trees":
        c = commit_of(clone, rest)
        if not c:
            return 404, {"message": "Not Found"}
        tree = [{"path": p, "type": t, "sha": sha} for line in git(clone, "ls-tree", "-r", c).decode().splitlines()
                for meta, p in [line.split("\t", 1)] for _, t, sha in [meta.split()]]
        return 200, {"sha": c, "tree": tree, "truncated": False}
    if method == "PUT":
        data = base64.b64decode(json.loads(body)["content"])
        f = os.path.join(clone, rest)
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "wb") as fh:
            fh.write(data)
        sha = git(clone, "hash-object", f).decode().strip()
        WORKING[sha] = f   # the page reads it back by this sha, as it would from GitHub
        return 200, {"content": {"sha": sha, "path": rest}}
    if method != "GET":
        return None
    ref = query.get("ref", [None])[0]
    entry = lambda p, t, sha: {"name": p.rsplit("/", 1)[-1], "path": p, "type": t, "sha": sha}
    if ref:
        c = commit_of(clone, ref)
        if not c:
            return 404, {"message": "Not Found"}
        if (data := git(clone, "show", f"{c}:{rest}")) is None:
            return 404, {"message": "Not Found"}
        if git(clone, "cat-file", "-t", f"{c}:{rest}" if rest else f"{c}^{{tree}}").strip() == b"tree":
            return 200, [entry(f"{rest}/{p}".lstrip("/"), "dir" if t == "tree" else "file", sha)
                         for line in git(clone, "ls-tree", f"{c}:{rest}" if rest else c).decode().splitlines()
                         for meta, p in [line.split("\t", 1)] for _, t, sha in [meta.split()]]
        if raw:
            return 200, data
        sha = git(clone, "rev-parse", f"{c}:{rest}").decode().strip()
        return 200, {**entry(rest, "file", sha), "encoding": "base64", "content": base64.b64encode(data).decode()}
    f = os.path.join(clone, rest)
    if os.path.isdir(f):
        return 200, [entry(f"{rest}/{n}".lstrip("/"), "dir" if os.path.isdir(os.path.join(f, n)) else "file", "")
                     for n in sorted(os.listdir(f)) if n != ".git"]
    if not os.path.isfile(f):
        return 404, {"message": "Not Found"}
    if raw:
        return 200, open(f, "rb").read()
    sha = git(clone, "hash-object", f).decode().strip()
    return 200, {**entry(rest, "file", sha), "encoding": "base64", "content": base64.b64encode(open(f, "rb").read()).decode()}


# What a call gets when GitHub isn't asked (--offline) or says we're out of requests: enough for the page to open.
STAND_INS = [
    (r"/user$", lambda m, login: {"login": login}),
    (r"/user/memberships/orgs/([^/?]+)", lambda m, login: {"role": "admin", "state": "active", "organization": {"login": m[1]}}),
    (r"/orgs/([^/?]+)$", lambda m, login: {"login": m[1]}),
    (r"/repos/[^/]+/[^/]+/actions/workflows/.*/runs", lambda m, login: {"total_count": 0, "workflow_runs": []}),
    (r"/repos/([^/]+)/([^/?]+)$", lambda m, login: {"name": m[2], "full_name": f"{m[1]}/{m[2]}", "owner": {"login": m[1]}, "default_branch": "main",
                                                   "permissions": {"admin": True, "push": True, "pull": True}}),
    (r"/repos/[^/]+/[^/]+/(activity|teams|commits)", lambda m, login: []),
    # Only the registrations: an empty answer for a group's issues would be kept as theirs.
    (r"/repos/[^/]+/[^/]+/issues\?labels=regist(ered|ration)&", lambda m, login: []),
]


def stand_in(method, path, login):
    if method == "POST" and re.match(r"/orgs/[^/]+/repos$", path):
        return 422, {"message": "Validation Failed"}   # the sign-in's check that the token may create repositories
    if method != "GET":
        return None
    for pattern, make in STAND_INS:
        if m := re.match(pattern, path):
            return 200, make(m, login)
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("repo", help="the course's registration repository, owner/name")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--view", default="evaluate", help="the page to open (default: %(default)s)")
    ap.add_argument("--local", action="append", default=[], help="a clone, or a folder of clones, to serve from")
    ap.add_argument("--offline", action="store_true", help="never call GitHub: only the --local clones")
    args = ap.parse_args()
    if args.offline:
        token, login = None, getpass.getuser()
    else:
        token = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, check=True).stdout.strip()
        login = subprocess.run(["gh", "config", "get", "user", "-h", "github.com"], capture_output=True, text=True).stdout.strip()
    clones = local_clones(args.local)
    out = {"of": False}   # whether GitHub said we're out of requests

    class Handler(http.server.SimpleHTTPRequestHandler):
        def end_headers(self):
            # Edits show on reload, not after the browser's cache expires.
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def __init__(self, *a, **kw):
            super().__init__(*a, directory=WEB, **kw)

        def log_message(self, fmt, *a):
            pass

        def reply(self, status, body):
            # bytes: a file asked for raw; anything else is JSON.
            ctype = "application/octet-stream" if isinstance(body, bytes) else "application/json"
            body = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def proxy(self):
            if not self.path.startswith("/gh/"):
                return self.send_error(404)
            path = self.path[3:]
            n = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(n) if n else None
            if (got := from_clone(clones, self.command, path, body, "raw" in self.headers.get("Accept", ""))) is not None:
                print(f"{self.command} {path} -> local")
                return self.reply(*got)
            if args.offline or out["of"]:
                got = stand_in(self.command, path, login)
                if got is None and args.offline:
                    got = 404, {"message": "Not Found (offline: no local clone has it)"}
                if got is not None:
                    print(f"{self.command} {path} -> stand-in {got[0]} ({'offline' if args.offline else 'out of requests'})")
                    return self.reply(*got)
            req = urllib.request.Request(API + self.path[3:], data=body,
                                         method=self.command)
            for h in ("Accept", "Content-Type", "X-GitHub-Api-Version"):
                if self.headers.get(h):
                    req.add_header(h, self.headers[h])
            req.add_header("Authorization", f"Bearer {token}")
            try:
                with urllib.request.urlopen(req) as r:
                    status, body, ctype = r.status, r.read(), r.headers.get("Content-Type", "")
            except urllib.error.HTTPError as e:
                status, body, ctype = e.code, e.read(), e.headers.get("Content-Type", "")
                if status in (403, 429) and e.headers.get("x-ratelimit-remaining") == "0":
                    out["of"] = True
                    if (got := stand_in(self.command, self.path[3:], login)) is not None:
                        print(f"{self.command} {self.path[3:]} -> stand-in (out of requests)")
                        return self.reply(*got)
            print(f"{self.command} {self.path[3:]} -> {status}")
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path.startswith("/gh/"):
                return self.proxy()
            super().do_GET()

        do_POST = do_PUT = do_PATCH = do_DELETE = proxy

    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"Open http://127.0.0.1:{args.port}/manage.html?repo={args.repo}&dev#{args.view}")
    print("Offline: GitHub is never called. Ctrl-C to stop." if args.offline else
          "GitHub calls are signed with your gh login. Ctrl-C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
