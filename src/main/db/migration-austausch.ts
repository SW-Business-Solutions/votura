/**
 * Migration für den Austausch mit anderen Programmen (ADR-0010).
 *
 * **Fremde Kennung `external_ref`:** Wer eine Versammlung vorbereitet,
 * hat für Teilnehmer, Tagesordnung, Wahlgänge, Bewerber und Anträge eigene
 * Kennungen. Ohne sie ließe sich ein Ergebnis nur über Namen zurückordnen —
 * und Namen sind weder eindeutig noch beständig. Die Kennung ist ein
 * undurchsichtiger Text (höchstens 200 Zeichen), den Votura nur aufbewahrt
 * und zurückgibt. Leer bei allem, was im Saal entstand.
 *
 * **Vertraute Herausgeber:** öffentliche Schlüssel, deren Dateien Votura
 * annimmt. Von Hand eingetragen; ohne Eintrag wird keine Datei geöffnet.
 *
 * **Geräteschlüssel:** je Versammlung ein eigenes Schlüsselpaar, an das
 * der Herausgeber verschlüsselt und mit dem Votura das Ergebnis
 * unterschreibt. Der private Teil liegt nur versiegelt in der Datenbank
 * und wird nach der Versammlung vernichtet.
 *
 * **Ausgetauschte Dateien:** was ein- und ausging, mit Prüfsumme — damit
 * dieselbe Datei kein zweites Mal übernommen wird.
 *
 * Eigene Datei, damit diese Migration nicht dieselben Zeilen berührt wie
 * Migrationen aus anderen Zweigen; eingereiht wird sie in `schema.ts`.
 */
export const MIGRATION_AUSTAUSCH: { version: number; sql: string } = {
  version: 16,
  sql: `
ALTER TABLE events ADD COLUMN external_ref TEXT;
ALTER TABLE participants ADD COLUMN external_ref TEXT;
ALTER TABLE agenda_items ADD COLUMN external_ref TEXT;
ALTER TABLE motions ADD COLUMN external_ref TEXT;
ALTER TABLE rounds ADD COLUMN external_ref TEXT;
ALTER TABLE candidates ADD COLUMN external_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_external_ref
  ON events(external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_participants_external_ref
  ON participants(event_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_agenda_items_external_ref
  ON agenda_items(event_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_motions_external_ref
  ON motions(event_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_rounds_external_ref
  ON rounds(event_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_candidates_external_ref
  ON candidates(round_id, external_ref) WHERE external_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS trusted_publishers (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  key_id           TEXT NOT NULL,
  signing_key      TEXT NOT NULL,
  exchange_key     TEXT NOT NULL,
  assembly_ref     TEXT,
  added_at         TEXT NOT NULL,
  added_by         TEXT,
  revoked_at       TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_trusted_publishers_key
  ON trusted_publishers(key_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS device_keys (
  id               TEXT PRIMARY KEY,
  assembly_ref     TEXT NOT NULL,
  event_id         TEXT REFERENCES events(id),
  key_id           TEXT NOT NULL UNIQUE,
  signing_key      TEXT NOT NULL,
  exchange_key     TEXT NOT NULL,
  sealed_private   TEXT,
  sealed_with      TEXT,
  created_at       TEXT NOT NULL,
  destroyed_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_keys_assembly ON device_keys(assembly_ref);

CREATE TABLE IF NOT EXISTS exchange_files (
  id               TEXT PRIMARY KEY,
  package_id       TEXT NOT NULL,
  direction        TEXT NOT NULL,
  format           TEXT NOT NULL,
  format_version   TEXT NOT NULL,
  assembly_ref     TEXT NOT NULL,
  event_id         TEXT REFERENCES events(id),
  seq              INTEGER NOT NULL,
  content_hash     TEXT NOT NULL,
  counterpart_key  TEXT NOT NULL,
  valid_until      TEXT,
  delete_by        TEXT,
  unprocessed_json TEXT NOT NULL DEFAULT '[]',
  recorded_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_exchange_files_package ON exchange_files(direction, package_id);
`
}
