/**
 * Schnittstelle für Zusätze (ADR-0010).
 *
 * Ein Zusatz verbindet Votura mit einem anderen Programm — etwa einer
 * Mitgliederverwaltung, die Versammlungen vorbereitet und Ergebnisse
 * übernimmt. Votura selbst kennt keinen bestimmten Zusatz und braucht keinen:
 * Ohne Zusatz läuft alles wie bisher, Austauschdateien gehen dann über den
 * Datenträger.
 *
 * **Grenzen, die diese Schnittstelle zieht:**
 *
 * - Ein Zusatz wird beim Bauen eingefügt (`eingebaut.ts`), nie zur Laufzeit
 *   von der Platte oder aus dem Netz nachgeladen.
 * - Er bekommt nur die `KernApi` — keinen Zugriff auf Datenbank, IPC,
 *   Fenster oder Dienste. Was er liefert, prüft und schreibt der Kern.
 * - Er hört einen festen Katalog von Ereignissen. Darin gibt es nichts zu
 *   Stimmabgabe, Stimmzettel-Ausgabe, Berechtigungen oder Urne — und kann es
 *   nicht geben, ohne dass der Wächter-Test anschlägt.
 *
 * `KERN_API_VERSION` folgt SemVer: Neue Felder heben die Nebenversion, Brüche
 * die Hauptversion. Ein Zusatz nennt in `kernApi`, was er braucht (`^1` bzw.
 * `^1.2`); passt es nicht, bleibt er aus und der Systemcheck sagt warum.
 */
import type { ErzeugteDatei, EinleseErgebnis } from '../austausch/dateien'
import type { WahlgangErgebnis } from '@shared/austausch'

export const KERN_API_VERSION = '1.0.0'

/**
 * Der Ereigniskatalog — vollständig und abschließend.
 *
 * Bewusst fehlt alles, was Rückschlüsse auf eine Stimmabgabe zuließe:
 * Ausgabe, Berechtigung, Stimmabgabe, Urne, Zwischenstände. Auch Ein- und
 * Auslass einzelner Personen gehören nicht hierher.
 */
export const ZUSATZ_EREIGNISSE = [
  /** Ein Redebeitrag wurde aufgerufen. */
  'aufruf',
  /** Die Versammlung hat die Redezeit eines Punktes geändert. */
  'redezeit.beschlossen',
  /** Eine Redefassung ist im Saal angekommen. */
  'fassung.angekommen',
  /** Das Ergebnis eines Wahlgangs wurde festgestellt und bestätigt. */
  'wahlgang.festgestellt',
  /** Über einen Antrag wurde entschieden. */
  'antrag.beschieden',
  /** Die Versammlung wurde geschlossen. */
  'versammlung.abgeschlossen',
  /** Die Personendaten der Versammlung wurden gelöscht, der Nachweis liegt vor. */
  'loeschnachweis.erstellt'
] as const

export type ZusatzEreignisArt = (typeof ZUSATZ_EREIGNISSE)[number]

export interface ZusatzEreignisse {
  aufruf: { versammlungRef: string; redebeitragRef: string; punktRef?: string }
  'redezeit.beschlossen': { versammlungRef: string; punktRef: string; minuten: number }
  'fassung.angekommen': { versammlungRef: string; redebeitragRef: string; fassung: number }
  'wahlgang.festgestellt': { versammlungRef: string; wahlgangRef: string; ergebnis: WahlgangErgebnis }
  'antrag.beschieden': { versammlungRef: string; antragRef: string; status: string; wahlgangRef?: string }
  'versammlung.abgeschlossen': { versammlungRef: string; abgeschlossenAm: string }
  'loeschnachweis.erstellt': { versammlungRef: string }
}

export type ZusatzEreignis = {
  [Art in ZusatzEreignisArt]: { art: Art; daten: Readonly<ZusatzEreignisse[Art]> }
}[ZusatzEreignisArt]

export interface ZusatzStatus {
  zustand: 'ok' | 'warn' | 'aus'
  /** Ein Satz für den Systemcheck, z. B. „Verbunden, Stand 10:54". */
  text: string
}

/** Was der Kern einem Zusatz anbietet — und nichts darüber hinaus. */
export interface KernApi {
  readonly version: string
  /** Versammlungsdatei prüfen und anlegen; dieselben Prüfungen wie beim Laden vom Datenträger. */
  versammlungsdateiEinlesen(datei: Uint8Array): EinleseErgebnis
  /** Ergebnisdatei der Versammlung mit dieser Kennung, unterschrieben und verschlüsselt. */
  ergebnisdateiErzeugen(versammlungRef: string): ErzeugteDatei
  /** Diesen Rechner für eine Versammlung anmelden; liefert nur öffentliche Schlüssel. */
  geraetAnmelden(versammlungRef: string): { schluessel: string; schluesselId: string }
  /** Zustand für Systemcheck und Kopfzeile. */
  statusMelden(status: ZusatzStatus): void
}

/** Liefert Austauschdateien, etwa von einem Server oder aus einem Ordner. */
export interface Importquelle {
  bezeichnung: string
  holen(): Promise<Uint8Array | null>
}

/** Nimmt Ergebnisdateien entgegen. */
export interface Exportziel {
  bezeichnung: string
  abgeben(datei: ErzeugteDatei): Promise<void>
}

/** Ordnet einen gescannten Code einem Teilnehmer zu — über dessen fremde Kennung. */
export interface Ausweispruefer {
  pruefen(code: string, versammlungRef: string): Promise<{ teilnehmerRef: string } | null>
}

/** Liefert Redefassungen zu einem Redebeitrag. */
export interface Redequelle {
  fassungen(redebeitragRef: string): Promise<{ fassung: number; markdown: string; freigegebenAm: string }[]>
}

export interface Zusatz {
  /** Eindeutiger Name, Kleinbuchstaben, Ziffern und Bindestrich. */
  name: string
  /** Anzeigename im Systemcheck. */
  bezeichnung: string
  version: string
  /** Welche Kern-Schnittstelle gebraucht wird, z. B. `^1`. */
  kernApi: string
  starten?(kern: KernApi): void | Promise<void>
  beenden?(): void | Promise<void>
  importquelle?: Importquelle
  exportziel?: Exportziel
  ausweispruefer?: Ausweispruefer
  redequelle?: Redequelle
  /** Ereignisse aus dem Katalog; Fehler darin halten den Kern nicht auf. */
  ereignis?(ereignis: ZusatzEreignis): void
}
