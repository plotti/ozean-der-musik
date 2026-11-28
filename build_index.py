#!/usr/bin/env python3
"""Kompakter Artist-Index über alle gecachten Unterkarten → data/artist_index.json
   { "<normalisierter name>": ["<slug>", rang, "<Originalname>"] }   (bestes Genre pro Artist)
Wird vom Server für /api/locate genutzt (Deezer-Herzen auf der Karte finden)."""
import json
import os

import favorites as F

OUT = os.path.join(F.ROOT, "data", "artist_index.json")


def main():
    genres = json.load(open(F.GENRES_JSON))["genres"]
    genre_pop = {g["s"]: g["z"] for g in genres}
    idx, cidx, nfiles = F.build_index(genre_pop)
    out = {}
    for key, entries in idx.items():
        best = min(entries, key=lambda e: (e["r"], e["gp"]))
        out[key] = [best["s"], best["r"], best["n"]]
    # kompakte Schlüssel ("rundmc") nur dort ergänzen, wo sie nicht mit dem normalen kollidieren
    for ckey, entries in cidx.items():
        if ckey in out:
            continue
        best = min(entries, key=lambda e: (e["r"], e["gp"]))
        out["~" + ckey] = [best["s"], best["r"], best["n"]]
    json.dump(out, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    print("Index: %d Genres, %d Einträge → %s (%.1f MB)" % (nfiles, len(out), OUT, os.path.getsize(OUT) / 1e6))


if __name__ == "__main__":
    main()
