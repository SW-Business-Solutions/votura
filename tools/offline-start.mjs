/**
 * Starttest: Votura startet und lässt sich bedienen — ohne Internet.
 *
 * Startet das gebaute Programm (`out/`) mit leerem Datenordner, richtet über
 * die Oberfläche das erste Konto ein, meldet sich an und prüft, dass die
 * Bedienoberfläche erscheint. Danach wird das Programm wieder beendet.
 *
 * Gedacht für die CI, wo dieser Schritt in einer Umgebung ohne Netz läuft
 * (Linux: eigener Netz-Namensraum nur mit Loopback). Das Skript selbst baut
 * keine Verbindung nach draußen auf; die Steuerung läuft über die
 * Entwicklerschnittstelle von Chromium auf 127.0.0.1.
 *
 * Voraussetzungen:
 *   npm run build
 *   node -e "require('electron')"   # lädt das Electron-Programm, solange es Netz gibt
 *
 * Aufruf:
 *   node tools/offline-start.mjs [-- <zusätzliche Electron-Schalter>]
 *   z. B. unter Linux in Containern ohne Namensräume: -- --no-sandbox
 *
 * Nur Node-Bordmittel (fetch, WebSocket ab Node 22) — keine Abhängigkeit.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as warte } from 'node:timers/promises'

const WURZEL = resolve(import.meta.dirname, '..')
const PORT = 9333
const FRIST_MS = 90_000
const zusatz = process.argv.includes('--') ? process.argv.slice(process.argv.indexOf('--') + 1) : []

if (!existsSync(join(WURZEL, 'out', 'main', 'index.js'))) {
  console.error('Kein gebautes Programm gefunden — zuerst `npm run build`.')
  process.exit(1)
}

/* Der Pfad zum Electron-Programm. Fehlt es, versucht das Paket es zu laden —
   ohne Netz scheitert das mit einer klaren Meldung. */
const electron = createRequire(import.meta.url)('electron')

const daten = mkdtempSync(join(tmpdir(), 'votura-starttest-'))
const umgebung = {
  ...process.env,
  /* Eigener Datenordner und eigenes Profil: nichts vom Rechner wird benutzt
     oder verändert. */
  PORTABLE_EXECUTABLE_DIR: daten,
  HOME: daten,
  XDG_CONFIG_HOME: join(daten, 'config'),
  APPDATA: join(daten, 'appdata'),
  LOCALAPPDATA: join(daten, 'localappdata'),
  USERPROFILE: daten,
  ELECTRON_RENDERER_URL: ''
}
delete umgebung.ELECTRON_RENDERER_URL
delete umgebung.ELECTRON_RUN_AS_NODE

const programm = spawn(electron, [WURZEL, `--remote-debugging-port=${PORT}`, ...zusatz], {
  env: umgebung,
  stdio: ['ignore', 'pipe', 'pipe']
})
let ausgabe = ''
programm.stdout.on('data', (stueck) => (ausgabe += stueck))
programm.stderr.on('data', (stueck) => (ausgabe += stueck))
let beendet = false
programm.on('exit', () => (beendet = true))

function fehler(text) {
  throw new Error(text)
}

async function bis(beschreibung, pruefe, frist = FRIST_MS) {
  const ende = Date.now() + frist
  while (Date.now() < ende) {
    if (beendet) fehler(`Programm hat sich beendet, während auf „${beschreibung}“ gewartet wurde.`)
    try {
      const wert = await pruefe()
      if (wert) return wert
    } catch {
      /* noch nicht bereit */
    }
    await warte(500)
  }
  fehler(`Zeitüberschreitung: ${beschreibung}`)
}

/** Minimaler Gesprächspartner für die Entwicklerschnittstelle. */
async function verbinde(adresse) {
  const leitung = new WebSocket(adresse)
  await new Promise((fertig, abbruch) => {
    leitung.addEventListener('open', fertig, { once: true })
    leitung.addEventListener('error', abbruch, { once: true })
  })
  let naechste = 0
  const offen = new Map()
  leitung.addEventListener('message', (ereignis) => {
    const antwort = JSON.parse(String(ereignis.data))
    const wartend = offen.get(antwort.id)
    if (!wartend) return
    offen.delete(antwort.id)
    if (antwort.error) wartend.abbruch(new Error(antwort.error.message))
    else wartend.fertig(antwort.result)
  })
  return {
    async auswerten(ausdruck) {
      const id = ++naechste
      const ergebnis = await new Promise((fertig, abbruch) => {
        offen.set(id, { fertig, abbruch })
        leitung.send(
          JSON.stringify({
            id,
            method: 'Runtime.evaluate',
            params: { expression: ausdruck, awaitPromise: true, returnByValue: true }
          })
        )
      })
      if (ergebnis.exceptionDetails) fehler(ergebnis.exceptionDetails.text)
      return ergebnis.result.value
    },
    schliessen: () => leitung.close()
  }
}

/* Felder so füllen, wie es eine Eingabe täte — React liest den Wert über das
   input-Ereignis, nicht über die Eigenschaft. */
const FUELLEN = `(feld, wert) => {
  const setzen = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setzen.call(feld, wert)
  feld.dispatchEvent(new Event('input', { bubbles: true }))
}`
const KNOPF = `(text) => [...document.querySelectorAll('button')].find((k) => k.textContent.trim() === text)`

let bedienung
try {
  const seite = await bis('Bedienfenster erreichbar', async () => {
    const liste = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    return liste.find((eintrag) => eintrag.type === 'page' && /index\.html/.test(eintrag.url))
  })
  bedienung = await verbinde(seite.webSocketDebuggerUrl)
  const text = () => bedienung.auswerten('document.body ? document.body.innerText : ""')

  await bis('Ersteinrichtung sichtbar', async () => (await text()).includes('Ersteinrichtung'))
  await bedienung.auswerten(`(() => {
    const fuellen = ${FUELLEN}
    const felder = document.querySelectorAll('input')
    fuellen(felder[0], 'starttest')
    fuellen(felder[1], 'Starttest')
    fuellen(felder[2], 'starttest-kennwort')
    fuellen(felder[3], 'starttest-kennwort')
  })()`)
  await bis('Knopf „Konto anlegen“ bereit', () =>
    bedienung.auswerten(`(() => { const k = (${KNOPF})('Konto anlegen'); return k && !k.disabled })()`)
  )
  await bedienung.auswerten(`(${KNOPF})('Konto anlegen').click()`)

  await bis('Anmeldung sichtbar', async () => (await text()).includes('Anmeldung'))
  await bedienung.auswerten(`(() => {
    const fuellen = ${FUELLEN}
    const felder = document.querySelectorAll('input')
    fuellen(felder[0], 'starttest')
    fuellen(felder[1], 'starttest-kennwort')
  })()`)
  await bis('Knopf „Anmelden“ bereit', () =>
    bedienung.auswerten(`(() => { const k = (${KNOPF})('Anmelden'); return k && !k.disabled })()`)
  )
  await bedienung.auswerten(`(${KNOPF})('Anmelden').click()`)
  await bis('Bedienoberfläche nach der Anmeldung', async () => (await text()).includes('Abmelden'))

  const protokoll = readFileSync(join(daten, 'Votura-Daten', 'logs', 'application.log'), 'utf8')
  if (!protokoll.includes('Anwendung startet')) fehler('Startzeile fehlt im Protokoll.')
  const fehlerzeilen = protokoll.split('\n').filter((zeile) => zeile.includes('[ERROR]'))
  if (fehlerzeilen.length > 0) fehler(`Fehler im Protokoll:\n${fehlerzeilen.join('\n')}`)
  if (!existsSync(join(daten, 'Votura-Daten', 'data', 'wahlzettel.sqlite'))) fehler('Datenbank wurde nicht angelegt.')

  console.log('Starttest bestanden: Ersteinrichtung, Anmeldung und Bedienoberfläche ohne Netz.')
  process.exitCode = 0
} catch (grund) {
  console.error(`Starttest fehlgeschlagen: ${grund instanceof Error ? grund.message : grund}`)
  if (ausgabe.trim()) console.error(`--- Ausgabe des Programms ---\n${ausgabe.trim().slice(-4000)}`)
  process.exitCode = 1
} finally {
  bedienung?.schliessen()
  if (!beendet) {
    programm.kill()
    await Promise.race([new Promise((fertig) => programm.once('exit', fertig)), warte(10_000)])
    if (!beendet) programm.kill('SIGKILL')
  }
  rmSync(daten, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
