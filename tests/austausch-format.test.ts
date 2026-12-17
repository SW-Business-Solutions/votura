/**
 * Austauschformate: Schemas, Fassungsprüfung und die Schemaprüfung selbst.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SCHEMA_ERGEBNIS_1, SCHEMA_VERSAMMLUNG_1 } from '../src/shared/austausch-schema'
import { schemaPruefen, unbekannteSchluesselwoerter } from '../src/shared/schema-pruefung'
import { aufDieMinute, fassungPruefen, FORMAT_ERGEBNIS, FORMAT_VERSAMMLUNG } from '../src/shared/austausch'

describe('Schemas', () => {
  it('verwenden nur Schlüsselwörter, die die Prüfung kennt', () => {
    expect(unbekannteSchluesselwoerter(SCHEMA_VERSAMMLUNG_1)).toEqual([])
    expect(unbekannteSchluesselwoerter(SCHEMA_ERGEBNIS_1)).toEqual([])
  })

  it('liegen unverändert als veröffentlichte Dateien unter docs/format', () => {
    const lesen = (name: string): unknown =>
      JSON.parse(readFileSync(join(__dirname, '..', 'docs', 'format', name), 'utf8'))
    expect(lesen('votura.versammlung-1.schema.json')).toEqual(SCHEMA_VERSAMMLUNG_1)
    expect(lesen('votura.ergebnis-1.schema.json')).toEqual(SCHEMA_ERGEBNIS_1)
  })

  it('verlangen Pflichtfelder und prüfen Typen und Wertebereiche', () => {
    const { fehler } = schemaPruefen(SCHEMA_VERSAMMLUNG_1, {
      format: FORMAT_VERSAMMLUNG,
      version: '1.0',
      versammlung: { ref: '', titel: 'T', organisation: 'O', kurzcode: 'zu-lang-und-falsch', datum: '6.3.2027', ort: '' },
      teilnehmer: [{ ref: 'x', nachname: 'N', vorname: 'V', gewicht: 0, stimmberechtigt: 'ja' }],
      wahlgaenge: [],
      tagesordnung: [],
      antraege: 'keine'
    })
    expect(fehler).toEqual(
      expect.arrayContaining([
        '$.versammlung.ref: zu kurz (mindestens 1 Zeichen)',
        '$.versammlung.kurzcode: hat nicht die erwartete Form',
        '$.versammlung.datum: hat nicht die erwartete Form',
        '$.versammlung.regelwerk: fehlt',
        '$.teilnehmer[0].gewicht: kleiner als 1',
        '$.teilnehmer[0].stimmberechtigt: erwartet boolean, gefunden string',
        '$.antraege: erwartet array, gefunden string'
      ])
    )
  })

  it('kennt nur die Wahlzwecke und Verfahren von Votura', () => {
    const { fehler } = schemaPruefen(SCHEMA_VERSAMMLUNG_1.properties!.wahlgaenge!.items!, {
      ref: 'w',
      titel: 'W',
      zweck: 'praesident',
      verfahren: 'irgendwie',
      plaetze: 1,
      hoechstStimmen: null,
      bewerber: []
    })
    expect(fehler).toEqual(['$.zweck: unzulässiger Wert "praesident"', '$.verfahren: unzulässiger Wert "irgendwie"'])
  })

  it('begrenzt die Zahl der gemeldeten Fehler', () => {
    const viele = Array.from({ length: 100 }, () => ({}))
    const { fehler } = schemaPruefen(SCHEMA_VERSAMMLUNG_1.properties!.teilnehmer!, viele)
    expect(fehler).toHaveLength(20)
  })

  it('meldet unbekannte Felder je Feld einmal, nicht je Eintrag', () => {
    const { fehler, unbekannt } = schemaPruefen(SCHEMA_VERSAMMLUNG_1.properties!.teilnehmer!, [
      { ref: 'a', nachname: 'A', vorname: 'A', gewicht: 1, stimmberechtigt: true, neu: 1 },
      { ref: 'b', nachname: 'B', vorname: 'B', gewicht: 1, stimmberechtigt: true, neu: 2 }
    ])
    expect(fehler).toEqual([])
    expect(unbekannt).toEqual(['$[].neu'])
  })
})

describe('Formatfassung', () => {
  it('nimmt die eigene Hauptversion mit jeder Nebenversion', () => {
    expect(fassungPruefen(FORMAT_VERSAMMLUNG, '1.0')).toBeNull()
    expect(fassungPruefen(FORMAT_ERGEBNIS, '1.7')).toBeNull()
  })

  it('lehnt neuere und ältere Hauptversionen mit Klartext ab', () => {
    expect(fassungPruefen(FORMAT_VERSAMMLUNG, '2.0')).toMatch(/neuere Votura-Fassung/)
    expect(fassungPruefen(FORMAT_VERSAMMLUNG, '0.9')).toMatch(/veralteten Format/)
    expect(fassungPruefen(FORMAT_VERSAMMLUNG, 'eins')).toMatch(/keine gültige Formatfassung/)
    expect(fassungPruefen('fremd.format', '1.0')).toMatch(/unbekanntes Format/)
  })

  it('rundet Zeitpunkte auf die Minute', () => {
    expect(aufDieMinute('2027-03-06T10:42:59.999Z')).toBe('2027-03-06T10:42:00.000Z')
  })
})
