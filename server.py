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
import favorites as favmod

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
DATA = os.path.join(ROOT, "data")
CACHE = os.path.join(ROOT, "cache", "genres")
MAIN_CACHE = os.path.join(ROOT, "cache", "engenremap.html")
GENRES_JSON = os.path.join(DATA, "genres.json")
FAVORITES_JSON = os.path.join(DATA, "favorites.json")
DEEZER_API = "https://api.deezer.com/track/%s"
_deezer = {}          # id -> (preview_url, fetched_at)

# ---- Deezer-Modus (optional, Feature-Flag) ----
# Aktiv, wenn DEEZER_APP_ID, DEEZER_APP_SECRET und DEEZER_KEY gesetzt sind. Der Client schickt den
# Schlüssel als Header X-Deezer-Key; ohne gültigen Schlüssel sind alle Deezer-Routen gesperrt.
DEEZER_APP_ID = os.environ.get("DEEZER_APP_ID", "")
DEEZER_APP_SECRET = os.environ.get("DEEZER_APP_SECRET", "")
DEEZER_KEY = os.environ.get("DEEZER_KEY", "") or ("geheim" if os.path.exists(os.path.join(DATA, "deezer_arl.txt")) else "")
DEEZER_TOKEN_FILE = os.path.join(DATA, "deezer_token.json")
# Alternative ohne Deezer-App: das Cookie "arl" der eigenen eingeloggten Deezer-Sitzung (inoffizielle Web-API)
DEEZER_ARL_FILE = os.path.join(DATA, "deezer_arl.txt")       # Alternative zur Umgebungsvariable: Cookie-Wert in dieser Datei
DEEZER_ARL = os.environ.get("DEEZER_ARL", "").strip()
if not DEEZER_ARL and os.path.exists(DEEZER_ARL_FILE):
    DEEZER_ARL = "".join(open(DEEZER_ARL_FILE).read().split())     # Zeilenumbrüche/Leerzeichen aus dem Einfügen entfernen
_gw = {"token": "", "sid": "", "user": None, "t": 0}
# Weitere Cookies der Deezer-Sitzung (z. B. "sid=…" für das aktive Familienprofil), Format wie im Cookie-Header
DEEZER_COOKIES_FILE = os.path.join(DATA, "deezer_cookies.txt")
DEEZER_COOKIES = os.environ.get("DEEZER_COOKIES", "").strip()
if not DEEZER_COOKIES and os.path.exists(DEEZER_COOKIES_FILE):
    DEEZER_COOKIES = " ".join(open(DEEZER_COOKIES_FILE).read().split())
_fixed_sid = "sid=" in DEEZER_COOKIES
# Deezer-Family: Herzen eines bestimmten Profils (Name wie in Deezer). Lesen geht öffentlich über api.deezer.com,
# Herzen setzen nur, wenn das arl-Cookie von genau diesem Profil stammt.
DEEZER_PROFILE_FILE = os.path.join(DATA, "deezer_profile.txt")
DEEZER_PROFILE = os.environ.get("DEEZER_PROFILE", "").strip()
if not DEEZER_PROFILE and os.path.exists(DEEZER_PROFILE_FILE):
    DEEZER_PROFILE = open(DEEZER_PROFILE_FILE).read().strip()
_profile = {"id": None, "name": None}


def resolve_profile():
    """Zielprofil: (user_id, name). Ohne DEEZER_PROFILE das Profil der Sitzung.
    Sobald das Profil bekannt ist, läuft die Sitzung über das Cookie account_id als dieses Profil."""
    if _profile["id"]:
        return _profile["id"], _profile["name"]
    u = gw_login()
    if not DEEZER_PROFILE:
        return u.get("USER_ID"), u.get("BLOG_NAME")
    if DEEZER_PROFILE.isdigit():
        _profile.update(id=DEEZER_PROFILE, name=None)
    elif (u.get("BLOG_NAME") or "").lower() == DEEZER_PROFILE.lower():
        _profile.update(id=u["USER_ID"], name=u["BLOG_NAME"])
    else:
        kids = gw_call("deezer.getChildAccounts")
        for c in (kids if isinstance(kids, list) else (kids or {}).get("data", [])):
            if (c.get("BLOG_NAME") or "").lower() == DEEZER_PROFILE.lower():
                _profile.update(id=c["USER_ID"], name=c["BLOG_NAME"])
                break
    if not _profile["id"]:
        raise RuntimeError("Profil '%s' nicht gefunden" % DEEZER_PROFILE)
    u = gw_login()                      # neu anmelden, jetzt mit account_id → Sitzung als Zielprofil
    if str(u.get("USER_ID")) == str(_profile["id"]):
        _profile["name"] = u.get("BLOG_NAME")
    return _profile["id"], _profile["name"]


def public_loved(user_id):
    """Herzen eines Profils über die öffentliche API (funktioniert, wenn das Profil öffentlich ist)."""
    tracks, url = [], "https://api.deezer.com/user/%s/tracks?limit=500" % user_id
    while url:
        d = json.loads(enao.fetch(url))
        if "error" in d:
            raise RuntimeError("api: %s" % d["error"])
        for t in d.get("data", []):
            tracks.append({"id": t["id"], "t": t["title"], "a": t["artist"]["name"], "al": (t.get("album") or {}).get("title", ""),
                           "ts": t.get("time_add", 0)})
        url = d.get("next")
    tracks.sort(key=lambda t: -int(t["ts"] or 0))
    return tracks
ARTIST_INDEX_DB = os.path.join(DATA, "artist_index.sqlite")
_index_lock = threading.Lock()
_ext_cache = {}
_index_db = None
_loved_cache = {"t": 0, "data": None}


def deezer_enabled():
    return bool(DEEZER_KEY and (DEEZER_ARL or (DEEZER_APP_ID and DEEZER_APP_SECRET)))


def gw_call(method, payload=None, token=None):
    """Interne Web-API von deezer.com (gw-light), authentifiziert über das arl-Cookie."""
    import time
    import urllib.request
    if token is None:
        if not _gw["token"] or time.time() - _gw["t"] > 600:
            gw_login()
        token = _gw["token"]
    url = "https://www.deezer.com/ajax/gw-light.php?method=%s&input=3&api_version=1.0&api_token=%s" % (method, token)
    cookie = "arl=%s" % DEEZER_ARL + ("; " + DEEZER_COOKIES.strip("; ") if DEEZER_COOKIES else "") + ("; sid=%s" % _gw["sid"] if _gw["sid"] and not _fixed_sid else "")
    if _profile["id"]:
        cookie += "; account_id=%s" % _profile["id"]      # Deezer-Family: aktives Profil der Sitzung
    req = urllib.request.Request(url, data=json.dumps(payload or {}).encode(), method="POST", headers={
        "User-Agent": "Mozilla/5.0", "Content-Type": "application/json", "Cookie": cookie, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        for h, v in r.getheaders():
            if h.lower() == "set-cookie" and v.startswith("sid="):
                _gw["sid"] = v.split(";", 1)[0][4:]
        data = json.loads(r.read().decode("utf-8", "replace"))
    if data.get("error"):
        raise RuntimeError("gw %s: %s" % (method, data["error"]))
    return data.get("results")


def gw_login():
    import time
    _gw.update(token="", sid="")
    res = gw_call("deezer.getUserData", token="")
    _gw.update(token=res.get("checkForm", ""), user=res.get("USER", {}), t=time.time())
    return _gw["user"]


def deezer_token():
    try:
        return json.load(open(DEEZER_TOKEN_FILE)).get("access_token", "")
    except Exception:  # noqa: BLE001
        return ""


def deezer_api(path, token="", method="GET", params=None):
    import urllib.parse
    q = dict(params or {})
    if token:
        q["access_token"] = token
    url = "https://api.deezer.com/" + path + ("?" + urllib.parse.urlencode(q) if q else "")
    import urllib.request
    req = urllib.request.Request(url, method=method, headers={"User-Agent": enao.UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def artist_index():
    global _index_db
    if _index_db is None and os.path.exists(ARTIST_INDEX_DB):
        import sqlite3
        _index_db = sqlite3.connect(ARTIST_INDEX_DB, check_same_thread=False)
    return _index_db


def locate_artist(name):
    """Name → [slug, rang, Originalname] oder None (SQLite-Index, build_index.py)."""
    db = artist_index()
    if db is None:
        return None
    keys = []
    for c in favmod.candidates(name):
        keys.append(c); keys.append("~" + favmod.compact(c))
    with _index_lock:
        for k in keys:
            row = db.execute("SELECT slug, rank, name FROM artists WHERE key = ?", (k,)).fetchone()
            if row:
                return list(row)
    return None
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

    def end_headers(self):
        if not self.path.startswith("/api/") and not self.path.startswith("/deezer/"):
            self.send_header("Cache-Control", "no-cache")          # App-Dateien immer frisch holen
        super().end_headers()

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
        if path == "/api/locate":
            return self.locate(self.query().get("names", "").split("|"))
        if path == "/api/artists":
            return self.artist_search(self.query().get("q", ""))
        if path == "/api/locate_external":
            return self.locate_external(self.query().get("q", ""))
        if path == "/api/deezer/search":
            return self.deezer_search(self.query().get("q", ""))
        if path.startswith("/deezer/") or path.startswith("/api/deezer/"):
            return self.deezer_routes(path)
        if path == "/":
            self.path = "/index.html"
        if path == "/blog":
            return self.blog()
        return super().do_GET()

    def blog(self):
        """Blogpost-Entwurf lokal als HTML lesen (blog/ozean-der-musik.md, minimaler Markdown-Renderer)."""
        import html as H
        md_path = os.path.join(ROOT, "blog", "ozean-der-musik.md")
        if not os.path.exists(md_path):
            return self.send_json(404, b'{"error":"kein Blogpost"}', cache=False)
        import re as R
        def inline(t):
            t = H.escape(t)
            t = R.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", t)
            t = R.sub(r"`(.+?)`", r"<code>\1</code>", t)
            t = R.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', t)
            return t
        out, para, in_list, in_table = [], [], None, False
        def flush():
            nonlocal para
            if para:
                out.append("<p>%s</p>" % inline(" ".join(para))); para = []
        for line in open(md_path, encoding="utf-8").read().split("\n"):
            st = line.strip()
            if st.startswith("|"):
                flush()
                cells = [c.strip() for c in st.strip("|").split("|")]
                if all(R.fullmatch(r"-+", c) for c in cells if c):
                    continue
                if not in_table:
                    out.append("<table>"); in_table = True
                out.append("<tr>%s</tr>" % "".join("<td>%s</td>" % inline(c) for c in cells))
                continue
            if in_table:
                out.append("</table>"); in_table = False
            m = R.match(r"^(\d+)\. (.*)", st)
            if m or st.startswith("- "):
                flush()
                tag = "ol" if m else "ul"
                if in_list != tag:
                    if in_list: out.append("</%s>" % in_list)
                    out.append("<%s>" % tag); in_list = tag
                out.append("<li>%s</li>" % inline(m.group(2) if m else st[2:]))
                continue
            if in_list and st and not st.startswith(("#", "-")) and not m and line.startswith("   "):
                out[-1] = out[-1][:-5] + " " + inline(st) + "</li>"; continue
            if in_list:
                out.append("</%s>" % in_list); in_list = None
            if st.startswith("# "):
                flush(); out.append("<h1>%s</h1>" % inline(st[2:]))
            elif st.startswith("## "):
                flush(); out.append("<h2>%s</h2>" % inline(st[3:]))
            elif not st:
                flush()
            else:
                para.append(st)
        flush()
        if in_list: out.append("</%s>" % in_list)
        if in_table: out.append("</table>")
        body = "\n".join(out)
        page = ("<!doctype html><html lang='de'><head><meta charset='utf-8'><title>Blogpost-Entwurf</title>"
                "<style>body{max-width:720px;margin:40px auto;padding:0 20px;font:17px/1.6 Georgia,serif;color:#222}"
                "h1{font-size:30px;line-height:1.2}h2{margin-top:40px}table{border-collapse:collapse}td{border:1px solid #ccc;padding:4px 12px}"
                "code{background:#f3f3f3;padding:1px 5px}a{color:#0a6}</style></head><body>" + body + "</body></html>").encode("utf-8")
        self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.send_header("Content-Length", str(len(page))); self.end_headers()
        self.wfile.write(page)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/locate":
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0")) or 0) or b"{}")
            except Exception:  # noqa: BLE001
                return self.send_json(400, b'{"error":"json"}', cache=False)
            return self.locate(list(body.get("names", []))[:5000])
        if path.startswith("/api/deezer/"):
            return self.deezer_routes(path)
        return self.send_json(404, b'{"error":"not found"}', cache=False)

    def locate(self, names):
        """Artist-Namen → Genre-Slug (öffentlich; nur Namen, keine Lieder)."""
        out = {}
        for n in names:
            n = str(n).strip()[:200]
            if n and n not in out:
                out[n] = locate_artist(n)
        return self.send_json(200, json.dumps(out).encode(), cache=False)

    def locate_external(self, q):
        """Künstler, der nicht im Katalog ist: über Deezer ähnliche Künstler holen und dort verorten, wo diese liegen."""
        import time
        from collections import Counter
        q = q.strip()[:120]
        if not q:
            return self.send_json(400, b'{"error":"q"}', cache=False)
        hit = _ext_cache.get(q.lower())
        if hit and time.time() - hit[0] < 3600:
            return self.send_json(200, json.dumps(hit[1]).encode(), cache=False)
        try:
            res = deezer_api("search/artist", params={"q": q, "limit": 5}).get("data", [])
            want = favmod.norm(q)
            artist = next((a for a in res if favmod.norm(a["name"]) == want), res[0] if res else None)
            if not artist:
                out = {"found": False}
            else:
                related = deezer_api("artist/%s/related" % artist["id"], params={"limit": 50}).get("data", [])
                votes, via = Counter(), []
                for i, r in enumerate(related):
                    loc = locate_artist(r["name"])
                    if loc:
                        votes[loc[0]] += 1.0 / (1 + i / 10.0)       # frühere Nachbarn zählen etwas mehr
                        if len(via) < 6:
                            via.append(r["name"])
                own = locate_artist(artist["name"])
                slug = own[0] if own else (votes.most_common(1)[0][0] if votes else None)
                top = {}
                try:
                    tt = deezer_api("artist/%s/top" % artist["id"], params={"limit": 1}).get("data", [])
                    if tt:
                        top = {"id": tt[0]["id"], "title": tt[0]["title"]}
                except Exception:  # noqa: BLE001
                    pass
                out = {"found": True, "name": artist["name"], "deezer_id": artist["id"], "picture": artist.get("picture_small"),
                       "slug": slug, "in_catalog": bool(own), "via": via, "related": len(related),
                       "matched": sum(1 for r in related if locate_artist(r["name"])), "top": top}
        except Exception as e:  # noqa: BLE001
            return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
        _ext_cache[q.lower()] = (time.time(), out)
        return self.send_json(200, json.dumps(out).encode(), cache=False)

    def artist_search(self, q):
        """Künstler-Suche im Index: erst Namensanfang, dann Wortanfang."""
        key = favmod.norm(q)[:60]
        db = artist_index()
        if not key or db is None:
            return self.send_json(200, b'{"results":[]}', cache=False)
        out, seen = [], set()
        with _index_lock:
            for pattern in (key + "%", "% " + key + "%"):
                for name, slug, rank in db.execute("SELECT name, slug, rank FROM artists WHERE key LIKE ? AND key NOT LIKE '~%' ORDER BY length(name), rank LIMIT 12", (pattern,)):
                    if name not in seen:
                        seen.add(name); out.append({"n": name, "s": slug, "r": rank})
                if len(out) >= 12:
                    break
        return self.send_json(200, json.dumps({"results": out[:12]}).encode(), cache=False)

    def deezer_search(self, q):
        """Öffentliche Deezer-Suche (ohne Login) – für Links auf Titel."""
        try:
            res = deezer_api("search", params={"q": q, "limit": 5})
        except Exception as e:  # noqa: BLE001
            return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
        out = [{"id": t["id"], "t": t["title"], "a": t["artist"]["name"], "al": t.get("album", {}).get("title", "")} for t in res.get("data", [])]
        return self.send_json(200, json.dumps({"results": out}).encode(), cache=False)

    def query(self):
        import urllib.parse
        return dict(urllib.parse.parse_qsl(self.path.split("?", 1)[1] if "?" in self.path else ""))

    def base_url(self):
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "127.0.0.1"
        proto = self.headers.get("X-Forwarded-Proto") or "http"
        return "%s://%s" % (proto, host)

    def deezer_routes(self, path):
        if not deezer_enabled():
            return self.send_json(404, b'{"error":"deezer mode off"}', cache=False)
        q = self.query()
        key = self.headers.get("X-Deezer-Key") or q.get("key", "")
        if key != DEEZER_KEY:
            return self.send_json(403, b'{"error":"bad key"}', cache=False)
        import urllib.parse
        if path == "/deezer/login" and DEEZER_ARL:
            self.send_response(302); self.send_header("Location", "/?deezer=" + urllib.parse.quote(DEEZER_KEY)); self.end_headers(); return
        if path == "/deezer/login":
            cb = self.base_url() + "/deezer/callback?key=" + urllib.parse.quote(DEEZER_KEY)
            url = ("https://connect.deezer.com/oauth/auth.php?app_id=%s&redirect_uri=%s&perms=basic_access,manage_library,offline_access"
                   % (DEEZER_APP_ID, urllib.parse.quote(cb, safe="")))
            self.send_response(302); self.send_header("Location", url); self.end_headers(); return
        if path == "/deezer/callback":
            code = q.get("code", "")
            if not code:
                return self.send_json(400, json.dumps({"error": q.get("error_reason", "kein code")}).encode(), cache=False)
            raw = enao.fetch("https://connect.deezer.com/oauth/access_token.php?app_id=%s&secret=%s&code=%s&output=json"
                             % (DEEZER_APP_ID, DEEZER_APP_SECRET, code))
            try:
                tok = json.loads(raw)
            except Exception:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": "token: " + raw[:200]}).encode(), cache=False)
            os.makedirs(DATA, exist_ok=True)
            json.dump(tok, open(DEEZER_TOKEN_FILE, "w"))
            _loved_cache["data"] = None
            self.send_response(302); self.send_header("Location", "/?deezer=" + urllib.parse.quote(DEEZER_KEY)); self.end_headers(); return
        if path == "/api/deezer/me" and DEEZER_ARL:
            try:
                pid, pname = resolve_profile()
                u = gw_login()
                ok = bool(u and u.get("USER_ID"))
            except Exception as e:  # noqa: BLE001
                return self.send_json(200, json.dumps({"logged_in": False, "error": str(e)}).encode(), cache=False)
            return self.send_json(200, json.dumps({
                "logged_in": ok, "name": u.get("BLOG_NAME") if ok else None, "id": u.get("USER_ID") if ok else None,
                "profile": pname, "profile_id": pid, "can_write": bool(ok and str(pid) == str(u.get("USER_ID"))),
                "error": None if ok else "arl-Cookie ungültig oder abgelaufen"}).encode(), cache=False)
        if path == "/api/deezer/loved" and DEEZER_ARL:
            import time
            if _loved_cache["data"] is None or time.time() - _loved_cache["t"] > 120 or "refresh" in q:
                try:
                    tid, _ = resolve_profile()
                    u = gw_login()
                    if not u.get("USER_ID"):
                        return self.send_json(401, b'{"error":"arl-Cookie ungueltig"}', cache=False)
                    if str(tid) != str(u.get("USER_ID")):
                        tracks = public_loved(tid)          # anderes Familienprofil: öffentlich lesen
                        for t in tracks:
                            loc = locate_artist(t["a"])
                            t["s"] = loc[0] if loc else None
                            t["m"] = loc[2] if loc else ""
                        _loved_cache.update(t=time.time(), data=tracks)
                        return self.send_json(200, json.dumps({"tracks": tracks}).encode(), cache=False)
                    # Die Herzen sind intern die Playlist LOVEDTRACKS_ID; seitenweise holen (älteste zuerst)
                    pid = u.get("LOVEDTRACKS_ID")
                    items, start = [], 0
                    while True:
                        res = gw_call("playlist.getSongs", {"PLAYLIST_ID": str(pid), "nb": 500, "start": start})
                        chunk = res.get("data", [])
                        items.extend(chunk)
                        start += len(chunk)
                        if not chunk or start >= int(res.get("total", 0)):
                            break
                    items.reverse()      # neueste zuerst
                except Exception as e:  # noqa: BLE001
                    return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
                tracks = []
                for t in items:
                    title = t.get("SNG_TITLE", "") + ((" " + t["VERSION"]) if t.get("VERSION") else "")
                    tracks.append({"id": int(t.get("SNG_ID", 0)), "t": title.strip(), "a": t.get("ART_NAME", ""), "al": t.get("ALB_TITLE", ""),
                                   "ts": t.get("DATE_ADD", t.get("DATE_FAVORITE", ""))})
                for t in tracks:
                    loc = locate_artist(t["a"])
                    t["s"] = loc[0] if loc else None
                    t["m"] = loc[2] if loc else ""
                _loved_cache.update(t=time.time(), data=tracks)
            return self.send_json(200, json.dumps({"tracks": _loved_cache["data"]}).encode(), cache=False)
        if path == "/api/deezer/love" and self.command == "POST" and DEEZER_ARL:
            tid = q.get("track_id", "")
            if not tid.isdigit():
                return self.send_json(400, b'{"error":"track_id"}', cache=False)
            try:
                pid, pname = resolve_profile(); u = gw_login()
            except Exception as e:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            if str(pid) != str(u.get("USER_ID")):
                return self.send_json(409, json.dumps({"error": "Cookie gehört zu '%s', Herzen gehen an '%s': in Deezer zum Profil %s wechseln und arl neu kopieren"
                                                       % (u.get("BLOG_NAME"), pname, pname)}).encode(), cache=False)
            try:
                res = gw_call("favorite_song.add", {"SNG_ID": tid})
            except Exception as e:  # noqa: BLE001
                if "ERROR_DATA_EXISTS" in str(e):
                    return self.send_json(200, b'{"ok": true, "already": true}', cache=False)
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            _loved_cache["data"] = None
            return self.send_json(200, json.dumps({"ok": res is True or res == "true" or res == 1, "raw": res}).encode(), cache=False)
        if path == "/api/deezer/me":
            tok = deezer_token()
            if not tok:
                return self.send_json(200, b'{"logged_in":false}', cache=False)
            try:
                me = deezer_api("user/me", tok)
            except Exception as e:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            if "error" in me:
                return self.send_json(200, json.dumps({"logged_in": False, "error": me["error"]}).encode(), cache=False)
            return self.send_json(200, json.dumps({"logged_in": True, "name": me.get("name"), "id": me.get("id")}).encode(), cache=False)
        if path == "/api/deezer/loved":
            tok = deezer_token()
            if not tok:
                return self.send_json(401, b'{"error":"nicht eingeloggt"}', cache=False)
            import time
            if _loved_cache["data"] is None or time.time() - _loved_cache["t"] > 120 or "refresh" in q:
                tracks, index = [], 0
                while True:
                    page = deezer_api("user/me/tracks", tok, params={"limit": 200, "index": index})
                    if "error" in page:
                        return self.send_json(502, json.dumps(page).encode(), cache=False)
                    for t in page.get("data", []):
                        tracks.append({"id": t["id"], "t": t["title"], "a": t["artist"]["name"], "al": t.get("album", {}).get("title", ""),
                                       "ts": t.get("time_add", 0)})
                    if not page.get("next") or len(page.get("data", [])) == 0:
                        break
                    index += 200
                for t in tracks:
                    loc = locate_artist(t["a"])
                    t["s"] = loc[0] if loc else None
                    t["m"] = loc[2] if loc else ""
                _loved_cache.update(t=time.time(), data=tracks)
            return self.send_json(200, json.dumps({"tracks": _loved_cache["data"]}).encode(), cache=False)
        if path == "/api/deezer/love" and self.command == "POST" and DEEZER_ARL:
            tid = q.get("track_id", "")
            if not tid.isdigit():
                return self.send_json(400, b'{"error":"track_id"}', cache=False)
            try:
                pid, pname = resolve_profile(); u = gw_login()
            except Exception as e:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            if str(pid) != str(u.get("USER_ID")):
                return self.send_json(409, json.dumps({"error": "Cookie gehört zu '%s', Herzen gehen an '%s': in Deezer zum Profil %s wechseln und arl neu kopieren"
                                                       % (u.get("BLOG_NAME"), pname, pname)}).encode(), cache=False)
            try:
                res = gw_call("favorite_song.add", {"SNG_ID": tid})
            except Exception as e:  # noqa: BLE001
                if "ERROR_DATA_EXISTS" in str(e):
                    return self.send_json(200, b'{"ok": true, "already": true}', cache=False)
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            _loved_cache["data"] = None
            return self.send_json(200, json.dumps({"ok": res is True or res == "true" or res == 1, "raw": res}).encode(), cache=False)
        if path == "/api/deezer/me":
            tok = deezer_token()
            if not tok:
                return self.send_json(200, b'{"logged_in":false}', cache=False)
            try:
                me = deezer_api("user/me", tok)
            except Exception as e:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            if "error" in me:
                return self.send_json(200, json.dumps({"logged_in": False, "error": me["error"]}).encode(), cache=False)
            return self.send_json(200, json.dumps({"logged_in": True, "name": me.get("name"), "id": me.get("id")}).encode(), cache=False)
        if path == "/api/deezer/loved":
            tok = deezer_token()
            if not tok:
                return self.send_json(401, b'{"error":"nicht eingeloggt"}', cache=False)
            import time
            if _loved_cache["data"] is None or time.time() - _loved_cache["t"] > 120 or "refresh" in q:
                tracks, index = [], 0
                while True:
                    page = deezer_api("user/me/tracks", tok, params={"limit": 200, "index": index})
                    if "error" in page:
                        return self.send_json(502, json.dumps(page).encode(), cache=False)
                    for t in page.get("data", []):
                        tracks.append({"id": t["id"], "t": t["title"], "a": t["artist"]["name"], "al": t.get("album", {}).get("title", ""),
                                       "ts": t.get("time_add", 0)})
                    if not page.get("next") or len(page.get("data", [])) == 0:
                        break
                    index += 200
                for t in tracks:
                    loc = locate_artist(t["a"])
                    t["s"] = loc[0] if loc else None
                    t["m"] = loc[2] if loc else ""
                _loved_cache.update(t=time.time(), data=tracks)
            return self.send_json(200, json.dumps({"tracks": _loved_cache["data"]}).encode(), cache=False)
        if path == "/api/deezer/search":
            try:
                res = deezer_api("search", params={"q": q.get("q", ""), "limit": 5})
            except Exception as e:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            out = [{"id": t["id"], "t": t["title"], "a": t["artist"]["name"], "al": t.get("album", {}).get("title", "")} for t in res.get("data", [])]
            return self.send_json(200, json.dumps({"results": out}).encode(), cache=False)
        if path == "/api/deezer/love" and self.command == "POST":
            tok = deezer_token()
            if not tok:
                return self.send_json(401, b'{"error":"nicht eingeloggt"}', cache=False)
            tid = q.get("track_id", "")
            if not tid.isdigit():
                return self.send_json(400, b'{"error":"track_id"}', cache=False)
            try:
                res = deezer_api("user/me/tracks", tok, method="POST", params={"track_id": tid})
            except Exception as e:  # noqa: BLE001
                return self.send_json(502, json.dumps({"error": str(e)}).encode(), cache=False)
            _loved_cache["data"] = None
            return self.send_json(200, json.dumps({"ok": res is True or res == "true", "raw": res}).encode(), cache=False)
        return self.send_json(404, b'{"error":"not found"}', cache=False)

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
