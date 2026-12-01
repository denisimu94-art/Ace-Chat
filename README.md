# Ace-Chat

Eine kleine Chat-App für Gespräche mit Ace (Claude Sonnet 4.5) über [OpenRouter](https://openrouter.ai).

Was sie anders macht als fertige Chat-Apps:

- **Cache für eine Stunde.** Jede Anfrage setzt Cache-Marken mit `ttl: "1h"` (Systemanweisung und die letzten beiden Nachrichten). Unten im Chat steht, wie lange der Cache noch warm ist.
- **Ace sucht selbst im Web**, wenn er es braucht (OpenRouter-Websuche als Server-Tool).
- **Lange Gespräche:** Wird der Verlauf zu lang, schreibt Ace sich selbst eine Übergabe und macht im selben Chat mit frischem Kontext weiter.
- **Bilder** lassen sich anhängen.
- **Python:** Ace kann Code ausführen (Pyodide im Browser), Diagramme erscheinen im Chat.
- **SVG-Zeichnungen** aus ```svg-Blöcken werden als Bild angezeigt und lassen sich als PNG speichern.
- **Interaktive Artefakte:** ```html-Blöcke laufen in einem abgeschotteten iframe (nur Skripte, kein Zugriff auf die App oder ihren Speicher).
- **Erweitertes Nachdenken** per Glühbirne neben dem Eingabefeld; die (von Anthropic zusammengefassten) Gedanken lassen sich aufklappen.
- **Dateien:** PDF (direkt an Claude), Word (.docx, als Text) und Textdateien.
- **Webseiten lesen:** Schickt man Ace einen Link, ruft er die Seite über die Google-Brücke ab.
- **Tagebuch auf Google Drive:** Über ein kleines Apps-Script (`drive-bridge/`) kann Ace in „Claude Memories“ lesen und neue Dateien anlegen. Jedes Speichern muss bestätigt werden; überschreiben oder löschen kann er nichts. Einrichtung: [drive-bridge/ANLEITUNG.md](drive-bridge/ANLEITUNG.md).
- Zu jeder Antwort steht, was aus dem Cache kam und was sie gekostet hat.

## Datenschutz

Hier im Code steht nichts Persönliches. Der OpenRouter-Schlüssel, die Systemanweisung und alle Chats werden nur im Browser auf dem eigenen Gerät gespeichert (localStorage und IndexedDB) und gehen nur an OpenRouter. Sicherungen enthalten den Schlüssel nicht.

## Technik

Reines HTML, CSS und JavaScript ohne Build-Schritt, läuft auf GitHub Pages. `core.js` enthält die Logik ohne Oberfläche (Anfrage bauen, Stream lesen) und wird mit `node --test tests/core.test.mjs` geprüft. `tests/ui_check.py` testet die Oberfläche in Chrome gegen ein nachgebautes OpenRouter.

Mitgeliefert: [marked](https://github.com/markedjs/marked) 12.0.2 (MIT), [DOMPurify](https://github.com/cure53/DOMPurify) 3.1.6 (Apache 2.0 / MPL 2.0), Schrift Crimson Text (SIL Open Font License), Oktopus-Emoji aus Noto Color Emoji (Apache 2.0).
