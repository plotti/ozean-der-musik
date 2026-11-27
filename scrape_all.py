#!/usr/bin/env python3
"""Holt alle Genre-Unterkarten von everynoise.com in den Cache (cache/genres/<slug>.json).
Wiederaufnehmbar: vorhandene Dateien werden übersprungen.

    python3 scrape_all.py [--workers 4]
"""
import argparse
import json
import os
import sys
import time
import urllib.error
from concurrent.futures import ThreadPoolExecutor, as_completed

import enao

ROOT = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(ROOT, "cache", "genres")
GENRES_JSON = os.path.join(ROOT, "data", "genres.json")


def fetch_one(slug):
    path = os.path.join(CACHE, slug + ".json")
    if os.path.exists(path):
        return slug, "cached"
    for attempt in range(5):
        try:
            doc = enao.fetch(enao.SUBMAP_URL.format(slug=slug), timeout=40)
            data = enao.parse_submap(doc, slug)
            tmp = path + ".tmp"
            with open(tmp, "w") as f:
                json.dump(data, f, separators=(",", ":"))
            os.replace(tmp, path)
            return slug, "ok %d" % len(data["artists"])
        except urllib.error.HTTPError as e:
            if e.code in (403, 429, 503):
                time.sleep(5 * (attempt + 1))
                continue
            return slug, "http %d" % e.code
        except Exception as e:  # noqa: BLE001
            time.sleep(2 * (attempt + 1))
            last = str(e)
    return slug, "failed: " + last


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    os.makedirs(CACHE, exist_ok=True)
    slugs = [g["s"] for g in json.load(open(GENRES_JSON))["genres"]]
    todo = [s for s in slugs if not os.path.exists(os.path.join(CACHE, s + ".json"))]
    print("Genres gesamt: %d, noch zu holen: %d" % (len(slugs), len(todo)), flush=True)
    t0 = time.time()
    done = 0
    errors = []
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futures = [ex.submit(fetch_one, s) for s in todo]
        for fut in as_completed(futures):
            slug, status = fut.result()
            done += 1
            if not status.startswith("ok") and status != "cached":
                errors.append((slug, status))
            if done % 100 == 0 or done == len(todo):
                el = time.time() - t0
                print("%d/%d  %.0fs  (%.1f/s)  Fehler: %d" % (done, len(todo), el, done / max(el, 1), len(errors)), flush=True)
    if errors:
        print("Fehlgeschlagen:", flush=True)
        for s, st in errors[:50]:
            print("  ", s, st)
    print("Fertig in %.0fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
