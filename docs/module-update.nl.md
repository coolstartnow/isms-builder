# Bijwerken (vanaf 1.84.1)

Deze handleiding beschrijft hoe u een installatie veilig bijwerkt zonder uw gegevens in gevaar te brengen. De volledige beheerhandleiding (systeemgrootte, installatie zonder Docker, hardening) verschijnt met de volgende functionele release.

> **Belangrijk – eerst lezen.** Werk alleen bij via een van de twee manieren hieronder.
> - **Nooit** een broncode-download („Code → Download ZIP” op GitHub) of een ouder archief over de applicatie uitpakken.
> - Bij installaties uit `git clone` **geen `git pull` meer** gebruiken.
>
> In de versies tot en met 1.84.x bevat de repository demobestanden onder `data/`; over een bestaande installatie gekopieerd (broncode-ZIP, `git pull`), vervangen ze uw echte gegevens. Vanaf 1.84.1 start de server niet als hij zulke demobestanden in een productie-installatie vindt, en `update.sh` weigert archieven met bestanden onder `data/`.

## 1. Zonder Docker: met het updatescript (aanbevolen)

Eén opdracht, als root op de server. Zonder `--apply` toont het script alleen wat er zou gebeuren en verandert het niets:

```bash
sudo bash /opt/isms-builder/scripts/update.sh            # controleren: installatie, nieuwe versie, plan
sudo bash /opt/isms-builder/scripts/update.sh --apply    # bijwerken naar de nieuwste release
```

Het script leest de applicatiemap, het serviceaccount, Node.js en de gegevensmap uit de systemd-service `isms-builder` (andere naam: `--service NAAM`) en gaat als volgt te werk:

1. **Back-up (verplicht):** `data/`, `.env` en de sleutel- en certificaatbestanden uit `.env` naar `/var/backups/isms-builder/` (met controlesom). Mislukt de back-up, dan wordt niets gewijzigd.
2. De nieuwe release wordt **naast** de applicatie uitgepakt en gecontroleerd (controlesom uit `SHA256SUMS`; een archief met bestanden onder `data/` wordt geweigerd), daarna `npm ci`. De draaiende versie blijft tot dan onaangeroerd.
3. Service stoppen, `.env` en gegevens overnemen, omschakelen. De vorige versie blijft staan als `/opt/isms-builder.prev-<tijd>`; eigendomsrechten worden ingesteld zoals voorheen.
4. Starten en controleren: de service draait, de nieuwe versie antwoordt, het aantal records is niet kleiner geworden. **Mislukt een controle, dan schakelt het script automatisch terug naar de oude versie met de eerdere gegevens.**

Verdere aanroepen:

| Aanroep | Effect |
|---|---|
| `--apply --version 1.84.1` | een bepaalde versie in plaats van de nieuwste |
| `--apply --file isms-builder-v1.84.1.tar.gz` | archief vooraf zelf gedownload (zonder internet op de server); ligt `SHA256SUMS` ernaast, dan wordt de controlesom gecontroleerd |
| `--rollback` | terug naar de versie vóór de laatste update, met de gegevens uit de bijbehorende back-up (wijzigingen sinds de update gaan verloren) |
| `--restore` | alleen de gegevens uit de laatste back-up van de geïnstalleerde versie terugzetten; `--from BESTAND` voor een bepaalde back-up |
| `--keep-backups N` | zoveel back-ups en vorige versies bewaren (standaard 3) |

Met SQLite, MariaDB of PostgreSQL maakt het script **geen** back-up van de database – maak die vooraf zelf (`mysqldump`, `pg_dump`). Daarnaast kopieert de server bij elke versiewissel `data/` naar `data/.update-backups/` voordat hij de gegevens leest (de laatste drie blijven bewaard).

**Eerste update vanaf een versie zonder `update.sh` (1.84.0 en ouder) of uit `git clone`:** het script is bij elke release ook als afzonderlijk bestand gevoegd.

```bash
cd /root
V=1.84.1
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/isms-builder-v$V.tar.gz
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/update.sh
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS                       # beide bestanden moeten „OK” melden
sudo bash update.sh --file isms-builder-v$V.tar.gz             # controleren
sudo bash update.sh --apply --file isms-builder-v$V.tar.gz     # bijwerken
```

Een installatie uit `git clone` wordt daarbij omgezet naar release-archieven; de oude map inclusief `.git` blijft staan als `….prev-<tijd>`. Gebruik daarna alleen nog `update.sh`.

## 2. Docker

De gegevens staan in de gekoppelde map `./data` (of het volume) en horen niet bij de image. In de map van `docker-compose.yml`:

```bash
docker compose pull && docker compose up -d
```

Een back-up van `./data` vooraf blijft aan te raden (`tar -czf isms-data-$(date +%F).tgz data`).

## 3. Als er iets misgaat

- **De service start niet en het log meldt „START ABGEBROCHEN / START ABORTED …” (demobestanden):** er zijn bestanden van een oudere versie over uw gegevens gekopieerd. `sudo bash /opt/isms-builder/scripts/update.sh --restore` zet de gegevens van de laatste back-up terug.
- **Na de update ontbreekt iets of werkt iets verkeerd:** `sudo bash /opt/isms-builder/scripts/update.sh --rollback`.
- Het log van de service: `journalctl -u isms-builder -n 100`.
