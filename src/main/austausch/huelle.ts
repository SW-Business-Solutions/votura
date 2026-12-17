/**
 * Signierte und verschlüsselte Hülle um jede Austauschdatei (ADR-0010).
 *
 * - **Verschlüsselt** an genau einen Empfänger: kurzlebiges X25519-Paar,
 *   Schlüsselableitung mit HKDF-SHA-256, Inhalt mit AES-256-GCM. Der Kopf
 *   ist zusätzlich authentifiziert (AAD) — wer ihn ändert, bricht die
 *   Entschlüsselung.
 * - **Signiert** mit Ed25519 über Kopf und Geheimtext. Geprüft wird die
 *   Signatur, bevor irgendetwas entschlüsselt wird.
 * - **Verfahren über Kennungen** im Kopf: Ein späterer Wechsel bekommt neue
 *   Kennungen, alte Dateien bleiben lesbar oder werden klar abgelehnt.
 *
 * Schlüssel reisen als Base64url der 32 Rohbytes.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createCipheriv,
  createDecipheriv,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject
} from 'node:crypto'
import { canonicalJson } from '@shared/canonical'
import { fassungPruefen, HUELLE, VERFAHREN, type Formatname, type PaketKopf } from '@shared/austausch'

/** Größte Austauschdatei, die Votura öffnet. */
export const MAX_PAKET_BYTES = 64 * 1024 * 1024

export interface Schluesselpaar {
  /** Ed25519, öffentlich. */
  signatur: string
  /** X25519, öffentlich. */
  austausch: string
  /** Beide privaten Schlüssel als PKCS#8-DER — nur zum Versiegeln gedacht. */
  privat: { signatur: Buffer; austausch: Buffer }
}

export interface Paket {
  huelle: typeof HUELLE
  kopf: PaketKopf
  verschluesselt: { kurzzeitSchluessel: string; iv: string; daten: string; tag: string }
  signatur: string
}

export class PaketFehler extends Error {
  override name = 'PaketFehler'
}

const b64 = (daten: Buffer): string => daten.toString('base64url')
const ausB64 = (text: string): Buffer => Buffer.from(text, 'base64url')

function oeffentlichRoh(schluessel: KeyObject): string {
  const jwk = schluessel.export({ format: 'jwk' }) as { x?: string }
  if (!jwk.x) throw new Error('Öffentlicher Schlüssel ohne Rohdaten.')
  return jwk.x
}

function oeffentlicherSchluessel(roh: string, kurve: 'Ed25519' | 'X25519'): KeyObject {
  if (!/^[A-Za-z0-9_-]{43}$/.test(roh)) throw new PaketFehler('Der Schlüssel hat nicht die erwartete Form.')
  return createPublicKey({ key: { kty: 'OKP', crv: kurve, x: roh }, format: 'jwk' })
}

function privaterSchluessel(der: Buffer): KeyObject {
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
}

export function neuesSchluesselpaar(): Schluesselpaar {
  const signatur = generateKeyPairSync('ed25519')
  const austausch = generateKeyPairSync('x25519')
  return {
    signatur: oeffentlichRoh(signatur.publicKey),
    austausch: oeffentlichRoh(austausch.publicKey),
    privat: {
      signatur: signatur.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer,
      austausch: austausch.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer
    }
  }
}

/** Kurze, stabile Kennung eines Schlüssels: die ersten 16 Bytes von SHA-256 über den Signaturschlüssel. */
export function schluesselId(signaturSchluessel: string): string {
  return createHash('sha256').update(ausB64(signaturSchluessel)).digest('hex').slice(0, 32)
}

/**
 * Sechsstellige Sicherheitszahl aus zwei Schlüsseln.
 *
 * Beide Seiten zeigen dieselbe Zahl, gleich in welcher Reihenfolge die
 * Schlüssel genannt werden. Stimmt sie überein, hat niemand einen Schlüssel
 * unterwegs ausgetauscht.
 */
export function sicherheitszahl(erster: string, zweiter: string): string {
  const [a, b] = [erster, zweiter].sort()
  const hash = createHash('sha256').update(`votura.sicherheitszahl/1\n${a}\n${b}`).digest()
  return String(hash.readUInt32BE(0) % 1_000_000).padStart(6, '0')
}

export function inhaltHash(inhalt: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(inhalt), 'utf8').digest('hex')}`
}

function zusatzdaten(kopf: PaketKopf): Buffer {
  return Buffer.from(canonicalJson({ huelle: HUELLE, kopf }), 'utf8')
}

function signierterTeil(paket: Omit<Paket, 'signatur'>): Buffer {
  return Buffer.from(
    canonicalJson({ huelle: paket.huelle, kopf: paket.kopf, verschluesselt: paket.verschluesselt }),
    'utf8'
  )
}

function inhaltsschluessel(geteilt: Buffer, kurzzeit: string, empfaenger: string): Buffer {
  const salz = Buffer.concat([ausB64(kurzzeit), ausB64(empfaenger)])
  return Buffer.from(hkdfSync('sha256', geteilt, salz, Buffer.from(`${HUELLE} ${VERFAHREN.inhalt}`), 32))
}

export interface VersiegelnEingabe {
  format: Formatname
  version: string
  versammlungRef: string
  seq: number
  gueltigBis?: string
  loeschenBis?: string
  inhalt: unknown
  absender: { signatur: string; privatSignatur: Buffer }
  /** X25519-Schlüssel des Empfängers und dessen Signaturschlüssel (für die Kennung). */
  empfaenger: { signatur: string; austausch: string }
  jetzt?: Date
}

export function versiegeln(eingabe: VersiegelnEingabe): Paket {
  const jetzt = new Date(eingabe.jetzt ?? Date.now())
  jetzt.setUTCSeconds(0, 0)
  const kopf: PaketKopf = {
    format: eingabe.format,
    version: eingabe.version,
    paketId: randomUUID(),
    versammlungRef: eingabe.versammlungRef,
    seq: eingabe.seq,
    erstelltAm: jetzt.toISOString(),
    ...(eingabe.gueltigBis ? { gueltigBis: eingabe.gueltigBis } : {}),
    ...(eingabe.loeschenBis ? { loeschenBis: eingabe.loeschenBis } : {}),
    inhaltHash: inhaltHash(eingabe.inhalt),
    absender: schluesselId(eingabe.absender.signatur),
    empfaenger: schluesselId(eingabe.empfaenger.signatur),
    verfahren: { ...VERFAHREN }
  }

  const kurzzeit = generateKeyPairSync('x25519')
  const kurzzeitRoh = oeffentlichRoh(kurzzeit.publicKey)
  const geteilt = diffieHellman({
    privateKey: kurzzeit.privateKey,
    publicKey: oeffentlicherSchluessel(eingabe.empfaenger.austausch, 'X25519')
  })
  const schluessel = inhaltsschluessel(geteilt, kurzzeitRoh, eingabe.empfaenger.austausch)
  const iv = randomBytes(12)
  const chiffre = createCipheriv('aes-256-gcm', schluessel, iv)
  chiffre.setAAD(zusatzdaten(kopf))
  const daten = Buffer.concat([chiffre.update(canonicalJson(eingabe.inhalt), 'utf8'), chiffre.final()])

  const ohneSignatur: Omit<Paket, 'signatur'> = {
    huelle: HUELLE,
    kopf,
    verschluesselt: { kurzzeitSchluessel: kurzzeitRoh, iv: b64(iv), daten: b64(daten), tag: b64(chiffre.getAuthTag()) }
  }
  const signatur = sign(null, signierterTeil(ohneSignatur), privaterSchluessel(eingabe.absender.privatSignatur))
  return { ...ohneSignatur, signatur: b64(signatur) }
}

export function paketAlsDatei(paket: Paket): Buffer {
  return Buffer.from(`${JSON.stringify(paket, null, 1)}\n`, 'utf8')
}

/** Liest die Hülle und ihren Kopf — ohne zu prüfen oder zu entschlüsseln. */
export function paketLesen(datei: Uint8Array): Paket {
  if (datei.byteLength > MAX_PAKET_BYTES) throw new PaketFehler('Die Datei ist zu groß für eine Austauschdatei.')
  let roh: unknown
  try {
    roh = JSON.parse(Buffer.from(datei).toString('utf8'))
  } catch {
    throw new PaketFehler('Die Datei ist keine Votura-Austauschdatei.')
  }
  const paket = roh as Partial<Paket> | null
  if (!paket || typeof paket !== 'object' || paket.huelle !== HUELLE) {
    throw new PaketFehler('Die Datei ist keine Votura-Austauschdatei (unbekannte Hülle).')
  }
  const kopf = paket.kopf as Partial<PaketKopf> | undefined
  const versch = paket.verschluesselt as Partial<Paket['verschluesselt']> | undefined
  if (
    !kopf ||
    typeof kopf.format !== 'string' ||
    typeof kopf.paketId !== 'string' ||
    typeof kopf.versammlungRef !== 'string' ||
    typeof kopf.seq !== 'number' ||
    typeof kopf.absender !== 'string' ||
    typeof kopf.empfaenger !== 'string' ||
    typeof kopf.inhaltHash !== 'string' ||
    !versch ||
    typeof versch.kurzzeitSchluessel !== 'string' ||
    typeof versch.iv !== 'string' ||
    typeof versch.daten !== 'string' ||
    typeof versch.tag !== 'string' ||
    typeof paket.signatur !== 'string'
  ) {
    throw new PaketFehler('Die Austauschdatei ist unvollständig.')
  }
  const fassungsfehler = fassungPruefen(kopf.format, kopf.version)
  if (fassungsfehler) throw new PaketFehler(fassungsfehler)
  const verfahren = kopf.verfahren as Record<string, unknown> | undefined
  if (
    !verfahren ||
    verfahren.signatur !== VERFAHREN.signatur ||
    verfahren.schluessel !== VERFAHREN.schluessel ||
    verfahren.inhalt !== VERFAHREN.inhalt
  ) {
    throw new PaketFehler('Die Datei verwendet Verfahren, die diese Votura-Fassung nicht kennt.')
  }
  return paket as Paket
}

export interface OeffnenEingabe {
  /** Signaturschlüssel des Absenders, wenn er vertraut ist — sonst `null`. */
  absender: (schluesselId: string) => string | null
  /** Privater X25519-Schlüssel (PKCS#8) und öffentlicher Teil des Empfängers. */
  empfaenger: (schluesselId: string) => { austausch: string; privatAustausch: Buffer } | null
}

/**
 * Prüft Signatur und Herkunft, entschlüsselt und vergleicht die Prüfsumme.
 *
 * Reihenfolge bewusst: erst die Signatur eines vertrauten Absenders, dann
 * die Entschlüsselung. Eine fremde Datei wird nie entschlüsselt.
 */
export function oeffnen(paket: Paket, eingabe: OeffnenEingabe): unknown {
  const absender = eingabe.absender(paket.kopf.absender)
  if (!absender) {
    throw new PaketFehler(
      'Der Herausgeber dieser Datei ist nicht als vertraut eingetragen. Bitte zuerst seinen Schlüssel eintragen und die Sicherheitszahl vergleichen.'
    )
  }
  if (schluesselId(absender) !== paket.kopf.absender) throw new PaketFehler('Absenderkennung passt nicht zum Schlüssel.')
  const { signatur, ...rest } = paket
  const echt = verify(null, signierterTeil(rest), oeffentlicherSchluessel(absender, 'Ed25519'), ausB64(signatur))
  if (!echt) throw new PaketFehler('Die Signatur der Datei ist ungültig — die Datei wurde verändert oder stammt nicht vom Herausgeber.')

  const empfaenger = eingabe.empfaenger(paket.kopf.empfaenger)
  if (!empfaenger) {
    throw new PaketFehler('Die Datei ist für ein anderes Gerät bestimmt. Bitte diesen Rechner für die Versammlung anmelden.')
  }
  let klartext: Buffer
  try {
    const geteilt = diffieHellman({
      privateKey: privaterSchluessel(empfaenger.privatAustausch),
      publicKey: oeffentlicherSchluessel(paket.verschluesselt.kurzzeitSchluessel, 'X25519')
    })
    const schluessel = inhaltsschluessel(geteilt, paket.verschluesselt.kurzzeitSchluessel, empfaenger.austausch)
    const entschluesselung = createDecipheriv('aes-256-gcm', schluessel, ausB64(paket.verschluesselt.iv))
    entschluesselung.setAAD(zusatzdaten(paket.kopf))
    entschluesselung.setAuthTag(ausB64(paket.verschluesselt.tag))
    klartext = Buffer.concat([entschluesselung.update(ausB64(paket.verschluesselt.daten)), entschluesselung.final()])
  } catch {
    throw new PaketFehler('Die Datei lässt sich nicht entschlüsseln.')
  }
  let inhalt: unknown
  try {
    inhalt = JSON.parse(klartext.toString('utf8'))
  } catch {
    throw new PaketFehler('Der Inhalt der Datei ist kein gültiges JSON.')
  }
  const erwartet = Buffer.from(paket.kopf.inhaltHash)
  const tatsaechlich = Buffer.from(inhaltHash(inhalt))
  if (erwartet.length !== tatsaechlich.length || !timingSafeEqual(erwartet, tatsaechlich)) {
    throw new PaketFehler('Die Prüfsumme des Inhalts stimmt nicht.')
  }
  return inhalt
}
