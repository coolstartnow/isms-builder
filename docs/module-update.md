# Aktualisieren (ab 1.84.1)

Diese Anleitung beschreibt, wie Sie eine Installation sicher aktualisieren, ohne Ihre Daten zu gefährden. Die vollständige Betriebsanleitung (Systemgröße, Installation ohne Docker, Härtung) erscheint mit dem nächsten Funktions-Release.

> **Wichtig – bitte zuerst lesen.** Aktualisieren Sie nur auf einem der beiden Wege unten.
> - **Nie** einen Quellcode-Download („Code → Download ZIP“ auf GitHub) oder ein älteres Archiv über die Anwendung entpacken.
> - Bei Installationen aus `git clone` **kein `git pull` mehr** verwenden.
>
> In den Versionen bis 1.84.x liegen im Repository Demo-Dateien unter `data/`; über eine bestehende Installation kopiert (Quellcode-ZIP, `git pull`), ersetzen sie Ihre Echtdaten. Ab 1.84.1 startet der Server nicht, wenn er solche Demo-Dateien in einer produktiven Installation findet, und `update.sh` lehnt Archive mit Dateien unter `data/` ab.

## 1. Ohne Docker: mit dem Update-Skript (empfohlen)

Ein Befehl, als root auf dem Server. Ohne `--apply` zeigt das Skript nur an, was passieren würde, und ändert nichts:

```bash
sudo bash /opt/isms-builder/scripts/update.sh            # prüfen: Installation, neue Version, Plan
sudo bash /opt/isms-builder/scripts/update.sh --apply    # aktualisieren auf das neueste Release
```

Das Skript erkennt Anwendungsverzeichnis, Dienstkonto, Node.js und Datenverzeichnis aus dem systemd-Dienst `isms-builder` (anderer Name: `--service NAME`) und geht so vor:

1. **Sicherung (Pflicht):** `data/`, `.env` sowie Schlüssel- und Zertifikatsdateien aus der `.env` nach `/var/backups/isms-builder/` (mit Prüfsumme). Schlägt die Sicherung fehl, wird nichts geändert.
2. Das neue Release wird **neben** der Anwendung entpackt und geprüft (Prüfsumme aus `SHA256SUMS`; ein Archiv mit Dateien unter `data/` wird abgelehnt), danach `npm ci`. Die laufende Version bleibt so lange unberührt.
3. Dienst stoppen, `.env` und Daten übernehmen, umschalten. Die bisherige Version bleibt als `/opt/isms-builder.prev-<Zeit>` liegen; Besitzrechte werden wie zuvor gesetzt.
4. Starten und prüfen: Dienst läuft, neue Version antwortet, Anzahl der Datensätze ist nicht kleiner geworden. **Schlägt eine Prüfung fehl, schaltet das Skript automatisch auf die alte Version mit den bisherigen Daten zurück.**

Weitere Aufrufe:

| Aufruf | Wirkung |
|---|---|
| `--apply --version 1.84.1` | bestimmte Version statt der neuesten |
| `--apply --file isms-builder-v1.84.1.tar.gz` | Archiv vorher selbst geladen (ohne Internet am Server); liegt `SHA256SUMS` daneben, wird die Prüfsumme geprüft |
| `--rollback` | zurück zur Version vor dem letzten Update, mit den Daten aus deren Sicherung (Änderungen seit dem Update gehen verloren) |
| `--restore` | nur die Daten aus der letzten Sicherung der installierten Version zurückspielen; `--from DATEI` für eine bestimmte Sicherung |
| `--keep-backups N` | so viele Sicherungen und vorige Versionen behalten (Standard 3) |

Mit SQLite, MariaDB oder PostgreSQL sichert das Skript die Datenbank **nicht** – vorher selbst sichern (`mysqldump`, `pg_dump`). Zusätzlich legt der Server bei jedem Versionswechsel vor dem ersten Lesen eine Kopie von `data/` in `data/.update-backups/` an (die letzten drei).

**Erstes Update von einer Version ohne `update.sh` (1.84.0 und älter) oder aus `git clone`:** Das Skript ist jedem Release zusätzlich einzeln beigefügt.

```bash
cd /root
V=1.84.1
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/isms-builder-v$V.tar.gz
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/update.sh
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS                       # beide Dateien müssen „OK“ melden
sudo bash update.sh --file isms-builder-v$V.tar.gz             # prüfen
sudo bash update.sh --apply --file isms-builder-v$V.tar.gz     # aktualisieren
```

Eine Installation aus `git clone` wird dabei auf Release-Archive umgestellt; das alte Verzeichnis samt `.git` bleibt als `….prev-<Zeit>` liegen. Danach nur noch `update.sh` verwenden.

## 2. Docker

Die Daten liegen im eingebundenen Ordner `./data` (bzw. im Volume) und gehören nicht zum Image. Im Verzeichnis der `docker-compose.yml`:

```bash
docker compose pull && docker compose up -d
```

Vorher eine Sicherung von `./data` ist trotzdem empfehlenswert (`tar -czf isms-data-$(date +%F).tgz data`).

## 3. Wenn etwas schiefgeht

- **Der Dienst startet nicht und das Log meldet „START ABGEBROCHEN … Demo-Startdateien“:** Es wurden Dateien eines älteren Stands über Ihre Daten kopiert. `sudo bash /opt/isms-builder/scripts/update.sh --restore` spielt die Daten der letzten Sicherung zurück.
- **Nach dem Update fehlt etwas oder es verhält sich falsch:** `sudo bash /opt/isms-builder/scripts/update.sh --rollback`.
- Das Protokoll des Dienstes: `journalctl -u isms-builder -n 100`.
