# yt-gemini-summary

Ein Tampermonkey-Skript für YouTube: An jedem Video gibt es einen **✦ Gemini**-Button.
Ein Klick öffnet Gemini in einem **Hintergrund-Tab** und schickt den Link zum Video mit
dem Prompt automatisch ab. Gemini sieht sich das Video selbst an, ordnet es ein und fasst
es zusammen. Ziel: höchstens 3 Minuten lesen statt 25 Minuten zuhören.

## Installation (Vivaldi + Tampermonkey)

1. In Vivaldi `vivaldi://extensions` öffnen → bei Tampermonkey auf **Details** →
   **„Nutzerskripte zulassen“** einschalten. Bei älteren Versionen stattdessen oben rechts
   den **Entwicklermodus** einschalten. Ohne diese Einstellung führt Tampermonkey keine
   Skripte aus.
2. Tampermonkey-Symbol → **Neues Skript erstellen**, den Inhalt komplett löschen und den
   Inhalt von [`yt-gemini-summary.user.js`](yt-gemini-summary.user.js) einfügen →
   **Speichern** (Strg+S).
3. YouTube neu laden. Bei **gemini.google.com** einmal angemeldet sein.

Das Repo ist privat, deshalb kann Tampermonkey das Skript nicht direkt per Link
installieren oder selbst aktualisieren. Für ein Update einfach die neue Version
wieder einfügen.

## Benutzung

* **Videoseite:** Der Button **✦ Gemini** steht in der Leiste unter dem Player, neben
  Teilen usw.
* **Vorschaubilder** (Seitenleiste, Startseite, Suche, Abos, Playlists): Fährt man mit
  der Maus darüber, erscheint oben links ein rundes **✦**. Shorts sind bewusst ausgenommen.
* Nach dem Klick öffnet sich der Gemini-Tab sofort im Hintergrund, und unten links
  erscheint eine kurze Meldung. Du kannst auf YouTube weiterklicken und mehrere Videos
  nacheinander anstoßen.
* ✓ = gesendet, ✕ = Fehler (Details in der Browser-Konsole, Filter `yt-gemini`).

## Prompt anpassen

Der Prompt steht ganz oben im Skript (`const PROMPT = …`). Standard, insgesamt höchstens
etwa 3 Minuten Lesezeit:

1. **Auf einen Blick:** ein Absatz mit Inhalt und Fazit. Passt der Titel zum Inhalt oder
   ist er Clickbait? Wie lautet die ehrliche Antwort auf das, was der Titel anreißt?
   Welche Schlüsse kann man ziehen? Danach kannst du entscheiden, ob du weiterliest.
2. **Einordnung:** Wer spricht bzw. wer steht hinter dem Kanal, welche Eigeninteressen
   gibt es (Sponsoring, Produkte, Affiliate, politische Richtung), was ist belegt und was
   nur behauptet, was ist einseitig?
3. **Ausführliche Zusammenfassung** nach Themenabschnitten.

Kann Gemini das Video nicht abrufen, soll es das sagen, statt zu raten. Mitgeschickt
werden der Titel (soweit auf der Seite lesbar) und der Link.

## So funktioniert's

Gemini kennt keinen offiziellen Link mit vorausgefülltem Prompt. Das Skript legt den
Prompt deshalb im Tampermonkey-Speicher ab und öffnet `gemini.google.com/app#ytgs=<id>`
im Hintergrund. Auf der Gemini-Seite liest dasselbe Skript den Prompt aus, schreibt ihn
ins Eingabefeld und klickt auf Senden. Der Chat landet ganz normal in deinem
Gemini-Verlauf, mit dem Standard-Google-Konto.

Ein Transkript wird bewusst nicht mitgeschickt. Gemini greift selbst auf YouTube-Videos
zu, und das Laden des Transkripts klappte wegen YouTubes Schutzmaßnahmen nicht
zuverlässig.

## Wenn etwas nicht mehr geht

YouTube und Gemini ändern ihre Seiten regelmäßig. Typische Stellen im Skript:

* Button fehlt auf der Videoseite → Selektoren in `ensureWatchButton`
* ✦ fehlt auf Vorschaubildern → `thumbnailAnchor`
* Gemini-Tab bleibt leer oder sendet nicht → `EDITOR_SEL` / `SEND_SEL` in `geminiMain`

## Tests

```
node test/run-tests.js
```

Die Tests prüfen die Teile ohne Browser: Prompt-Aufbau und das Erkennen von Video-Links.
