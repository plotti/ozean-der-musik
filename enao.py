"""Parser für Every-Noise-at-Once-HTML (Hauptkarte und Genre-Unterkarten)."""
import html
import re
import urllib.request

UA = "Mozilla/5.0 (musicmap local explorer)"
MAIN_URL = "https://quint-t.github.io/Every-Noise-at-Once/"
SUBMAP_URL = "https://everynoise.com/engenremap-{slug}.html"

ITEM_RE = re.compile(
    r'<div id=(?P<id>[a-z]*item\d+)'
    r'(?:\s+preview_url="(?P<preview>[^"]*)")?'
    r'[^>]*?style="color:\s*(?P<color>#[0-9a-fA-F]{6});\s*top:\s*(?P<top>-?\d+)px;\s*left:\s*(?P<left>-?\d+)px;'
    r'\s*font-size:\s*(?P<size>\d+)%"'
    r'[^>]*?onclick="playx\(&quot;(?P<track>[^&]*)&quot;,\s*&quot;(?P<name>.*?)&quot;,\s*this\);"'
    r'(?:\s+title="(?P<title>[^"]*)")?'
    r'[^>]*>(?P<body>.*?)</div>',
    re.S,
)
HREF_RE = re.compile(r'<a class=navlink href="([^"]*)"')
CANVAS_RE = re.compile(r'<div class=canvas[^>]*style="width:\s*(\d+)px;\s*height:\s*(\d+)px')


def fetch(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def slug_from_href(href):
    m = re.search(r'engenremap-([^.#]+)\.html', href or "")
    return m.group(1) if m else None


def _clean(s):
    return html.unescape(s or "").strip()


def parse_items(fragment):
    items = []
    for m in ITEM_RE.finditer(fragment):
        title = _clean(m.group("title"))
        if title.startswith("e.g. "):
            title = title[5:]
        href = HREF_RE.search(m.group("body"))
        href = href.group(1) if href else ""
        name = _clean(m.group("name"))
        items.append({
            "name": name,
            "x": int(m.group("left")),
            "y": int(m.group("top")),
            "color": m.group("color"),
            "size": int(m.group("size")),
            "preview": m.group("preview") or "",
            "track": m.group("track"),
            "example": title,
            "href": href,
        })
    return items


def split_canvases(doc):
    parts = re.split(r'(?=<div class=canvas)', doc)
    out = []
    for p in parts:
        if not p.startswith("<div class=canvas"):
            continue
        m = CANVAS_RE.match(p)
        w, h = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
        out.append({"w": w, "h": h, "items": parse_items(p)})
    return out


def parse_main(doc):
    canvases = split_canvases(doc)
    main = canvases[0]
    genres = []
    for it in main["items"]:
        slug = slug_from_href(it["href"])
        if not slug:
            slug = re.sub(r'[^a-z0-9]', '', it["name"].lower())
        genres.append({
            "n": it["name"], "s": slug, "x": it["x"], "y": it["y"],
            "c": it["color"], "z": it["size"], "p": it["preview"],
            "t": it["track"], "e": it["example"],
        })
    return {"w": main["w"], "h": main["h"], "genres": genres}


def parse_submap(doc, slug):
    canvases = split_canvases(doc)
    if not canvases:
        raise ValueError("no canvas found")
    artists_c = canvases[0]
    nearby_c = canvases[1] if len(canvases) > 1 else {"w": 0, "h": 0, "items": []}
    mirror_c = canvases[2] if len(canvases) > 2 else {"w": 0, "h": 0, "items": []}

    def compact_artist(it):
        aid = re.search(r'id=([A-Za-z0-9]+)', it["href"])
        return {"n": it["name"], "x": it["x"], "y": it["y"], "c": it["color"], "z": it["size"],
                "p": it["preview"], "t": it["track"], "e": it["example"],
                "a": aid.group(1) if aid else ""}

    def compact_genre(it):
        return {"n": it["name"], "s": slug_from_href(it["href"]) or slug, "x": it["x"], "y": it["y"],
                "c": it["color"], "z": it["size"], "p": it["preview"], "t": it["track"], "e": it["example"]}

    return {
        "slug": slug,
        "w": artists_c["w"], "h": artists_c["h"],
        "artists": [compact_artist(i) for i in artists_c["items"]],
        "nearby": {"w": nearby_c["w"], "h": nearby_c["h"], "items": [compact_genre(i) for i in nearby_c["items"]]},
        "mirror": {"w": mirror_c["w"], "h": mirror_c["h"], "items": [compact_genre(i) for i in mirror_c["items"]]},
    }
