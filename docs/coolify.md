# Einrichtung in Coolify

Coolify baut nichts, es startet nur das fertige Image `ghcr.io/bierwirth-it/elo-mcp:latest` (öffentlich, `linux/amd64`, keine Registry-Anmeldung nötig). Es gibt zwei Wege. Empfohlen ist **Docker Compose**: Coolify erzeugt das Zugriffstoken selbst, routet die Domain auf den richtigen Port, kennt den Health-Check und zeigt die Pflichtfelder an.

## Weg A: Docker Compose (empfohlen)

Grundlage ist [`docker-compose.yml`](../docker-compose.yml) im Repository.

### 1. Ressource anlegen

Im Projekt **+ New** wählen und eine der beiden Varianten nehmen:

| Variante | Vorgehen | Eigenschaft |
|---|---|---|
| Öffentliches Repository | **Public Repository**, URL `https://github.com/bierwirth-it/elo-mcp`, Branch `main`, Build Pack **Docker Compose**, Docker Compose Location `/docker-compose.yml` | Änderungen an der Compose-Datei kommen mit dem nächsten Deploy |
| Docker Compose Empty | Inhalt von `docker-compose.yml` einfügen | Datei liegt in Coolify und kann dort angepasst werden |

### 2. Domain

Unter *General → Domains* für den Dienst `elomcp` die Domain eintragen, z. B. `https://elo-mcp.firma.local`. Hat der Server eine Wildcard-Domain, schlägt Coolify bereits eine vor. Der interne Port 8080 ist über `SERVICE_URL_ELOMCP_8080` festgelegt und muss nicht angegeben werden.

### 3. Umgebungsvariablen

Coolify legt alle Variablen aus der Compose-Datei selbst an. Pflicht und ohne Vorgabe sind nur drei, ohne sie startet das Deployment nicht:

| Variable | Wert |
|---|---|
| `IX_URL` | Basis-URL der IX-REST-API, z. B. `https://elo.firma.local/ix-Archiv/rest` |
| `IX_USER` | Technischer Lesebenutzer |
| `IX_PASSWORD` | Passwort des Lesebenutzers (in Coolify sperren) |

Optional sind `PROJECT_FIELD`, `PROJECT_MASK`, `LINK_TEMPLATE` (für Links in den Web Client `webclient` oder die aus der Adresszeile kopierte Web-Client-URL mit `{guid}`), `LINK_HOST` (`ix`, wenn der Host der Links dem von `IX_URL` folgen soll), `IX_CA_FILE`, `IX_LANGUAGE`, `IX_COUNTRY`, `IX_TIMEZONE`, `IX_SESSION_IDLE_MIN`, `MAX_TEXT_CHARS` und `LOG_LEVEL`; Bedeutung und Standardwerte stehen in der [README](../README.md#konfiguration).

`SERVICE_PASSWORD_64_MCPTOKEN` erzeugt Coolify beim Anlegen (64 Zeichen). Das ist das Bearer-Token für die MCP-Clients; der Wert steht in der Liste der Umgebungsvariablen. Für weitere Clients eigene Tokens anlegen, indem in der Compose-Datei `ACCESS_TOKENS: ${SERVICE_PASSWORD_64_MCPTOKEN},${SERVICE_PASSWORD_64_MCPTOKEN2}` gesetzt wird (nur bei Docker Compose Empty oder in einem eigenen Fork).

### 4. Zertifikate (interne CA, SSL-Inspection)

Die Compose-Datei bindet das Zertifikatsverzeichnis des Hosts `/etc/ssl/certs` nur lesend unter `/etc/ssl/host-certs` ein. Der Server vertraut dem Bündel `ca-certificates.crt` darin zusätzlich zu den eingebauten Stammzertifikaten. Damit gelten alle Zertifikate, die auf dem Coolify-Server mit `update-ca-certificates` aufgenommen wurden, etwa die interne Zertifizierungsstelle und das Zertifikat der Firewall:

```bash
sudo cp firma-ca.crt /usr/local/share/ca-certificates/
sudo update-ca-certificates
```

Danach den Dienst in Coolify neu starten; das Bündel wird nur beim Start gelesen. Fehlt das Bündel auf dem Host, arbeitet der Server mit den eingebauten Zertifikaten und dem Bündel des Images.

Wichtig: das Verzeichnis mounten, nicht die einzelne Datei `/etc/ssl/certs/ca-certificates.crt`. Einen Datei-Mount mit Host-Pfad übernimmt Coolify als verwaltete Datei: Es liest den Inhalt in seine Datenbank und schreibt ihn bei Deploy oder Start wieder auf den Host. Nach einem `update-ca-certificates` könnte so ein alter Stand des Bündels zurückgeschrieben werden. Bei einem Verzeichnis-Mount legt Coolify nur das Verzeichnis an und schreibt keinen Inhalt.

### 5. Deploy und Prüfung

1. **Deploy** auslösen. Der Status muss nach wenigen Sekunden `Running (healthy)` zeigen.
2. `https://<domain>/healthz` im Browser liefert `{"status":"ok","version":"…"}`. Unter `/` antwortet der Server mit `{"error":"not found"}`, das ist richtig.
3. Im Log stehen beim Start:
   ```
   INFO TLS trust: Node bundle + /etc/ssl/host-certs (… certificates)
   INFO elo-mcp … listening on :8080 (POST /mcp, GET /healthz)
   ```
4. Ein Aufruf von `/mcp` ohne Token liefert 401.

## Weg B: Docker Image

1. **+ New → Docker Image**, Image `ghcr.io/bierwirth-it/elo-mcp:latest`.
2. *General*: Ports Exposes `8080`, Domain eintragen.
3. *Healthcheck*: aktivieren, Pfad `/healthz`, Port `8080`.
4. *Environment Variables*: im **Developer view** auf einmal einfügen, danach bei `IX_PASSWORD` und `ACCESS_TOKENS` „Build Variable“ abwählen:
   ```env
   TRANSPORT=http
   ACCESS_TOKENS=<Ergebnis von: openssl rand -hex 32>
   IX_URL=https://elo.firma.local/ix-Archiv/rest
   IX_USER=<lesebenutzer>
   IX_PASSWORD=<passwort>
   ```
5. *Persistent Storage*: **Directory Mount** mit Quelle `/etc/ssl/certs` und Ziel `/etc/ssl/host-certs` (nur nötig bei interner CA oder SSL-Inspection). Keinen File Mount auf die einzelne Datei verwenden, siehe Abschnitt 4.
6. Deploy und Prüfung wie bei Weg A.

## Client anbinden

| Einstellung | Wert |
|---|---|
| URL | `https://<domain>/mcp` |
| Transport | Streamable HTTP |
| Authentifizierung | Bearer, Wert von `SERVICE_PASSWORD_64_MCPTOKEN` (Weg A) bzw. `ACCESS_TOKENS` (Weg B) |

Beispiele für Open WebUI, Claude und MetaMCP stehen in der [README](../README.md#anbindung-an-clients).

## Aktualisieren

Jeder Push auf `main` erzeugt ein neues Image `latest`. In Coolify **Redeploy** auslösen, damit das neue Image geladen wird. Sobald Versionen getaggt sind (`v1.2.3`), lässt sich statt `latest` ein fester Stand wie `:1.2` verwenden.

## Fehlerbilder

| Symptom | Ursache und Abhilfe |
|---|---|
| Deploy bricht mit „required variable IX_URL is missing a value“ ab | Pflichtvariable fehlt, unter *Environment Variables* setzen |
| 503 „This site is not available“ | Container läuft noch nicht oder ist unhealthy; Status und Log prüfen |
| 404 `{"error":"not found"}` unter `/` | Normal, der Server bedient nur `/mcp` und `/healthz` |
| 401 an `/mcp` | Token fehlt oder falsch; Header `Authorization: Bearer <token>` |
| Werkzeugaufruf meldet „Cannot reach the ELO Indexserver … (ENOTFOUND)“ | `IX_URL` falsch oder Name im Container nicht auflösbar |
| Werkzeugaufruf meldet „Cannot reach the ELO Indexserver“ mit einem Zertifikatscode (z. B. `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `SELF_SIGNED_CERT_IN_CHAIN`) | CA fehlt im Host-Bündel oder der Mount fehlt; Abschnitt 4 |
