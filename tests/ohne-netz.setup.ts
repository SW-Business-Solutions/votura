/**
 * Die Tests laufen ohne Internet.
 *
 * Votura arbeitet im Saal vollständig offline. Damit das so bleibt, darf auch
 * kein Test still auf eine Verbindung nach draußen angewiesen sein — sonst
 * fiele eine Abhängigkeit vom Netz erst im Saal auf.
 *
 * Diese Datei wird vor jeder Testdatei geladen (`setupFiles`). Verbindungen
 * zum eigenen Rechner (Loopback) bleiben erlaubt: Netzwerkansicht, Saalnetz
 * und Fernzugriff werden gegen `127.0.0.1` geprüft. Alles andere bricht mit
 * einer deutlichen Meldung ab.
 */
import dgram from 'node:dgram'
import net from 'node:net'

function istLoopback(host: unknown): boolean {
  if (host === undefined || host === null || host === '') return true // Node nimmt dann localhost
  const name = String(host).toLowerCase().replace(/^\[|\]$/g, '')
  if (name === 'localhost' || name.endsWith('.localhost')) return true
  if (name === '::1' || name === '0:0:0:0:0:0:0:1') return true
  if (name.startsWith('::ffff:')) return istLoopback(name.slice('::ffff:'.length))
  return net.isIPv4(name) && name.startsWith('127.')
}

function abweisen(ziel: string): never {
  throw new Error(
    `Test versucht eine Verbindung nach draußen (${ziel}). Votura muss ohne Internet laufen — ` +
      'bitte den Zugriff im Test ersetzen oder auf 127.0.0.1 umstellen.'
  )
}

const tcpVerbinden = net.Socket.prototype.connect
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  /* `net.connect()` reicht seine Argumente bereits aufbereitet weiter — als
     Liste, deren erster Eintrag die Optionen sind. */
  const erstes = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (erstes && typeof erstes === 'object') {
    const optionen = erstes as { path?: string; host?: string }
    if (!optionen.path && !istLoopback(optionen.host)) abweisen(String(optionen.host))
  } else if (typeof erstes === 'number' || (typeof erstes === 'string' && /^\d+$/.test(erstes))) {
    const host = typeof args[1] === 'string' ? args[1] : undefined
    if (!istLoopback(host)) abweisen(String(host))
  }
  return (tcpVerbinden as (...a: unknown[]) => net.Socket).apply(this, args)
} as typeof net.Socket.prototype.connect

const udpSenden = dgram.Socket.prototype.send
dgram.Socket.prototype.send = function (this: dgram.Socket, ...args: unknown[]) {
  /* send(msg, [offset, length,] port, address, callback) — die Adresse ist
     der erste Text nach der Nachricht. */
  const adresse = args.slice(1).find((wert) => typeof wert === 'string')
  if (adresse !== undefined && !istLoopback(adresse)) abweisen(String(adresse))
  return (udpSenden as (...a: unknown[]) => void).apply(this, args)
} as typeof dgram.Socket.prototype.send

const holen = globalThis.fetch
globalThis.fetch = (async (eingabe: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const adresse = new URL(
    typeof eingabe === 'string' ? eingabe : eingabe instanceof URL ? eingabe.href : eingabe.url
  )
  if (!['http:', 'https:'].includes(adresse.protocol) || !istLoopback(adresse.hostname)) {
    abweisen(adresse.origin)
  }
  return holen(eingabe, init)
}) as typeof fetch
