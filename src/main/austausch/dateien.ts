/**
 * Versammlungsdatei einlesen, Ergebnisdatei erzeugen (ADR-0010).
 *
 * Geschrieben wird ausschließlich über die vorhandenen Dienste — dieselben
 * Prüfungen, dieselben Audit-Einträge wie bei der Eingabe von Hand. Die
 * fremde Kennung kommt danach an die neue Zeile. Das Einlesen läuft in einer
 * Transaktion: Scheitert ein Teil, bleibt nichts zurück.
 *
 * Was den Rechner verlässt, steht in `ergebnisInhalt()` und nirgends sonst.
 * Stimmzettel, Berechtigungen, Ausgaben, Kartenzuweisungen und einzelne
 * Zeitpunkte des Einlasses gehören nicht dazu (Test `austausch-waechter`).
 */
import { randomUUID } from 'node:crypto'
import {
  aufDieMinute,
  FORMAT_ERGEBNIS,
  FORMAT_FASSUNG,
  FORMAT_VERSAMMLUNG,
  vorOrtKennung,
  type ErgebnisDatei,
  type PaketKopf,
  type VersammlungsDatei,
  type WahlgangErgebnis
} from '@shared/austausch'
import { SCHEMA_VERSAMMLUNG_1 } from '@shared/austausch-schema'
import { schemaPruefen } from '@shared/schema-pruefung'
import type { CandidateInput } from '@shared/ipc'
import type { ElectionProcedure, ElectionPurpose, UUID } from '@shared/types'
import { db } from '../db'
import { addAgendaItem, listAgenda, reorderAgenda, updateAgendaItem } from '../services/agenda'
import { antragAnlegen, listAntraege } from '../services/antraege'
import { appendAudit } from '../services/audit'
import { requirePermission } from '../services/auth'
import { addCandidates, listCandidates } from '../services/candidates'
import { createEvent, getEvent } from '../services/events'
import { addParticipant, listParticipants, roundPresence } from '../services/participants'
import { getResult } from '../services/results'
import { createRound, getRound, listRounds } from '../services/rounds'
import { oeffnen, paketAlsDatei, paketLesen, PaketFehler, versiegeln } from './huelle'
import { geraetMitVeranstaltung, geraetPrivat, vertrauterHerausgeber } from './schluessel'

/* ------------------------------------------------------------ Kennungen */

type KennungsTabelle = 'events' | 'participants' | 'agenda_items' | 'motions' | 'rounds' | 'candidates'

function kennungSetzen(tabelle: KennungsTabelle, id: string, ref: string): void {
  db().prepare(`UPDATE ${tabelle} SET external_ref = ? WHERE id = ?`).run(ref, id)
}

/** Kennungen einer Veranstaltung: interne ID → fremde Kennung, sonst `votura:<id>`. */
function kennungen(sql: string, ...parameter: string[]): (id: string) => string {
  const karte = new Map(
    db()
      .prepare(sql)
      .all<{ id: string; external_ref: string | null }>(...parameter)
      .map((zeile) => [zeile.id, zeile.external_ref] as const)
  )
  return (id) => karte.get(id) || vorOrtKennung(id)
}

function hatKennung(sql: string, ...parameter: string[]): Set<string> {
  return new Set(
    db()
      .prepare(sql)
      .all<{ id: string; external_ref: string | null }>(...parameter)
      .filter((zeile) => Boolean(zeile.external_ref))
      .map((zeile) => zeile.id)
  )
}

/* ---------------------------------------------------- Einlesen (hin) */

export interface EinleseErgebnis {
  eventId: UUID
  paketId: string
  /** Dieselbe Datei kam schon einmal — nichts wurde verändert. */
  bereitsUebernommen: boolean
  /** Felder, die diese Fassung nicht kennt und übergangen hat. */
  nichtVerarbeitet: string[]
}

function eindeutig(liste: { ref: string }[], was: string): Set<string> {
  const gesehen = new Set<string>()
  for (const eintrag of liste) {
    if (gesehen.has(eintrag.ref)) throw new PaketFehler(`${was}: Die Kennung „${eintrag.ref.slice(0, 60)}" kommt doppelt vor.`)
    gesehen.add(eintrag.ref)
  }
  return gesehen
}

/** Bezüge innerhalb der Datei, die ein Schema nicht prüfen kann. */
function bezuegePruefen(inhalt: VersammlungsDatei): void {
  eindeutig(inhalt.teilnehmer, 'Teilnehmer')
  const wahlgaenge = eindeutig(inhalt.wahlgaenge, 'Wahlgänge')
  eindeutig(inhalt.tagesordnung, 'Tagesordnung')
  for (const wahlgang of inhalt.wahlgaenge) {
    eindeutig(wahlgang.bewerber, `Bewerber in „${wahlgang.titel}"`)
    for (const bewerber of wahlgang.bewerber) {
      if (bewerber.position !== undefined && bewerber.position >= (wahlgang.positionen?.length ?? 0)) {
        throw new PaketFehler(`Bewerber in „${wahlgang.titel}": Position ${bewerber.position} gibt es nicht.`)
      }
    }
  }
  const zugeordnet = new Set<string>()
  for (const punkt of inhalt.tagesordnung) {
    if (!punkt.wahlgangRef) continue
    if (!wahlgaenge.has(punkt.wahlgangRef)) {
      throw new PaketFehler(`Tagesordnung „${punkt.titel}": Der genannte Wahlgang fehlt in der Datei.`)
    }
    if (zugeordnet.has(punkt.wahlgangRef)) {
      throw new PaketFehler(`Tagesordnung: Ein Wahlgang ist mehreren Punkten zugeordnet.`)
    }
    zugeordnet.add(punkt.wahlgangRef)
  }
  const antraege = eindeutig(inhalt.antraege, 'Anträge')
  const hauptantraege = new Set(inhalt.antraege.filter((antrag) => antrag.art === 'haupt').map((antrag) => antrag.ref))
  for (const antrag of inhalt.antraege) {
    if (antrag.art === 'aenderung') {
      if (!antrag.bezugRef || !antraege.has(antrag.bezugRef) || !hauptantraege.has(antrag.bezugRef)) {
        throw new PaketFehler(`Antrag ${antrag.nummer}: Der Hauptantrag fehlt in der Datei.`)
      }
    }
  }
}

/**
 * Eine Versammlungsdatei prüfen und als neue Veranstaltung anlegen.
 *
 * Voraussetzungen: Der Herausgeber ist als vertraut eingetragen, und dieser
 * Rechner ist für die Versammlung angemeldet (Geräteschlüssel).
 */
export function versammlungsdateiEinlesen(datei: Uint8Array): EinleseErgebnis {
  const sitzung = requirePermission('event.manage')
  const paket = paketLesen(datei)
  const kopf = paket.kopf
  if (kopf.format !== FORMAT_VERSAMMLUNG) {
    throw new PaketFehler('Das ist keine Versammlungsdatei.')
  }

  const frueher = db()
    .prepare(`SELECT event_id FROM exchange_files WHERE direction = 'ein' AND package_id = ?`)
    .get<{ event_id: string | null }>(kopf.paketId)
  if (frueher?.event_id) {
    return { eventId: frueher.event_id, paketId: kopf.paketId, bereitsUebernommen: true, nichtVerarbeitet: [] }
  }
  if (kopf.gueltigBis && Date.parse(kopf.gueltigBis) < Date.now()) {
    throw new PaketFehler('Die Datei ist abgelaufen. Bitte beim Herausgeber eine neue anfordern.')
  }

  const roh = oeffnen(paket, {
    absender: (kennung) => vertrauterHerausgeber(kennung, kopf.versammlungRef)?.signatur ?? null,
    empfaenger: (kennung) => {
      const geraet = geraetPrivat(kennung)
      if (!geraet || geraet.versammlungRef !== kopf.versammlungRef) return null
      return { austausch: geraet.austausch, privatAustausch: geraet.privatAustausch }
    }
  })
  const pruefung = schemaPruefen(SCHEMA_VERSAMMLUNG_1, roh)
  if (pruefung.fehler.length > 0) {
    throw new PaketFehler(`Die Versammlungsdatei ist fehlerhaft:\n${pruefung.fehler.slice(0, 5).join('\n')}`)
  }
  const inhalt = roh as VersammlungsDatei
  if (inhalt.versammlung.ref !== kopf.versammlungRef) {
    throw new PaketFehler('Kopf und Inhalt nennen verschiedene Versammlungen.')
  }
  bezuegePruefen(inhalt)
  const schonDa = db()
    .prepare(`SELECT id FROM events WHERE external_ref = ?`)
    .get<{ id: string }>(inhalt.versammlung.ref)
  if (schonDa) {
    throw new PaketFehler('Diese Versammlung ist auf diesem Rechner bereits geladen.')
  }

  const eventId = db().transaction(() => anlegen(inhalt))
  geraetMitVeranstaltung(kopf.empfaenger, eventId)
  dateiVermerken('ein', kopf, eventId, kopf.absender, pruefung.unbekannt)
  appendAudit({
    action: 'exchange.imported',
    userId: sitzung.user.id,
    userName: sitzung.user.displayName,
    eventId,
    newValue: {
      paketId: kopf.paketId,
      format: `${kopf.format}/${kopf.version}`,
      seq: kopf.seq,
      herausgeber: kopf.absender,
      teilnehmer: inhalt.teilnehmer.length,
      wahlgaenge: inhalt.wahlgaenge.length,
      tagesordnung: inhalt.tagesordnung.length,
      antraege: inhalt.antraege.length,
      nichtVerarbeitet: pruefung.unbekannt.length
    }
  })
  return { eventId, paketId: kopf.paketId, bereitsUebernommen: false, nichtVerarbeitet: pruefung.unbekannt }
}

function anlegen(inhalt: VersammlungsDatei): UUID {
  const v = inhalt.versammlung
  const event = createEvent({
    title: v.titel,
    organization: v.organisation,
    orgCode: v.kurzcode,
    date: v.datum,
    location: v.ort,
    ...(v.stimmberechtigte !== undefined ? { eligibleVoterCount: v.stimmberechtigte } : {}),
    ruleSet: {
      name: v.regelwerk.name,
      version: v.regelwerk.fassung,
      ...(v.regelwerk.quelle ? { source: v.regelwerk.quelle } : {}),
      snapshotDate: v.regelwerk.stand
    }
  })
  kennungSetzen('events', event.id, v.ref)

  for (const person of inhalt.teilnehmer) {
    const angelegt = addParticipant({
      eventId: event.id,
      ...(person.nummer ? { number: person.nummer } : {}),
      lastName: person.nachname,
      firstName: person.vorname,
      weight: person.gewicht,
      eligible: person.stimmberechtigt
    })
    kennungSetzen('participants', angelegt.id, person.ref)
  }

  const wahlgangIds = new Map<string, UUID>()
  for (const plan of inhalt.wahlgaenge) {
    const wahlgang = createRound({
      eventId: event.id,
      title: plan.titel,
      purpose: plan.zweck as ElectionPurpose,
      procedure: plan.verfahren as ElectionProcedure,
      seats: plan.plaetze,
      maxVotes: plan.hoechstStimmen,
      template: {},
      orderMode: 'manual',
      ...(plan.positionen?.length ? { positions: plan.positionen.map((title) => ({ title })) } : {})
    })
    kennungSetzen('rounds', wahlgang.id, plan.ref)
    wahlgangIds.set(plan.ref, wahlgang.id)

    if (plan.bewerber.length > 0) {
      const positionen = getRound(wahlgang.id).positions
      const vorher = new Set(listCandidates(wahlgang.id).map((bewerber) => bewerber.id))
      const eingaben: CandidateInput[] = plan.bewerber.map((bewerber) => ({
        firstName: bewerber.vorname,
        lastName: bewerber.nachname,
        displayName: bewerber.anzeigename,
        ...(bewerber.position !== undefined ? { positionId: positionen[bewerber.position]?.id } : {}),
        ...(bewerber.quotengruppe ? { quotengruppe: bewerber.quotengruppe } : {})
      }))
      const neu = addCandidates(wahlgang.id, eingaben).filter((bewerber) => !vorher.has(bewerber.id))
      if (neu.length !== plan.bewerber.length) {
        throw new PaketFehler(`Wahlgang „${plan.titel}": Nicht alle Bewerber ließen sich anlegen.`)
      }
      neu.forEach((bewerber, index) => kennungSetzen('candidates', bewerber.id, plan.bewerber[index].ref))
    }
  }

  /* Jeder Wahlgang hat schon seinen Punkt; die Datei legt Nummer, Titel und Reihenfolge fest. */
  const punkte = listAgenda(event.id)
  const reihenfolge: UUID[] = []
  for (const punkt of inhalt.tagesordnung) {
    let id: UUID
    if (punkt.wahlgangRef) {
      const wahlgangId = wahlgangIds.get(punkt.wahlgangRef)!
      id = punkte.find((eintrag) => eintrag.roundId === wahlgangId)!.id
      updateAgendaItem({ id, title: punkt.titel, label: punkt.nummer ?? '', note: punkt.notiz ?? '' })
    } else {
      id = addAgendaItem({
        eventId: event.id,
        title: punkt.titel,
        ...(punkt.nummer ? { label: punkt.nummer } : {}),
        ...(punkt.notiz ? { note: punkt.notiz } : {})
      }).id
    }
    kennungSetzen('agenda_items', id, punkt.ref)
    reihenfolge.push(id)
  }
  const rest = listAgenda(event.id)
    .map((eintrag) => eintrag.id)
    .filter((id) => !reihenfolge.includes(id))
  if (reihenfolge.length > 0) reorderAgenda(event.id, [...reihenfolge, ...rest])

  const antragIds = new Map<string, UUID>()
  const hauptZuerst = [...inhalt.antraege].sort((a, b) => Number(a.art === 'aenderung') - Number(b.art === 'aenderung'))
  for (const antrag of hauptZuerst) {
    const angelegt = antragAnlegen({
      eventId: event.id,
      art: antrag.art,
      nummer: antrag.nummer,
      titel: antrag.titel,
      text: antrag.text,
      antragsteller: antrag.antragsteller,
      ...(antrag.begruendung ? { begruendung: antrag.begruendung } : {}),
      ...(antrag.bisher ? { bisher: antrag.bisher } : {}),
      ...(antrag.bezugRef ? { bezugId: antragIds.get(antrag.bezugRef) } : {})
    })
    kennungSetzen('motions', angelegt.id, antrag.ref)
    antragIds.set(antrag.ref, angelegt.id)
  }
  return event.id
}

function dateiVermerken(
  richtung: 'ein' | 'aus',
  kopf: PaketKopf,
  eventId: UUID,
  gegenseite: string,
  nichtVerarbeitet: string[]
): void {
  db()
    .prepare(
      `INSERT INTO exchange_files (id, package_id, direction, format, format_version, assembly_ref, event_id, seq,
                                   content_hash, counterpart_key, valid_until, delete_by, unprocessed_json, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      randomUUID(),
      kopf.paketId,
      richtung,
      kopf.format,
      kopf.version,
      kopf.versammlungRef,
      eventId,
      kopf.seq,
      kopf.inhaltHash,
      gegenseite,
      kopf.gueltigBis ?? null,
      kopf.loeschenBis ?? null,
      JSON.stringify(nichtVerarbeitet),
      new Date().toISOString()
    )
}

/* --------------------------------------------------- Ergebnis (zurück) */

interface Einlesung {
  package_id: string
  assembly_ref: string
  counterpart_key: string
  delete_by: string | null
  unprocessed_json: string
}

function letzteEinlesung(eventId: UUID): Einlesung | undefined {
  return db()
    .prepare(
      `SELECT package_id, assembly_ref, counterpart_key, delete_by, unprocessed_json FROM exchange_files
       WHERE direction = 'ein' AND event_id = ? ORDER BY seq DESC, recorded_at DESC LIMIT 1`
    )
    .get<Einlesung>(eventId)
}

/** Ergebnis eines Wahlgangs — nur, wenn es festgestellt und bestätigt ist. */
export function wahlgangErgebnis(roundId: UUID, bewerberKennung?: (id: string) => string): WahlgangErgebnis | undefined {
  const ergebnis = getResult(roundId)
  if (!ergebnis?.confirmedAt) return undefined
  const kennung = bewerberKennung ?? kennungen(`SELECT id, external_ref FROM candidates WHERE round_id = ?`, roundId)
  return {
    festgestelltAm: aufDieMinute(ergebnis.confirmedAt),
    abgegeben: ergebnis.ballotsCast,
    gueltig: ergebnis.validBallots,
    ungueltig: ergebnis.invalidBallots,
    ...(ergebnis.abstentions !== undefined ? { enthaltungen: ergebnis.abstentions } : {}),
    ...(ergebnis.finalDecision ? { entscheidung: ergebnis.finalDecision } : {}),
    gewaehlt: (ergebnis.electedCandidateIds ?? []).map(kennung),
    rangfolge: (ergebnis.rankOrder ?? []).map(kennung),
    ...(ergebnis.lotDecision ? { losentscheid: ergebnis.lotDecision } : {}),
    ...(ergebnis.determination ? { feststellung: ergebnis.determination } : {})
  }
}

function sortiereTeilnehmer<T extends { nummer?: string; nachname: string; vorname: string }>(liste: T[]): T[] {
  const vergleich = new Intl.Collator('de', { numeric: true, sensitivity: 'base' })
  return [...liste].sort(
    (a, b) =>
      /* Ohne Nummer ans Ende — Gäste und Nachgemeldete haben oft keine. */
      Number(!a.nummer) - Number(!b.nummer) ||
      vergleich.compare(a.nummer ?? '', b.nummer ?? '') ||
      vergleich.compare(a.nachname, b.nachname) ||
      vergleich.compare(a.vorname, b.vorname)
  )
}

/**
 * Inhalt der Ergebnisdatei.
 *
 * Die einzige Stelle, an der festgelegt ist, was zurückgeht. Listen sind nach
 * Nummer und Name bzw. nach der Tagesordnung sortiert, nie nach Zeitpunkten;
 * Zeiten nur auf die Minute.
 */
export function ergebnisInhalt(eventId: UUID): ErgebnisDatei {
  const event = getEvent(eventId)
  const eventKennung = db().prepare(`SELECT external_ref FROM events WHERE id = ?`).get<{ external_ref: string | null }>(eventId)
  const einlesung = letzteEinlesung(eventId)
  if (!eventKennung?.external_ref || !einlesung) {
    throw new Error('Diese Veranstaltung stammt nicht aus einer Versammlungsdatei — es gibt kein Ergebnis zurückzugeben.')
  }

  const teilnehmerKennung = kennungen(`SELECT id, external_ref FROM participants WHERE event_id = ?`, eventId)
  const vonHerausgeber = hatKennung(`SELECT id, external_ref FROM participants WHERE event_id = ?`, eventId)
  const personen = listParticipants(eventId).map((person) => ({
    person,
    nummer: person.number,
    nachname: person.lastName,
    vorname: person.firstName
  }))
  const sortiert = sortiereTeilnehmer(personen)

  const wahlgangKennung = kennungen(`SELECT id, external_ref FROM rounds WHERE event_id = ?`, eventId)
  const bewerberKennung = kennungen(
    `SELECT c.id, c.external_ref FROM candidates c JOIN rounds r ON r.id = c.round_id WHERE r.event_id = ?`,
    eventId
  )
  const bewerberVonHerausgeber = hatKennung(
    `SELECT c.id, c.external_ref FROM candidates c JOIN rounds r ON r.id = c.round_id WHERE r.event_id = ?`,
    eventId
  )
  const punktKennung = kennungen(`SELECT id, external_ref FROM agenda_items WHERE event_id = ?`, eventId)
  const antragKennung = kennungen(`SELECT id, external_ref FROM motions WHERE event_id = ?`, eventId)

  return {
    format: FORMAT_ERGEBNIS,
    version: FORMAT_FASSUNG[FORMAT_ERGEBNIS],
    bezugPaketId: einlesung.package_id,
    versammlung: {
      ref: eventKennung.external_ref,
      status: event.status === 'closed' || event.status === 'archived' ? 'abgeschlossen' : 'offen',
      ...(event.closedAt ? { abgeschlossenAm: aufDieMinute(event.closedAt) } : {})
    },
    teilnehmer: sortiert
      .filter(({ person }) => vonHerausgeber.has(person.id))
      .map(({ person }) => ({
        ref: teilnehmerKennung(person.id),
        anwesend: person.present,
        stimmberechtigt: person.eligible,
        gewicht: person.weight,
        gesperrt: Boolean(person.blockedAt)
      })),
    nachgemeldet: sortiert
      .filter(({ person }) => !vonHerausgeber.has(person.id))
      .map(({ person }) => ({
        ref: teilnehmerKennung(person.id),
        ...(person.number ? { nummer: person.number } : {}),
        nachname: person.lastName,
        vorname: person.firstName,
        gewicht: person.weight,
        stimmberechtigt: person.eligible,
        anwesend: person.present
      })),
    tagesordnung: listAgenda(eventId).map((punkt) => ({
      ref: punktKennung(punkt.id),
      ...(punkt.label ? { nummer: punkt.label } : {}),
      titel: punkt.title,
      erledigt: punkt.done,
      ...(punkt.roundId ? { wahlgangRef: wahlgangKennung(punkt.roundId) } : {})
    })),
    wahlgaenge: listRounds(eventId).map((wahlgang) => {
      const stand = roundPresence(wahlgang.id)
      const ergebnis = wahlgangErgebnis(wahlgang.id, bewerberKennung)
      return {
        ref: wahlgangKennung(wahlgang.id),
        titel: wahlgang.title,
        zweck: wahlgang.purpose,
        verfahren: wahlgang.procedure,
        status: wahlgang.status,
        ...(stand
          ? { anwesenheit: { anwesend: stand.present, stimmberechtigt: stand.eligible, gewichtSumme: stand.weightSum } }
          : {}),
        bewerberVorOrt: listCandidates(wahlgang.id)
          .filter((bewerber) => !bewerberVonHerausgeber.has(bewerber.id))
          .map((bewerber) => ({ ref: bewerberKennung(bewerber.id), anzeigename: bewerber.displayName })),
        ...(ergebnis ? { ergebnis } : {})
      }
    }),
    antraege: listAntraege(eventId).map((antrag) => ({
      ref: antragKennung(antrag.id),
      nummer: antrag.nummer,
      titel: antrag.titel,
      status: antrag.status,
      ...(antrag.roundId ? { wahlgangRef: wahlgangKennung(antrag.roundId) } : {})
    })),
    nichtVerarbeitet: JSON.parse(einlesung.unprocessed_json) as string[]
  }
}

export interface ErzeugteDatei {
  datei: Buffer
  dateiname: string
  kopf: PaketKopf
}

/** Ergebnisdatei erzeugen: unterschrieben mit dem Geräteschlüssel, verschlüsselt an den Herausgeber. */
export function ergebnisdateiErzeugen(eventId: UUID): ErzeugteDatei {
  const sitzung = requirePermission('event.manage')
  const inhalt = ergebnisInhalt(eventId)
  const einlesung = letzteEinlesung(eventId)!
  const herausgeber = vertrauterHerausgeber(einlesung.counterpart_key, einlesung.assembly_ref)
  if (!herausgeber) {
    throw new Error('Der Herausgeber der Versammlungsdatei ist nicht mehr als vertraut eingetragen.')
  }
  const geraet = db()
    .prepare(`SELECT key_id FROM device_keys WHERE event_id = ? AND destroyed_at IS NULL`)
    .get<{ key_id: string }>(eventId)
  const privat = geraet ? geraetPrivat(geraet.key_id) : null
  if (!privat) {
    throw new Error('Der Geräteschlüssel dieser Versammlung ist nicht mehr vorhanden. Bitte den Rechner neu anmelden.')
  }
  const bisher = db()
    .prepare(`SELECT COALESCE(MAX(seq), 0) AS hoch FROM exchange_files WHERE direction = 'aus' AND assembly_ref = ?`)
    .get<{ hoch: number }>(einlesung.assembly_ref)
  const paket = versiegeln({
    format: FORMAT_ERGEBNIS,
    version: FORMAT_FASSUNG[FORMAT_ERGEBNIS],
    versammlungRef: einlesung.assembly_ref,
    seq: Number(bisher?.hoch ?? 0) + 1,
    ...(einlesung.delete_by ? { loeschenBis: einlesung.delete_by } : {}),
    inhalt,
    absender: { signatur: privat.signatur, privatSignatur: privat.privatSignatur },
    empfaenger: herausgeber
  })
  privat.privatSignatur.fill(0)
  privat.privatAustausch.fill(0)
  dateiVermerken('aus', paket.kopf, eventId, paket.kopf.empfaenger, [])
  appendAudit({
    action: 'exchange.exported',
    userId: sitzung.user.id,
    userName: sitzung.user.displayName,
    eventId,
    newValue: { paketId: paket.kopf.paketId, format: `${paket.kopf.format}/${paket.kopf.version}`, seq: paket.kopf.seq }
  })
  const event = getEvent(eventId)
  return {
    datei: paketAlsDatei(paket),
    dateiname: `${event.orgCode}-ergebnis-${paket.kopf.seq}.voturapaket`,
    kopf: paket.kopf
  }
}
