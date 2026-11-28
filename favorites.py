#!/usr/bin/env python3
"""Verortet die eigene Musiksammlung (Deezer-CSV) auf der Genre-Karte.

    python3 favorites.py "My Deezer Library.csv"   → data/favorites.json

Baut aus allen gecachten Unterkarten (cache/genres/*.json) einen Artist-Index und matcht die Artists der CSV.
Pro Artist: alle Genres, in denen er vorkommt, plus ein Haupt-Genre (das, in dem der Artist am weitesten vorne
steht, d. h. am prominentesten ist; bei Gleichstand das spezifischste).
"""
import csv
import glob
import json
import os
import re
import sys
import unicodedata
from collections import defaultdict

ROOT = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(ROOT, "cache", "genres")
GENRES_JSON = os.path.join(ROOT, "data", "genres.json")
OUT = os.path.join(ROOT, "data", "favorites.json")

SPLIT_RE = re.compile(r"\s+(?:feat\.?|featuring|ft\.?|&|x|vs\.?|with|und|et)\s+|\s*[,/+]\s*", re.I)


def norm(name):
    s = unicodedata.normalize("NFKD", name)
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("&", " and ").replace("$", "s")
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    s = re.sub(r"^(the|die|der|das|les|los|las|le|la|el) ", "", s)
    return re.sub(r"\s+", " ", s)


def candidates(name):
    """Namensvarianten, vom vollständigen Namen hin zum Hauptartist."""
    out = [norm(name)]
    base = re.sub(r"\s*[\(\[].*?[\)\]]", "", name)           # Klammern weg
    if norm(base) not in out:
        out.append(norm(base))
    first = SPLIT_RE.split(base)[0]
    if first and norm(first) not in out:
        out.append(norm(first))
    return [c for c in out if c]


def compact(n):
    return re.sub(r"[^a-z0-9]", "", n)


def build_index(genre_pop):
    idx = defaultdict(list)
    cidx = defaultdict(list)          # kompakter Schlüssel ohne Leerzeichen ("rundmc")
    files = glob.glob(os.path.join(CACHE, "*.json"))
    for path in files:
        slug = os.path.basename(path)[:-5]
        try:
            data = json.load(open(path))
        except Exception:
            continue
        seen = set()
        for rank, a in enumerate(data.get("artists", [])):
            key = norm(a["n"])
            if key in seen:
                continue
            seen.add(key)
            entry = {"s": slug, "r": rank, "z": a["z"], "n": a["n"], "a": a.get("a", ""), "gp": genre_pop.get(slug, 0)}
            idx[key].append(entry)
            cidx[compact(key)].append(entry)
    return idx, cidx, len(files)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    rows = list(csv.DictReader(open(sys.argv[1], encoding="utf-8-sig")))
    genres = json.load(open(GENRES_JSON))["genres"]
    genre_pop = {g["s"]: g["z"] for g in genres}
    idx, cidx, nfiles = build_index(genre_pop)
    print("Index: %d Genres, %d Artist-Namen" % (nfiles, len(idx)))

    by_artist = defaultdict(list)
    for i, r in enumerate(rows):
        by_artist[r["Artist name"]].append({"t": r["Track name"], "id": r.get("Deezer - id") or "", "al": r.get("Album", ""), "i": i})

    artists, unmatched = [], []
    for name, songs in by_artist.items():
        hit, used = None, None
        for c in candidates(name):
            if c in idx:
                hit, used = idx[c], c
                break
            if compact(c) in cidx:
                hit, used = cidx[compact(c)], c
                break
        if not hit:
            unmatched.append(name)
            continue
        # prominentestes Genre zuerst (bester Rang), dann das spezifischste
        gl = sorted(hit, key=lambda e: (e["r"], e["gp"]))
        artists.append({
            "name": name, "match": hit[0]["n"], "spotify": hit[0]["a"],
            "genres": [{"s": e["s"], "r": e["r"]} for e in gl],
            "primary": gl[0]["s"],
            "songs": songs,
        })
    artists.sort(key=lambda a: a["name"].lower())
    nsongs = sum(len(a["songs"]) for a in artists)
    out = {"artists": artists, "unmatched": sorted(unmatched), "stats": {
        "rows": len(rows), "artists": len(by_artist), "matched": len(artists), "songs_matched": nsongs, "genres_indexed": nfiles}}
    json.dump(out, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    print("Artists: %d, gematcht: %d (%d Lieder von %d), nicht gefunden: %d → %s" % (
        len(by_artist), len(artists), nsongs, len(rows), len(unmatched), OUT))
    from collections import Counter
    print("Häufigste Haupt-Genres:", Counter(a["primary"] for a in artists).most_common(12))
    print("Beispiele nicht gefunden:", unmatched[:25])


if __name__ == "__main__":
    main()
