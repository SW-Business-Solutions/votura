/**
 * Die Hülle um Austauschdateien: Ed25519 + X25519/HKDF + AES-256-GCM.
 *
 * Geprüft wird vor allem, was schiefgehen darf und erkannt werden muss:
 * fremder Absender, veränderter Kopf, veränderter Geheimtext, falscher
 * Empfänger, unbekannte Verfahren und Formatfassungen.
 */
import { describe, expect, it } from 'vitest'
import {
  neuesSchluesselpaar,
  oeffnen,
  paketAlsDatei,
  paketLesen,
  schluesselId,
  sicherheitszahl,
  versiegeln,
  type Paket
} from '../src/main/austausch/huelle'
import { schluesselAlsText, schluesselAusText } from '../src/main/austausch/schluessel'
import { FORMAT_VERSAMMLUNG } from '../src/shared/austausch'

const absender = neuesSchluesselpaar()
const empfaenger = neuesSchluesselpaar()
const INHALT = { format: FORMAT_VERSAMMLUNG, version: '1.0', gruss: 'Hallo Saal', zahl: 7 }

function paket(): Paket {
  return versiegeln({
    format: FORMAT_VERSAMMLUNG,
    version: '1.0',
    versammlungRef: 'v-1',
    seq: 1,
    inhalt: INHALT,
    absender: { signatur: absender.signatur, privatSignatur: absender.privat.signatur },
    empfaenger: { signatur: empfaenger.signatur, austausch: empfaenger.austausch },
    jetzt: new Date('2027-03-06T10:42:31.250Z')
  })
}

const vertraut = {
  absender: (kennung: string) => (kennung === schluesselId(absender.signatur) ? absender.signatur : null),
  empfaenger: (kennung: string) =>
    kennung === schluesselId(empfaenger.signatur)
      ? { austausch: empfaenger.austausch, privatAustausch: empfaenger.privat.austausch }
      : null
}

function kopie(wert: Paket): Paket {
  return JSON.parse(JSON.stringify(wert)) as Paket
}

describe('Hülle', () => {
  it('öffnet, was sie versiegelt hat', () => {
    const roh = paketAlsDatei(paket())
    expect(oeffnen(paketLesen(roh), vertraut)).toEqual(INHALT)
  })

  it('lässt den Inhalt nicht im Klartext stehen', () => {
    const text = paketAlsDatei(paket()).toString('utf8')
    expect(text).not.toContain('Hallo Saal')
  })

  it('rundet den Erstellungszeitpunkt auf die Minute', () => {
    expect(paket().kopf.erstelltAm).toBe('2027-03-06T10:42:00.000Z')
  })

  it('verschlüsselt jedes Mal anders', () => {
    expect(paket().verschluesselt.daten).not.toBe(paket().verschluesselt.daten)
  })

  it('lehnt einen nicht vertrauten Absender ab, bevor entschlüsselt wird', () => {
    let entschluesselt = false
    expect(() =>
      oeffnen(paket(), {
        absender: () => null,
        empfaenger: (kennung) => {
          entschluesselt = true
          return vertraut.empfaenger(kennung)
        }
      })
    ).toThrow(/nicht als vertraut/)
    expect(entschluesselt).toBe(false)
  })

  it('erkennt einen veränderten Kopf', () => {
    const verfaelscht = kopie(paket())
    verfaelscht.kopf.versammlungRef = 'v-2'
    expect(() => oeffnen(verfaelscht, vertraut)).toThrow(/Signatur/)
  })

  it('erkennt einen veränderten Geheimtext', () => {
    const verfaelscht = kopie(paket())
    const daten = Buffer.from(verfaelscht.verschluesselt.daten, 'base64url')
    daten[0] ^= 1
    verfaelscht.verschluesselt.daten = daten.toString('base64url')
    expect(() => oeffnen(verfaelscht, vertraut)).toThrow(/Signatur/)
  })

  it('erkennt eine fremde Signatur unter fremdem Namen', () => {
    const fremd = neuesSchluesselpaar()
    const untergeschoben = versiegeln({
      format: FORMAT_VERSAMMLUNG,
      version: '1.0',
      versammlungRef: 'v-1',
      seq: 1,
      inhalt: INHALT,
      absender: { signatur: fremd.signatur, privatSignatur: fremd.privat.signatur },
      empfaenger: { signatur: empfaenger.signatur, austausch: empfaenger.austausch }
    })
    untergeschoben.kopf.absender = schluesselId(absender.signatur)
    expect(() => oeffnen(untergeschoben, vertraut)).toThrow(/Signatur/)
  })

  it('lässt sich nur vom Empfänger öffnen', () => {
    const dritter = neuesSchluesselpaar()
    expect(() =>
      oeffnen(paket(), {
        absender: vertraut.absender,
        empfaenger: () => ({ austausch: dritter.austausch, privatAustausch: dritter.privat.austausch })
      })
    ).toThrow(/entschlüsseln/)
    expect(() => oeffnen(paket(), { absender: vertraut.absender, empfaenger: () => null })).toThrow(/anderes Gerät/)
  })

  it('lehnt unbekannte Hüllen, Verfahren und Hauptversionen ab', () => {
    const roh = (wert: unknown): Buffer => Buffer.from(JSON.stringify(wert))
    expect(() => paketLesen(Buffer.from('kein json'))).toThrow(/keine Votura-Austauschdatei/)
    expect(() => paketLesen(roh({ ...paket(), huelle: 'votura.paket/9' }))).toThrow(/unbekannte Hülle/)
    const anderesVerfahren = kopie(paket())
    ;(anderesVerfahren.kopf.verfahren as Record<string, string>).inhalt = 'chacha20-poly1305'
    expect(() => paketLesen(roh(anderesVerfahren))).toThrow(/Verfahren/)
    const neuer = kopie(paket())
    neuer.kopf.version = '2.0'
    expect(() => paketLesen(roh(neuer))).toThrow(/neuere Votura-Fassung/)
  })
})

describe('Schlüssel', () => {
  it('Textform hin und zurück, auch mit Leerzeichen und Umbrüchen', () => {
    const text = schluesselAlsText(absender)
    const zerstueckelt = `${text.slice(0, 30)}\n ${text.slice(30)}`
    expect(schluesselAusText(zerstueckelt)).toEqual({ signatur: absender.signatur, austausch: absender.austausch })
    expect(() => schluesselAusText(text.slice(0, -3))).toThrow(/unvollständig/)
    expect(() => schluesselAusText('irgendwas')).toThrow(/beginnen/)
  })

  it('Sicherheitszahl: sechs Ziffern, gleich in beiden Richtungen, verschieden je Paar', () => {
    const eins = sicherheitszahl(absender.signatur, empfaenger.signatur)
    expect(eins).toMatch(/^\d{6}$/)
    expect(sicherheitszahl(empfaenger.signatur, absender.signatur)).toBe(eins)
    expect(sicherheitszahl(absender.signatur, neuesSchluesselpaar().signatur)).not.toBe(eins)
  })
})
