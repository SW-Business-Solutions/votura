/**
 * JSON-Schemas der Austauschformate (ADR-0010).
 *
 * Die Schemas sind der Vertrag: Wer Votura eine Versammlung übergibt oder ein
 * Ergebnis liest, richtet sich danach. Veröffentlicht werden sie zusätzlich als
 * Dateien unter `docs/format/`; ein Test hält beide gleich.
 *
 * Nebenversionen fügen nur optionale Felder hinzu. Pflichtfelder, Typen und
 * Wertebereiche ändern sich nur mit einer neuen Hauptversion.
 */
import { FORMAT_ERGEBNIS, FORMAT_VERSAMMLUNG, KENNUNG_MAX, VOR_ORT_PRAEFIX } from './austausch'
import type { JsonSchema } from './schema-pruefung'
import { PROCEDURES, PURPOSES } from './types'

const SCHEMA_DIALEKT = 'https://json-schema.org/draft/2020-12/schema'

const kennung: JsonSchema = { type: 'string', minLength: 1, maxLength: KENNUNG_MAX }
const text = (max: number): JsonSchema => ({ type: 'string', maxLength: max })
const pflichttext = (max: number): JsonSchema => ({ type: 'string', minLength: 1, maxLength: max })
const datum: JsonSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const minute: JsonSchema = {
  type: 'string',
  description: 'Zeitpunkt in UTC, auf die Minute gerundet.',
  pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00(\\.000)?Z$'
}
const fassung: JsonSchema = { type: 'string', pattern: '^1\\.\\d{1,4}$' }
const anzahl: JsonSchema = { type: 'integer', minimum: 0 }
const liste = (eintrag: JsonSchema, max: number): JsonSchema => ({ type: 'array', items: eintrag, maxItems: max })

/** Lastannahme: 3.000 Teilnehmer, 60 Wahlgänge, 200 Anträge — mit Luft nach oben. */
const GRENZEN = { teilnehmer: 20000, wahlgaenge: 500, bewerber: 500, tagesordnung: 1000, antraege: 2000 }

export const SCHEMA_VERSAMMLUNG_1: JsonSchema = {
  $schema: SCHEMA_DIALEKT,
  $id: 'votura.versammlung/1',
  title: 'Versammlungsdatei',
  description:
    'Eine vorbereitete Versammlung: Teilnehmerkreis, Tagesordnung, Wahlgänge mit Bewerbern und Anträge. Jede Einheit trägt die Kennung ihrer Quelle (ref).',
  type: 'object',
  required: ['format', 'version', 'versammlung', 'teilnehmer', 'wahlgaenge', 'tagesordnung', 'antraege'],
  properties: {
    format: { const: FORMAT_VERSAMMLUNG },
    version: fassung,
    versammlung: {
      type: 'object',
      required: ['ref', 'titel', 'organisation', 'kurzcode', 'datum', 'ort', 'regelwerk'],
      properties: {
        ref: kennung,
        titel: pflichttext(300),
        organisation: pflichttext(300),
        kurzcode: { type: 'string', pattern: '^[A-Za-z0-9]{2,12}$' },
        datum,
        ort: text(300),
        stimmberechtigte: anzahl,
        regelwerk: {
          type: 'object',
          required: ['name', 'fassung', 'stand'],
          properties: {
            name: text(300),
            fassung: text(100),
            quelle: text(500),
            stand: datum
          }
        }
      }
    },
    teilnehmer: liste(
      {
        type: 'object',
        required: ['ref', 'nachname', 'vorname', 'gewicht', 'stimmberechtigt'],
        properties: {
          ref: kennung,
          nummer: text(50),
          nachname: pflichttext(200),
          vorname: text(200),
          gewicht: { type: 'integer', minimum: 1, maximum: 1000 },
          stimmberechtigt: { type: 'boolean' }
        }
      },
      GRENZEN.teilnehmer
    ),
    wahlgaenge: liste(
      {
        type: 'object',
        required: ['ref', 'titel', 'zweck', 'verfahren', 'plaetze', 'hoechstStimmen', 'bewerber'],
        properties: {
          ref: kennung,
          titel: pflichttext(300),
          zweck: { type: 'string', enum: PURPOSES },
          verfahren: { type: 'string', enum: PROCEDURES },
          plaetze: { type: 'integer', minimum: 1, maximum: 1000 },
          hoechstStimmen: { type: ['integer', 'null'], minimum: 1 },
          positionen: liste(pflichttext(300), 200),
          bewerber: liste(
            {
              type: 'object',
              required: ['ref', 'vorname', 'nachname', 'anzeigename'],
              properties: {
                ref: kennung,
                vorname: text(200),
                nachname: text(200),
                anzeigename: pflichttext(300),
                position: { type: 'integer', minimum: 0 },
                quotengruppe: text(100)
              }
            },
            GRENZEN.bewerber
          )
        }
      },
      GRENZEN.wahlgaenge
    ),
    tagesordnung: liste(
      {
        type: 'object',
        required: ['ref', 'titel'],
        properties: {
          ref: kennung,
          nummer: text(50),
          titel: pflichttext(300),
          notiz: text(2000),
          wahlgangRef: kennung
        }
      },
      GRENZEN.tagesordnung
    ),
    antraege: liste(
      {
        type: 'object',
        required: ['ref', 'art', 'nummer', 'titel', 'text', 'antragsteller'],
        properties: {
          ref: kennung,
          art: { type: 'string', enum: ['haupt', 'aenderung'] },
          nummer: pflichttext(50),
          titel: pflichttext(300),
          text: text(200000),
          antragsteller: text(500),
          begruendung: text(100000),
          bisher: text(200000),
          bezugRef: kennung
        }
      },
      GRENZEN.antraege
    )
  }
}

/** Kennung im Ergebnis: die des Herausgebers oder `votura:<uuid>` für im Saal Entstandenes. */
const ergebnisKennung: JsonSchema = kennung
const vorOrtKennung: JsonSchema = {
  type: 'string',
  pattern: `^${VOR_ORT_PRAEFIX}[0-9a-f-]{36}$`
}

export const SCHEMA_ERGEBNIS_1: JsonSchema = {
  $schema: SCHEMA_DIALEKT,
  $id: 'votura.ergebnis/1',
  title: 'Ergebnisdatei',
  description:
    'Was eine Versammlung ergeben hat: Anwesenheit (ja/nein), Nachmeldungen, Stand der Tagesordnung, bestätigte Ergebnisse als Summen und Beschlüsse. Enthält nie Stimmzettel, Berechtigungen, Ausgaben oder Zeitpunkte genauer als die Minute.',
  type: 'object',
  required: [
    'format',
    'version',
    'bezugPaketId',
    'versammlung',
    'teilnehmer',
    'nachgemeldet',
    'tagesordnung',
    'wahlgaenge',
    'antraege',
    'nichtVerarbeitet'
  ],
  properties: {
    format: { const: FORMAT_ERGEBNIS },
    version: fassung,
    bezugPaketId: kennung,
    versammlung: {
      type: 'object',
      required: ['ref', 'status'],
      properties: {
        ref: kennung,
        status: { type: 'string', enum: ['offen', 'abgeschlossen'] },
        abgeschlossenAm: minute
      }
    },
    teilnehmer: liste(
      {
        type: 'object',
        required: ['ref', 'anwesend', 'stimmberechtigt', 'gewicht', 'gesperrt'],
        properties: {
          ref: ergebnisKennung,
          anwesend: { type: 'boolean' },
          stimmberechtigt: { type: 'boolean' },
          gewicht: { type: 'integer', minimum: 1 },
          gesperrt: { type: 'boolean' }
        }
      },
      GRENZEN.teilnehmer
    ),
    nachgemeldet: liste(
      {
        type: 'object',
        required: ['ref', 'nachname', 'vorname', 'gewicht', 'stimmberechtigt', 'anwesend'],
        properties: {
          ref: vorOrtKennung,
          nummer: text(50),
          nachname: text(200),
          vorname: text(200),
          gewicht: { type: 'integer', minimum: 1 },
          stimmberechtigt: { type: 'boolean' },
          anwesend: { type: 'boolean' }
        }
      },
      GRENZEN.teilnehmer
    ),
    tagesordnung: liste(
      {
        type: 'object',
        required: ['ref', 'titel', 'erledigt'],
        properties: {
          ref: ergebnisKennung,
          nummer: text(50),
          titel: text(300),
          erledigt: { type: 'boolean' },
          wahlgangRef: ergebnisKennung
        }
      },
      GRENZEN.tagesordnung
    ),
    wahlgaenge: liste(
      {
        type: 'object',
        required: ['ref', 'titel', 'zweck', 'verfahren', 'status', 'bewerberVorOrt'],
        properties: {
          ref: ergebnisKennung,
          titel: text(300),
          zweck: { type: 'string', enum: PURPOSES },
          verfahren: { type: 'string', enum: PROCEDURES },
          status: text(40),
          anwesenheit: {
            type: 'object',
            required: ['anwesend', 'stimmberechtigt', 'gewichtSumme'],
            properties: { anwesend: anzahl, stimmberechtigt: anzahl, gewichtSumme: anzahl }
          },
          bewerberVorOrt: liste(
            {
              type: 'object',
              required: ['ref', 'anzeigename'],
              properties: { ref: vorOrtKennung, anzeigename: text(300) }
            },
            GRENZEN.bewerber
          ),
          ergebnis: {
            type: 'object',
            required: ['festgestelltAm', 'abgegeben', 'gueltig', 'ungueltig', 'gewaehlt', 'rangfolge'],
            properties: {
              festgestelltAm: minute,
              abgegeben: anzahl,
              gueltig: anzahl,
              ungueltig: anzahl,
              enthaltungen: anzahl,
              entscheidung: text(40),
              gewaehlt: liste(ergebnisKennung, GRENZEN.bewerber),
              rangfolge: liste(ergebnisKennung, GRENZEN.bewerber),
              losentscheid: text(2000),
              feststellung: text(5000)
            }
          }
        }
      },
      GRENZEN.wahlgaenge
    ),
    antraege: liste(
      {
        type: 'object',
        required: ['ref', 'nummer', 'titel', 'status'],
        properties: {
          ref: ergebnisKennung,
          nummer: text(50),
          titel: text(300),
          status: text(40),
          wahlgangRef: ergebnisKennung
        }
      },
      GRENZEN.antraege
    ),
    nichtVerarbeitet: liste(text(300), 500)
  }
}

export const SCHEMAS: Record<string, JsonSchema> = {
  [FORMAT_VERSAMMLUNG]: SCHEMA_VERSAMMLUNG_1,
  [FORMAT_ERGEBNIS]: SCHEMA_ERGEBNIS_1
}
