/**
 * Zusatz-Schnittstelle (ADR-0010): Anmeldung, Kern-API, Ereignisse — und der
 * Wächter, der die Grenze festhält.
 *
 * Der Wächter ist absichtlich grob: Er liest den Quelltext. Wer die Grenze
 * verschieben will, muss diesen Test ändern — und das fällt im Review auf.
 */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'votura-zusatz-'))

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
const zusaetze = await import('../src/main/zusatz/zusaetze')
const { KERN_API_VERSION, ZUSATZ_EREIGNISSE } = await import('../src/main/zusatz/schnittstelle')
type Zusatz = import('../src/main/zusatz/schnittstelle').Zusatz
type ZusatzEreignis = import('../src/main/zusatz/schnittstelle').ZusatzEreignis

beforeAll(() => {
  initLogger(join(root, 'logs'))
  initDatabase(join(root, 'data', 'test.sqlite'))
  db()
    .prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, active, created_at)
       VALUES ('user-1', 'technik', 'Technik', ?, 'ADMIN', 1, ?)`
    )
    .run(auth.hashSecret('geheim-1234'), new Date().toISOString())
  auth.login('technik', 'geheim-1234')
})

afterAll(async () => {
  await zusaetze.zusaetzeBeenden()
  closeDatabase()
})

function zusatz(teil: Partial<Zusatz> & { name: string }): Zusatz {
  return { bezeichnung: teil.name, version: '0.1.0', kernApi: '^1', ...teil }
}

describe('kernApi', () => {
  it('passt bei gleicher Hauptversion und ausreichender Nebenversion', () => {
    expect(zusaetze.kernApiPasst('^1', '1.0.0')).toBe(true)
    expect(zusaetze.kernApiPasst('^1.2', '1.3.0')).toBe(true)
    expect(zusaetze.kernApiPasst('^1.4', '1.3.0')).toBe(false)
    expect(zusaetze.kernApiPasst('^2', '1.3.0')).toBe(false)
    expect(zusaetze.kernApiPasst('>=1', '1.3.0')).toBe(false)
    expect(zusaetze.kernApiPasst('*', '1.3.0')).toBe(false)
  })
})

describe('registerZusatz', () => {
  it('lässt einen Zusatz mit unpassender kernApi aus und nennt den Grund im Systemcheck', () => {
    let gestartet = false
    const ergebnis = zusaetze.registerZusatz(
      zusatz({ name: 'zu-neu', kernApi: '^9', starten: () => void (gestartet = true) })
    )
    expect(ergebnis.angenommen).toBe(false)
    expect(gestartet).toBe(false)
    const punkt = zusaetze.zusatzPruefpunkte().find((eintrag) => eintrag.key === 'zusatz-zu-neu')
    expect(punkt).toMatchObject({ status: 'warn' })
    expect(punkt?.detail).toMatch(/\^9/)
    expect(punkt?.detail).toMatch(/Datenträger/)
  })

  it('lehnt ungültige und doppelte Namen ab', () => {
    expect(zusaetze.registerZusatz(zusatz({ name: 'Mit Leerzeichen' })).angenommen).toBe(false)
    expect(zusaetze.registerZusatz(zusatz({ name: 'zu-neu' })).grund).toMatch(/bereits/)
  })

  it('bleibt aus, wenn er in den Einstellungen abgeschaltet ist', () => {
    zusaetze.zusatzSchalten('abgeschaltet', false)
    let gestartet = false
    expect(
      zusaetze.registerZusatz(zusatz({ name: 'abgeschaltet', starten: () => void (gestartet = true) })).angenommen
    ).toBe(false)
    expect(gestartet).toBe(false)
  })

  it('übersteht einen scheiternden Start', async () => {
    zusaetze.registerZusatz(
      zusatz({
        name: 'stolpert',
        starten: async () => {
          throw new Error('kein Anschluss')
        }
      })
    )
    await new Promise((fertig) => setTimeout(fertig, 0))
    expect(zusaetze.zusatzListe().find((eintrag) => eintrag.name === 'stolpert')).toMatchObject({ zustand: 'fehler' })
  })

  it('gibt einem passenden Zusatz genau die Kern-API — eingefroren', () => {
    let kern: Record<string, unknown> | undefined
    expect(
      zusaetze.registerZusatz(
        zusatz({
          name: 'beobachter',
          starten: (api) => {
            kern = api as unknown as Record<string, unknown>
            api.statusMelden({ zustand: 'ok', text: 'Bereit' })
          }
        })
      ).angenommen
    ).toBe(true)
    expect(Object.keys(kern!).sort()).toEqual(
      ['ergebnisdateiErzeugen', 'geraetAnmelden', 'statusMelden', 'version', 'versammlungsdateiEinlesen'].sort()
    )
    expect(kern!.version).toBe(KERN_API_VERSION)
    expect(Object.isFrozen(kern)).toBe(true)
    expect(zusaetze.zusatzPruefpunkte().find((eintrag) => eintrag.key === 'zusatz-beobachter')?.detail).toBe('Bereit')
  })
})

describe('Ereignisse', () => {
  it('meldet nur Ereignisse aus dem Katalog, ohne die Bedienung aufzuhalten', async () => {
    const empfangen: ZusatzEreignis[] = []
    zusaetze.registerZusatz(
      zusatz({
        name: 'hoerer',
        ereignis: (ereignis) => {
          empfangen.push(ereignis)
          throw new Error('Fehler im Zusatz darf den Kern nicht stören')
        }
      })
    )
    zusaetze.ereignisMelden({ art: 'versammlung.abgeschlossen', daten: { versammlungRef: 'v', abgeschlossenAm: 'x' } })
    expect(empfangen).toHaveLength(0)
    await Promise.resolve()
    expect(empfangen).toHaveLength(1)
    expect(Object.isFrozen(empfangen[0].daten)).toBe(true)
    expect(() =>
      zusaetze.ereignisMelden({ art: 'stimme.abgegeben', daten: {} } as unknown as ZusatzEreignis)
    ).toThrow(/nicht im Katalog/)
  })
})

describe('Wächter', () => {
  const quelle = (ordner: string): { datei: string; text: string }[] =>
    readdirSync(join(__dirname, '..', ordner))
      .filter((datei) => datei.endsWith('.ts'))
      .map((datei) => ({ datei: `${ordner}/${datei}`, text: readFileSync(join(__dirname, '..', ordner, datei), 'utf8') }))

  /** Tabellen des Wahlgeheimnisses — die Schnittstelle erreicht sie nicht. */
  const GEHEIM = ['cast_ballots', 'voting_rights', 'signing_queue', 'ballot_issues', 'card_assignments']

  it('der Ereigniskatalog kennt nichts zu Stimmabgabe, Ausgabe, Berechtigung oder Urne', () => {
    for (const art of ZUSATZ_EREIGNISSE) {
      expect(art).not.toMatch(/stimm|ausgabe|berecht|urne|zettel|ballot|vote|cast|sign|karte|card|pass|einlass|zwischen/i)
    }
  })

  it('Zusatz-Schnittstelle und Austausch erreichen keine Tabelle des Wahlgeheimnisses', () => {
    for (const { datei, text } of [...quelle('src/main/zusatz'), ...quelle('src/main/austausch')]) {
      for (const tabelle of GEHEIM) expect(text, `${datei} nennt ${tabelle}`).not.toContain(tabelle)
      expect(text, `${datei} greift auf die Stimmabgabe zu`).not.toMatch(/services\/(voting|cards|ballots|printing)'/)
      expect(text, `${datei} greift auf die Bedienung zu`).not.toMatch(/from '\.\.\/(ipc|windows|wahl-bruecke)'/)
    }
  })

  it('was ein Zusatz sieht, enthält nur Typen und den Katalog', () => {
    const schnittstelle = readFileSync(join(__dirname, '..', 'src/main/zusatz/schnittstelle.ts'), 'utf8')
    const importe = schnittstelle.match(/^import .*$/gm) ?? []
    for (const zeile of importe) expect(zeile).toMatch(/^import type /)
  })

  it('im öffentlichen Votura ist kein Zusatz eingebaut', async () => {
    const { EINGEBAUTE_ZUSAETZE } = await import('../src/main/zusatz/eingebaut')
    expect(EINGEBAUTE_ZUSAETZE).toEqual([])
  })

  it('der Kern hängt von keinem Zusatz ab: kein Name, keine Adresse, kein Paket', () => {
    const paket = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    for (const name of Object.keys(paket.dependencies ?? {})) expect(name).not.toMatch(/zusatz/i)
    for (const { datei, text } of [...quelle('src/main/zusatz'), ...quelle('src/main/austausch')]) {
      expect(text, `${datei} enthält eine Adresse`).not.toMatch(/https?:\/\/(?!json-schema\.org)/)
    }
  })
})
