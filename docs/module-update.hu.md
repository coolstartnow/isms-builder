# Frissítés (1.84.1-től)

Ez az útmutató leírja, hogyan frissíthet egy telepítést biztonságosan, az adatai veszélyeztetése nélkül. A teljes üzemeltetési útmutató (méretezés, telepítés Docker nélkül, megerősítés) a következő funkcionális kiadással jelenik meg.

> **Fontos – először olvassa el.** Csak az alábbi két mód egyikével frissítsen.
> - **Soha** ne csomagoljon ki forráskód-letöltést („Code → Download ZIP” a GitHubon) vagy régebbi archívumot az alkalmazás fölé.
> - `git clone` útján készült telepítéseknél **ne használja többé a `git pull` parancsot**.
>
> Az 1.84.x-ig terjedő verziókban a tároló demófájlokat tartalmaz a `data/` alatt; egy meglévő telepítés fölé másolva (forráskód-ZIP, `git pull`) ezek felülírják a valódi adatait. Az 1.84.1-től a szerver nem indul el, ha éles telepítésben ilyen demófájlokat talál, és az `update.sh` elutasítja a `data/` alatt fájlokat tartalmazó archívumokat.

## 1. Docker nélkül: a frissítő szkripttel (ajánlott)

Egyetlen parancs, rootként a szerveren. `--apply` nélkül a szkript csak megmutatja, mi történne, és semmit sem módosít:

```bash
sudo bash /opt/isms-builder/scripts/update.sh            # ellenőrzés: telepítés, új verzió, terv
sudo bash /opt/isms-builder/scripts/update.sh --apply    # frissítés a legújabb kiadásra
```

A szkript az `isms-builder` systemd-szolgáltatásból olvassa ki az alkalmazáskönyvtárat, a szolgáltatásfiókot, a Node.js-t és az adatkönyvtárat (más név esetén: `--service NÉV`), és így jár el:

1. **Mentés (kötelező):** a `data/`, a `.env`, valamint a `.env`-ben megadott kulcs- és tanúsítványfájlok a `/var/backups/isms-builder/` könyvtárba (ellenőrzőösszeggel). Ha a mentés nem sikerül, semmi sem változik.
2. Az új kiadás az alkalmazás **mellé** kerül kicsomagolásra és ellenőrzésre (ellenőrzőösszeg a `SHA256SUMS` fájlból; a `data/` alatt fájlokat tartalmazó archívumot elutasítja), majd `npm ci`. A futó verzió addig érintetlen marad.
3. A szolgáltatás leállítása, a `.env` és az adatok átvétele, átváltás. Az előző verzió `/opt/isms-builder.prev-<idő>` néven megmarad; a tulajdonjogok a korábbiak szerint kerülnek beállításra.
4. Indítás és ellenőrzés: a szolgáltatás fut, az új verzió válaszol, a rekordok száma nem csökkent. **Ha valamelyik ellenőrzés sikertelen, a szkript automatikusan visszaáll a régi verzióra a korábbi adatokkal.**

További hívások:

| Hívás | Hatás |
|---|---|
| `--apply --version 1.84.1` | egy adott verzió a legújabb helyett |
| `--apply --file isms-builder-v1.84.1.tar.gz` | előre letöltött archívum (internet nélküli szerver); ha mellette van a `SHA256SUMS`, az ellenőrzőösszeget is ellenőrzi |
| `--rollback` | vissza az utolsó frissítés előtti verzióra, annak mentéséből származó adatokkal (a frissítés óta történt változások elvesznek) |
| `--restore` | csak az adatok visszaállítása a telepített verzió legutóbbi mentéséből; `--from FÁJL` egy adott mentéshez |
| `--keep-backups N` | ennyi mentést és korábbi verziót tart meg (alapértelmezés: 3) |

SQLite, MariaDB vagy PostgreSQL esetén a szkript **nem** menti az adatbázist – azt előbb mentse saját maga (`mysqldump`, `pg_dump`). Ezen felül a szerver minden verzióváltáskor, az adatok beolvasása előtt átmásolja a `data/` tartalmát a `data/.update-backups/` könyvtárba (az utolsó három marad meg).

**Első frissítés `update.sh` nélküli verzióról (1.84.0-ig) vagy `git clone` útján készült telepítésről:** a szkript minden kiadáshoz külön fájlként is mellékelve van.

```bash
cd /root
V=1.84.1
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/isms-builder-v$V.tar.gz
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/update.sh
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS                       # mindkét fájlnak „OK”-t kell jeleznie
sudo bash update.sh --file isms-builder-v$V.tar.gz             # ellenőrzés
sudo bash update.sh --apply --file isms-builder-v$V.tar.gz     # frissítés
```

A `git clone` útján készült telepítés közben átáll kiadási archívumokra; a régi könyvtár a `.git`-tel együtt `….prev-<idő>` néven megmarad. Ezután csak az `update.sh`-t használja.

## 2. Docker

Az adatok a csatolt `./data` mappában (vagy a kötetben) vannak, és nem részei a képfájlnak. A `docker-compose.yml` könyvtárában:

```bash
docker compose pull && docker compose up -d
```

A `./data` előzetes mentése továbbra is ajánlott (`tar -czf isms-data-$(date +%F).tgz data`).

## 3. Ha valami nem sikerül

- **A szolgáltatás nem indul, és a napló „START ABGEBROCHEN / START ABORTED …” (demófájlok) üzenetet mutat:** egy régebbi verzió fájljai kerültek az adatai fölé. A `sudo bash /opt/isms-builder/scripts/update.sh --restore` visszaállítja a legutóbbi mentés adatait.
- **A frissítés után valami hiányzik vagy hibásan működik:** `sudo bash /opt/isms-builder/scripts/update.sh --rollback`.
- A szolgáltatás naplója: `journalctl -u isms-builder -n 100`.
