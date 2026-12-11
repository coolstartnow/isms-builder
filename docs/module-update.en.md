# Updating (from 1.84.1)

This guide describes how to update an installation safely without putting your data at risk. The complete operations guide (sizing, installation without Docker, hardening) comes with the next feature release.

> **Important – please read first.** Update only in one of the two ways below.
> - **Never** extract a source download ("Code → Download ZIP" on GitHub) or an older archive over the application.
> - For installations from `git clone`, **do not use `git pull` any more**.
>
> In versions up to 1.84.x the repository contains demo files under `data/`; copied over an existing installation (source ZIP, `git pull`), they replace your real data. From 1.84.1 on, the server does not start if it finds such demo files in a production installation, and `update.sh` rejects archives with files under `data/`.

## 1. Without Docker: with the update script (recommended)

One command, as root on the server. Without `--apply` the script only shows what would happen and changes nothing:

```bash
sudo bash /opt/isms-builder/scripts/update.sh            # check: installation, new version, plan
sudo bash /opt/isms-builder/scripts/update.sh --apply    # update to the latest release
```

The script reads the application directory, service account, Node.js and data directory from the systemd service `isms-builder` (other name: `--service NAME`) and proceeds as follows:

1. **Backup (mandatory):** `data/`, `.env` and the key and certificate files named in `.env` to `/var/backups/isms-builder/` (with checksum). If the backup fails, nothing is changed.
2. The new release is extracted **next to** the application and checked (checksum from `SHA256SUMS`; an archive with files under `data/` is rejected), then `npm ci`. The running version stays untouched until then.
3. Stop the service, take over `.env` and the data, switch over. The previous version stays as `/opt/isms-builder.prev-<time>`; ownership is set as before.
4. Start and check: the service runs, the new version answers, the number of records has not decreased. **If a check fails, the script switches back to the old version with the previous data automatically.**

Further calls:

| Call | Effect |
|---|---|
| `--apply --version 1.84.1` | a specific version instead of the latest |
| `--apply --file isms-builder-v1.84.1.tar.gz` | archive downloaded beforehand (no internet on the server); if `SHA256SUMS` lies next to it, the checksum is verified |
| `--rollback` | back to the version before the last update, with the data from its backup (changes since the update are lost) |
| `--restore` | restore only the data from the latest backup of the installed version; `--from FILE` for a specific backup |
| `--keep-backups N` | keep this many backups and previous versions (default 3) |

With SQLite, MariaDB or PostgreSQL the script does **not** back up the database – back it up yourself first (`mysqldump`, `pg_dump`). In addition, the server copies `data/` to `data/.update-backups/` on every version change before reading it (the last three are kept).

**First update from a version without `update.sh` (1.84.0 and older) or from `git clone`:** the script is also attached to every release as a separate file.

```bash
cd /root
V=1.84.1
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/isms-builder-v$V.tar.gz
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/update.sh
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS                       # both files must report "OK"
sudo bash update.sh --file isms-builder-v$V.tar.gz             # check
sudo bash update.sh --apply --file isms-builder-v$V.tar.gz     # update
```

An installation from `git clone` is switched to release archives in the process; the old directory including `.git` stays as `….prev-<time>`. Afterwards use only `update.sh`.

## 2. Docker

The data lives in the mounted folder `./data` (or the volume) and is not part of the image. In the directory of `docker-compose.yml`:

```bash
docker compose pull && docker compose up -d
```

A backup of `./data` beforehand is still recommended (`tar -czf isms-data-$(date +%F).tgz data`).

## 3. If something goes wrong

- **The service does not start and the log says "START ABORTED … demo start files":** files of an older version were copied over your data. `sudo bash /opt/isms-builder/scripts/update.sh --restore` restores the data of the latest backup.
- **After the update something is missing or behaves wrongly:** `sudo bash /opt/isms-builder/scripts/update.sh --rollback`.
- The service log: `journalctl -u isms-builder -n 100`.
