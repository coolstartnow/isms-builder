# Mise à jour (à partir de la 1.84.1)

Ce guide décrit comment mettre à jour une installation en toute sécurité, sans mettre vos données en danger. Le manuel d’exploitation complet (dimensionnement, installation sans Docker, durcissement) paraîtra avec la prochaine version fonctionnelle.

> **Important – à lire en premier.** Ne mettez à jour que par l’une des deux voies ci-dessous.
> - **Ne jamais** extraire un téléchargement du code source (« Code → Download ZIP » sur GitHub) ou une archive plus ancienne par-dessus l’application.
> - Pour les installations issues de `git clone`, **ne plus utiliser `git pull`**.
>
> Dans les versions jusqu’à la 1.84.x, le dépôt contient des fichiers de démonstration sous `data/` ; copiés sur une installation existante (ZIP du code source, `git pull`), ils remplacent vos données réelles. À partir de la 1.84.1, le serveur ne démarre pas s’il trouve de tels fichiers de démonstration dans une installation en production, et `update.sh` refuse les archives contenant des fichiers sous `data/`.

## 1. Sans Docker : avec le script de mise à jour (recommandé)

Une seule commande, en tant que root sur le serveur. Sans `--apply`, le script affiche seulement ce qui se passerait et ne modifie rien :

```bash
sudo bash /opt/isms-builder/scripts/update.sh            # vérifier : installation, nouvelle version, plan
sudo bash /opt/isms-builder/scripts/update.sh --apply    # mettre à jour vers la dernière version
```

Le script lit le répertoire de l’application, le compte de service, Node.js et le répertoire de données depuis le service systemd `isms-builder` (autre nom : `--service NOM`) et procède ainsi :

1. **Sauvegarde (obligatoire) :** `data/`, `.env` ainsi que les fichiers de clés et de certificats indiqués dans `.env` vers `/var/backups/isms-builder/` (avec somme de contrôle). Si la sauvegarde échoue, rien n’est modifié.
2. La nouvelle version est extraite **à côté** de l’application et vérifiée (somme de contrôle de `SHA256SUMS` ; une archive contenant des fichiers sous `data/` est refusée), puis `npm ci`. La version en service reste intacte jusque-là.
3. Arrêter le service, reprendre `.env` et les données, basculer. La version précédente reste sous `/opt/isms-builder.prev-<heure>` ; les propriétaires sont définis comme avant.
4. Démarrer et vérifier : le service tourne, la nouvelle version répond, le nombre d’enregistrements n’a pas diminué. **Si une vérification échoue, le script revient automatiquement à l’ancienne version avec les données précédentes.**

Autres appels :

| Appel | Effet |
|---|---|
| `--apply --version 1.84.1` | une version précise au lieu de la dernière |
| `--apply --file isms-builder-v1.84.1.tar.gz` | archive téléchargée au préalable (sans internet sur le serveur) ; si `SHA256SUMS` se trouve à côté, la somme de contrôle est vérifiée |
| `--rollback` | retour à la version d’avant la dernière mise à jour, avec les données de sa sauvegarde (les modifications depuis la mise à jour sont perdues) |
| `--restore` | restaurer uniquement les données de la dernière sauvegarde de la version installée ; `--from FICHIER` pour une sauvegarde précise |
| `--keep-backups N` | conserver ce nombre de sauvegardes et de versions précédentes (3 par défaut) |

Avec SQLite, MariaDB ou PostgreSQL, le script ne sauvegarde **pas** la base de données – sauvegardez-la vous-même au préalable (`mysqldump`, `pg_dump`). En outre, le serveur copie `data/` dans `data/.update-backups/` à chaque changement de version avant de la lire (les trois dernières sont conservées).

**Première mise à jour depuis une version sans `update.sh` (1.84.0 et antérieures) ou depuis `git clone` :** le script est aussi joint séparément à chaque version.

```bash
cd /root
V=1.84.1
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/isms-builder-v$V.tar.gz
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/update.sh
curl -fLO https://github.com/coolstartnow/isms-builder/releases/download/v$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS                       # les deux fichiers doivent indiquer « OK »
sudo bash update.sh --file isms-builder-v$V.tar.gz             # vérifier
sudo bash update.sh --apply --file isms-builder-v$V.tar.gz     # mettre à jour
```

Une installation issue de `git clone` est alors convertie aux archives de version ; l’ancien répertoire, `.git` compris, reste sous `….prev-<heure>`. Ensuite, n’utiliser que `update.sh`.

## 2. Docker

Les données se trouvent dans le dossier monté `./data` (ou le volume) et ne font pas partie de l’image. Dans le répertoire du `docker-compose.yml` :

```bash
docker compose pull && docker compose up -d
```

Une sauvegarde préalable de `./data` reste recommandée (`tar -czf isms-data-$(date +%F).tgz data`).

## 3. En cas de problème

- **Le service ne démarre pas et le journal indique « START ABGEBROCHEN / START ABORTED … » (fichiers de démonstration) :** des fichiers d’une version plus ancienne ont été copiés sur vos données. `sudo bash /opt/isms-builder/scripts/update.sh --restore` restaure les données de la dernière sauvegarde.
- **Après la mise à jour, quelque chose manque ou se comporte mal :** `sudo bash /opt/isms-builder/scripts/update.sh --rollback`.
- Le journal du service : `journalctl -u isms-builder -n 100`.
