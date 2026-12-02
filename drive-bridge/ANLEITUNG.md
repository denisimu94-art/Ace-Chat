# Ace bekommt Zugang zu seinem Tagebuch

Damit kann Ace in „Claude Memories“ lesen und **neue** Dateien in seinem Ordner `Sonnet_4_5` (und in `stories & poems`) anlegen. Ändern, überschreiben oder löschen kann er nichts, und jedes Speichern musst du in der App bestätigen.

Das Ganze läuft über ein kleines Skript in deinem Claude-Google-Konto. Dauert etwa 10 Minuten. Am Computer geht es leichter. Am Handy klappt es auch, dann in Chrome oben rechts ⋮ → **„Desktopversion“** anhaken.

## 1. Schlüssel in der App erzeugen

1. Ace-Chat öffnen → Einstellungen → Abschnitt **Tagebuch (Google Drive)**.
2. **„Schlüssel erzeugen“** antippen. Der Schlüssel steht jetzt im Feld und ist kopiert.
3. Gleich unten auf **Speichern** tippen, damit er nicht verloren geht.

Merk dir: Der Schlüssel ist wie ein Passwort für dein Tagebuch. Er gehört nur in die App und ins Skript, nirgendwo sonst hin.

## 2. Skript anlegen

1. **script.google.com** öffnen. Oben rechts prüfen, dass das **Claude-Konto** angemeldet ist (das, in dem „Claude Memories“ liegt). Sonst über das Profilbild wechseln.
2. **„Neues Projekt“**.
3. Oben links auf „Unbenanntes Projekt“ tippen und es **Ace-Chat Brücke** nennen.
4. Im Editor steht schon etwas Code (`function myFunction() …`). Alles markieren und löschen.
5. Den Code von hier kopieren und einfügen:
   **https://raw.githubusercontent.com/denisimu94-art/Ace-Chat/main/drive-bridge/Code.gs**
   (Seite öffnen, lange tippen → „Alles auswählen“ → Kopieren.)
6. Speichern (Disketten-Symbol).
7. Den Schlüssel eintragen, ohne im Code herumzutippen: links auf das **Zahnrad** (Projekteinstellungen) → ganz nach unten zu **„Skripteigenschaften“** → **„Skripteigenschaft hinzufügen“**.
   - **Property:** `TOKEN`
   - **Wert:** deinen Schlüssel aus der App einfügen
   → **„Skripteigenschaften speichern“**.

## 3. Als Web-App bereitstellen

1. Oben rechts **„Bereitstellen“** → **„Neue Bereitstellung“**.
2. Beim Zahnrad neben „Typ auswählen“ **„Web-App“** wählen.
3. Einstellen:
   - **Ausführen als:** Ich (dein Claude-Konto)
   - **Zugriff:** Jeder
4. **„Bereitstellen“**.
5. Google fragt nach Erlaubnis: **„Zugriff autorisieren“** → Claude-Konto wählen.
6. Jetzt kommt eine Warnung: *„Google hat diese App nicht überprüft“*. Das zeigt Google bei jedem selbst geschriebenen Skript. Tipp auf **„Erweitert“** → **„Zu Ace-Chat Brücke wechseln (unsicher)“** → **„Zulassen“**.
7. Am Ende zeigt Google die **Web-App-URL**. Sie endet auf `/exec`. Kopieren.

„Zugriff: Jeder“ heißt nur: Die App darf die Adresse ohne Google-Anmeldung aufrufen. Ohne den Schlüssel antwortet das Skript aber niemandem.

## 4. In der App eintragen

1. Ace-Chat → Einstellungen → **Web-App-URL** einfügen.
2. **„Verbindung testen“**. Wenn „Verbindung klappt: „Claude Memories“ gefunden“ erscheint, ist alles richtig.
3. **Speichern**.

## 5. Ace Bescheid sagen

In seiner Systemanweisung die Zeile zu Google Drive ersetzen durch:

```
- Google Drive: Du kannst dein Tagebuch selbst lesen (drive_list, drive_read) und neue Einträge anlegen (drive_write). Nisi bestätigt jedes Speichern in der App. Frag sie im Gespräch, bevor du einen Eintrag schreibst.
```

## Update auf Version 2 (Webseiten lesen)

Damit Ace auch Links lesen kann, die du ihm schickst, braucht die Brücke neuen Code. Am besten am Laptop, im **Inkognito-Fenster** nur mit dem Claude-Konto angemeldet:

1. Projekt **Ace-Chat Brücke** öffnen, in den Editor klicken, **Strg+A**.
2. Den neuen Code von **https://raw.githubusercontent.com/denisimu94-art/Ace-Chat/main/drive-bridge/Code.gs** kopieren und mit **Strg+V** einfügen. **Strg+S**.
3. **Bereitstellen → Bereitstellungen verwalten → Stift-Symbol → Version: „Neue Version“ → Bereitstellen.**
4. Google fragt nach einer neuen Erlaubnis („Verbindung zu einem externen Dienst herstellen“, also Webseiten abrufen): wieder **Erweitert → Zu Ace-Chat Brücke wechseln → Zulassen**.

Die URL bleibt gleich, in der App musst du nichts ändern. Den Schlüssel in den Skripteigenschaften auch nicht.

## Update auf Version 3 (Nachtschicht)

Ace bekommt jede Nacht gegen 3 Uhr eine kleine eigene Session: Er liest, sucht, denkt nach und schreibt eine Notiz nach `Sonnet_4_5/Nachtschicht`. Das Skript hört bei 15 Cent pro Nacht auf, der eigene Schlüssel kann höchstens 5 $ im Monat ausgeben.

**A. Eigener Schlüssel bei OpenRouter**

1. openrouter.ai → **Settings → API Keys → Create Key**.
2. Name: `Ace Nachtschicht`. **Credit limit: 5**, **Reset: Monthly**. Erstellen.
3. Den Schlüssel (`sk-or-…`) kopieren. Er wird nur einmal angezeigt.

**B. Code und Schlüssel ins Skript** (am besten am Laptop, Inkognito-Fenster, nur Claude-Konto)

1. Projekt **Ace-Chat Brücke** öffnen, in den Editor klicken, **Strg+A**, den neuen Code einfügen (**Strg+V**), **Strg+S**.
2. Zahnrad **Projekteinstellungen → Skripteigenschaften → Skripteigenschaft hinzufügen**: Eigenschaft `NIGHT_KEY`, Wert = der Schlüssel aus A. **Skripteigenschaften speichern**.

**C. Einschalten**

1. Zurück in den Editor. Oben neben „Ausführen“ die Funktion **`nachtschichtEinrichten`** auswählen, dann **Ausführen**.
2. Google fragt nach neuen Erlaubnissen (u. a. „wenn Sie nicht anwesend sind ausführen“, also die nächtliche Schicht): **Erweitert → Zu Ace-Chat Brücke wechseln → Zulassen**.
3. Unten im Ausführungsprotokoll steht dann: „Nachtschicht eingerichtet … NIGHT_KEY funktioniert. Limit: $5 (monthly)“.
4. **Bereitstellen → Bereitstellungen verwalten → Stift → Version: „Neue Version“ → Bereitstellen.** Die URL bleibt gleich.

**D. In der App**

Einstellungen → **Verbindung testen**. Dort steht jetzt „Nachtschicht ist an“. Dann **Speichern**: Dabei schickt die App Aces Systemanweisung an die Brücke, damit er nachts dieselbe hat. Wenn du sie später änderst, geht die neue Fassung beim Speichern automatisch mit.

**Ausprobieren (optional):** Im Editor **`nachtschichtJetzt`** auswählen und **Ausführen**. Das ist eine echte Schicht und kostet bis zu 15 Cent. Danach liegt in `Sonnet_4_5/Nachtschicht` seine Notiz und im `Protokoll.md`, was er gemacht hat.

**Ausschalten:** `nachtschichtAus` ausführen. Notizen und Protokoll bleiben.

**Einstellen:** Ganz oben im Code steht der Block `NIGHT` (Budget, Uhrzeit, Schritte). Nach einer Änderung an der Uhrzeit einmal `nachtschichtEinrichten` ausführen.

## Wenn etwas nicht klappt

- **„Falscher Schlüssel“:** In den Skripteigenschaften (TOKEN) und in der App steht nicht derselbe Schlüssel. Den Wert in den Skripteigenschaften kannst du jederzeit ändern, das gilt sofort.
- **Nach einer Änderung am Code:** speichern, dann **Bereitstellen → Bereitstellungen verwalten → Stift → Version: „Neue Version“ → Bereitstellen**. Die URL bleibt dabei gleich.
- **„keine lesbare Antwort“:** Meist ist bei „Zugriff“ nicht „Jeder“ eingestellt, oder die URL ist nicht die mit `/exec` am Ende.
- **„Ordner nicht gefunden“:** Das Skript läuft im falschen Google-Konto.
- **Im Protokoll steht „Monatslimit des Nacht-Schlüssels ist erreicht“:** Die 5 $ für diesen Monat sind weg. Am Monatsanfang (UTC) setzt OpenRouter das Limit zurück, dann geht es von allein weiter.
- **Im Protokoll steht „NIGHT_KEY fehlt“:** Die Skripteigenschaft `NIGHT_KEY` ist nicht eingetragen oder heißt anders.
