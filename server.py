#!/usr/bin/env python3
"""Lokaler Server: statisches Frontend + API mit Disk-Cache für everynoise.com-Unterkarten.

    python3 server.py [port]      (Standard: 8871)
"""
import json
import os
import re
import sys
import threading
import urllib.error
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import enao

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
DATA = os.path.join(ROOT, "data")
CACHE = os.path.join(ROOT, "cache", "genres")
MAIN_CACHE = os.path.join(ROOT, "cache", "engenremap.html")
GENRES_JSON = os.path.join(DATA, "genres.json")
FAVORITES_JSON = os.path.join(DATA, "favorites.json")
DEEZER_API = "https://api.deezer.com/track/%s"
_deezer = {}          # id -> (preview_url, fetched_at)
SLUG_RE = re.compile(r"^[a-z0-9]+$")
_locks = {}
_locks_guard = threading.Lock()


def ensure_genres():
    if os.path.exists(GENRES_JSON):
        return
    os.makedirs(DATA, exist_ok=True)
    if os.path.exists(MAIN_CACHE):
        doc = open(MAIN_CACHE, encoding="utf-8").read()
    else:
        print("Lade Hauptkarte von", enao.MAIN_URL)
        doc = enao.fetch(enao.MAIN_URL, timeout=120)
        os.makedirs(os.path.dirname(MAIN_CACHE), exist_ok=True)
        open(MAIN_CACHE, "w", encoding="utf-8").write(doc)
    data = enao.parse_main(doc)
    json.dump(data, open(GENRES_JSON, "w"), separators=(",", ":"))
    print("genres.json geschrieben:", len(data["genres"]), "Genres")


def slug_lock(slug):
    with _locks_guard:
        return _locks.setdefault(slug, threading.Lock())


def load_genre(slug):
    """Liefert (status, bytes) für ein Genre; holt und cached bei Bedarf."""
    path = os.path.join(CACHE, slug + ".json")
    if os.path.exists(path):
        return 200, open(path, "rb").read()
    with slug_lock(slug):
        if os.path.exists(path):
            return 200, open(path, "rb").read()
        url = enao.SUBMAP_URL.format(slug=slug)
        try:
            doc = enao.fetch(url)
        except urllib.error.HTTPError as e:
            return e.code, json.dumps({"error": "upstream %d" % e.code, "url": url}).encode()
        except Exception as e:  # noqa: BLE001
            return 502, json.dumps({"error": str(e), "url": url}).encode()
        try:
            data = enao.parse_submap(doc, slug)
        except Exception as e:  # noqa: BLE001
            return 500, json.dumps({"error": "parse: %s" % e}).encode()
        body = json.dumps(data, separators=(",", ":")).encode()
        os.makedirs(CACHE, exist_ok=True)
        tmp = path + ".tmp"
        open(tmp, "wb").write(body)
        os.replace(tmp, path)
        return 200, body


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=STATIC, **kw)

    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("%s\n" % (fmt % args))

    def send_json(self, status, body, cache=True):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if cache and status == 200:
            self.send_header("Cache-Control", "public, max-age=86400")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/genres":
            return self.send_json(200, open(GENRES_JSON, "rb").read())
        m = re.match(r"^/api/genre/([^/]+)$", path)
        if m:
            slug = m.group(1)
            if not SLUG_RE.match(slug):
                return self.send_json(400, b'{"error":"bad slug"}', cache=False)
            status, body = load_genre(slug)
            return self.send_json(status, body, cache=status == 200)
        if path == "/api/favorites":
            if not os.path.exists(FAVORITES_JSON):
                return self.send_json(404, b'{"error":"keine favorites.json - favorites.py ausfuehren"}', cache=False)
            return self.send_json(200, open(FAVORITES_JSON, "rb").read(), cache=False)
        m = re.match(r"^/api/deezer/(\d+)\.mp3$", path)
        if m:
            return self.deezer_preview(m.group(1))
        if path == "/":
            self.path = "/index.html"
        return super().do_GET()

    def deezer_preview(self, tid):
        """Leitet auf die 30-s-Preview von Deezer um (URLs sind zeitlich begrenzt, daher kurz gecacht)."""
        import time
        hit = _deezer.get(tid)
        if hit and time.time() - hit[1] < 600:
            url = hit[0]
        else:
            try:
                raw = enao.fetch(DEEZER_API % tid, timeout=15)
                url = json.loads(raw).get("preview") or ""
            except Exception as e:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            _deezer[tid] = (url, time.time())
        if not url:
            return self.send_json(404, b'{"error":"keine preview"}', cache=False)
        self.send_response(302)
        self.send_header("Location", url)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("PORT", "8871"))
    host = os.environ.get("HOST", "127.0.0.1")
    ensure_genres()
    srv = ThreadingHTTPServer((host, port), Handler)
    print("Musicmap läuft auf http://%s:%d" % (host, port), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
