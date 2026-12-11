# Uuendamine (alates 1.84.1)

See juhend kirjeldab, kuidas paigaldust ohutult uuendada, ilma et teie andmed ohtu satuksid. Täielik käitamisjuhend (süsteemi suurus, paigaldus ilma Dockerita, karastamine) ilmub koos järgmise funktsionaalse väljalaskega.

> **Oluline – lugege kõigepealt.** Uuendage ainult ühel kahest allpool kirjeldatud viisist.
> - **Ärge kunagi** pakkige lähtekoodi allalaadimist („Code → Download ZIP” GitHubis) ega vanemat arhiivi rakenduse peale lahti.
> - Käsuga `git clone` tehtud paigaldustes **ärge kasutage enam `git pull` käsku**.
>
> Versioonides kuni 1.84.x sisaldab hoidla kaustas `data/` demofaile; olemasoleva paigalduse peale kopeerituna (lähtekoodi ZIP, `git pull`) asendavad need teie päris andmed. Alates versioonist 1.84.1 ei käivitu server, kui leiab tootmispaigaldusest selliseid demofaile, ja `update.sh` lükkab tagasi arhiivid, milles on faile kaustas `data/`.

## 1. Ilma Dockerita: uuendusskriptiga (soovitatav)

Üks käsk, serveris root-kasutajana. Ilma `--apply`-ta näitab skript ainult, mis juhtuks, ega muuda midagi:

```bash
sudo bash /opt/isms-builder/scripts/update.sh            # kontroll: paigaldus, uus versioon, plaan
sudo bash /opt/isms-builder/scripts/update.sh --apply    # uuendus uusimale väljalaskele
```

Skript loeb rakenduse kausta, teenusekonto, Node.js-i ja andmekausta systemd-teenusest `isms-builder` (muu nime korral: `--service NIMI`) ning toimib nii:

1. **Varundus (kohustuslik):** `data/`, `.env` ning `.env`-is nimetatud võtme- ja sertifikaadifailid kausta `/var/backups/isms-builder/` (kontrollsummaga). Kui varundus ebaõnnestub, ei muudeta midagi.
2. Uus väljalase pakitakse lahti rakenduse **kõrvale** ja kontrollitakse (kontrollsumma failist `SHA256SUMS`; arhiiv, milles on faile kaustas `data/`, lükatakse tagasi), seejärel `npm ci`. Töötav versioon jääb seni puutumata.
3. Teenuse peatamine, `.env` ja andmete ülevõtmine, ümberlülitus. Eelmine versioon jääb alles kui `/opt/isms-builder.prev-<aeg>`; omandiõigused seatakse nagu varem.
4. Käivitamine ja kontroll: teenus töötab, uus versioon vastab, kirjete arv ei ole vähenenud. **Kui mõni kontroll ebaõnnestub, lülitub skript automaatselt tagasi vanale versioonile koos varasemate andmetega.**

Muud väljakutsed:

| Väljakutse | Mõju |
|---|---|
| `--apply --version 1.84.1` | kindel versioon uusima asemel |
| `--apply --file isms-builder-v1.84.1.tar.gz` | eelnevalt ise alla laaditud arhiiv (ilma internetita serveris); kui `SHA256SUMS` on kõrval, kontrollitakse kontrollsummat |
| `--rollback` | tagasi viimasele uuendusele eelnenud versioonile koos selle varukoopia andmetega (pärast uuendust tehtud muudatused lähevad kaotsi) |
| `--restore` | taastab ainult andmed paigaldatud versiooni viimasest varukoopiast; `--from FAIL` kindla varukoopia jaoks |
| `--keep-backups N` | hoiab alles nii palju varukoopiaid ja eelmisi versioone (vaikimisi 3) |

SQLite'i, MariaDB või PostgreSQL-i korral skript andmebaasi **ei** varunda – varundage see enne ise (`mysqldump`, `pg_dump`). Lisaks kopeerib server iga versioonivahetuse korral enne andmete lugemist `data/` kausta `data/.update-backups/` (alles jäävad viimased kolm).

**Esimene uuendus versioonilt, millel `update.sh` puudub (kuni 1.84.0), või käsuga `git clone` tehtud paigalduselt:** skript on igale väljalaskele lisatud ka eraldi failina.

```bash
cd /root
V=1.84.1
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/isms-builder-v$V.tar.gz
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/update.sh
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS                       # mõlemad failid peavad näitama „OK”
sudo bash update.sh --file isms-builder-v$V.tar.gz             # kontroll
sudo bash update.sh --apply --file isms-builder-v$V.tar.gz     # uuendus
```

Käsuga `git clone` tehtud paigaldus lülitatakse seejuures ümber väljalaskearhiividele; vana kaust koos `.git`-iga jääb alles kui `….prev-<aeg>`. Edaspidi kasutage ainult `update.sh`-d.

## 2. Docker

Andmed asuvad ühendatud kaustas `./data` (või köites) ega kuulu kujutise juurde. Faili `docker-compose.yml` kaustas:

```bash
docker compose pull && docker compose up -d
```

Kausta `./data` eelnev varundamine on siiski soovitatav (`tar -czf isms-data-$(date +%F).tgz data`).

## 3. Kui midagi läheb valesti

- **Teenus ei käivitu ja logis on „START ABGEBROCHEN / START ABORTED …” (demofailid):** teie andmete peale kopeeriti vanema versiooni faile. `sudo bash /opt/isms-builder/scripts/update.sh --restore` taastab viimase varukoopia andmed.
- **Pärast uuendust midagi puudub või töötab valesti:** `sudo bash /opt/isms-builder/scripts/update.sh --rollback`.
- Teenuse logi: `journalctl -u isms-builder -n 100`.
