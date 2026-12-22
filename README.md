# yt-gemini-summary

Ein Tampermonkey-Skript für YouTube: An jedem Video gibt es einen **✦ Gemini**-Button.
Ein Klick holt das Transkript des Videos und öffnet Gemini in einem **Hintergrund-Tab**.
Dort schickt das Skript den Prompt automatisch ab: Gemini fasst das Video ausführlich
zusammen und ordnet es kritisch ein. Ziel: 5 Minuten lesen statt 25 Minuten zuhören.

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
* Nach dem Klick dreht sich das Symbol, bis das Transkript geladen ist (meist 1–3 s).
  Danach öffnet sich der Gemini-Tab im Hintergrund und unten links erscheint eine
  kurze Meldung. Du kannst auf YouTube weiterklicken und mehrere Videos nacheinander
  anstoßen.
* ✓ = mit Transkript gesendet, ⚠ = ohne Transkript (nur Link, Gemini wertet das Video
  dann selbst aus), ✕ = Fehler (Details in der Browser-Konsole, Filter `yt-gemini`).

## Prompt anpassen

Der Prompt steht ganz oben im Skript (`const PROMPT = …`). Standard:

1. Ausführliche Zusammenfassung, gegliedert nach den Themenabschnitten des Videos, mit
   konkreten Argumenten, Zahlen und Beispielen. Etwa 5 Minuten Lesezeit.
2. Danach eine knappe kritische Einordnung: belegt oder behauptet, wer spricht mit
   welchem Interesse, was fehlt, Vertrauenswürdigkeit.
3. Antwort auf Deutsch.

Danach folgen Titel, Kanal, Link, Länge und das Transkript.

## So funktioniert's

**Transkript** – drei Wege, in dieser Reihenfolge:

1. YouTubes interne Transkript-Schnittstelle (`youtubei/v1/get_transcript`), dieselbe,
   die auch das Transkript-Panel nutzt. Läuft mit deiner YouTube-Anmeldung.
2. Die klassische Untertitel-Datei (`timedtext`). Die braucht seit 2025 oft ein PO-Token
   und liefert dann leer zurück. Deshalb ist sie nur der zweite Weg.
3. Nur beim gerade laufenden Video: das Transkript-Panel öffnen und auslesen.

Für Videos aus der Seitenleiste lädt das Skript die Videoseite unsichtbar im
Hintergrund, es öffnet sich kein zusätzlicher Tab.

Sprache: Bevorzugt wird ein manuelles Transkript in der Originalsprache, sonst das
automatisch erzeugte. Das Transkript geht als Fließtext ohne Zeitstempel und ungekürzt
an Gemini. Wenn YouTube Kapitel liefert, stehen die Kapitelnamen als
`[Kapitel: …]`-Zeilen dazwischen. Das hilft Gemini bei der Gliederung.

**Übergabe an Gemini:** Gemini kennt keinen offiziellen Link mit vorausgefülltem
Prompt, und ein Transkript wäre dafür ohnehin zu lang. Das Skript legt den Prompt
deshalb im Tampermonkey-Speicher ab und öffnet `gemini.google.com/app#ytgs=<id>` im
Hintergrund. Auf der Gemini-Seite liest dasselbe Skript den Prompt aus, schreibt ihn ins
Eingabefeld und klickt auf Senden. Der Chat landet ganz normal in deinem
Gemini-Verlauf, mit dem Standard-Google-Konto.

## Wenn etwas nicht mehr geht

YouTube und Gemini ändern ihre Seiten regelmäßig. Typische Stellen im Skript:

* Button fehlt auf der Videoseite → Selektoren in `ensureWatchButton`
* ✦ fehlt auf Vorschaubildern → `thumbnailAnchor`
* immer ⚠ (kein Transkript) → `transcriptViaInnertube`
* Gemini-Tab bleibt leer oder sendet nicht → `EDITOR_SEL` / `SEND_SEL` in `geminiMain`

## Tests

```
node test/run-tests.js
```

Die Tests prüfen die Teile ohne Browser: JSON aus der YouTube-Seite lesen, Transkript
zerlegen, Spurwahl und Prompt.
