/**
 * Wo private Geräteschlüssel ruhen.
 *
 * Der private Teil eines Geräteschlüssels steht nie im Klartext in der
 * Datenbank. Er wird versiegelt — standardmäßig mit dem Schlüsselspeicher
 * des Betriebssystems (Electron `safeStorage`: DPAPI unter Windows,
 * Schlüsselbund unter macOS, Secret Service unter Linux).
 *
 * Gibt es keinen sicheren Speicher (etwa Linux ohne Schlüsselbund, dort fiele
 * Electron auf eine reine Verschleierung zurück), bleibt der Schlüssel nur im
 * Arbeitsspeicher: Nach einem Neustart muss der Rechner neu angemeldet
 * werden. Das ist lästig, aber ehrlich — ein Schlüssel im Klartext auf der
 * Platte wäre schlimmer.
 *
 * Eine andere Ablage (etwa ein Tresor je Veranstaltung) lässt sich mit
 * `setzeSchluesselablage()` einsetzen, ohne den übrigen Code zu ändern.
 */
import { randomUUID } from 'node:crypto'
import * as electron from 'electron'

export interface Schluesselablage {
  /** Kurzname für Anzeige und Datenbank, z. B. `betriebssystem`. */
  readonly art: string
  /** Bleibt ein versiegelter Schlüssel über einen Neustart erhalten? */
  readonly dauerhaft: boolean
  versiegeln(klartext: Buffer): string
  oeffnen(versiegelt: string): Buffer | null
}

/** Nur im Arbeitsspeicher — verloren beim Beenden. */
export function fluechtigeAblage(): Schluesselablage {
  const speicher = new Map<string, Buffer>()
  return {
    art: 'arbeitsspeicher',
    dauerhaft: false,
    versiegeln(klartext) {
      const kennung = randomUUID()
      speicher.set(kennung, Buffer.from(klartext))
      return kennung
    },
    oeffnen(versiegelt) {
      const wert = speicher.get(versiegelt)
      return wert ? Buffer.from(wert) : null
    }
  }
}

type SafeStorage = {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(daten: Buffer): string
  getSelectedStorageBackend?: () => string
}

function sichererSpeicher(): SafeStorage | null {
  try {
    const speicher = (electron as unknown as { safeStorage?: SafeStorage }).safeStorage
    if (!speicher || !speicher.isEncryptionAvailable()) return null
    /* Unter Linux ohne Schlüsselbund verschleiert Electron nur — das zählt nicht. */
    const backend = speicher.getSelectedStorageBackend?.()
    if (backend === 'basic_text' || backend === 'unknown') return null
    return speicher
  } catch {
    return null
  }
}

/** Schlüsselspeicher des Betriebssystems, sonst der Arbeitsspeicher. */
export function betriebssystemAblage(): Schluesselablage {
  const speicher = sichererSpeicher()
  if (!speicher) return fluechtigeAblage()
  return {
    art: 'betriebssystem',
    dauerhaft: true,
    versiegeln(klartext) {
      return speicher.encryptString(klartext.toString('base64')).toString('base64')
    },
    oeffnen(versiegelt) {
      try {
        return Buffer.from(speicher.decryptString(Buffer.from(versiegelt, 'base64')), 'base64')
      } catch {
        return null
      }
    }
  }
}

let ablage: Schluesselablage | null = null

export function schluesselablage(): Schluesselablage {
  if (!ablage) ablage = betriebssystemAblage()
  return ablage
}

export function setzeSchluesselablage(neu: Schluesselablage): void {
  ablage = neu
}
