#!/usr/bin/env python3
"""Run the site locally, signed in as you, without pasting a token.

    python3 scripts/dev_server.py YOUR-ORG/registration
    python3 scripts/dev_server.py YOUR-ORG/registration --view evaluate --port 8765

Serves web/ on 127.0.0.1 and prints the link to open. The page, opened with
?dev, sends its GitHub calls here (/gh/...), and this server forwards them to
api.github.com signed with `gh auth token` - your own login, with everything it
can do, so it only listens on this machine. For trying things out; the real
site never does this.
"""
import argparse
import http.server
import os
import subprocess
import urllib.error
import urllib.request

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")
API = "https://api.github.com"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("repo", help="the course's registration repository, owner/name")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--view", default="evaluate", help="the page to open (default: %(default)s)")
    args = ap.parse_args()
    token = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, check=True).stdout.strip()

    class Handler(http.server.SimpleHTTPRequestHandler):
        def end_headers(self):
            # Edits show on reload, not after the browser's cache expires.
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def __init__(self, *a, **kw):
            super().__init__(*a, directory=WEB, **kw)

        def log_message(self, fmt, *a):
            pass

        def proxy(self):
            if not self.path.startswith("/gh/"):
                return self.send_error(404)
            n = int(self.headers.get("Content-Length") or 0)
            req = urllib.request.Request(API + self.path[3:], data=self.rfile.read(n) if n else None,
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
    print("GitHub calls are signed with your gh login. Ctrl-C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
