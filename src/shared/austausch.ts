/**
 * Austauschformat für Versammlungen (ADR-0010).
 *
 * Votura nimmt eine vorbereitete Versammlung als Datei entgegen und gibt das
 * Ergebnis als Datei zurück. Beide Dateien folgen einem versionierten Format
 * mit JSON-Schema (`austausch-schema.ts`) und reisen in einer signierten und
 * verschlüsselten Hülle (`src/main/austausch/huelle.ts`). Welches Programm die
 * Versammlung vorbereitet, spielt keine Rolle: Jede Quelle, die das Format
 * erzeugt und deren Schlüssel eingetragen ist, wird gleich behandelt.
 *
 * Diese Datei bleibt frei von Node- und Electron-APIs.
 */

/** Hülle um jede Austauschdatei. */
export const HUELLE = 'votura.paket/1'

/** Dateiendung für Austauschdateien — online wie auf dem Datenträger dieselbe. */
export const DATEIENDUNG = '.voturapaket'

export const FORMAT_VERSAMMLUNG = 'votura.versammlung'
export const FORMAT_ERGEBNIS = 'votura.ergebnis'
export type Formatname = typeof FORMAT_VERSAMMLUNG | typeof FORMAT_ERGEBNIS

/**
 * Die Fassung, die diese Programmfassung schreibt, je Format.
 *
 * Die Hauptversion ändert sich nur bei Brüchen; eine Datei mit fremder
 * Hauptversion wird mit Klartext abgelehnt. Nebenversionen fügen nur Felder
 * hinzu — unbekannte Felder werden übergangen und im Ergebnis als „nicht
 * verarbeitet" gemeldet.
 */
export const FORMAT_FASSUNG: Record<Formatname, string> = {
  [FORMAT_VERSAMMLUNG]: '1.0',
  [FORMAT_ERGEBNIS]: '1.0'
}

/** Höchstlänge einer fremden Kennung. */
export const KENNUNG_MAX = 200

/** Vorsilbe für Kennungen von allem, was erst im Saal entstand. */
export const VOR_ORT_PRAEFIX = 'votura:'

/** Verfahren in der Hülle — über Kennungen austauschbar. */
export const VERFAHREN = {
  signatur: 'ed25519',
  schluessel: 'x25519-hkdf-sha256',
  inhalt: 'aes-256-gcm'
} as const

export interface Fassung {
  haupt: number
  neben: number
}

export function fassungLesen(text: unknown): Fassung | null {
  if (typeof text !== 'string') return null
  const treffer = /^(\d{1,4})\.(\d{1,4})$/.exec(text)
  if (!treffer) return null
  return { haupt: Number(treffer[1]), neben: Number(treffer[2]) }
}

/**
 * Darf diese Programmfassung eine Datei des Formats lesen?
 *
 * Gibt `null` zurück, wenn ja, sonst den Satz, den die Bedienung liest.
 */
export function fassungPruefen(format: string, fassung: unknown): string | null {
  if (format !== FORMAT_VERSAMMLUNG && format !== FORMAT_ERGEBNIS) {
    return `Diese Datei hat ein unbekanntes Format („${format.slice(0, 60)}"). Votura liest ${FORMAT_VERSAMMLUNG} und ${FORMAT_ERGEBNIS}.`
  }
  const gelesen = fassungLesen(fassung)
  if (!gelesen) return 'Die Datei nennt keine gültige Formatfassung.'
  const eigene = fassungLesen(FORMAT_FASSUNG[format])!
  if (gelesen.haupt > eigene.haupt) {
    return `Diese Datei braucht eine neuere Votura-Fassung (Format ${format}/${gelesen.haupt}). Bitte Votura aktualisieren.`
  }
  if (gelesen.haupt < eigene.haupt) {
    return `Diese Datei ist im veralteten Format ${format}/${gelesen.haupt}. Bitte beim Herausgeber eine Datei im Format ${format}/${eigene.haupt} anfordern.`
  }
  return null
}

/** Kopf einer Austauschdatei — liegt unverschlüsselt in der Hülle, ist aber unterschrieben. */
export interface PaketKopf {
  format: Formatname
  version: string
  /** Zufällige Kennung dieser Datei. */
  paketId: string
  /** Kennung der Versammlung beim Herausgeber. */
  versammlungRef: string
  /** Laufende Nummer je Versammlung und Richtung, beginnend bei 1. */
  seq: number
  erstelltAm: string
  /** Bis wann die Datei angenommen wird. */
  gueltigBis?: string
  /** Bis wann die Personendaten der Versammlung gelöscht sein sollen. */
  loeschenBis?: string
  /** `sha256:<hex>` über den kanonischen Klartext. */
  inhaltHash: string
  /** Schlüsselkennung des Unterzeichners. */
  absender: string
  /** Schlüsselkennung des Empfängers. */
  empfaenger: string
  verfahren: typeof VERFAHREN
}

/* --------------------------------------------- votura.versammlung / 1 */

export interface VersammlungsDatei {
  format: typeof FORMAT_VERSAMMLUNG
  version: string
  versammlung: {
    ref: string
    titel: string
    organisation: string
    /** Kurzcode für die Wahlgangkennung, 2 bis 12 Buchstaben/Ziffern. */
    kurzcode: string
    datum: string
    ort: string
    stimmberechtigte?: number
    regelwerk: { name: string; fassung: string; quelle?: string; stand: string }
  }
  teilnehmer: {
    ref: string
    nummer?: string
    nachname: string
    vorname: string
    gewicht: number
    stimmberechtigt: boolean
  }[]
  wahlgaenge: {
    ref: string
    titel: string
    /** Wahlzweck, siehe `PURPOSES`. */
    zweck: string
    /** Verfahren, siehe `PROCEDURES`. */
    verfahren: string
    plaetze: number
    hoechstStimmen: number | null
    positionen?: string[]
    bewerber: {
      ref: string
      vorname: string
      nachname: string
      anzeigename: string
      /** Index in `positionen` bei verbundenen Einzelwahlen. */
      position?: number
      quotengruppe?: string
    }[]
  }[]
  tagesordnung: {
    ref: string
    nummer?: string
    titel: string
    notiz?: string
    /** Punkt gehört zu diesem Wahlgang. */
    wahlgangRef?: string
  }[]
  antraege: {
    ref: string
    art: 'haupt' | 'aenderung'
    nummer: string
    titel: string
    text: string
    antragsteller: string
    begruendung?: string
    bisher?: string
    /** Bei einem Änderungsantrag: Kennung des Hauptantrags. */
    bezugRef?: string
  }[]
}

/* ------------------------------------------------ votura.ergebnis / 1 */

/**
 * Was ein Wahlgang nach Feststellung und Bestätigung ergibt.
 *
 * Nur Summen und die Feststellung — nie Stimmzettel, Berechtigungen,
 * Ausgaben oder Zeitpunkte genauer als die Minute der Bestätigung.
 */
export interface WahlgangErgebnis {
  festgestelltAm: string
  abgegeben: number
  gueltig: number
  ungueltig: number
  enthaltungen?: number
  entscheidung?: string
  /** Kennungen der als gewählt festgestellten Bewerber. */
  gewaehlt: string[]
  /** Von der Versammlung festgelegte Reihenfolge, als Kennungen. */
  rangfolge: string[]
  losentscheid?: string
  feststellung?: string
}

export interface ErgebnisDatei {
  format: typeof FORMAT_ERGEBNIS
  version: string
  /** Paket, auf dem dieses Ergebnis beruht. */
  bezugPaketId: string
  versammlung: {
    ref: string
    status: 'offen' | 'abgeschlossen'
    abgeschlossenAm?: string
  }
  /** Nach Nummer und Name sortiert, nie nach Zeitpunkt. */
  teilnehmer: {
    ref: string
    anwesend: boolean
    stimmberechtigt: boolean
    gewicht: number
    gesperrt: boolean
  }[]
  /** Im Saal Nachgemeldete — `ref` beginnt mit `votura:`. */
  nachgemeldet: {
    ref: string
    nummer?: string
    nachname: string
    vorname: string
    gewicht: number
    stimmberechtigt: boolean
    anwesend: boolean
  }[]
  tagesordnung: {
    ref: string
    nummer?: string
    titel: string
    erledigt: boolean
    wahlgangRef?: string
  }[]
  wahlgaenge: {
    ref: string
    titel: string
    zweck: string
    verfahren: string
    status: string
    /** Stand der Anwesenheit beim Eröffnen. */
    anwesenheit?: { anwesend: number; stimmberechtigt: number; gewichtSumme: number }
    bewerberVorOrt: { ref: string; anzeigename: string }[]
    ergebnis?: WahlgangErgebnis
  }[]
  antraege: {
    ref: string
    nummer: string
    titel: string
    status: string
    wahlgangRef?: string
  }[]
  /** Felder der Versammlungsdatei, die diese Fassung nicht kannte. */
  nichtVerarbeitet: string[]
}

/** Zeitpunkt auf die Minute — feinere Zeiten verlassen den Saalrechner nicht. */
export function aufDieMinute(iso: string): string {
  const zeit = new Date(iso)
  if (Number.isNaN(zeit.getTime())) return iso
  zeit.setUTCSeconds(0, 0)
  return zeit.toISOString()
}

/** Kennung für etwas, das im Saal entstand. */
export function vorOrtKennung(id: string): string {
  return `${VOR_ORT_PRAEFIX}${id}`
}
