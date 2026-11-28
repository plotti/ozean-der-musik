# Ozean der Musik – Every Noise at Once als Tauchfahrt

Eine andere Oberfläche für die Genre-Karte von **[Every Noise at Once](https://everynoise.com)**.

**Credit:** Die Karte, die Daten, die Genre-Taxonomie und die Idee stammen von
[Glenn McDonald](https://furia.com), der Every Noise at Once über Jahre bei Spotify gebaut und gepflegt hat
(Stand der Daten: 19. November 2023, 6291 Genres). Die Hauptkarte kommt aus dem Archiv
[quint-t/Every-Noise-at-Once](https://quint-t.github.io/Every-Noise-at-Once/), die Künstler-Unterkarten von
[everynoise.com](https://everynoise.com). Dieses Projekt ist nur ein Nachbau der Bedienung als antippbare
Tauchfahrt, mit der eigenen Musiksammlung als Overlay.

Live: https://ozean-der-musik.fly.dev/ · Code: https://github.com/plotti/ozean-der-musik

## Starten

    python3 server.py          # http://127.0.0.1:8871
    python3 server.py 9000     # anderer Port

Keine Abhängigkeiten ausser Python 3. Beim ersten Start wird die Hauptkarte
(`cache/engenremap.html`) geparst und nach `data/genres.json` geschrieben.

## Bedienung (Touch-first)

Grundregel: Tippen ist nie falsch. Alle Bedienelemente sind fingergross, Tastatur und Maus sind stille Extras.
Die drei Ebenen sind drei Tiefen: Oberfläche (hell, Lichtstrahlen), Mittelwasser, Tiefsee. Im Hintergrund ziehen
Fischschwärme vorbei, Blasen steigen auf; Ab- und Auftauchen sind ein Blasenstrom.

1. **Oberfläche** – die Karte ist in 12 Regionen geteilt (oben elektrisch, unten akustisch). Jede Kachel zeigt ihre
   Region als Punktwolke mit den prominentesten Genres. Tipp auf eine Kachel öffnet sie.
2. **Genre-Karte** – Wörter, die gross genug für einen Finger sind, leuchten; kleine sind gedimmt.
   Tipp auf ein leuchtendes Wort: es spielt sofort, unten erscheint eine Karte mit Beispielsong und dem Knopf
   **Abtauchen**. Tipp irgendwo sonst: die Karte kommt an dieser Stelle näher, bis die Wörter antippbar sind.
   Wischen verschiebt, Pinch zoomt. Weit herauszoomen führt zur Übersicht zurück.
3. **Künstler-Universum** – gleiches Prinzip mit den Künstlern des Genres. Die Musik läuft durch den Warp weiter.
   Unten eine wischbare Reihe mit den Nachbar-Genres; **Auftauchen** geht eine Ebene hoch.

Zurück: grosser Pfeil oben links, Breadcrumb, Esc oder Rechtsklick. Lupe oben rechts öffnet die Suche (`/` am Desktop).
Direkteinstieg per URL: `http://127.0.0.1:8871/#/dancepop`.

## Eigene Musik auf der Karte

    python3 scrape_all.py                       # einmalig: alle 6291 Unterkarten in den Cache (ca. 20 min, 180 MB)
    python3 favorites.py "My Deezer Library.csv"   # → data/favorites.json

Die CSV ist der Deezer-Export (Spalten `Track name`, `Artist name`, `Deezer - id`, …). Jeder Artist wird gegen
alle Künstler-Unterkarten gematcht (Name normalisiert, bei "A feat. B" auch nur A). Als Haupt-Genre gilt das
spezifischste Genre, in dem der Artist vorkommt. Die Lieder erscheinen als **rosa Punkte** um das Genre-Label,
in den Kacheln der Oberfläche als rosa Schimmer, und im Künstler-Universum leuchten die eigenen Artists rosa.
Tipp auf einen rosa Punkt zeigt den Artist mit seinen Liedern und spielt sie nacheinander an (30-s-Previews
über die Deezer-API, vom Server per Redirect durchgereicht).

## Deezer-Modus (optional, Feature-Flag)

Ein Panel mit den eigenen Deezer-Herzen, Tipp auf ein Lied springt zur Stelle im Ozean, und ein Herz-Knopf
auf der Karte speichert den gerade gehörten Beispielsong in die Deezer-Herzen. Braucht eine eigene Deezer-App:

1. Auf https://developers.deezer.com/myapps eine App anlegen. Redirect-URL: `http://127.0.0.1:8871/deezer/callback`
   (für die Live-App zusätzlich `https://ozean-der-musik.fly.dev/deezer/callback`).
2. Index für alle Künstlernamen bauen (einmalig, braucht den vollen Cache): `python3 build_index.py`
3. Server mit App-Daten und einem selbst gewählten Schlüssel starten:

       DEEZER_APP_ID=… DEEZER_APP_SECRET=… DEEZER_KEY=meinschluessel python3 server.py

4. App mit `http://127.0.0.1:8871/?deezer=meinschluessel` öffnen. Der Schlüssel wird im Browser gemerkt,
   oben erscheint ein Herz. Im Panel „Mit Deezer verbinden" drücken, der OAuth-Login läuft über Deezer,
   das Token landet in `data/deezer_token.json`.

Ohne gültigen Schlüssel sind alle Deezer-Routen gesperrt, die Live-App bleibt also für andere unverändert.
Auf Fly.io: `fly secrets set DEEZER_APP_ID=… DEEZER_APP_SECRET=… DEEZER_KEY=…`, nach jedem Deploy neu verbinden.

## Deployment (Fly.io)

Der Genre-Cache und `data/favorites.json` werden ins Docker-Image gebacken, also vorher `scrape_all.py`
und `favorites.py` laufen lassen. Dann:

    fly deploy --remote-only --ha=false

## Daten

- `/api/genres` – alle Genres (Position, Farbe, Grösse, Preview-URL, Spotify-Track-ID, Beispiel).
- `/api/favorites` – die verortete eigene Sammlung (falls `data/favorites.json` existiert).
- `/api/deezer/<id>.mp3` – Redirect auf die Deezer-Preview eines Tracks.
- `/api/genre/<slug>` – Künstler + Nachbarn + Gegenpol eines Genres. Wird bei Bedarf von everynoise.com
  geholt, geparst und in `cache/genres/<slug>.json` abgelegt (danach offline verfügbar).

Preview-URLs zeigen auf `p.scdn.co`; sie funktionieren noch, Spotify kann sie aber jederzeit abschalten.
