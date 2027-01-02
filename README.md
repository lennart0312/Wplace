# Steve Marble

Template-Overlay-Userscript für [wplace.live](https://wplace.live).
Fork von [Steve Marble](https://github.com/Veloo02/Wplace) (Veloo02), das auf [Skirk Marble](https://github.com/Seris0/Wplace-SkirkMarble) (Seris0) basiert, das wiederum ein Fork von Blue Marble (SwingTheVine) ist. Lizenz: MPL-2.0 (siehe `LICENSE.txt`).

## Installation

1. Tampermonkey (oder Violentmonkey) installieren
2. `dist/SteveMarble.user.js` öffnen → „Raw“ → installieren
   (Update-URL zeigt auf `main` dieses Repos)
3. Alte Skirk Marble / Blue Marble Scripts deaktivieren

## Änderungen gegenüber Skirk Marble

| # | Was | Wo |
|---|-----|----|
| 1 | **Color Picker gefixt** – wplace lädt beim Picken das Tile neu und liest den Pixel daraus. Das Script hat jedes Bild abgefangen und das 3×-Overlay geliefert → falsche Farben. Jetzt werden nur noch die Karten-Tiles von maplibre verändert. Neu: An Template-Pixeln liefert die Pipette die Template-Farbe (abschaltbar unter 🧰 → Anzeige). | `main.js` (fetch-Hook) |
| 2 | **Error Map gefixt** – Buttons hingen an einer alten wplace-CSS-Klasse und wurden nie angezeigt. Jetzt ein Schalter oben im 🧰-Panel (links unten auf der Karte), der 🧰-Button ist grün/rot, solange sie an ist. An/aus: Grün = richtig, Rot = falsch oder nicht gesetzt (das Template selbst wird dann ausgeblendet). Die Error-Map prüft immer das ganze Template, auch Farben, die im Color Filter ausgeschaltet sind. | `main.js`, `templateManager.js` |
| 3 | **Crosshair (Custom Size) gefixt** – lange Arme wurden überall dort weggelassen, wo schon Pixel lagen, und am Template-Rand abgeschnitten. Jetzt immer sichtbar (stoppen nur an anderen Template-Punkten). Einstellungen werden 1× pro Tile statt 1× pro Pixel gelesen (schneller). | `templateManager.js` |
| 4 | **Color Filter: „0 Left“ ausblenden** – Button „🙈 0 Left“ neben „Sort by“ (auch in der Kompakt-Liste und unter 🧰 → Anzeige). | `steveTools.js` |
| 5 | **Pixel Finder** – 🧰 → Pixel Finder: alle Farben mit weniger als N (Standard 10) Pixeln left, eine Zeile pro Farbe. Die Nadel springt reihum zum nächsten Pixel, ein Klick auf die Zeile klappt alle Pixel zum Anklicken auf. | `steveTools.js` |
| 6 | **Falsche Pixel ausblenden** – 🧰 → Anzeige: Pixel mit falscher Farbe innerhalb des Templates abdunkeln (Slider) oder ganz ausblenden. | `templateManager.js` |
| 7 | **Neue falsche Pixel erkennen** – 🧰 → Änderungen: jedes neu geladene Tile wird mit der vorherigen Version verglichen. Zeigt wo, wie viele, von wem (Ich / anderer Spieler, Name per Klick auf das Personen-Symbol nachschlagen) und wann. Der 🧰-Button bekommt einen roten Ring bei neuen Problemen. Problem-Pixel bleiben gespeichert (auch nach Neuladen), bis sie wieder richtig sind. Beim Öffnen der Seite werden alle Template-Tiles mit dem zuletzt gesehenen Stand verglichen (🌙 = passiert, während die Seite zu war). | `pixelTracker.js` |
| 8 | **Full Charge Datum** – zusätzlich z. B. `📅 Fr. 18.12.2026 09:17 Uhr (2089/10112)`; ab 24 Stunden zeigt der Countdown Tage, z. B. `1d 16h 25m 12s` | `apiManager.js` |
| 9 | **Fertig-Schätzung** – direkt in der Box „Template Progress“: Spieleranzahl 1–20, Ziel-% und Knopf „🏳️ +10%“ (Flaggen-Bonus, blau gefüllt = an) in einer Zeile → Datum und Uhrzeit, darunter „in N Tagen“ (1 Pixel / 30 s pro Spieler, ohne Limit; mit Flagge kommen 10% der gesetzten Pixel als Ladungen zurück → ×1/0,9). | `main.js` |
| 10 | **Template direkt auf der Karte platzieren** – „Upload Template“ legt das Bild auf die Karte: verschieben, an den Ecken skalieren (Seitenverhältnis gesperrt oder frei) und live in wplace-Farben umrechnen. Palette (alle / freigeschaltete / kostenlose Farben), Farbanpassung, Dithering und weiche oder scharfe Skalierung sind einstellbar, ein externer Farbkonverter ist nicht mehr nötig. Pfeiltasten verschieben um 1 Pixel (Shift: 10), Größe und Koordinaten lassen sich auch eintippen. Fertige Bilder (nur wplace-Farben, endgültige Größe) werden erkannt und 1:1 übernommen: ein Bildpunkt = ein Pixel, ohne Skalierung, Dithering oder Farbänderung. | `templateEditor.js`, `colorConverter.js` |
| 11 | **Home-Knopf** – springt zu einem gespeicherten Ort. Beim ersten Klick legst du ihn fest (Koordinaten eintippen, aktuelle Ansicht oder angeklickter Pixel), mit ✏️ änderst du ihn. Er bleibt nach Neuladen und Updates erhalten. | `homeButton.js` |
| 12 | **Droplets umgerechnet** – hinter den Droplets steht, wie viele Pixel sie als Paint Charges ergeben (500 Droplets = 30), z. B. `→ 40.800 pixels`. Der kleine Pfeil-Knopf daneben schaltet auf Max. Charges um (500 Droplets = 5). Nach dem Neuladen gelten wieder Paint Charges. | `apiManager.js` |
| – | **Panel aufgeräumt** – Ortssuche, Screenshot und „Clear All Storage“ sind entfallen, der Template-Import liegt jetzt unter „Manage“. „Create“ und 🎨 sind entfallen, das erledigt „Upload Template“. Wird die Karte nicht gefunden, legt der Upload das Bild nach Rückfrage an den eingetragenen Koordinaten an. Die Pause der Template-Anzeige liegt unter 🧰 → Anzeige, ein ⏸ am 🧰-Button zeigt, dass sie aktiv ist. | `main.js`, `steveTools.js` |
| – | **Panel kompakter** – Abschnitte (Information, Coordinates, Template, Template Progress, Status) per Klick auf die Überschrift mit ▾ / ▸ ein- und ausklappen (wird gespeichert). Beim eingeklappten „Template“ bleibt der Color-Filter-Button sichtbar. Panel-Größe 50–150 % per Regler unter 🧰 → Anzeige. | `panelLayout.js` |
| – | **Update-Button** – prüft beim Start und alle 30 Min., ob auf GitHub (`main`) eine neuere Version liegt. Dann erscheint unten im Panel der Hinweis „Version X verfügbar · Installieren“ und am Logo ein blauer Punkt (öffnet die Tampermonkey-Update-Seite). Manuell: 🧰 → Anzeige → Version → „Nach Updates suchen“. | `updateChecker.js` |
| – | Umbenannt zu **Steve Marble**, eigenes Pixel-Icon (`dist/assets/SteveMarble.png`), CSS wird ins Script eingebettet (kein externer `@resource` mehr). | |

### Hinweise

- Pixel Finder und Änderungs-Log kennen nur Tiles, die seit dem Laden der Seite angezeigt wurden. Einmal über das ganze Template scrollen.
- Änderungen, während die Seite zu ist, werden beim nächsten Öffnen erkannt (Vergleich mit dem im Browser gespeicherten Tile-Stand). Die genaue Uhrzeit ist dann nicht bekannt, nur der Zeitraum. Beim allerersten Start gibt es noch keinen gespeicherten Stand.
- Ein genauer Zeitpunkt ist nur für eigene Pixel bekannt (Zeitpunkt der Mal-Anfrage). Bei fremden Pixeln wird die Zeit der Erkennung angezeigt (≈). Die Pixel-Info-API von wplace liefert den Namen, aber keinen Zeitstempel.

## Build

```bash
npm install
```

```bash
npm run build
```

Ergebnis: `dist/SteveMarble.user.js`
