/**
 * Vertraute Herausgeber und Geräteschlüssel je Versammlung (ADR-0010).
 *
 * **Herausgeber** sind Programme oder Stellen, deren Versammlungsdateien
 * Votura annimmt. Eingetragen wird ihr öffentlicher Schlüssel von Hand; zum
 * Abgleich zeigen beide Seiten eine sechsstellige Sicherheitszahl. Ein Eintrag
 * kann für alle Versammlungen gelten oder nur für eine.
 *
 * **Geräteschlüssel** entstehen je Versammlung auf diesem Rechner. An den
 * öffentlichen Teil verschlüsselt der Herausgeber die Versammlungsdatei, mit
 * dem privaten Teil unterschreibt Votura das Ergebnis. Nach der Versammlung
 * wird er vernichtet — es bleibt kein Schlüssel zurück, der länger gilt als
 * die Versammlung.
 */
import { randomUUID } from 'node:crypto'
import type { UUID } from '@shared/types'
import { KENNUNG_MAX } from '@shared/austausch'
import { db } from '../db'
import { appendAudit } from '../services/audit'
import { requirePermission } from '../services/auth'
import { neuesSchluesselpaar, schluesselId, sicherheitszahl } from './huelle'
import { schluesselablage } from './schluesselablage'

/** Textform eines öffentlichen Schlüsselpaars zum Abtippen, Kopieren oder als QR-Code. */
const SCHLUESSEL_PRAEFIX = 'votura-schluessel:1:'

export interface OeffentlicheSchluessel {
  signatur: string
  austausch: string
}

export function schluesselAlsText(schluessel: OeffentlicheSchluessel): string {
  return `${SCHLUESSEL_PRAEFIX}${schluessel.signatur}:${schluessel.austausch}`
}

export function schluesselAusText(text: string): OeffentlicheSchluessel {
  const bereinigt = text.replace(/\s+/g, '')
  if (!bereinigt.startsWith(SCHLUESSEL_PRAEFIX)) {
    throw new Error(`Der Schlüssel muss mit „${SCHLUESSEL_PRAEFIX}" beginnen.`)
  }
  const [signatur, austausch, ...rest] = bereinigt.slice(SCHLUESSEL_PRAEFIX.length).split(':')
  const form = /^[A-Za-z0-9_-]{43}$/
  if (rest.length > 0 || !signatur || !austausch || !form.test(signatur) || !form.test(austausch)) {
    throw new Error('Der Schlüssel ist unvollständig oder falsch abgetippt.')
  }
  return { signatur, austausch }
}

function pruefeKennung(versammlungRef: string): string {
  const ref = versammlungRef.trim()
  if (!ref || ref.length > KENNUNG_MAX) throw new Error('Die Kennung der Versammlung fehlt oder ist zu lang.')
  return ref
}

/* -------------------------------------------------------- Herausgeber */

export interface Herausgeber {
  id: UUID
  name: string
  schluesselId: string
  schluessel: string
  /** Nur für diese Versammlung vertraut — leer: für alle. */
  versammlungRef?: string
  eingetragenAm: string
  zurueckgenommenAm?: string
}

interface HerausgeberZeile {
  id: string
  name: string
  key_id: string
  signing_key: string
  exchange_key: string
  assembly_ref: string | null
  added_at: string
  revoked_at: string | null
}

function herausgeberAus(zeile: HerausgeberZeile): Herausgeber {
  return {
    id: zeile.id,
    name: zeile.name,
    schluesselId: zeile.key_id,
    schluessel: schluesselAlsText({ signatur: zeile.signing_key, austausch: zeile.exchange_key }),
    ...(zeile.assembly_ref ? { versammlungRef: zeile.assembly_ref } : {}),
    eingetragenAm: zeile.added_at,
    ...(zeile.revoked_at ? { zurueckgenommenAm: zeile.revoked_at } : {})
  }
}

export function herausgeberListe(): Herausgeber[] {
  return db()
    .prepare(`SELECT * FROM trusted_publishers ORDER BY revoked_at IS NOT NULL, name`)
    .all<HerausgeberZeile>()
    .map(herausgeberAus)
}

export function herausgeberEintragen(eingabe: {
  name: string
  schluessel: string
  versammlungRef?: string
}): Herausgeber {
  const sitzung = requirePermission('system.manage')
  const name = eingabe.name.trim()
  if (!name || name.length > 200) throw new Error('Bitte einen Namen für den Herausgeber angeben (höchstens 200 Zeichen).')
  const schluessel = schluesselAusText(eingabe.schluessel)
  const kennung = schluesselId(schluessel.signatur)
  const versammlungRef = eingabe.versammlungRef ? pruefeKennung(eingabe.versammlungRef) : null
  const vorhanden = db()
    .prepare(`SELECT id FROM trusted_publishers WHERE key_id = ? AND revoked_at IS NULL`)
    .get<{ id: string }>(kennung)
  if (vorhanden) throw new Error('Dieser Schlüssel ist bereits eingetragen.')

  const id = randomUUID()
  db()
    .prepare(
      `INSERT INTO trusted_publishers (id, name, key_id, signing_key, exchange_key, assembly_ref, added_at, added_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, name, kennung, schluessel.signatur, schluessel.austausch, versammlungRef, new Date().toISOString(), sitzung.user.id)
  appendAudit({
    action: 'exchange.publisher_added',
    userId: sitzung.user.id,
    userName: sitzung.user.displayName,
    newValue: { name, schluesselId: kennung, nurFuerVersammlung: versammlungRef !== null }
  })
  return herausgeberAus(db().prepare(`SELECT * FROM trusted_publishers WHERE id = ?`).get<HerausgeberZeile>(id)!)
}

export function herausgeberZuruecknehmen(id: UUID): void {
  const sitzung = requirePermission('system.manage')
  const zeile = db().prepare(`SELECT * FROM trusted_publishers WHERE id = ?`).get<HerausgeberZeile>(id)
  if (!zeile) throw new Error('Herausgeber nicht gefunden.')
  if (zeile.revoked_at) return
  db().prepare(`UPDATE trusted_publishers SET revoked_at = ? WHERE id = ?`).run(new Date().toISOString(), id)
  appendAudit({
    action: 'exchange.publisher_revoked',
    userId: sitzung.user.id,
    userName: sitzung.user.displayName,
    previousValue: { name: zeile.name, schluesselId: zeile.key_id }
  })
}

/** Öffentliche Schlüssel eines vertrauten Herausgebers — nur, wenn er für diese Versammlung gilt. */
export function vertrauterHerausgeber(kennung: string, versammlungRef: string): OeffentlicheSchluessel | null {
  const zeile = db()
    .prepare(
      `SELECT * FROM trusted_publishers
       WHERE key_id = ? AND revoked_at IS NULL AND (assembly_ref IS NULL OR assembly_ref = ?)`
    )
    .get<HerausgeberZeile>(kennung, versammlungRef)
  return zeile ? { signatur: zeile.signing_key, austausch: zeile.exchange_key } : null
}

/* ----------------------------------------------------- Geräteschlüssel */

export interface Geraet {
  id: UUID
  versammlungRef: string
  eventId?: UUID
  schluesselId: string
  /** Öffentliche Schlüssel in Textform — für den Herausgeber. */
  schluessel: string
  /** Überlebt der private Schlüssel einen Neustart? */
  dauerhaft: boolean
  angelegtAm: string
  vernichtetAm?: string
}

interface GeraetZeile {
  id: string
  assembly_ref: string
  event_id: string | null
  key_id: string
  signing_key: string
  exchange_key: string
  sealed_private: string | null
  sealed_with: string | null
  created_at: string
  destroyed_at: string | null
}

function geraetAus(zeile: GeraetZeile): Geraet {
  return {
    id: zeile.id,
    versammlungRef: zeile.assembly_ref,
    ...(zeile.event_id ? { eventId: zeile.event_id } : {}),
    schluesselId: zeile.key_id,
    schluessel: schluesselAlsText({ signatur: zeile.signing_key, austausch: zeile.exchange_key }),
    dauerhaft: zeile.sealed_with !== 'arbeitsspeicher',
    angelegtAm: zeile.created_at,
    ...(zeile.destroyed_at ? { vernichtetAm: zeile.destroyed_at } : {})
  }
}

function aktivesGeraet(versammlungRef: string): GeraetZeile | undefined {
  return db()
    .prepare(`SELECT * FROM device_keys WHERE assembly_ref = ? AND destroyed_at IS NULL ORDER BY created_at DESC LIMIT 1`)
    .get<GeraetZeile>(versammlungRef)
}

export function geraetFuer(versammlungRef: string): Geraet | null {
  const zeile = aktivesGeraet(versammlungRef)
  return zeile ? geraetAus(zeile) : null
}

/**
 * Diesen Rechner für eine Versammlung anmelden: neues Schlüsselpaar.
 *
 * Ist schon eines da, bleibt es — ein zweiter Klick soll keine bereits
 * verschickte Anmeldung ungültig machen.
 */
export function geraetAnmelden(versammlungRef: string): Geraet {
  const sitzung = requirePermission('event.manage')
  const ref = pruefeKennung(versammlungRef)
  const vorhanden = aktivesGeraet(ref)
  if (vorhanden) {
    const privat = vorhanden.sealed_private ? schluesselablage().oeffnen(vorhanden.sealed_private) : null
    if (privat) return geraetAus(vorhanden)
    /* Versiegelung ging verloren (flüchtige Ablage nach Neustart): neu anmelden. */
    vernichte(vorhanden.id)
  }

  const paar = neuesSchluesselpaar()
  const ablage = schluesselablage()
  const versiegelt = ablage.versiegeln(
    Buffer.from(JSON.stringify({ s: paar.privat.signatur.toString('base64'), a: paar.privat.austausch.toString('base64') }))
  )
  paar.privat.signatur.fill(0)
  paar.privat.austausch.fill(0)
  const id = randomUUID()
  const kennung = schluesselId(paar.signatur)
  db()
    .prepare(
      `INSERT INTO device_keys (id, assembly_ref, key_id, signing_key, exchange_key, sealed_private, sealed_with, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, ref, kennung, paar.signatur, paar.austausch, versiegelt, ablage.art, new Date().toISOString())
  appendAudit({
    action: 'exchange.device_key_created',
    userId: sitzung.user.id,
    userName: sitzung.user.displayName,
    newValue: { schluesselId: kennung, ablage: ablage.art }
  })
  return geraetAus(aktivesGeraet(ref)!)
}

export interface GeraetPrivat {
  signatur: string
  austausch: string
  privatSignatur: Buffer
  privatAustausch: Buffer
  versammlungRef: string
}

/** Privater Teil eines aktiven Geräteschlüssels — nur für die Hülle. */
export function geraetPrivat(kennung: string): GeraetPrivat | null {
  const zeile = db()
    .prepare(`SELECT * FROM device_keys WHERE key_id = ? AND destroyed_at IS NULL`)
    .get<GeraetZeile>(kennung)
  if (!zeile?.sealed_private) return null
  const offen = schluesselablage().oeffnen(zeile.sealed_private)
  if (!offen) return null
  const teile = JSON.parse(offen.toString('utf8')) as { s: string; a: string }
  offen.fill(0)
  return {
    signatur: zeile.signing_key,
    austausch: zeile.exchange_key,
    privatSignatur: Buffer.from(teile.s, 'base64'),
    privatAustausch: Buffer.from(teile.a, 'base64'),
    versammlungRef: zeile.assembly_ref
  }
}

export function geraetMitVeranstaltung(kennung: string, eventId: UUID): void {
  db().prepare(`UPDATE device_keys SET event_id = ? WHERE key_id = ?`).run(eventId, kennung)
}

function vernichte(id: string): void {
  db()
    .prepare(`UPDATE device_keys SET sealed_private = NULL, sealed_with = NULL, destroyed_at = ? WHERE id = ?`)
    .run(new Date().toISOString(), id)
}

/** Geräteschlüssel einer Versammlung vernichten. Danach lässt sich nichts mehr für sie öffnen oder unterschreiben. */
export function geraetVernichten(versammlungRef: string): void {
  const sitzung = requirePermission('event.manage')
  const zeile = aktivesGeraet(versammlungRef)
  if (!zeile) return
  vernichte(zeile.id)
  appendAudit({
    action: 'exchange.device_key_destroyed',
    userId: sitzung.user.id,
    userName: sitzung.user.displayName,
    eventId: zeile.event_id ?? undefined,
    previousValue: { schluesselId: zeile.key_id }
  })
}

/** Sicherheitszahl zum Vergleich mit dem Herausgeber. */
export function sicherheitszahlFuer(herausgeberId: UUID, versammlungRef: string): string {
  const herausgeber = db().prepare(`SELECT * FROM trusted_publishers WHERE id = ?`).get<HerausgeberZeile>(herausgeberId)
  if (!herausgeber) throw new Error('Herausgeber nicht gefunden.')
  const geraet = aktivesGeraet(versammlungRef)
  if (!geraet) throw new Error('Dieser Rechner ist für die Versammlung nicht angemeldet.')
  return sicherheitszahl(herausgeber.signing_key, geraet.signing_key)
}
