# Every Noise at Once als Tauchfahrt: 6291 Genres zum Durchtippen, die eigene Musik als rosa Punkte

Wer [Every Noise at Once](https://everynoise.com) kennt, weiss, was ich meine: eine einzige Webseite mit 6291
Musikgenres, jedes als farbiges Wort irgendwo auf einer riesigen Fläche. Oben elektronisch, unten akustisch,
links dicht und atmosphärisch, rechts spitz und tanzbar. [Glenn McDonald](https://furia.com) hat das bei Spotify
über Jahre gebaut, bis Spotify Ende 2023 die API zugemacht hat und die Karte eingefroren ist. Auf GitHub liegt
[ein Archiv](https://quint-t.github.io/Every-Noise-at-Once/) mit dem Stand vom 19. November 2023, und die
Unterseiten pro Genre mit den Künstlern sind bis heute online.

Ich wollte zwei Dinge: diese Karte auf einem Tablet bedienbar machen, auch für ein Kind, und wissen, wo auf
dieser Karte eigentlich meine eigene Musik liegt. Herausgekommen ist
[ozean-der-musik.fly.dev](https://ozean-der-musik.fly.dev/), Code auf
[GitHub](https://github.com/plotti/ozean-der-musik). Die Geschichte hat eine Bedienungs-Hälfte und eine
Daten-Hälfte, und lustigerweise war in beiden der erste Ansatz falsch.

## Wo liegt das Problem mit der Originalkarte?

Die Karte ist 1610 Pixel breit und 22'683 Pixel hoch, ein Seitenverhältnis von eins zu vierzehn. Am Desktop
scrollt man da entspannt durch. Auf einem Tablet siehst du entweder einen winzigen Ausschnitt, oder die ganze
Karte als 64 Pixel schmalen Streifen, auf dem nichts mehr lesbar ist.

Mein erster Ansatz klang klug: Ich schneide die Karte in zwölf horizontale Bänder und zeige sie als Kacheln,
jede beschriftet mit ihren drei populärsten Genres. „pop · pop rap · trap", „rap · hip hop", „classical". Tipp
auf eine Kachel, sie wächst auf den Bildschirm, fertig. Das war im Grunde falsch, und zwar wegen der Karte
selbst: Sie ist horizontal nach Klangcharakter sortiert. Ein Band quer durch enthält links Metal, in der Mitte
Pop und Rock, rechts Hip Hop. Die Kachel hiess „rap · hip hop", weil die drei populärsten Genres zufällig rechts
lagen, und wer sie antippte, landete in einem Meer aus Metal. Das ist nicht richtig.

Die zweite Version ist näher am Original: die ganze Karte als Scroll-Fläche, so wie Glenn McDonald sie gebaut
hat, plus rechts eine Leiste mit 32 Hauptgenres von techno bis classical. Tipp darauf fliegt an die Stelle, und
die Leiste markiert mit, welches Genre gerade im Bild ist. Die 32 habe ich kuratiert statt nach Popularität
gewählt, sonst kämen fast alle aus dem oberen Drittel.

## Tippen ist nie falsch

Ich hatte das Ding zuerst gebaut, wie ich Dinge baue: Hover-Tooltips, Scrollrad zum Zoomen, Tastenkürzel,
14-Pixel-Schrift. Für mich funktionierte das 1A. Auf einem Touch-Display ist alles davon falsch. Es gibt keinen
Hover, ein Wort in 12 Pixeln trifft kein Finger, und wenn man daneben tippt, passiert nichts oder das Falsche.
Ein Kind gibt dir genau einen Versuch.

[HIER DEINE BEOBACHTUNG VOM TEST MIT DEN KINDERN: wer, was passiert ist, woran es gescheitert ist. Zwei, drei
Sätze.]

Die Regel, die am Ende übrig blieb, passt in einen Satz: **Tippen ist nie falsch.** Wörter, die zu klein für
einen Finger sind, werden gedimmt, und ein Tipp dorthin zoomt die Karte genau an dieser Stelle heran. Leuchtende
Wörter sind antippbar, getroffen wird das nächstgelegene im Umkreis von 36 Pixeln. Antippen heisst Hören: Das
Genre spielt sofort, unten erscheint eine Karte mit Beispielsong und einem einzigen grossen Knopf. Alles, was man
drücken kann, ist mindestens 44 Pixel gross.

Und die Metapher. Die erste Version war Weltraum, Warp-Effekt mit Lichtstreifen. Daraus wurde eine Tauchfahrt:
Die Karte ist das Mittelwasser, die Künstler eines Genres sind die Tiefsee, der Knopf heisst „Abtauchen", zurück
geht es mit „Auftauchen". Fischschwärme ziehen vorbei, Blasen steigen auf, jeder Tipp macht einen Blasenstoss.
Ich war skeptisch, ob das zu verspielt ist. Tatsächlich macht die Metapher die Navigation erklärbar, ohne dass
man ein Wort sagen muss. Ein Detail, das ich mag: Wechselt man in der Tiefsee zu einem Nachbar-Genre, gleitet das
Bild verwischt in die Richtung, in der das Nachbargenre auf der grossen Karte liegt. Man behält die Orientierung,
obwohl man die Karte nicht sieht.

## Die eigentliche Challenge: Wo liegt meine Musik?

Jetzt zur Daten-Hälfte. Ich habe bei Deezer 1913 Lieblingslieder von 1159 Artists, exportiert als CSV über
TuneMyMusic. Die Frage klingt einfach: Zu welchem Genre gehört jeder dieser Artists, damit ich ihn als Punkt auf
die Karte setzen kann?

Tja, wo kriegt man das her? Die Spotify-API liefert seit dem grossen Kahlschlag Ende 2024 praktisch keine
brauchbaren Genres pro Artist mehr. Deezer kennt nur grobe Kategorien wie „Pop" oder „Rock". Every Noise hatte
eine Artist-Suche, aber alles, was dort ein CGI-Skript ist, steckt heute hinter Cloudflare und liefert einen
403. Übrig bleiben die statischen Unterseiten: eine HTML-Datei pro Genre mit den rund 200 wichtigsten Künstlern.

Das heisst, der einzige Weg ist, alle 6291 Unterseiten zu holen und daraus einen Index zu bauen. Gezippt sind das
29 Kilobyte pro Seite, mit vier parallelen Workern war das Ganze in 713 Sekunden durch, 212 Megabyte JSON auf der
Platte, null Fehler. Der Index hat am Ende 447'729 verschiedene Artist-Namen. Das zeigt, wie tief diese Karte
eigentlich geht.

Dann das Matching. Der einfache Teil ist Namen normalisieren. Der unangenehme Teil sind die Fälle, die man erst in der Liste der Nichttreffer sieht. „Run DMC"
heisst bei Every Noise „Run–D.M.C.", „Fat Boy Slim" ist „Fatboy Slim", bei „Andrea Bocelli and Sarah Brightman"
muss der zweite Name weg. Ein zweiter Index mit zusammengezogenen Schlüsseln („rundmc") und ein Split bei
„feat.", „&" und „and" brachten gut fünfzig Artists zusätzlich.

Die Frage, die mich am längsten beschäftigt hat, war eine andere: Ein Artist kommt in mehreren Genres vor,
Bonobo etwa in „jazztronica", „nu jazz", „trip hop", „instrumental hip hop", „electronica" und „downtempo". Jeder
dieser Punkte wäre richtig. Aber auf der Karte darf er nur einmal stehen, und die Wahl entscheidet, ob die rosa
Punkte am Ende ein Bild ergeben oder Rauschen.

Mein erster Ansatz war „das spezifischste Genre", also das, das auf der Hauptkarte am kleinsten gezeichnet ist.
Je kleiner, desto genauer, dachte ich. Reinhard Mey landete damit bei „ostrock", und das ist, ehrlich gesagt, ein
ziemlich guter Ort für ihn: ein kleines, präzises Genre, in dem er vorne steht. Das Problem waren die anderen.
Spezifisch heisst auf dieser Karte oft nur: ein Nischen-Genre mit zweihundert Künstlern, in dem der Name an
Position 150 irgendwo mitläuft. Queen landete so bei „mecha", einem Anime-Genre, auf Rang 178. The Prodigy bei
„contemporary gospel" auf Rang 174. Das ist natürlich jeweils ein anderer Artist, der zufällig gleich heisst, und
genau das passiert, wenn man das kleinste Genre nimmt: Das kleinste Genre, in dem ein Name auftaucht, ist
meistens das mit der Namensgleichheit. Bei 72 meiner 1031 Artists liegen die beiden Regeln auseinander, und in
dieser Liste stehen vor allem kurze Namen: Train, Bush, Yes, Love, The Game.

Der zweite Ansatz nimmt das Genre, in dem der Artist am weitesten vorne steht, also dort, wo er am wichtigsten
ist, und erst bei Gleichstand das spezifischere. Damit landet Seeed bei „german reggae" auf Platz 1 statt bei
„german pop" auf Platz 32, Kraftklub bei „german indie" auf Platz 0, Grossstadtgeflüster bei „elektropunk", Jack
Johnson bei „neo mellow". Das ist alles gut. Und Reinhard Mey landet bei „kabarett", Platz 2, vor „ostrock" auf
Platz 3. Das ist, ehrlich gesagt, ziemlich schlecht. Mey ist kein Kabarettist, und „ostrock" wäre der bessere
Punkt gewesen.

Das heisst, beide Regeln haben Fälle, in denen sie danebenliegen, und ich habe mich für die entschieden, die bei
der Mehrheit meiner Stichprobe besser aussah. Eine dritte Regel, die Mey und Queen gleichzeitig richtig setzt, habe
ich nicht gefunden. Vermutlich gibt es sie nicht, weil die Rangfolge innerhalb eines Genres bei Every
Noise aus Hörerzahlen kommt und nicht aus Zugehörigkeit. Ein Kabarett-Hörer, der nebenbei Mey hört, zählt dort
genauso wie einer, der nur Mey hört.

| | |
|---|---|
| Lieder in der CSV | 1913 |
| Artists | 1159 |
| Artists im Katalog gefunden | 1031 (89 %) |
| Lieder verortet | 1755 |
| Genres, in denen meine Musik liegt | 608 von 6291 |

## Der Umweg über das falsche Profil

Ein Detail, das mich zwei Stunden gekostet hat und das ich erzähle, weil es typisch ist. Ich wollte die Herzen
live aus Deezer lesen statt aus einer CSV. Deezer nimmt derzeit keine neuen Entwickler-Apps an, also blieb der
Weg, den auch Tools wie deemix gehen: die interne Schnittstelle der Website, authentifiziert über das
Sitzungs-Cookie. Inoffiziell, aber es läuft nur auf meinem eigenen Server mit meinem eigenen Konto.

Und lustigerweise kamen 700 Herzen zurück statt 1913, und nur 64 davon standen in meiner CSV. Zwei komplett
verschiedene Sammlungen. Die Erklärung: Wir haben ein Familienabo, und das Cookie gehörte zum Hauptprofil, meine
Musik liegt aber im Unterprofil. Ein Familien-Hauptkonto darf die Herzen der Unterprofile lesen, aber nicht
verändern, und keiner der naheliegenden Aufrufe liess sich auf ein anderes Profil umbiegen. Am Ende war es ein
einziges Cookie namens `account_id` mit der Profil-ID, das die Sitzung umschaltet. Hätte ich vorher in die
Cookie-Liste geschaut statt die API durchzuprobieren, wäre es eine Viertelstunde gewesen.

## Für alle: Import im Browser und Verortung über Deezer-Nachbarn

Weil die Seite öffentlich ist, kann jeder seine eigenen Lieblingslieder drauflegen. TuneMyMusic exportiert aus
Deezer oder Spotify eine CSV, die lädt man im Panel hoch. Die Datei bleibt im Browser, im localStorage, an den
Server gehen nur die Artist-Namen zur Verortung. Danach liegen die eigenen Lieder als rosa Punkte im Ozean, die
eigenen Artists leuchten in der Tiefsee rosa, und jeder Titel hat einen Knopf, der ihn bei Spotify oder Deezer
öffnet.

Bleibt die Frage, was mit Artists passiert, die Every Noise gar nicht kennt. Bei mir waren das 128, meist
kleine Namen: Kai Lüftner, Icke & Er, Lucilectric. Dagegen hilft kein Matching. Was hilft, ist die öffentliche
Deezer-API: Sie liefert zu jedem Künstler eine Liste ähnlicher Künstler. Sind davon einige im Katalog, setze ich
den Unbekannten dorthin, wo die Mehrheit seiner Nachbarn liegt. Kai Lüftner landet bei „kindermusik", weil 16 von
20 Nachbarn dort liegen. Icke & Er bei „old school deutschrap", 20 von 20. Lucilectric bei „eurodance". Dasselbe
bietet die Suche an, wenn ein Name nicht im Katalog ist. Es ist nicht perfekt, aber für die Frage „wo ungefähr
liegt das" reicht es.

## Was nehme ich mit?

1. **Der erste Ansatz war beide Male plausibel und beide Male falsch.** Die Kacheln, weil ich die Karte nicht
   verstanden hatte. Das spezifischste Genre, weil ich die Stichprobe nicht angeschaut hatte. Beides hätte ich
   mit zehn Minuten Hinschauen vorher gewusst.
2. **Die Daten sind da, aber nicht dort, wo man sucht.** Keine API liefert heute Genres pro Artist in dieser
   Tiefe. 6291 statische HTML-Seiten tun es, und die Nachbarn eines Künstlers verraten sein Genre, auch wenn er
   selbst nirgends steht.
3. **Ein Kind ist der bessere Usability-Test als jede Heuristik.** Jede Vereinfachung, die ich für ein Kind
   gemacht habe, hat die App auch für mich besser gemacht.

Ich würde mein Geld darauf wetten, dass die Every-Noise-Daten noch ein paar Jahre die beste Genre-Karte bleiben,
die es gibt, obwohl sie seit 2023 niemand mehr pflegt. Und damit das klar ist: Die Karte, die Daten, die
Genre-Taxonomie, die Idee, das ist alles Glenn McDonalds Arbeit. Ich habe eine andere Oberfläche drumherum
gebaut. Wer das Original noch nie gesehen hat, sollte zuerst [dorthin](https://everynoise.com).

Der Code liegt auf GitHub unter [plotti/ozean-der-musik](https://github.com/plotti/ozean-der-musik). Ich bin
gespannt, wo eure Musik im Ozean liegt. Ich freue mich auf eure Kommentare und Anregungen!
