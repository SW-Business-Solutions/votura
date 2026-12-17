# Austauschformate

Votura nimmt eine vorbereitete Versammlung als Datei entgegen und gibt das Ergebnis als Datei zurück.
Hintergrund und Entscheidungen: [ADR-0010](../adr/0010-austauschformat-und-zusaetze.md).

| Datei | Richtung | Schema |
|---|---|---|
| Versammlungsdatei | hin | [`votura.versammlung-1.schema.json`](votura.versammlung-1.schema.json) |
| Ergebnisdatei | zurück | [`votura.ergebnis-1.schema.json`](votura.ergebnis-1.schema.json) |

Die Schemas werden aus `src/shared/austausch-schema.ts` erzeugt; ein Test hält beide gleich.

## Hülle `votura.paket/1`

Jede Datei endet auf `.voturapaket` und ist ein JSON-Objekt:

```json
{
  "huelle": "votura.paket/1",
  "kopf": {
    "format": "votura.versammlung",
    "version": "1.0",
    "paketId": "…",
    "versammlungRef": "…",
    "seq": 1,
    "erstelltAm": "2027-03-06T10:42:00.000Z",
    "gueltigBis": "…",
    "loeschenBis": "…",
    "inhaltHash": "sha256:…",
    "absender": "<Schlüsselkennung>",
    "empfaenger": "<Schlüsselkennung>",
    "verfahren": { "signatur": "ed25519", "schluessel": "x25519-hkdf-sha256", "inhalt": "aes-256-gcm" }
  },
  "verschluesselt": { "kurzzeitSchluessel": "…", "iv": "…", "daten": "…", "tag": "…" },
  "signatur": "…"
}
```

- **Schlüssel** sind die 32 Rohbytes in Base64url. Die Schlüsselkennung ist SHA-256 über den
  Ed25519-Schlüssel, die ersten 16 Bytes in Hex.
- **Inhalt:** kanonisches JSON (Schlüssel rekursiv sortiert). `inhaltHash` ist SHA-256 darüber.
- **Verschlüsselung:** ECDH zwischen `kurzzeitSchluessel` und dem X25519-Schlüssel des Empfängers;
  HKDF-SHA-256 mit Salz `kurzzeitSchluessel ‖ Empfängerschlüssel` (Rohbytes) und Info
  `votura.paket/1 aes-256-gcm`; AES-256-GCM mit 12 Byte IV, zusätzlich authentifiziert:
  kanonisches JSON von `{ huelle, kopf }`.
- **Signatur:** Ed25519 über kanonisches JSON von `{ huelle, kopf, verschluesselt }`.
- **Öffentliche Schlüssel als Text:** `votura-schluessel:1:<Ed25519>:<X25519>`.
- **Sicherheitszahl:** SHA-256 über `votura.sicherheitszahl/1\n<a>\n<b>` (die beiden
  Ed25519-Schlüssel sortiert), erste vier Bytes als Zahl, Rest bei Division durch 1 000 000,
  sechsstellig.

## Fassungen

Eine andere Hauptversion wird abgelehnt. Nebenversionen fügen nur optionale Felder hinzu; was Votura
nicht kennt, steht in der Ergebnisdatei unter `nichtVerarbeitet`.
