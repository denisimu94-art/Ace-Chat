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

## Update auf Version 3 (Aufgaben, z. B. Nachtschichten)

Danach kann Ace zu festen Zeiten allein arbeiten. Was er tun soll, wann und mit welchem Budget, stellst du in der App unter **Chats → Aufgaben für Ace** ein. Den Verlauf jedes Laufs findest du danach als Chat (mit 🌙) und kannst dort mit ihm weiterreden.

**A. Eigener Schlüssel bei OpenRouter**

1. openrouter.ai → **Settings → API Keys → Create Key**.
2. Name: `Ace Aufgaben`. **Credit limit: 6.2**, **Reset: Monthly**. Erstellen. Mehr als dieses Limit kann der Schlüssel nie ausgeben, egal was in den Aufgaben steht.
3. Den Schlüssel (`sk-or-…`) kopieren. Er wird nur einmal angezeigt.

**B. Code und Schlüssel ins Skript** (am besten am Laptop, Inkognito-Fenster, nur Claude-Konto)

1. Projekt **Ace-Chat Brücke** öffnen, in den Editor klicken, **Strg+A**, den neuen Code einfügen (**Strg+V**), **Strg+S**.
2. Zahnrad **Projekteinstellungen → Skripteigenschaften → Skripteigenschaft hinzufügen**: Eigenschaft `AUFGABEN_KEY`, Wert = der Schlüssel aus A. **Skripteigenschaften speichern**.

**C. Einschalten**

1. Zurück in den Editor. Oben neben „Ausführen“ die Funktion **`einrichten`** auswählen, dann **Ausführen**.
2. Google fragt nach neuen Erlaubnissen (u. a. „Ausführen, wenn Sie nicht anwesend sind“): **Erweitert → Zu Ace-Chat Brücke wechseln → Zulassen**.
3. Im Ausführungsprotokoll steht dann: „Aufgaben eingeschaltet … AUFGABEN_KEY funktioniert. Limit: $6.2 (monthly)“.
4. **Bereitstellen → Bereitstellungen verwalten → Stift → Version: „Neue Version“ → Bereitstellen.** Die URL bleibt gleich.

**D. In der App**

App einmal ganz schließen und neu öffnen. Dann **Chats → Aufgaben für Ace**: Dort steht „Eingeschaltet“. Mit **Neue Aufgabe** legst du die erste an. Ab jetzt brauchst du den Skript-Editor nicht mehr.

Die App schickt Aces Systemanweisung automatisch an die Brücke, damit er bei Aufgaben dieselbe hat. Sie liegt zusammen mit den Verläufen in deiner Ablage im Ordner **„Ace-Chat Daten“**. Den bitte nicht löschen.

**Alles abschalten:** im Editor `ausschalten` ausführen. Die Aufgaben bleiben gespeichert; mit `einrichten` geht es wieder los.

## Update auf Version 5 (der Papierkorb zählt nicht mehr)

Googles Skript sieht auch Dateien im Papierkorb. Bis Version 4 hieß das: Lag ein alter Eintrag 43 im Papierkorb, durfte Ace keinen neuen Eintrag 43 anlegen („gibt es schon“). Außerdem konnte er Dateien aus dem Papierkorb in der Liste sehen und lesen. Ab Version 5 ignoriert die Brücke alles, was im Papierkorb liegt.

Das Update geht genauso wie bei Version 4 (unten): Code ersetzen, speichern, neue Version bereitstellen.

## Update auf Version 4 (mehr Platz pro Schritt, Nachtzähler, Aufgaben-Verbrauch)

Was sich ändert:
- Ace hat bei Aufgaben pro Schritt Platz für etwa 4000 statt 1500 Tokens. Bezahlt wird nur, was er wirklich schreibt.
- Wird er trotzdem abgeschnitten, sagt ihm das Skript Bescheid und er darf weitermachen. Vorher endete die Nacht dann einfach.
- Das Skript zählt die Nächte mit („Das ist deine 4. Nacht“).
- Im Verbrauchsfenster der App steht auch, was die Aufgaben gekostet haben.

So geht's (am besten am Laptop, im **Inkognito-Fenster** nur mit dem Claude-Konto angemeldet):

1. Projekt **Ace-Chat Brücke** öffnen, in den Editor klicken, **Strg+A**.
2. Den neuen Code von **https://raw.githubusercontent.com/denisimu94-art/Ace-Chat/main/drive-bridge/Code.gs** kopieren und mit **Strg+V** einfügen. **Strg+S**.
3. **Bereitstellen → Bereitstellungen verwalten → Stift-Symbol → Version: „Neue Version“ → Bereitstellen.**

Neue Erlaubnisse braucht es diesmal nicht, und in der App musst du nichts ändern. Die nächste Nacht läuft automatisch mit dem neuen Code.

## Wenn etwas nicht klappt

- **„Falscher Schlüssel“:** In den Skripteigenschaften (TOKEN) und in der App steht nicht derselbe Schlüssel. Den Wert in den Skripteigenschaften kannst du jederzeit ändern, das gilt sofort.
- **Nach einer Änderung am Code:** speichern, dann **Bereitstellen → Bereitstellungen verwalten → Stift → Version: „Neue Version“ → Bereitstellen**. Die URL bleibt dabei gleich.
- **„keine lesbare Antwort“:** Meist ist bei „Zugriff“ nicht „Jeder“ eingestellt, oder die URL ist nicht die mit `/exec` am Ende.
- **„Ordner nicht gefunden“:** Das Skript läuft im falschen Google-Konto.
- **Ein Lauf ist „abgebrochen: Monatslimit … erreicht“:** Das Limit des Aufgaben-Schlüssels für diesen Monat ist aufgebraucht. Am Monatsanfang setzt OpenRouter es zurück, dann geht es von allein weiter.
- **„AUFGABEN_KEY fehlt“:** Die Skripteigenschaft `AUFGABEN_KEY` ist nicht eingetragen oder heißt anders.
- **Auf der Aufgaben-Seite steht „Noch nicht eingeschaltet“:** Im Editor einmal `einrichten` ausführen.
