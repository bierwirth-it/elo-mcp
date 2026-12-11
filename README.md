# elo-mcp

Lesender MCP-Server für das Dokumentenmanagementsystem **ELO Digital Office**. Er gibt KI-Assistenten (Open WebUI, Hermes Agent, Claude, n8n und andere MCP-Clients) Lesezugriff auf das ELO-Archiv: Suche, Ordnerinhalte, Dokumenttext, Metadaten mit Versionshistorie, Links und Projektordner.

Grundlage ist ausschließlich die offizielle REST-API des ELO Indexservers (OpenAPI-Spezifikation v25.0.1.5, im Repository unter `spec/ix-rest-v25/`). Der Server schreibt, sperrt, verschiebt oder löscht nichts in ELO.

## Werkzeuge

Jedes Objekt in jedem Ergebnis enthält `id`, `guid`, `name`, `type` (`folder`, `document` oder `archive`), den Archivpfad `path` und einen fertigen Link `link`. Die Server-Instructions weisen den Assistenten an, Links und Pfade nur wörtlich aus den Werkzeugausgaben zu übernehmen.

| Werkzeug | Zweck | Verwendete IX-Operationen |
|---|---|---|
| `archive_find_project` | Projektordner zu Projektnummer oder -name. Zuerst exakter Treffer über `PROJECT_FIELD` (optional eingegrenzt auf `PROJECT_MASK`), sonst unscharfe Namenssuche, zuletzt ESearch im Titel. Unscharfe Treffer tragen `match: "fuzzy"`. | `findFirstSords`, `findClose` |
| `archive_search` | Volltext-, Titel- und Indexfeldsuche (ESearch) im ganzen Archiv oder unterhalb eines Ordners (`scope`); Filter Dokumente/Ordner; `limit`/`offset` | `findFirstSords`, `findNextSords`, `findClose` |
| `archive_browse` | Ordnerinhalt mit Tiefe (`depth`, `-1` = alle Ebenen), Namensfilter, Sortierung (Name, Dokumentdatum, Ablagedatum) und Seiten | `checkoutSord`, `findFirstSords`, `findNextSords`, `findClose` |
| `archive_read_text` | Text eines Dokuments: PDF, Word (docx), Excel (xlsx), E-Mail (eml, msg), Text (txt, csv, md, json, xml, log), HTML; wahlweise eine bestimmte Version (`versionId`). Begrenzung über `MAX_TEXT_CHARS`, Fortsetzung mit `offset` | `checkoutDoc`, Download der `DocVersion.url` |
| `archive_details` | Indexfelder mit Bezeichnungen, Maske, Besitzer, Datumsangaben und vollständige Versionshistorie (Kommentar, Zeitpunkt, Größe, Versions-ID, Versionsnummer, aktuelle Version) | `checkoutSord`, `checkoutDocMask`, `checkoutDoc` |
| `archive_link` | Verbindlicher Link und Pfad zu einem Objekt (ID, GUID oder `ARCPATH:`) | `checkoutSord` |
| `archive_whoami` | ELO-Konto der Verbindung mit Gruppen, also wessen Rechte gelten; wird bei jedem Aufruf live aus ELO gelesen und belegt damit auch eine funktionierende Sitzung | `checkoutUsers` |

Zusätzlich: `login`, `getConstants` (einmal je Sitzung), `logout` beim Beenden und `checkoutSordPath`, falls ein Objekt ohne `refPaths` geliefert wird. Alle Operationen sind in `spec/ix-rest-v25/openapi.json` vorhanden; ein Test prüft, dass der Quellcode keine anderen aufruft. Lesende Aufrufe mit `lockZ` senden immer `CONST.LOCK.NO`.

Ergebnisse von Suchen melden `moreResults`, `nextOffset` und bei abgeschnittenen Treffermengen `incomplete: true` mit `breakTotalCount`/`breakTimeout`.

## Konfiguration

Alle Einstellungen kommen aus Umgebungsvariablen. Beim Start werden sie geprüft; Fehler werden gesammelt mit klarer Meldung ausgegeben (Exit-Code 2). Die Anmeldung an ELO erfolgt erst beim ersten Werkzeugaufruf, `tools/list` und `/healthz` funktionieren also auch ohne erreichbares ELO.

| Variable | Pflicht | Standard | Bedeutung |
|---|---|---|---|
| `IX_URL` | ja | – | Basis-URL der IX-REST-API, z. B. `https://elo.example.local/ix-Archiv/rest` |
| `IX_USER` | ja | – | Technischer Lesebenutzer |
| `IX_PASSWORD` | ja | – | Passwort des Lesebenutzers |
| `IX_LANGUAGE` | nein | `de` | Sprache der Sitzung |
| `IX_COUNTRY` | nein | `DE` | Land der Sitzung |
| `IX_TIMEZONE` | nein | `Europe/Berlin` | Zeitzone der Sitzung |
| `IX_SESSION_IDLE_MIN` | nein | `8` | Minuten ohne Aufruf, nach denen vor dem nächsten Aufruf neu angemeldet wird (alte Sitzung wird abgemeldet). Muss unter dem Sitzungs-Timeout von ELO liegen |
| `IX_CA_FILE` | nein | – | Zusätzliche CA im PEM-Format, Datei oder Verzeichnis; ergänzt die eingebauten Stammzertifikate |
| `SSL_CERT_FILE` | nein | `/etc/ssl/host-certs`, sonst `/etc/ssl/certs/ca-certificates.crt` | Zertifikatsbündel des Systems (Datei oder Verzeichnis); wird automatisch zusätzlich vertraut (siehe „Eigene Zertifizierungsstellen“) |
| `IX_SYSTEM_CA` | nein | `true` | `false` schaltet das Systembündel ab, es gelten dann nur die eingebauten Stammzertifikate und `IX_CA_FILE` |
| `LINK_TEMPLATE` | nein | `elodms://{guid}` | Vorlage für Links mit `{guid}`, `{id}` und `{ixBase}` (= `IX_URL` ohne `/rest`, also derselbe Host wie die REST-API). Kurzformen: `webclient` = `{ixBase}/plugin/de.elo.ix.plugin.proxy/web/#/archive/{guid}` (ELO Web Client ab 12), `elodms` = `elodms://{guid}` (Java Client). Platzhalter dürfen URL-kodiert sein (`%7Bguid%7D`), z. B. aus der Adresszeile kopiert |
| `LINK_HOST` | nein | – | Ersetzt Schema, Host und Port eines http(s)-Links: `ix` übernimmt sie aus `IX_URL` (SSH-Tunnel, Zugriff nur per IP), alternativ eine feste Adresse wie `http://10.0.0.5:9090`. Pfad und Fragment der Vorlage bleiben |
| `PROJECT_FIELD` | nein | – | Indexfeld (Gruppenname) mit der Projektnummer für `archive_find_project` |
| `PROJECT_MASK` | nein | – | Maske (Name oder ID) der Projektordner zur Eingrenzung |
| `TRANSPORT` | nein | `stdio` | `stdio` oder `http` |
| `PORT` | nein | `8080` | HTTP-Port |
| `ACCESS_TOKENS` | bei `http` ja | – | Kommagetrennte Bearer-Tokens für `/mcp` |
| `MAX_TEXT_CHARS` | nein | `100000` | Obergrenze extrahierter Zeichen je Aufruf |
| `IX_RECORD_DIR` | nein | – | Aufzeichnungsmodus: Verzeichnis für IX-Requests und -Antworten (siehe unten) |
| `LOG_LEVEL` | nein | `info` | `debug`, `info`, `warn`, `error` oder `silent`; Ausgabe immer auf stderr |

## Betrieb

### STDIO

```bash
npm ci
npm run build
IX_URL=https://elo.example.local/ix-Archiv/rest IX_USER=mcp-lesen IX_PASSWORD=... node dist/index.js
```

Auf stdout erscheint ausschließlich das MCP-Protokoll, alle Logs gehen nach stderr.

### HTTP (Streamable HTTP)

```bash
TRANSPORT=http PORT=8080 ACCESS_TOKENS=langes-zufallstoken \
IX_URL=... IX_USER=... IX_PASSWORD=... node dist/index.js
```

- `POST /mcp` – MCP-Endpunkt (Streamable HTTP, zustandslos, JSON-Antworten). Erfordert `Authorization: Bearer <Token>`, sonst `401`.
- `GET /healthz` – ohne Anmeldung, ohne ELO-Aufruf: `{"status":"ok","version":"…"}`.

Tokens werden in konstanter Zeit verglichen. Mehrere Tokens (kommagetrennt) erlauben getrennte Zugänge je Client und Token-Wechsel ohne Ausfall.

## Docker und Coolify

Das Image wird per GitHub Actions gebaut und nach `ghcr.io/bierwirth-it/elo-mcp` veröffentlicht (`latest` für `main`, `sha-<kurz>` je Commit, `1.2.3` und `1.2` für Tags `v1.2.3`; `linux/amd64`). Das Paket ist öffentlich, eine Registry-Anmeldung ist nicht nötig. Beim Kunden muss nicht gebaut werden.

```bash
docker run -d --name elo-mcp -p 8080:8080 \
  -e IX_URL=https://elo.example.local/ix-Archiv/rest \
  -e IX_USER=mcp-lesen -e IX_PASSWORD=... \
  -e ACCESS_TOKENS=langes-zufallstoken \
  ghcr.io/bierwirth-it/elo-mcp:latest
```

Das Image setzt `TRANSPORT=http` und `PORT=8080`, läuft als Benutzer `node` (kein Root) und enthält einen `HEALTHCHECK` auf `/healthz`.

In **Coolify** am einfachsten über die mitgelieferte [`docker-compose.yml`](docker-compose.yml): Coolify erzeugt das Zugriffstoken, routet die Domain auf Port 8080, übernimmt den Health-Check und bindet das Zertifikatsverzeichnis des Hosts ein; einzutragen sind nur `IX_URL`, `IX_USER` und `IX_PASSWORD`. Schritt-für-Schritt-Anleitung für beide Wege (Docker Compose und Docker Image), Prüfschritte und Fehlerbilder: [docs/coolify.md](docs/coolify.md).

### Eigene Zertifizierungsstellen (SSL-Inspection, interne CA)

Node.js vertraut von sich aus nur seinen eingebauten Stammzertifikaten, nicht dem Zertifikatsspeicher des Systems. Der Server ergänzt deshalb beim Start automatisch ein Systembündel, in dieser Reihenfolge:

1. `SSL_CERT_FILE`, wenn gesetzt (Datei oder Verzeichnis; muss Zertifikate enthalten, sonst Startfehler),
2. das gemountete Zertifikatsverzeichnis des Hosts unter `/etc/ssl/host-certs` (darin `ca-certificates.crt`, sonst alle `*.crt`/`*.pem`),
3. das Bündel des Images `/etc/ssl/certs/ca-certificates.crt`.

Die Startmeldung zeigt, was geladen wurde:

```
INFO TLS trust: Node bundle + /etc/ssl/host-certs (124 certificates)
```

Am einfachsten wird das Zertifikatsverzeichnis des Hosts, in das die interne CA und das Zertifikat der Firewall mit `update-ca-certificates` aufgenommen wurden, nur lesend eingebunden:

```bash
docker run ... -v /etc/ssl/certs:/etc/ssl/host-certs:ro ghcr.io/bierwirth-it/elo-mcp:latest
```

Die mitgelieferte `docker-compose.yml` macht das bereits. Bewusst wird das Verzeichnis gemountet und nicht die einzelne Datei: Datei-Mounts mit Host-Pfad übernimmt Coolify als verwaltete Dateien und schreibt deren gespeicherten Inhalt bei Deploy wieder auf den Host. Eine einzelne CA-Datei ohne Host-Bündel geht weiterhin über `IX_CA_FILE`.

Nach einem Zertifikatstausch auf dem Host den Dienst neu starten, das Bündel wird nur beim Start gelesen.

Für einen eigenen Build: `docker build -t elo-mcp .`

## Anbindung an Clients

**Open WebUI:** Unter *Einstellungen → Externe Werkzeuge* bzw. *Admin → Werkzeuge* einen MCP-Server vom Typ „Streamable HTTP“ anlegen, URL `https://elo-mcp.example.de/mcp`, Authentifizierung „Bearer“ mit einem Token aus `ACCESS_TOKENS`.

**MetaMCP:** Server vom Typ `STREAMABLE_HTTP` mit URL `https://elo-mcp.example.de/mcp` und Header `Authorization: Bearer <Token>` anlegen und dem gewünschten Namespace/Endpunkt zuordnen.

**Claude Desktop** (lokal über STDIO, z. B. mit dem Docker-Image):

```json
{
  "mcpServers": {
    "elo": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "TRANSPORT=stdio", "-e", "IX_URL", "-e", "IX_USER", "-e", "IX_PASSWORD", "ghcr.io/bierwirth-it/elo-mcp:latest"],
      "env": { "IX_URL": "https://elo.example.local/ix-Archiv/rest", "IX_USER": "mcp-lesen", "IX_PASSWORD": "..." }
    }
  }
}
```

**Claude Code** (über HTTP):

```bash
claude mcp add --transport http elo https://elo-mcp.example.de/mcp --header "Authorization: Bearer <Token>"
```

Andere Clients (Hermes Agent, n8n) werden analog per Streamable HTTP mit Bearer-Token angebunden.

## Tests ohne ELO

`npm test` baut den Server und führt alle Tests offline aus; ein echtes ELO wird nie benötigt.

1. **Vertragstest gegen die Spezifikation:** Ein Mock-Indexserver (`test/support/mock-ix.ts`, Node-HTTP im Testprozess) prüft jeden eingehenden Aufruf gegen `spec/ix-rest-v25/openapi.json`: Pfad vorhanden, Methode POST, Body gültig nach dem `requestBody`-Schema (mit aufgelösten `$ref`s). Da die Spezifikation kein `additionalProperties: false` setzt, werden zusätzlich alle nicht deklarierten Mitglieder als Fehler gemeldet (auch verschachtelt und über `allOf`). Auch die Antworten des Mocks werden gegen das Antwortschema geprüft. Jede Abweichung lässt den Test fehlschlagen. Lesende Aufrufe ohne `LOCK.NO` und nicht geschlossene Suchen gelten ebenfalls als Fehler.
2. **Request-Snapshots:** Je Werkzeug wird die Folge der ausgehenden Requests (Operation und Body, Passwort maskiert) als Snapshot in `test/__snapshots__/` festgehalten. Änderungen fallen im Review auf; bewusste Änderungen mit `npx vitest run -u` übernehmen.
3. **Fixtures:** Ordnerbaum, Masken und Versionen in `test/fixtures/archive.ts`, Dokumente in allen unterstützten Formaten in `test/fixtures/files/` (neu erzeugen mit `npm run fixtures:generate`).
4. **Einheitentests** für Pfad- und Linkbildung, Konfigurationsprüfung, Textextraktion je Format, Kürzung, Paging, Neuanmeldung bei `ELOIX:2001`, `findClose` auch im Fehlerfall, HTTP-Authentifizierung und `/healthz`.
5. **Ende-zu-Ende:** Der gebaute Server wird als Kindprozess über STDIO mit dem MCP-SDK-Client gestartet und ruft alle sieben Werkzeuge gegen den Mock auf.

### Record/Replay

Mit `IX_RECORD_DIR=/pfad` schreibt der Server jeden IX-Aufruf als eigene JSON-Datei (`op`, `request`, `status`, `response`). Passwörter, Tickets, `Authorization`-Header und Cookies werden ersetzt, auch Tickets in URLs und Fehlertexten; Dokumentinhalte werden nicht gespeichert (nur Inhaltstyp und Größe). Der Modus ist für eine begleitete Testsitzung beim Kunden gedacht, nicht für den Dauerbetrieb.

Aus den Aufzeichnungen wird eine Fixture-Datei:

```bash
npm run fixtures:from-recordings -- /pfad/zu/recordings test/fixtures/recorded/kunde-sitzung.json --anonymize
```

`--anonymize` ersetzt Namen, Beschreibungen, Indexwerte, Kommentare, Benutzernamen und Suchbegriffe durch stabile Platzhalter (`anon-…`); `getConstants` bleibt unverändert. Der Replay-Test (`test/replay.test.ts`) prüft alle Dateien in `test/fixtures/recorded/` gegen die Spezifikation und auf Geheimnisse. Vor dem Einchecken die Datei trotzdem sichten: Kundendaten gehören nicht ins Repository.

## Entwicklung

```bash
npm ci
npm run build   # tsc -> dist/
npm run lint    # tsc --noEmit über src und test
npm test        # build + vitest
```

Node ≥ 22. Abweichungen von der Spezifikation und getroffene Annahmen stehen in [docs/decisions.md](docs/decisions.md).

## Lizenz

MIT-Lizenz, siehe [LICENSE](LICENSE).

Die mitgelieferte OpenAPI-Spezifikation des ELO Indexservers samt Leitfäden und Beispielen in `spec/ix-rest-v25/` stammt von der ELO Digital Office GmbH und steht unter der MIT-Lizenz (siehe `spec/ix-rest-v25/LICENSE`). Das Docker-Image enthält diese Lizenzdatei unter `/app/licenses/`.
