/**
 * Zusätze, die beim Bauen eingefügt werden.
 *
 * Im öffentlichen Votura ist die Liste leer — und muss es bleiben: Die
 * Prüfstrecke baut und testet genau diesen Stand („ohne Zusatz und ohne
 * Netz"). Eine Fassung mit Zusatz ersetzt beim Bauen nur diese Datei; der
 * übrige Quelltext bleibt derselbe.
 */
import type { Zusatz } from './schnittstelle'

export const EINGEBAUTE_ZUSAETZE: readonly Zusatz[] = []
