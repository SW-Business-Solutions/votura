/**
 * Anmeldung und Betrieb der Zusätze — die Kernseite der Schnittstelle.
 *
 * Ein Zusatz meldet sich in der Startphase über `registerZusatz()` an. Er
 * bleibt aus, wenn seine `kernApi` nicht passt, wenn er in den Einstellungen
 * abgeschaltet ist oder wenn sein Start scheitert. In jedem dieser Fälle läuft
 * Votura weiter wie ohne Zusatz; der Systemcheck nennt den Grund.
 */
import type { PreflightItem, UUID } from '@shared/types'
import { aufDieMinute } from '@shared/austausch'
import type { Antrag } from '@shared/antrag'
import type { ElectionEvent, ElectionResult } from '@shared/types'
import { db } from '../db'
import { logger } from '../logger'
import { requirePermission } from '../services/auth'
import { ergebnisdateiErzeugen, versammlungsdateiEinlesen, wahlgangErgebnis, type EinleseErgebnis } from '../austausch/dateien'
import { geraetAnmelden } from '../austausch/schluessel'
import { EINGEBAUTE_ZUSAETZE } from './eingebaut'
import {
  KERN_API_VERSION,
  ZUSATZ_EREIGNISSE,
  type KernApi,
  type Zusatz,
  type ZusatzEreignis,
  type ZusatzStatus
} from './schnittstelle'

type Zustand = 'aktiv' | 'abgelehnt' | 'abgeschaltet' | 'fehler'

interface Eintrag {
  zusatz: Zusatz
  zustand: Zustand
  grund?: string
  status?: ZusatzStatus
}

const eintraege = new Map<string, Eintrag>()

const EINSTELLUNG_ABGESCHALTET = 'zusaetze.abgeschaltet'

/**
 * Passt die verlangte Kern-Schnittstelle (`^1` oder `^1.2`) zu dieser Fassung?
 * Andere Schreibweisen gelten als unpassend — lieber aus als falsch an.
 */
export function kernApiPasst(bedarf: string, kern: string = KERN_API_VERSION): boolean {
  const verlangt = /^\^(\d+)(?:\.(\d+))?$/.exec(bedarf.trim())
  const vorhanden = /^(\d+)\.(\d+)\.(\d+)$/.exec(kern)
  if (!verlangt || !vorhanden) return false
  if (Number(verlangt[1]) !== Number(vorhanden[1])) return false
  return Number(vorhanden[2]) >= Number(verlangt[2] ?? 0)
}

function abgeschaltet(): string[] {
  try {
    const zeile = db()
      .prepare(`SELECT value_json FROM settings WHERE key = ?`)
      .get<{ value_json: string }>(EINSTELLUNG_ABGESCHALTET)
    const wert = zeile ? (JSON.parse(zeile.value_json) as unknown) : []
    return Array.isArray(wert) ? wert.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

function veranstaltungZu(versammlungRef: string): UUID {
  const zeile = db().prepare(`SELECT id FROM events WHERE external_ref = ?`).get<{ id: string }>(versammlungRef)
  if (!zeile) throw new Error('Zu dieser Kennung gibt es auf diesem Rechner keine Versammlung.')
  return zeile.id
}

/** Die Kern-API für einen Zusatz — eingefroren, genau diese fünf Einträge. */
export function kernApiFuer(name: string): KernApi {
  return Object.freeze({
    version: KERN_API_VERSION,
    versammlungsdateiEinlesen: (datei: Uint8Array) => versammlungsdateiEinlesen(datei),
    ergebnisdateiErzeugen: (versammlungRef: string) => ergebnisdateiErzeugen(veranstaltungZu(versammlungRef)),
    geraetAnmelden: (versammlungRef: string) => {
      const geraet = geraetAnmelden(versammlungRef)
      return { schluessel: geraet.schluessel, schluesselId: geraet.schluesselId }
    },
    statusMelden: (status: ZusatzStatus) => {
      const eintrag = eintraege.get(name)
      if (eintrag) eintrag.status = { zustand: status.zustand, text: String(status.text).slice(0, 200) }
    }
  })
}

export interface Anmeldung {
  angenommen: boolean
  grund?: string
}

export function registerZusatz(zusatz: Zusatz): Anmeldung {
  const name = String(zusatz?.name ?? '')
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(name)) {
    logger.warn(`Zusatz abgelehnt: ungültiger Name „${name.slice(0, 40)}"`)
    return { angenommen: false, grund: 'Ungültiger Name.' }
  }
  if (eintraege.has(name)) return { angenommen: false, grund: 'Ein Zusatz dieses Namens ist bereits angemeldet.' }

  const eintrag: Eintrag = { zusatz, zustand: 'aktiv' }
  eintraege.set(name, eintrag)
  if (!kernApiPasst(String(zusatz.kernApi ?? ''))) {
    eintrag.zustand = 'abgelehnt'
    eintrag.grund = `Braucht Kern-Schnittstelle ${zusatz.kernApi}, vorhanden ist ${KERN_API_VERSION}.`
  } else if (abgeschaltet().includes(name)) {
    eintrag.zustand = 'abgeschaltet'
    eintrag.grund = 'In den Einstellungen abgeschaltet.'
  }
  if (eintrag.zustand !== 'aktiv') {
    logger.info(`Zusatz ${name} bleibt aus: ${eintrag.grund}`)
    return { angenommen: false, grund: eintrag.grund }
  }

  const scheitern = (fehler: unknown): void => {
    eintrag.zustand = 'fehler'
    eintrag.grund = `Start gescheitert: ${fehler instanceof Error ? fehler.message : String(fehler)}`.slice(0, 300)
    logger.warn(`Zusatz ${name}: ${eintrag.grund}`)
  }
  try {
    const start = zusatz.starten?.(kernApiFuer(name))
    if (start && typeof (start as Promise<void>).then === 'function') (start as Promise<void>).catch(scheitern)
  } catch (fehler) {
    scheitern(fehler)
    return { angenommen: false, grund: eintrag.grund }
  }
  logger.info(`Zusatz ${name} ${zusatz.version} angemeldet`)
  return { angenommen: true }
}

/** Startphase: alle beim Bauen eingefügten Zusätze anmelden. Ohne Zusatz geschieht nichts. */
export function zusaetzeStarten(): void {
  for (const zusatz of EINGEBAUTE_ZUSAETZE) registerZusatz(zusatz)
}

export async function zusaetzeBeenden(): Promise<void> {
  for (const eintrag of eintraege.values()) {
    if (eintrag.zustand !== 'aktiv') continue
    try {
      await eintrag.zusatz.beenden?.()
    } catch (fehler) {
      logger.warn(`Zusatz ${eintrag.zusatz.name} ließ sich nicht sauber beenden: ${String(fehler)}`)
    }
  }
  eintraege.clear()
}

function aktive(): Zusatz[] {
  return [...eintraege.values()].filter((eintrag) => eintrag.zustand === 'aktiv').map((eintrag) => eintrag.zusatz)
}

export interface ZusatzUebersicht {
  name: string
  bezeichnung: string
  version: string
  zustand: Zustand
  grund?: string
  status?: ZusatzStatus
}

export function zusatzListe(): ZusatzUebersicht[] {
  return [...eintraege.values()].map(({ zusatz, zustand, grund, status }) => ({
    name: zusatz.name,
    bezeichnung: String(zusatz.bezeichnung ?? zusatz.name),
    version: String(zusatz.version ?? ''),
    zustand,
    ...(grund ? { grund } : {}),
    ...(status ? { status } : {})
  }))
}

/** Einen Zusatz ab- oder wieder anschalten. Wirkt beim nächsten Start. */
export function zusatzSchalten(name: string, an: boolean): string[] {
  requirePermission('system.manage')
  const liste = new Set(abgeschaltet())
  if (an) liste.delete(name)
  else liste.add(name)
  const wert = JSON.stringify([...liste].sort())
  db()
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    )
    .run(EINSTELLUNG_ABGESCHALTET, wert, new Date().toISOString())
  return [...liste].sort()
}

/** Prüfpunkte für den Systemcheck. */
export function zusatzPruefpunkte(): PreflightItem[] {
  const liste = zusatzListe()
  if (liste.length === 0) {
    return [{ key: 'zusaetze', label: 'Zusätze', status: 'ok', detail: 'Keine Zusätze — Votura arbeitet eigenständig.' }]
  }
  return liste.map((eintrag) => ({
    key: `zusatz-${eintrag.name}`,
    label: `Zusatz ${eintrag.bezeichnung}`,
    status:
      eintrag.zustand === 'aktiv'
        ? eintrag.status?.zustand === 'warn'
          ? 'warn'
          : 'ok'
        : eintrag.zustand === 'abgeschaltet'
          ? 'ok'
          : 'warn',
    detail:
      eintrag.zustand === 'aktiv'
        ? (eintrag.status?.text ?? `Fassung ${eintrag.version} angemeldet.`)
        : `${eintrag.grund ?? 'Aus.'} Votura arbeitet ohne ihn; Austauschdateien gehen über den Datenträger.`
  }))
}

/* ------------------------------------------------------------ Ereignisse */

/** Ein Ereignis an alle aktiven Zusätze — nur aus dem Katalog, nie blockierend. */
export function ereignisMelden(ereignis: ZusatzEreignis): void {
  if (!(ZUSATZ_EREIGNISSE as readonly string[]).includes(ereignis.art)) {
    throw new Error(`Ereignis „${String(ereignis.art)}" steht nicht im Katalog.`)
  }
  const empfaenger = aktive().filter((zusatz) => typeof zusatz.ereignis === 'function')
  if (empfaenger.length === 0) return
  const kopie = Object.freeze({ art: ereignis.art, daten: Object.freeze(structuredClone(ereignis.daten)) }) as ZusatzEreignis
  queueMicrotask(() => {
    for (const zusatz of empfaenger) {
      try {
        zusatz.ereignis!(kopie)
      } catch (fehler) {
        logger.warn(`Zusatz ${zusatz.name}: Ereignis ${kopie.art} nicht verarbeitet: ${String(fehler)}`)
      }
    }
  })
}

function kennungVon(tabelle: 'events' | 'rounds' | 'motions', id: string | undefined): string | null {
  if (!id) return null
  const zeile = db().prepare(`SELECT external_ref FROM ${tabelle} WHERE id = ?`).get<{ external_ref: string | null }>(id)
  return zeile?.external_ref ?? null
}

function versammlungVonWahlgang(roundId: string): string | null {
  const zeile = db()
    .prepare(`SELECT e.external_ref FROM rounds r JOIN events e ON e.id = r.event_id WHERE r.id = ?`)
    .get<{ external_ref: string | null }>(roundId)
  return zeile?.external_ref ?? null
}

/**
 * Nach jedem erfolgreichen Aufruf der Bedien-API: Erlaubtes melden.
 *
 * Nur Versammlungen aus einer Versammlungsdatei lösen Ereignisse aus — für
 * alles andere gibt es keine Gegenseite. Fehler hier dürfen die Bedienung nie
 * stören.
 */
export function nachAufruf(methode: string, ergebnis: unknown): void {
  if (aktive().length === 0) return
  try {
    if (methode === 'result.confirm') {
      const result = ergebnis as ElectionResult
      if (!result?.confirmedAt) return
      const versammlungRef = versammlungVonWahlgang(result.electionRoundId)
      const wahlgangRef = kennungVon('rounds', result.electionRoundId) ?? `votura:${result.electionRoundId}`
      const festgestellt = wahlgangErgebnis(result.electionRoundId)
      if (versammlungRef && festgestellt) {
        ereignisMelden({ art: 'wahlgang.festgestellt', daten: { versammlungRef, wahlgangRef, ergebnis: festgestellt } })
      }
    } else if (methode === 'motion.setStatus') {
      const antrag = ergebnis as Antrag
      if (antrag?.status !== 'beschlossen' && antrag?.status !== 'abgelehnt') return
      const versammlungRef = kennungVon('events', antrag.eventId)
      if (!versammlungRef) return
      ereignisMelden({
        art: 'antrag.beschieden',
        daten: {
          versammlungRef,
          antragRef: kennungVon('motions', antrag.id) ?? `votura:${antrag.id}`,
          status: antrag.status,
          ...(antrag.roundId ? { wahlgangRef: kennungVon('rounds', antrag.roundId) ?? `votura:${antrag.roundId}` } : {})
        }
      })
    } else if (methode === 'event.close') {
      const event = ergebnis as ElectionEvent
      const versammlungRef = kennungVon('events', event?.id)
      if (!versammlungRef || !event.closedAt) return
      ereignisMelden({
        art: 'versammlung.abgeschlossen',
        daten: { versammlungRef, abgeschlossenAm: aufDieMinute(event.closedAt) }
      })
    }
  } catch (fehler) {
    logger.warn(`Zusatz-Ereignis nach ${methode} nicht gemeldet: ${String(fehler)}`)
  }
}

/* ------------------------------------------- Importquelle, Exportziel */

function aktiverZusatz(name: string): Zusatz {
  const eintrag = eintraege.get(name)
  if (!eintrag || eintrag.zustand !== 'aktiv') throw new Error('Dieser Zusatz ist nicht aktiv.')
  return eintrag.zusatz
}

/** Versammlungsdatei über die Importquelle eines Zusatzes holen und einlesen. */
export async function ausZusatzEinlesen(name: string): Promise<EinleseErgebnis | null> {
  requirePermission('event.manage')
  const quelle = aktiverZusatz(name).importquelle
  if (!quelle) throw new Error('Dieser Zusatz liefert keine Versammlungsdateien.')
  const datei = await quelle.holen()
  return datei ? versammlungsdateiEinlesen(datei) : null
}

/** Ergebnisdatei erzeugen und an das Exportziel eines Zusatzes geben. */
export async function anZusatzAbgeben(name: string, eventId: UUID): Promise<void> {
  requirePermission('event.manage')
  const ziel = aktiverZusatz(name).exportziel
  if (!ziel) throw new Error('Dieser Zusatz nimmt keine Ergebnisdateien an.')
  await ziel.abgeben(ergebnisdateiErzeugen(eventId))
}

/**
 * Einen gescannten Code über die Ausweisprüfer der Zusätze zuordnen.
 *
 * Der Zusatz nennt nur eine fremde Kennung; ob die Person eingelassen wird
 * und ob sie stimmen darf, entscheidet weiter der Kern.
 */
export async function ausweisPruefen(code: string, eventId: UUID): Promise<UUID | null> {
  requirePermission('participant.manage')
  const versammlungRef = kennungVon('events', eventId)
  if (!versammlungRef) return null
  for (const zusatz of aktive()) {
    if (!zusatz.ausweispruefer) continue
    try {
      const treffer = await zusatz.ausweispruefer.pruefen(code, versammlungRef)
      if (!treffer) continue
      const zeile = db()
        .prepare(`SELECT id FROM participants WHERE event_id = ? AND external_ref = ?`)
        .get<{ id: string }>(eventId, treffer.teilnehmerRef)
      if (zeile) return zeile.id
    } catch (fehler) {
      logger.warn(`Zusatz ${zusatz.name}: Ausweisprüfung gescheitert: ${String(fehler)}`)
    }
  }
  return null
}
