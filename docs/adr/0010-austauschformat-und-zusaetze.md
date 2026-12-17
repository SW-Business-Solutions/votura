# ADR-0010: Austauschformat, fremde Kennungen und Zusätze

**Status:** angenommen · **Datum:** 2026-12-17

## Kontext

Eine Versammlung wird selten in Votura vorbereitet. Wer einlädt, hat Teilnehmerkreis, Tagesordnung,
Bewerbungen und Anträge schon in einem anderen Programm — einer Mitgliederverwaltung, einer Tabelle,
einem Vereinsprogramm. Bisher heißt das: abtippen. Und nach der Versammlung dasselbe rückwärts, für
Protokoll, Ämter und Mitgliederliste.

Dabei fehlt Votura etwas Grundsätzliches: Es kennt nur eigene Kennungen. Ein Ergebnis ließe sich nur
über Namen zurückordnen, und Namen sind weder eindeutig noch beständig.

Zugleich darf nichts davon Votura abhängig machen. Votura läuft im Saal ohne Netz, auf einem Rechner,
der Wahlen durchführt. Jede Verbindung zu einem anderen Programm ist eine Einladung, genau das zu
gefährden.

## Entscheidung

### 1. Fremde Kennung an allem, was ausgetauscht wird

Versammlung, Teilnehmer, Tagesordnungspunkt, Antrag, Wahlgang und Bewerber bekommen eine Spalte
`external_ref` (Migration 16): ein undurchsichtiger Text bis 200 Zeichen, den Votura nur aufbewahrt und
zurückgibt, eindeutig je Versammlung. Leer bei allem, was im Saal entstand — das geht als
`votura:<uuid>` zurück. Der Redebeitrag bekommt seine Kennung, sobald es ihn als eigene Einheit gibt.

### 2. Zwei Dateien mit JSON-Schema

- **`votura.versammlung/1`** (hin): Versammlung mit Regelwerk, Teilnehmerkreis, Wahlgänge mit Bewerbern,
  Tagesordnung, Anträge.
- **`votura.ergebnis/1`** (zurück): Anwesenheit je Person nur als ja/nein, Nachmeldungen, Stand der
  Tagesordnung, bestätigte Ergebnisse als Summen mit Gewählten und Rangfolge, Stand der Anträge.

Die Schemas liegen in `src/shared/austausch-schema.ts` und als Dateien unter `docs/format/`. Geprüft
wird ohne fremde Bibliothek (`src/shared/schema-pruefung.ts`, nur die verwendeten Schlüsselwörter).

**Fassungen:** Eine andere Hauptversion wird mit Klartext abgelehnt („Diese Datei braucht eine neuere
Votura-Fassung"). Nebenversionen fügen nur Felder hinzu; unbekannte Felder werden übergangen und in der
Ergebnisdatei unter `nichtVerarbeitet` genannt — wer die Datei erzeugt hat, sieht, was nicht ankam.

**Was nie zurückgeht:** Stimmzettel, Urne, Berechtigungen, Ausgaben, Kartenzuweisungen, einzelne Ein-
und Auslässe, Zwischenstände. Zeiten nur auf die Minute, Listen nach Nummer und Name sortiert, nie nach
Zeitpunkt. Was zurückgeht, steht an genau einer Stelle (`ergebnisInhalt()`), und ein Test hält fest,
was dort nie erscheinen darf.

### 3. Signierte und verschlüsselte Hülle

Jede Datei (`.voturapaket`) reist in derselben Hülle `votura.paket/1`, gleich ob auf einem Stick oder
über eine Verbindung:

- **Kopf** (lesbar, aber unterschrieben): Format und Fassung, Paket-ID, Kennung der Versammlung,
  Folgenummer, Zeitpunkt auf die Minute, Gültigkeit, Löschfrist, SHA-256 des Inhalts, Kennungen von
  Absender und Empfänger, Verfahren.
- **Inhalt** verschlüsselt an genau einen Empfänger: kurzlebiges X25519-Paar, HKDF-SHA-256,
  AES-256-GCM, Kopf als zusätzlich authentifizierte Daten.
- **Signatur** Ed25519 über Kopf und Geheimtext. Votura prüft die Signatur eines vertrauten Absenders,
  **bevor** es irgendetwas entschlüsselt.
- **Verfahren über Kennungen** im Kopf. Ein späterer Wechsel bekommt neue Kennungen; alte Dateien
  werden gelesen oder klar abgelehnt.

Alles mit `node:crypto` — keine neue Abhängigkeit.

### 4. Vertraute Herausgeber und Geräteschlüssel

- **Herausgeber** werden von Hand eingetragen (`votura-schluessel:1:…`, als Text oder QR-Code), für alle
  Versammlungen oder nur eine. Ohne Eintrag öffnet Votura keine Datei.
- **Geräteschlüssel** entstehen je Versammlung auf dem Saalrechner („für diese Versammlung anmelden").
  An ihn verschlüsselt der Herausgeber; mit ihm unterschreibt Votura das Ergebnis.
- Beide Seiten zeigen eine **sechsstellige Sicherheitszahl** aus beiden Schlüsseln. Stimmt sie überein,
  hat niemand unterwegs einen Schlüssel getauscht.
- Der private Teil liegt nur versiegelt in der Datenbank — mit dem Schlüsselspeicher des Betriebssystems.
  Fehlt ein sicherer Speicher, bleibt er im Arbeitsspeicher (nach einem Neustart neu anmelden). Die
  Ablage ist austauschbar (`setzeSchluesselablage`). Nach der Versammlung wird der Schlüssel vernichtet.

### 5. Zusätze — eingebaut, abschaltbar, eng begrenzt

Ein Zusatz verbindet Votura mit einem bestimmten Programm. Votura kennt keinen und braucht keinen.

- **Eingefügt beim Bauen** (`src/main/zusatz/eingebaut.ts`, im öffentlichen Votura leer), angemeldet in
  der Startphase über `registerZusatz()`. Nie von der Platte oder aus dem Netz nachgeladen.
- **`kernApi`:** Der Zusatz nennt, welche Kern-Schnittstelle er braucht (`^1`). Passt sie nicht, bleibt
  er aus; der Systemcheck nennt den Grund, und der Weg über den Datenträger bleibt.
- **Abschaltbar** in den Einstellungen; abgeschaltet wird er gar nicht erst gestartet.
- **Kern-API** — genau fünf Einträge: Versammlungsdatei einlesen, Ergebnisdatei erzeugen, Rechner
  anmelden (nur öffentliche Schlüssel), Zustand melden, Fassung. Kein Zugriff auf Datenbank, Bedienung,
  Fenster oder Dienste.
- **Andockpunkte** des Zusatzes: Importquelle, Exportziel, Ausweisprüfer (Code → fremde Kennung; ob
  jemand eingelassen wird, entscheidet Votura), Redequelle.
- **Ereigniskatalog**, fest und abschließend: Aufruf, Redezeit beschlossen, Fassung angekommen, Wahlgang
  festgestellt, Antrag beschieden, Versammlung abgeschlossen, Löschnachweis erstellt. **Kein** Ereignis
  zu Ausgabe, Berechtigung, Stimmabgabe oder Urne. Zugestellt wird nach der Bedienhandlung, als Kopie;
  ein Fehler im Zusatz hält Votura nicht auf.

Ein Wächter-Test (`tests/zusatz.test.ts`) hält die Grenze fest: Katalog ohne Stimm-Ereignisse,
Schnittstelle und Austausch ohne Zugriff auf die Tabellen des Wahlgeheimnisses, keine Adresse im Code,
keine eingebauten Zusätze.

### 6. Ohne Zusatz und ohne Netz

Die Prüfstrecke führt unter Linux die Austausch- und Zusatztests in einem Netz-Namensraum ohne
Verbindung nach draußen aus, zusätzlich zum Starttest ohne Netz. Votura muss ohne jeden Zusatz
vollständig laufen; das ist keine Rückfallebene, sondern der Normalfall.

## Verworfen

- **Zusätze zur Laufzeit laden** (Ordner mit Erweiterungen): öffnet einen Weg für fremden Code auf
  einem Wahlrechner; eine Signaturprüfung für Erweiterungen wäre ein eigenes Sicherheitsprojekt.
- **Dauerhafter Zugangsschlüssel auf dem Saalrechner:** geht mit dem Rechner verloren und gilt über die
  Versammlung hinaus.
- **CSV als Austauschformat:** keine Struktur für Bewerber je Wahlgang, keine Fassungen, keine
  Signatur.
- **Fremde Kennung als Name + Nummer:** weder eindeutig noch beständig.
- **JSON-Schema-Bibliothek:** eine Laufzeit-Abhängigkeit für eine Handvoll Regeln.

## Folgen

- Eine vorbereitete Versammlung lässt sich mit einem eingetragenen Herausgeber laden — mit oder ohne
  Zusatz. Die Bedienoberfläche dafür (Herausgeber eintragen, Rechner anmelden, Datei laden und abgeben)
  folgt.
- Die Spalte `external_ref` kann Personenbezug haben (Kennung einer Person beim Herausgeber). Sie wird
  wie die übrigen Teilnehmerdaten behandelt.
- Schemaversion 16. Eine ältere Programmfassung öffnet die Datenbank danach nicht mehr (wie bei jeder
  Migration).
