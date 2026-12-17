#!/usr/bin/env python3
"""Minimal local HTTP server for the BotC Virtual Cam browser test suite."""
import http.server
import os
import sys

root = sys.argv[1] if len(sys.argv) > 1 else "."
port = int(sys.argv[2]) if len(sys.argv) > 2 else 8765
os.chdir(root)


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        out_name = "result.json"
        if self.path.startswith("/result/"):
            safe = os.path.basename(self.path[len("/result/"):])
            if safe:
                out_name = safe
        with open(out_name, "wb") as f:
            f.write(body)
        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
