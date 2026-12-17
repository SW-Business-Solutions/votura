/**
 * Prüfung gegen ein JSON-Schema — nur die Schlüsselwörter, die die
 * Austauschformate verwenden.
 *
 * Bewusst ohne fremde Bibliothek: Votura nimmt keine Laufzeit-Abhängigkeit
 * für eine Handvoll Regeln auf. Damit niemand ein Schlüsselwort verwendet,
 * das hier still übergangen würde, lehnt `schemaPruefen` unbekannte
 * Schlüsselwörter ab (Test `austausch-format.test.ts`).
 *
 * Unbekannte Felder in Objekten sind kein Fehler: Eine neuere Nebenversion
 * darf Felder hinzufügen. Sie landen in `unbekannt` und werden im Ergebnis
 * als „nicht verarbeitet" gemeldet.
 */

export interface JsonSchema {
  $schema?: string
  $id?: string
  title?: string
  description?: string
  type?: JsonTyp | JsonTyp[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: readonly (string | number | boolean | null)[]
  const?: string | number | boolean | null
  minLength?: number
  maxLength?: number
  pattern?: string
  minimum?: number
  maximum?: number
  maxItems?: number
}

type JsonTyp = 'string' | 'integer' | 'number' | 'boolean' | 'object' | 'array' | 'null'

export const SCHLUESSELWOERTER: readonly string[] = [
  '$schema',
  '$id',
  'title',
  'description',
  'type',
  'properties',
  'required',
  'items',
  'enum',
  'const',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'maxItems'
]

export interface Pruefergebnis {
  fehler: string[]
  unbekannt: string[]
}

/** Höchstzahl gemeldeter Fehler — eine kaputte Datei soll nicht tausend Zeilen erzeugen. */
const MAX_FEHLER = 20

export function schemaPruefen(schema: JsonSchema, wert: unknown): Pruefergebnis {
  const ergebnis: Pruefergebnis = { fehler: [], unbekannt: [] }
  pruefe(schema, wert, '$', ergebnis)
  /* Je Feld einmal, nicht je Teilnehmer: `$.teilnehmer[].x` statt dreitausend Zeilen. */
  ergebnis.unbekannt = [...new Set(ergebnis.unbekannt.map((pfad) => pfad.replace(/\[\d+\]/g, '[]')))].sort()
  return ergebnis
}

/** Schlüsselwörter, die diese Prüfung nicht kennt — leer bei einem verwendbaren Schema. */
export function unbekannteSchluesselwoerter(schema: JsonSchema, pfad = '$'): string[] {
  const funde: string[] = []
  for (const schluessel of Object.keys(schema)) {
    if (!SCHLUESSELWOERTER.includes(schluessel)) funde.push(`${pfad}: ${schluessel}`)
  }
  for (const [name, teil] of Object.entries(schema.properties ?? {})) {
    funde.push(...unbekannteSchluesselwoerter(teil, `${pfad}.${name}`))
  }
  if (schema.items) funde.push(...unbekannteSchluesselwoerter(schema.items, `${pfad}[]`))
  return funde
}

function typVon(wert: unknown): JsonTyp {
  if (wert === null) return 'null'
  if (Array.isArray(wert)) return 'array'
  if (typeof wert === 'number') return Number.isInteger(wert) ? 'integer' : 'number'
  return typeof wert as JsonTyp
}

function passtTyp(erwartet: JsonTyp, tatsaechlich: JsonTyp): boolean {
  if (erwartet === tatsaechlich) return true
  return erwartet === 'number' && tatsaechlich === 'integer'
}

function fehler(ergebnis: Pruefergebnis, text: string): void {
  if (ergebnis.fehler.length < MAX_FEHLER) ergebnis.fehler.push(text)
}

function pruefe(schema: JsonSchema, wert: unknown, pfad: string, ergebnis: Pruefergebnis): void {
  const typ = typVon(wert)
  if (schema.type !== undefined) {
    const erlaubt = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!erlaubt.some((eintrag) => passtTyp(eintrag, typ))) {
      fehler(ergebnis, `${pfad}: erwartet ${erlaubt.join(' oder ')}, gefunden ${typ}`)
      return
    }
  }
  if (schema.const !== undefined && wert !== schema.const) {
    fehler(ergebnis, `${pfad}: muss ${JSON.stringify(schema.const)} sein`)
  }
  if (schema.enum && !schema.enum.includes(wert as string)) {
    fehler(ergebnis, `${pfad}: unzulässiger Wert ${JSON.stringify(wert)?.slice(0, 40)}`)
  }
  if (typeof wert === 'string') {
    if (schema.minLength !== undefined && wert.length < schema.minLength) {
      fehler(ergebnis, `${pfad}: zu kurz (mindestens ${schema.minLength} Zeichen)`)
    }
    if (schema.maxLength !== undefined && wert.length > schema.maxLength) {
      fehler(ergebnis, `${pfad}: zu lang (höchstens ${schema.maxLength} Zeichen)`)
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(wert)) {
      fehler(ergebnis, `${pfad}: hat nicht die erwartete Form`)
    }
  }
  if (typeof wert === 'number') {
    if (schema.minimum !== undefined && wert < schema.minimum) {
      fehler(ergebnis, `${pfad}: kleiner als ${schema.minimum}`)
    }
    if (schema.maximum !== undefined && wert > schema.maximum) {
      fehler(ergebnis, `${pfad}: größer als ${schema.maximum}`)
    }
  }
  if (Array.isArray(wert)) {
    if (schema.maxItems !== undefined && wert.length > schema.maxItems) {
      fehler(ergebnis, `${pfad}: mehr als ${schema.maxItems} Einträge`)
    }
    if (schema.items) {
      wert.forEach((eintrag, index) => pruefe(schema.items!, eintrag, `${pfad}[${index}]`, ergebnis))
    }
  }
  if (typ === 'object') {
    const objekt = wert as Record<string, unknown>
    for (const name of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(objekt, name)) fehler(ergebnis, `${pfad}.${name}: fehlt`)
    }
    const bekannt = schema.properties ?? {}
    for (const [name, inhalt] of Object.entries(objekt)) {
      const teil = Object.prototype.hasOwnProperty.call(bekannt, name) ? bekannt[name] : undefined
      if (teil) pruefe(teil, inhalt, `${pfad}.${name}`, ergebnis)
      else if (schema.properties) ergebnis.unbekannt.push(`${pfad}.${name}`)
    }
  }
}
