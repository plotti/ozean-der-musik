#!/usr/bin/env python3
"""Artist-Index über alle gecachten Unterkarten → data/artist_index.sqlite
   key (normalisierter Name) → slug, rang, Originalname   (bestes Genre pro Artist)
Wird vom Server für /api/locate genutzt (eigene Lieblingslieder auf der Karte finden). SQLite statt JSON,
damit der Server nicht 500 MB RAM für das Nachschlagen braucht."""
import json
import os
import sqlite3

import favorites as F

OUT = os.path.join(F.ROOT, "data", "artist_index.sqlite")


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
    if os.path.exists(OUT):
        os.remove(OUT)
    db = sqlite3.connect(OUT)
    db.execute("CREATE TABLE artists (key TEXT PRIMARY KEY, slug TEXT, rank INTEGER, name TEXT)")
    db.executemany("INSERT INTO artists VALUES (?,?,?,?)", ((k, v[0], v[1], v[2]) for k, v in out.items()))
    db.commit(); db.execute("VACUUM"); db.close()
    print("Index: %d Genres, %d Einträge → %s (%.1f MB)" % (nfiles, len(out), OUT, os.path.getsize(OUT) / 1e6))


if __name__ == "__main__":
    main()
