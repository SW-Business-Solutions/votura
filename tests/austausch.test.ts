/**
 * Rundlauf des Austauschs gegen die echten Dienste (ADR-0010) — ohne Zusatz
 * und ohne Netz.
 *
 * Ein Herausgeber (hier nur ein Schlüsselpaar im Test) bereitet eine
 * Versammlung vor, Votura liest sie ein, die Versammlung läuft, und Votura
 * gibt das Ergebnis zurück. Der Herausgeber entschlüsselt es und prüft es
 * gegen das Schema. Alle Personen sind erfunden.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'votura-austausch-'))

vi.mock('electron', () => ({
  app: { getPath: (name: string) => join(root, name), getVersion: () => '0.1.0-test' },
  dialog: { showErrorBox: () => undefined },
  ipcMain: { handle: () => undefined },
  BrowserWindow: class {},
  screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 0 }) },
  powerSaveBlocker: { start: () => 0, stop: () => undefined },
  shell: { openExternal: () => undefined },
  session: { defaultSession: {} },
  Menu: { setApplicationMenu: () => undefined }
}))

const { initDatabase, closeDatabase, db } = await import('../src/main/db')
const { initLogger } = await import('../src/main/logger')
const auth = await import('../src/main/services/auth')
const events = await import('../src/main/services/events')
const teilnehmer = await import('../src/main/services/participants')
const agenda = await import('../src/main/services/agenda')
const kandidaten = await import('../src/main/services/candidates')
const antraege = await import('../src/main/services/antraege')
const audit = await import('../src/main/services/audit')
const huelle = await import('../src/main/austausch/huelle')
const schluessel = await import('../src/main/austausch/schluessel')
const ablage = await import('../src/main/austausch/schluesselablage')
const dateien = await import('../src/main/austausch/dateien')
const zusaetze = await import('../src/main/zusatz/zusaetze')
const { EINGEBAUTE_ZUSAETZE } = await import('../src/main/zusatz/eingebaut')
const { SCHEMA_ERGEBNIS_1 } = await import('../src/shared/austausch-schema')
const { schemaPruefen } = await import('../src/shared/schema-pruefung')
const { FORMAT_VERSAMMLUNG } = await import('../src/shared/austausch')
type VersammlungsDatei = import('../src/shared/austausch').VersammlungsDatei
type ErgebnisDatei = import('../src/shared/austausch').ErgebnisDatei

const VERSAMMLUNG_REF = 'versammlung-4f1c'
const herausgeber = huelle.neuesSchluesselpaar()
const herausgeberText = schluessel.schluesselAlsText(herausgeber)

function versammlung(): VersammlungsDatei {
  return {
    format: FORMAT_VERSAMMLUNG,
    version: '1.0',
    versammlung: {
      ref: VERSAMMLUNG_REF,
      titel: 'Mitgliederversammlung Frühjahr',
      organisation: 'Musterverein Beispielstadt',
      kurzcode: 'MV27',
      datum: '2027-03-06',
      ort: 'Bürgerhaus Musterstadt',
      stimmberechtigte: 3,
      regelwerk: { name: 'Wahlordnung', fassung: 'Fassung 2025', stand: '2027-02-01' }
    },
    teilnehmer: [
      { ref: 'p-3', nummer: '1003', nachname: 'Beispiel', vorname: 'Peter', gewicht: 1, stimmberechtigt: true },
      { ref: 'p-1', nummer: '1001', nachname: 'Mustermann', vorname: 'Max', gewicht: 1, stimmberechtigt: true },
      { ref: 'p-2', nummer: '1002', nachname: 'Musterfrau', vorname: 'Erika', gewicht: 2, stimmberechtigt: true },
      { ref: 'p-4', nachname: 'Gast', vorname: 'Gerda', gewicht: 1, stimmberechtigt: false }
    ],
    wahlgaenge: [
      {
        ref: 'w-vorsitz',
        titel: 'Wahl des Vorsitzes',
        zweck: 'chairperson',
        verfahren: 'single_multiple_candidates',
        plaetze: 1,
        hoechstStimmen: 1,
        bewerber: [
          { ref: 'b-1', vorname: 'Max', nachname: 'Mustermann', anzeigename: 'Max Mustermann' },
          { ref: 'b-2', vorname: 'Erika', nachname: 'Musterfrau', anzeigename: 'Erika Musterfrau' }
        ]
      }
    ],
    tagesordnung: [
      { ref: 'top-1', nummer: 'TOP 1', titel: 'Begrüßung' },
      { ref: 'top-2', nummer: 'TOP 2', titel: 'Wahl des Vorsitzes', wahlgangRef: 'w-vorsitz' },
      { ref: 'top-3', nummer: 'TOP 3', titel: 'Anträge', notiz: 'Anträge in der Reihenfolge des Eingangs' }
    ],
    antraege: [
      {
        ref: 'a-2',
        art: 'aenderung',
        nummer: 'Ä 1',
        titel: 'Änderung zu A 1',
        text: 'Statt „einmal" wird „zweimal" gesetzt.',
        antragsteller: 'Erika Musterfrau',
        bezugRef: 'a-1'
      },
      {
        ref: 'a-1',
        art: 'haupt',
        nummer: 'A 1',
        titel: 'Sitzungen im Jahr',
        text: 'Der Vorstand tagt einmal im Monat.',
        antragsteller: 'Max Mustermann'
      }
    ]
  }
}

function datei(inhalt: unknown, geraet: { schluessel: string }, optionen: { gueltigBis?: string; version?: string } = {}): Buffer {
  const empfaenger = schluessel.schluesselAusText(geraet.schluessel)
  return huelle.paketAlsDatei(
    huelle.versiegeln({
      format: FORMAT_VERSAMMLUNG,
      version: optionen.version ?? '1.0',
      versammlungRef: VERSAMMLUNG_REF,
      seq: 1,
      gueltigBis: optionen.gueltigBis ?? '2099-01-01T00:00:00.000Z',
      loeschenBis: '2099-01-08T00:00:00.000Z',
      inhalt,
      absender: { signatur: herausgeber.signatur, privatSignatur: herausgeber.privat.signatur },
      empfaenger
    })
  )
}

function ergebnisOeffnen(roh: Buffer): ErgebnisDatei {
  const paket = huelle.paketLesen(roh)
  const geraet = schluessel.geraetFuer(VERSAMMLUNG_REF)!
  return huelle.oeffnen(paket, {
    absender: (kennung) => (kennung === geraet.schluesselId ? schluessel.schluesselAusText(geraet.schluessel).signatur : null),
    empfaenger: (kennung) =>
      kennung === huelle.schluesselId(herausgeber.signatur)
        ? { austausch: herausgeber.austausch, privatAustausch: herausgeber.privat.austausch }
        : null
  }) as ErgebnisDatei
}

let eventId = ''
let ergebnis: ErgebnisDatei

beforeAll(() => {
  initLogger(join(root, 'logs'))
  initDatabase(join(root, 'data', 'test.sqlite'))
  ablage.setzeSchluesselablage(ablage.fluechtigeAblage())
  db()
    .prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, active, created_at)
       VALUES ('user-1', 'wahlleitung', 'Wahlleitung', ?, 'ADMIN', 1, ?)`
    )
    .run(auth.hashSecret('geheim-1234'), new Date().toISOString())
  auth.login('wahlleitung', 'geheim-1234')
})

afterAll(() => closeDatabase())

describe('Ohne Zusatz', () => {
  it('kein Zusatz ist eingebaut, der Systemcheck meldet Eigenständigkeit', () => {
    expect(EINGEBAUTE_ZUSAETZE).toEqual([])
    zusaetze.zusaetzeStarten()
    expect(zusaetze.zusatzListe()).toEqual([])
    expect(zusaetze.zusatzPruefpunkte()).toEqual([
      expect.objectContaining({ key: 'zusaetze', status: 'ok' })
    ])
  })
})

describe('Versammlungsdatei einlesen', () => {
  it('lehnt eine Datei ab, solange der Herausgeber nicht vertraut ist', () => {
    const geraet = schluessel.geraetAnmelden(VERSAMMLUNG_REF)
    expect(() => dateien.versammlungsdateiEinlesen(datei(versammlung(), geraet))).toThrow(/nicht als vertraut/)
  })

  it('zeigt auf beiden Seiten dieselbe Sicherheitszahl', () => {
    const eingetragen = schluessel.herausgeberEintragen({ name: 'Mitgliederverwaltung Test', schluessel: herausgeberText })
    const geraet = schluessel.geraetFuer(VERSAMMLUNG_REF)!
    const hier = schluessel.sicherheitszahlFuer(eingetragen.id, VERSAMMLUNG_REF)
    const dort = huelle.sicherheitszahl(schluessel.schluesselAusText(geraet.schluessel).signatur, herausgeber.signatur)
    expect(hier).toMatch(/^\d{6}$/)
    expect(hier).toBe(dort)
  })

  it('lehnt eine Datei für ein anderes Gerät ab', () => {
    const fremd = huelle.neuesSchluesselpaar()
    expect(() =>
      dateien.versammlungsdateiEinlesen(datei(versammlung(), { schluessel: schluessel.schluesselAlsText(fremd) }))
    ).toThrow(/anderes Gerät/)
  })

  it('lehnt abgelaufene Dateien und fremde Hauptversionen mit Klartext ab', () => {
    const geraet = schluessel.geraetFuer(VERSAMMLUNG_REF)!
    expect(() =>
      dateien.versammlungsdateiEinlesen(datei(versammlung(), geraet, { gueltigBis: '2020-01-01T00:00:00.000Z' }))
    ).toThrow(/abgelaufen/)
    expect(() => dateien.versammlungsdateiEinlesen(datei(versammlung(), geraet, { version: '2.0' }))).toThrow(
      /neuere Votura-Fassung/
    )
  })

  it('lehnt eine Datei mit kaputtem Bezug ab und legt nichts an', () => {
    const kaputt = versammlung()
    kaputt.tagesordnung[1].wahlgangRef = 'gibt-es-nicht'
    const vorher = events.listEvents().length
    expect(() => dateien.versammlungsdateiEinlesen(datei(kaputt, schluessel.geraetFuer(VERSAMMLUNG_REF)!))).toThrow(
      /Wahlgang fehlt/
    )
    expect(events.listEvents()).toHaveLength(vorher)
  })

  it('legt Veranstaltung, Teilnehmer, Wahlgang, Tagesordnung und Anträge mit Kennungen an', () => {
    const inhalt = { ...versammlung(), zukunft: { neu: true } }
    ;(inhalt.teilnehmer[0] as Record<string, unknown>).gliederungNeu = 'Nord'
    const roh = datei(inhalt, schluessel.geraetFuer(VERSAMMLUNG_REF)!)
    const erst = dateien.versammlungsdateiEinlesen(roh)
    eventId = erst.eventId
    expect(erst.bereitsUebernommen).toBe(false)
    expect(erst.nichtVerarbeitet).toEqual(['$.teilnehmer[].gliederungNeu', '$.zukunft'])

    const event = events.getEvent(eventId)
    expect(event.title).toBe('Mitgliederversammlung Frühjahr')
    expect(event.orgCode).toBe('MV27')
    expect(teilnehmer.listParticipants(eventId)).toHaveLength(4)
    expect(agenda.listAgenda(eventId).map((punkt) => punkt.label)).toEqual(['TOP 1', 'TOP 2', 'TOP 3'])
    expect(antraege.listAntraege(eventId)).toHaveLength(2)

    const refs = db()
      .prepare(`SELECT external_ref AS ref FROM participants WHERE event_id = ? ORDER BY external_ref`)
      .all<{ ref: string }>(eventId)
      .map((zeile) => zeile.ref)
    expect(refs).toEqual(['p-1', 'p-2', 'p-3', 'p-4'])

    /* Dieselbe Datei ein zweites Mal: nichts doppelt. */
    const zweit = dateien.versammlungsdateiEinlesen(roh)
    expect(zweit).toMatchObject({ eventId, bereitsUebernommen: true })
    expect(events.listEvents()).toHaveLength(1)
  })

  it('vermerkt den Austausch im Audit ohne Personendaten', () => {
    const eintrag = audit.listAudit({ eventId }).find((zeile) => zeile.action === 'exchange.imported')
    expect(eintrag).toBeDefined()
    expect(JSON.stringify(eintrag)).not.toMatch(/Mustermann|Musterfrau|Beispiel/)
    expect(audit.verifyAuditChain().ok).toBe(true)
  })
})

describe('Ergebnisdatei erzeugen', () => {
  it('gibt Anwesenheit, Nachmeldungen, Ergebnis und Beschluss zurück', () => {
    const personen = teilnehmer.listParticipants(eventId)
    const max = personen.find((person) => person.lastName === 'Mustermann')!
    const erika = personen.find((person) => person.lastName === 'Musterfrau')!
    teilnehmer.setAttendance(max.id, 'in')
    teilnehmer.setAttendance(erika.id, 'in')
    const vorOrt = teilnehmer.addParticipant({ eventId, number: '1009', lastName: 'Nachzügler', firstName: 'Nina' })
    teilnehmer.setAttendance(vorOrt.id, 'in')

    const wahlgang = db().prepare(`SELECT id FROM rounds WHERE event_id = ?`).get<{ id: string }>(eventId)!
    const bewerber = kandidaten.listCandidates(wahlgang.id)
    const gewaehlt = bewerber.find((eintrag) => eintrag.lastName === 'Mustermann')!
    /* Feststellung und Bestätigung wie nach einer Auszählung — der Weg dorthin ist in integration.test.ts geprüft. */
    db()
      .prepare(
        `INSERT INTO results (id, round_id, ballots_cast, valid_ballots, invalid_ballots, abstentions, result_json,
                              entered_by, entered_by_name, final_decision, elected_ids_json, rank_order_json,
                              created_at, confirmed_at)
         VALUES ('r-1', ?, 3, 3, 0, 0, '{}', 'user-1', 'Wahlleitung', 'elected', ?, ?, ?, ?)`
      )
      .run(
        wahlgang.id,
        JSON.stringify([gewaehlt.id]),
        JSON.stringify([gewaehlt.id]),
        '2027-03-06T10:41:37.512Z',
        '2027-03-06T10:42:59.999Z'
      )

    const hauptantrag = antraege.listAntraege(eventId).find((antrag) => antrag.art === 'haupt')!
    antraege.antragStand({ id: hauptantrag.id, status: 'beschlossen' })
    const top1 = agenda.listAgenda(eventId)[0]
    agenda.updateAgendaItem({ id: top1.id, done: true })
    agenda.addAgendaItem({ eventId, title: 'Verschiedenes' })

    const erzeugt = dateien.ergebnisdateiErzeugen(eventId)
    expect(erzeugt.dateiname).toBe('MV27-ergebnis-1.voturapaket')
    ergebnis = ergebnisOeffnen(erzeugt.datei)
    const pruefung = schemaPruefen(SCHEMA_ERGEBNIS_1, ergebnis)
    expect(pruefung.fehler).toEqual([])
    expect(pruefung.unbekannt).toEqual([])

    expect(ergebnis.versammlung).toEqual({ ref: VERSAMMLUNG_REF, status: 'offen' })
    expect(ergebnis.teilnehmer.map((person) => [person.ref, person.anwesend])).toEqual([
      ['p-1', true],
      ['p-2', true],
      ['p-3', false],
      ['p-4', false]
    ])
    expect(ergebnis.nachgemeldet).toEqual([
      {
        ref: `votura:${vorOrt.id}`,
        nummer: '1009',
        nachname: 'Nachzügler',
        vorname: 'Nina',
        gewicht: 1,
        stimmberechtigt: true,
        anwesend: true
      }
    ])
    expect(ergebnis.wahlgaenge[0]).toMatchObject({
      ref: 'w-vorsitz',
      bewerberVorOrt: [],
      ergebnis: {
        festgestelltAm: '2027-03-06T10:42:00.000Z',
        abgegeben: 3,
        gewaehlt: ['b-1'],
        rangfolge: ['b-1'],
        entscheidung: 'elected'
      }
    })
    expect(ergebnis.antraege.find((antrag) => antrag.ref === 'a-1')?.status).toBe('beschlossen')
    expect(ergebnis.tagesordnung.map((punkt) => [punkt.ref.startsWith('votura:') ? 'vor Ort' : punkt.ref, punkt.erledigt])).toEqual([
      ['top-1', true],
      ['top-2', false],
      ['top-3', false],
      ['vor Ort', false]
    ])
    expect(ergebnis.nichtVerarbeitet).toEqual(['$.teilnehmer[].gliederungNeu', '$.zukunft'])
  })

  it('zählt die Folgenummer je Versammlung hoch', () => {
    expect(dateien.ergebnisdateiErzeugen(eventId).kopf.seq).toBe(2)
  })

  it('nimmt nach dem Schließen den Abschluss auf die Minute mit', () => {
    db().prepare(`UPDATE rounds SET status = 'completed' WHERE event_id = ?`).run(eventId)
    events.closeEvent(eventId)
    const nachher = ergebnisOeffnen(dateien.ergebnisdateiErzeugen(eventId).datei)
    expect(nachher.versammlung.status).toBe('abgeschlossen')
    expect(nachher.versammlung.abgeschlossenAm).toMatch(/T\d{2}:\d{2}:00\.000Z$/)
  })
})

describe('Wächter: was den Rechner nie verlässt', () => {
  const VERBOTEN = [
    'cast_ballots',
    'voting_rights',
    'signing_queue',
    'ballot_issues',
    'card_assignments',
    'pass_hash',
    'code_hash',
    'attendance_log',
    'used_at',
    'issued_at'
  ]

  function schluesselVon(wert: unknown, sammlung = new Set<string>()): Set<string> {
    if (Array.isArray(wert)) wert.forEach((eintrag) => schluesselVon(eintrag, sammlung))
    else if (wert && typeof wert === 'object') {
      for (const [name, inhalt] of Object.entries(wert)) {
        sammlung.add(name)
        schluesselVon(inhalt, sammlung)
      }
    }
    return sammlung
  }

  it('enthält keine Felder aus Urne, Berechtigungen, Ausgaben oder Einlass', () => {
    const text = JSON.stringify(ergebnis).toLowerCase()
    for (const wort of VERBOTEN) expect(text).not.toContain(wort)
    const felder = [...schluesselVon(ergebnis)].map((name) => name.toLowerCase())
    expect(felder.filter((name) => /stimmzettel|ballot|vote|urne|pass|karte|card|ausgabe|issue/.test(name))).toEqual([])
  })

  it('enthält keine Zeitpunkte genauer als die Minute', () => {
    const zeiten = JSON.stringify(ergebnis).match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g) ?? []
    expect(zeiten.length).toBeGreaterThan(0)
    for (const zeit of zeiten) expect(zeit).toMatch(/T\d{2}:\d{2}:00(\.000)?Z$/)
  })

  it('schreibt keinen privaten Schlüssel im Klartext in die Datenbank', () => {
    const zeilen = db().prepare(`SELECT sealed_private, sealed_with FROM device_keys`).all<{ sealed_private: string | null; sealed_with: string | null }>()
    for (const zeile of zeilen) {
      expect(zeile.sealed_private ?? '').not.toMatch(/PRIVATE KEY|^MC4CAQAw/)
    }
  })

  it('macht nach dem Vernichten des Geräteschlüssels keine Ergebnisdatei mehr', () => {
    schluessel.geraetVernichten(VERSAMMLUNG_REF)
    expect(() => dateien.ergebnisdateiErzeugen(eventId)).toThrow(/Geräteschlüssel/)
  })
})
