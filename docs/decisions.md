# Entscheidungen und Annahmen

Festgehaltene Abweichungen von der Spezifikation (`ELO-MCP.md`) und Annahmen, die gegen ein echtes ELO noch zu prüfen sind. Grundlage aller IX-Aufrufe ist `spec/ix-rest-v25/openapi.json`.

## API und Operationen

### Versionshistorie über `checkoutDoc` mit `docId = "-1"`

`archive_details` liest alle Dokumentversionen mit `checkoutDoc` (`docId: "-1"`, `editInfoZ: CONST.EDIT_INFO.mbDocument`, `lockZ: CONST.LOCK.NO`). Laut Beschreibung der Operation in `openapi.json` liefert `docId="-1"` alle Versionen; das Ergebnis `EditInfo.document.docs` enthält je Version `id`, `version`, `comment`, `createDateIso`, `size`, `workVersion` usw. Anhänge (`document.atts`) werden getrennt ausgegeben.

`checkoutSordHistory` wird nicht verwendet: Es liefert `SordHist`-Einträge (Änderungshistorie der Metadaten), keine Dokumentversionen.

### Download über `DocVersion.url`

`archive_read_text` ruft `checkoutDoc` mit `CONST.EDIT_INFO.mbSordDoc` auf (ohne `docId` = aktuelle Arbeitsversion, sonst die angegebene Version) und lädt die Datei per GET von `DocVersion.url` mit dem Bearer-Ticket. Annahmen:

- Liegt die URL auf einem anderen Host als `IX_URL` (interner Hostname hinter Reverse-Proxy), wird der Ursprung durch den von `IX_URL` ersetzt. Pfad und Query bleiben. So geht das Ticket nie an einen fremden Host. Relative URLs werden gegen den REST-Endpunkt aufgelöst.
- Liefert der Download HTTP 401, wird einmal neu angemeldet und erneut geladen (die URL enthält ggf. das alte Ticket; falls ELO das ablehnt, ist ein erneuter `checkoutDoc` nötig – beim Kunden prüfen).
- Der Weg über `FileData.stream.url` (`mbSordContentStream`) wird nicht genutzt, weil Stream-URLs nur einmal und nur eine Minute gültig sind.
- Interne Obergrenze je Datei: 100 MB.

### `searchIn` aus `CONST.E_SEARCH_PARAMS`

Das Schema `ESearchParamsC` deklariert die Mitglieder `TITLE`, `FULLTEXT` und `INDEX_FIELDS` (Typ `string`); der Leitfaden `search.md` nennt dagegen `CONST_SEARCH_PARAMS_TITLE` usw. Maßgeblich ist das Schema. Die Werte werden nie hart kodiert: Sind alle Werte numerisch, werden sie bitweise verknüpft, sonst kommagetrennt (laut Leitfaden zulässig).

### Element-Selektoren

Für Listen wird `SordZ` aus `CONST.SORD.mbLean.bset` und `CONST.SORD.mbRefPaths` verknüpft (BigInt-ODER bei numerischen Bitsets, sonst Mitgliederliste), damit `refPaths` für den Pfad mitkommen. Einzelobjekte nutzen `CONST.EDIT_INFO.mbSord`, das laut `folders.md` die `refPaths` enthält.

### Login

- `login` mit `ci.ticket = ""`, danach `Authorization: Bearer <ticket>` (Leitfaden `authentication.md`).
- Das Beispiel `login.js` sendet `runAs`; im Schema heißt das Mitglied `runAsUser`. Es wird nicht gesendet (nicht benötigt). Der Vertragstest erkennt solche nicht deklarierten Mitglieder.
- `ci` wird nur beim Login gesendet; Sprache, Land und Zeitzone gelten danach für die Bearer-Sitzung. `clientComputer` ist `elo-mcp`.
- `getConstants` wird nach dem Login einmal gelesen (Reihenfolge wie im Beispiel). Fehlercodes werden über `CONST.IXEXCEPTION` benannt; beim Login selbst liegen die Konstanten noch nicht vor, dort steht nur der numerische Code in der Meldung.
- Neuanmeldung genau einmal bei `INVALID_SESSION` (Vergleich mit `CONST.IXEXCEPTION.INVALID_SESSION`), HTTP 401 oder HTTP 403 ohne IX-Fehlercode; danach wird der Fehler gemeldet. ELO 23 beantwortet ein abgelaufenes Ticket mit einer reinen 403-Fehlerseite des Servlet-Containers. Ein 403 nach frischer Anmeldung ist ein echtes Rechteproblem und wird durchgereicht.
- Leerlauf: Liegt der letzte erfolgreiche Aufruf länger als `IX_SESSION_IDLE_MIN` (Standard 8 Minuten) zurück, meldet der Client die alte Sitzung ab und vor dem nächsten Aufruf neu an. So läuft kein Aufruf erst in den Timeout; abgemeldete Sitzungen bleiben nicht auf dem Server liegen.
- `archive_whoami` liest Konto und Gruppen bei jedem Aufruf mit `checkoutUsers` aus ELO statt aus dem zwischengespeicherten Login-Ergebnis. Sonst meldet es bei abgelaufener Sitzung weiter Erfolg.

### Filter Dokumente/Ordner

`kind` wird serverseitig über `FindInfo.findByType` (`typeDocuments` bzw. `typeStructures`) umgesetzt und mit `findByESearch`, `findChildren` und `findByIndex` kombiniert. Annahme: Der Indexserver verknüpft diese Kriterien mit UND – beim Kunden prüfen.

### Projektsuche

1. Exakt: `findByIndex.objKeys = [{ name: PROJECT_FIELD, data: [Suchbegriff] }]`, optional `maskId = PROJECT_MASK`, nur Ordner.
2. Unscharf: `findByIndex.name = "*Suchbegriff*"` (Wildcard laut `search.md`), gleiche Eingrenzung.
3. Falls leer: ESearch nur im Titel (`E_SEARCH_PARAMS.TITLE`), nur Ordner.

Ohne `PROJECT_FIELD` entfällt Schritt 1; das Ergebnis enthält dazu einen Hinweis.

### Sortierung

`archive_browse` setzt `findOptions.sortOrder` aus `CONST.SORT_ORDER`: Name `ALPHA`/`IALPHA`, Dokumentdatum `XDATE`/`IXDATE`, Ablagedatum `IDATE`/`IIDATE`.

## Pfade und Links

- Pfad = Namen aus `refPaths[0].path` (Pfad zum Original, ohne Archivwurzel mit ID 1) plus Objektname, getrennt mit `/`, beginnend mit `/`. Die Archivwurzel hat den Pfad `/`. Fehlt `path`, wird `pathAsString` am `¶` getrennt.
- Fehlen `refPaths`, wird der Pfad des Elternordners einmal je Werkzeugaufruf mit `checkoutSordPath` gelesen (`csi.inclRefPaths: false`). Annahme: `sordPaths[0].sords` enthält die Kette von der Wurzel bis einschließlich des angefragten Objekts.
- `/` in Objektnamen wird nicht maskiert. Für eindeutige Zuordnung gelten `id`/`guid`, der Pfad dient der Orientierung.
- Link = `LINK_TEMPLATE` mit `{guid}` (GUID unverändert, also mit Klammern, wie von ELO geliefert) und `{id}`; keine URL-Kodierung. Standard `elodms://{guid}`. Format beim Kunden prüfen (offener Punkt in der Spezifikation).

## Datumsangaben

ELO-Datumswerte (`yyyyMMdd[HHmm[ss]]`, `TStamp` im Format `yyyy.MM.dd.HH.mm.ss`) werden nach ISO 8601 umgeschrieben, ohne Zonenangabe (Zeit wie geliefert, Sitzungszeitzone `IX_TIMEZONE`). Unbekannte Formate werden unverändert ausgegeben. `documentDate` = `XDateIso`, `filedDate` = `IDateIso`, `lastModified` = `TStamp`.

## Paging

- Seiten über `limit` und `offset`; das Ergebnis liefert `nextOffset`, solange `moreResults` gilt.
- Jeder Werkzeugaufruf öffnet seine eigene Suche und schließt sie im `finally` mit `findClose` (Leitfaden `pagination.md`: keine Suchkontexte über Benutzerinteraktionen offen halten). Für `offset > 0` wird `findFirstSords` mit `max: 1` aufgerufen und anschließend `findNextSords` mit `idx = offset`. Zwischen zwei Seiten kann sich die Treffermenge ändern.
- `findOptions.totalCount` und `timeoutSeconds` bleiben auf den Server-Standards; `breakTotalCount`/`breakTimeout` werden als `incomplete: true` gemeldet.
- Obergrenzen: Suche und Ordnerliste 100 je Seite, Projektsuche 50.

## Ausgabe

- Ergebnisse als JSON-Text (`content`) und zusätzlich als `structuredContent`. Ein `outputSchema` wird nicht deklariert, damit Clients ohne Schema-Unterstützung nicht scheitern.
- Versionen und Anhänge sind neueste zuerst sortiert.
- Verborgene Maskenzeilen (`DocMaskLine.hidden`) und leere Indexfelder werden in `archive_details` nicht ausgegeben.
- Fehler werden als Werkzeugfehler (`isError: true`) mit lesbarer Meldung zurückgegeben; `[TICKET:…]`-Anteile werden entfernt.

## HTTP-Transport

- Zustandsloser Streamable-HTTP-Betrieb nach SDK-Empfehlung: je Request eine neue `McpServer`-/Transport-Instanz, gemeinsamer IX-Client (eine ELO-Sitzung für alle Requests). JSON-Antworten statt SSE (`enableJsonResponse`). GET und DELETE auf `/mcp` beantwortet der SDK-Transport (im zustandslosen Betrieb nicht unterstützt).
- Tokenvergleich über SHA-256-Digests mit `timingSafeEqual`, damit Länge und Inhalt keine Zeitunterschiede erzeugen.
- Alle Clients teilen sich das ELO-Konto aus `IX_USER`; Berechtigungen pro Endbenutzer sind nicht Teil von Phase 1.

## Aufzeichnung

- Eine Datei je IX-Aufruf, Dateiname mit Startzeit, laufender Nummer und Operation. Ersetzt werden die Schlüssel `userPwd`, `pwd`, `ticket`, `Authorization`, `Cookie`, `Set-Cookie`, `ELO-Approved` sowie Tickets in URLs (`ticket=`), `Bearer …` und `[TICKET:…]` in Texten.
- Downloads werden als Operation `download` mit Status, Inhaltstyp und Größe protokolliert, ohne Inhalt.
- Die Anonymisierung von Geschäftsdaten erfolgt erst bei der Umwandlung in Fixtures (`--anonymize`), damit die Rohaufzeichnung zur Fehlersuche vollständig bleibt. Rohaufzeichnungen gehören nicht ins Repository (`recordings/` steht in `.gitignore`).

## Tests

- Die Konstanten des Mocks (`test/fixtures/archive.ts`) sind frei gewählte Werte im Format von `IXServicePortC`; echte Werte eines Indexservers sind nicht bekannt. Der Code liest alle Werte zur Laufzeit, daher ist das unkritisch.
- Der Mock implementiert die Suchsemantik vereinfacht (Wildcards, UND-Verknüpfung der Suchbegriffe, Ebenen bei `findChildren`). Er dient dem Vertrag und dem Ablauf, nicht der exakten Nachbildung der ELO-Suche.
- Die Beispiel-Fixture `test/fixtures/recorded/mock-session.json` ist eine anonymisierte Aufzeichnung gegen den Mock und zeigt das Format.

## Nicht unterstützt

- Alte Office-Formate (`.doc`, `.xls`), Bilder und Scans ohne Textschicht (keine OCR), CAD-Dateien: klare Fehlermeldung mit der Liste der unterstützten Formate.
- Gen2-Aspekte (`Sord.aspects`) werden in `archive_details` noch nicht ausgegeben; nur Gen1-Indexfelder (`objKeys`).

## Vertrauen in eigene Zertifizierungsstellen

Node.js nutzt für TLS nur seine eingebauten Stammzertifikate. Kundennetze mit SSL-Inspection oder interner CA stellen ihre Zertifikate üblicherweise als Systembündel des Hosts bereit, das schreibgeschützt in die Container gemountet wird. Der Server lädt deshalb beim Start zusätzlich `SSL_CERT_FILE` bzw. standardmäßig `/etc/ssl/certs/ca-certificates.crt` und ergänzt damit die eingebauten Zertifikate (nicht ersetzen, damit öffentliche Ziele weiter funktionieren). `NODE_EXTRA_CA_CERTS` oder `--use-system-ca` wären Alternativen, wirken aber nicht zusammen mit einem eigenen undici-Agent für `IX_CA_FILE` und sind im Log nicht sichtbar. Fehlt der Standardpfad, wird still auf die eingebauten Zertifikate zurückgefallen; ein explizit gesetztes `SSL_CERT_FILE`, das fehlt, ist ein Konfigurationsfehler.

Gemountet wird das Zertifikatsverzeichnis des Hosts unter `/etc/ssl/host-certs`, nicht die Datei über das Bündel des Images. Coolify übernimmt Datei-Mounts mit Host-Pfad als verwaltete Dateien: Der Inhalt landet in der Coolify-Datenbank und wird bei Deploy oder Start per `tee` wieder auf den Host geschrieben (`LocalFileVolume::saveStorageOnServer`). Nach einem `update-ca-certificates` könnte so ein veraltetes Bündel zurückgeschrieben werden. Bei Verzeichnis-Mounts führt Coolify nur `mkdir -p` aus; Host-Pfade außerhalb des Ressourcenverzeichnisses löscht Coolify nicht. Reihenfolge ohne `SSL_CERT_FILE`: `/etc/ssl/host-certs`, dann `/etc/ssl/certs/ca-certificates.crt` des Images. Unlesbare Einträge (z. B. Symlinks, die aus dem gemounteten Verzeichnis hinauszeigen) werden übersprungen.

## Abgleich mit einem echten Indexserver (ELO 23)

Erster Test gegen ein Produktivsystem ELO 23 (Protokoll-Version 23.00) mit `scripts/explore.mjs`: alle sieben Werkzeuge, 52 Prüfungen, 280 Indexserver-Aufrufe; alle Anfragen und Antworten sind gültig gegen die OpenAPI-Spezifikation v25. Drei Abweichungen vom dokumentierten Verhalten wurden behoben und im Mock nachgebildet, damit Tests sie künftig abfangen:

- `ESearchParams.searchIn` wird nur als kommagetrennte Liste der Namen aus `E_SEARCH_PARAMS` angenommen (`TITLE,FULLTEXT,INDEX_FIELDS`). Die numerischen Werte (`"7"`, auch einzeln `"1"`) beantwortet der Server mit HTTP 400 ohne Inhalt.
- `findByType` wirkt zusammen mit `findByIndex`, wird aber zusammen mit `findByESearch` ignoriert. `archive_search` und die Titelsuche in `archive_find_project` filtern deshalb zusätzlich auf dem Client nach Typ; dabei werden weitere Seiten gelesen, bis die Seite voll ist (höchstens 500 geprüfte Treffer). `offset`/`nextOffset` zählen Server-Treffer, damit Folgeaufrufe stimmen.
- Bei `findByESearch` setzt `findNextSords` nur direkt hinter bereits abgerufenen Treffern fort; ein `idx` dahinter liefert eine leere Liste. Für `offset > 0` liest der erste Aufruf deshalb bis zum Offset (`max = offset`).

Beobachtet, kein Fehler: `childCount` eines Ordners zählt auch Einträge, die der angemeldete Benutzer nicht lesen darf; `archive_browse` zeigt dann weniger Einträge als `childCount`.
