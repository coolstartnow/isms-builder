#!/usr/bin/env bash
# © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
# Aktualisiert eine Installation ohne Docker (systemd) sicher auf ein Release-Archiv.
#
#   sudo bash scripts/update.sh                 # nur prüfen und anzeigen, was passieren würde (Standard)
#   sudo bash scripts/update.sh --apply         # auf das neueste Release aktualisieren
#   sudo bash scripts/update.sh --apply --version 1.84.2
#   sudo bash scripts/update.sh --apply --file isms-builder-v1.84.2.tar.gz [--sha256 <Prüfsumme>]
#   sudo bash scripts/update.sh --rollback      # zur Version vor dem letzten Update zurück (mit deren Daten)
#   sudo bash scripts/update.sh --restore [--from SICHERUNG.tar.gz]   # nur die Daten aus der letzten passenden Sicherung zurückspielen
#
# Ablauf von --apply: Sicherung von data/, .env und Schlüsseldateien (Pflicht, sonst kein Update) → neues Release NEBEN
# der Anwendung entpacken und prüfen (darf keine Nutzerdaten enthalten) → npm ci → Dienst stoppen → .env und data/
# übernehmen → umschalten → starten → Selbstprüfung (Dienst, Version, Anzahl der Datensätze). Schlägt die Prüfung fehl,
# wird automatisch auf die alte Version mit den gesicherten Daten zurückgeschaltet.
# Installationen per „git clone“ werden dabei auf Release-Archive umgestellt (das alte Verzeichnis samt .git bleibt als
# Rückfall liegen). Docker-Installationen aktualisieren mit: docker compose pull && docker compose up -d
set -euo pipefail
umask 077

SERVICE=isms-builder; MODE=check; VERSION=latest; FILE=""; SHA_EXPECT=""; KEEP=3; BACKUP_ROOT=/var/backups/isms-builder
ALLOW_DOWNGRADE=0; YES=0; SELFTEST=0; FROM=""; REPO="${ISMS_REPO:-coolstartnow/isms-builder}"
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'
[ -t 1 ] || { RED=''; GREEN=''; YELLOW=''; CYAN=''; BOLD=''; NC=''; }
info() { echo -e "${CYAN}▶ $*${NC}"; }
ok()   { echo -e "${GREEN}✓ $*${NC}"; }
warn() { echo -e "${YELLOW}⚠ $*${NC}"; }
die()  { echo -e "${RED}✗ Fehler: $*${NC}" >&2; exit 1; }
step() { echo -e "\n${BOLD}── $* ──${NC}"; }

usage() { sed -n '3,16p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE=check;; --apply) MODE=apply;; --rollback) MODE=rollback;; --restore) MODE=restore;; --selftest) SELFTEST=1;;
    --from) FROM="${2:?--from braucht eine Sicherungsdatei}"; shift;;
    --version) VERSION="${2:?--version braucht einen Wert}"; shift;; --file) FILE="${2:?--file braucht einen Pfad}"; shift;;
    --sha256) SHA_EXPECT="${2:?--sha256 braucht einen Wert}"; shift;; --service) SERVICE="${2:?}"; shift;;
    --keep-backups) KEEP="${2:?}"; shift;; --backup-dir) BACKUP_ROOT="${2:?}"; shift;;
    --allow-downgrade) ALLOW_DOWNGRADE=1;; --yes|-y) YES=1;; -h|--help) usage 0;;
    *) echo "Unbekannte Option: $1" >&2; usage 2;;
  esac; shift
done
[[ "$KEEP" =~ ^[1-9][0-9]?$ ]] || die "--keep-backups erwartet eine Zahl von 1 bis 99"
[[ "$VERSION" == latest || "$VERSION" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.]+)?$ ]] || die "Ungültige Version: $VERSION"
VERSION="${VERSION#v}"

# ── Hilfsfunktionen (auch vom Selbsttest genutzt) ──
envval() { # envval DATEI SCHLÜSSEL → Wert ohne Anführungszeichen (nur lesen, nie ausgeben bei Geheimnissen)
  [ -f "$1" ] || return 0
  sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" "$1" | tail -n1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/" -e 's/[[:space:]]*$//'
}
archive_version() { tar -xzOf "$1" ./package.json 2>/dev/null || tar -xzOf "$1" package.json 2>/dev/null; }
archive_check() { # Release-Archiv darf unter data/ nur Demo-Bundles enthalten und muss eine Anwendung sein
  local list; list="$(tar -tzf "$1")" || { echo "Archiv nicht lesbar"; return 1; }
  grep -qE '^(\./)?server/index\.js$' <<<"$list" || { echo "keine ISMS-Builder-Anwendung (server/index.js fehlt)"; return 1; }
  grep -qE '^(\./)?package\.json$' <<<"$list" || { echo "package.json fehlt"; return 1; }
  local extra; extra="$(grep -E '^(\./)?data/.' <<<"$list" | grep -vE '^(\./)?data/(demo-bundles(/.*)?|\.gitkeep)$' || true)"
  if [ -n "$extra" ]; then
    echo "das Archiv enthält Dateien unter data/ – das ist kein Release-Archiv (z. B. ein Quellcode-ZIP) und würde Ihre Daten überschreiben"; return 1
  fi
}
verlt() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n1)" = "$1" ]; }
pkgver() { grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n1 | sed 's/.*"\([^"]*\)"$/\1/'; }

if [ "$SELFTEST" = 1 ]; then
  T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT; fails=0
  chk() { if eval "$2"; then echo "  ok   $1"; else echo "  FEHL $1"; fails=$((fails+1)); fi; }
  mkdir -p "$T/a/server" "$T/a/data/demo-bundles"; echo '{"name":"isms-builder","version":"9.9.9"}' > "$T/a/package.json"
  : > "$T/a/server/index.js"; echo '{}' > "$T/a/data/demo-bundles/de.json"
  tar -czf "$T/ok.tgz" -C "$T/a" .
  cp -r "$T/a" "$T/b"; echo '{}' > "$T/b/data/rbac_users.json"; tar -czf "$T/bad.tgz" -C "$T/b" .
  mkdir -p "$T/c"; echo x > "$T/c/README"; tar -czf "$T/none.tgz" -C "$T/c" .
  printf 'JWT_SECRET="geheim-123"\nPORT=3443\nDATA_DIR=/srv/isms data\nAUDIT_HMAC_KEY_FILE=\x27/k/a.key\x27\n' > "$T/env"
  chk "Release-Archiv wird angenommen"            'archive_check "$T/ok.tgz" >/dev/null'
  chk "Archiv mit Nutzerdaten wird abgelehnt"     '! m="$(archive_check "$T/bad.tgz")" && grep -q "überschreiben" <<<"$m"'
  chk "Fremdes Archiv wird abgelehnt"             '! archive_check "$T/none.tgz" >/dev/null'
  chk "Version aus dem Archiv"                    '[ "$(archive_version "$T/ok.tgz" | pkgver)" = 9.9.9 ]'
  chk ".env lesen (Anführungszeichen, Leerzeichen)" '[ "$(envval "$T/env" PORT)" = 3443 ] && [ "$(envval "$T/env" DATA_DIR)" = "/srv/isms data" ] && [ "$(envval "$T/env" AUDIT_HMAC_KEY_FILE)" = /k/a.key ]'
  chk "Versionsvergleich"                         'verlt 1.84.0 1.84.1 && verlt 9.1.0-beta.9 9.1.0-beta.30 && ! verlt 9.1.0 9.1.0 && ! verlt 9.1.1 9.1.0'
  chk "Hilfe nennt --apply, --rollback, --restore"        'h="$(bash "$0" --help)"; grep -q -- "--apply" <<<"$h" && grep -q -- "--rollback" <<<"$h" && grep -q -- "--restore" <<<"$h"'
  # shellcheck disable=SC2034  # wird in den chk-Ausdrücken per eval gelesen
  out="$(bash "$0" --selftest-dry 2>&1 || true)"
  chk "Unbekannte Option wird abgelehnt"          'grep -q "Unbekannte Option" <<<"$out"'
  chk "Kein Geheimnis in der Ausgabe"             '! grep -q "geheim-123" <<<"$(set +x; envval "$T/env" PORT; archive_check "$T/ok.tgz")"'
  echo; [ "$fails" = 0 ] && { ok "Selbsttest bestanden"; exit 0; } || die "Selbsttest: $fails Prüfung(en) fehlgeschlagen"
fi

[ "$(id -u)" = 0 ] || die "Bitte mit sudo bzw. als root ausführen (Dienst stoppen, Rechte setzen)."
for c in tar curl systemctl sha256sum runuser; do command -v "$c" >/dev/null || die "Programm fehlt: $c"; done

# ── Installation aus dem systemd-Dienst ermitteln ──
step "Installation erkennen"
# Docker-Host: kein systemd-Dienst – oder ein alter, abgeschalteter Dienst, während der Container läuft
DOCKER_RUNNING=0; command -v docker >/dev/null && docker ps --format '{{.Names}}' 2>/dev/null | grep -qx isms-builder && DOCKER_RUNNING=1
if ! systemctl cat "$SERVICE" >/dev/null 2>&1 || { [ "$DOCKER_RUNNING" = 1 ] && ! systemctl is-active --quiet "$SERVICE"; }; then
  [ "$DOCKER_RUNNING" = 1 ] && systemctl cat "$SERVICE" >/dev/null 2>&1 && warn "Der systemd-Dienst „$SERVICE“ ist abgeschaltet, der Container isms-builder läuft – behandle die Installation als Docker."
  if [ -f /.dockerenv ] || command -v docker >/dev/null; then
    warn "Docker-Installation: Aktualisieren Sie im Ordner der docker-compose.yml so (Ihre Daten liegen im eingebundenen Ordner und bleiben erhalten):"
    echo "    docker compose pull && docker compose up -d"; exit 0
  fi
  die "Kein systemd-Dienst „$SERVICE“ gefunden. Anderer Dienstname? → --service NAME"
fi
APP="$(systemctl show -p WorkingDirectory --value "$SERVICE")"; SUSER="$(systemctl show -p User --value "$SERVICE")"
EXEC="$(systemctl show -p ExecStart --value "$SERVICE" | sed -n 's/.*path=\([^ ;]*\).*/\1/p')"
[ -n "$APP" ] && [ -f "$APP/package.json" ] && [ -f "$APP/server/index.js" ] || die "Anwendungsverzeichnis des Dienstes nicht erkannt (WorkingDirectory=$APP)."
[ -n "$SUSER" ] || die "Der Dienst hat keinen eigenen Benutzer (User=). Bitte im systemd-Dienst ein eigenes Dienstkonto eintragen (z. B. User=isms) und den Dienst neu laden."
NODE="$EXEC"; [[ "$(basename "${NODE:-x}")" == node* ]] || NODE="$(command -v node || true)"
[ -x "$NODE" ] || die "Node.js nicht gefunden."
NODE_VERSION=$("$NODE" -v)
NODE_MAJOR=${NODE_VERSION#v}; NODE_MAJOR=${NODE_MAJOR%%.*}
[ "$NODE_MAJOR" = "26" ] || die "Node.js 26 LTS ist erforderlich (gefunden: $NODE_VERSION). Bitte vor dem Update auf Node.js 26 aktualisieren."
NPM="$(dirname "$NODE")/npm"; [ -x "$NPM" ] || NPM="$(command -v npm || true)"; [ -x "$NPM" ] || die "npm nicht gefunden."
ENVF="$APP/.env"; [ -f "$ENVF" ] || die "$ENVF fehlt."
DATA="$(envval "$ENVF" DATA_DIR)"; DATA="${DATA:-$APP/data}"; [[ "$DATA" = /* ]] || DATA="$APP/$DATA"
BACKEND="$(envval "$ENVF" STORAGE_BACKEND)"; BACKEND="${BACKEND:-json}"
CUR="$(pkgver < "$APP/package.json")"; SGROUP="$(id -gn "$SUSER")"
KIND="Release-Archiv"; [ -d "$APP/.git" ] && KIND="git clone (wird auf Release-Archive umgestellt)"
ok "Dienst $SERVICE · Anwendung $APP · Benutzer $SUSER · Node $("$NODE" -v)"
ok "Daten $DATA · Speicher $BACKEND · installiert $CUR · Art: $KIND"
DATA_INSIDE=0; case "$DATA/" in "$APP"/*) DATA_INSIDE=1;; esac
KEYFILES=(); for k in AUDIT_HMAC_KEY_FILE SUPPLIER_PORTAL_KEY_FILE SSL_CERT_FILE SSL_KEY_FILE; do v="$(envval "$ENVF" "$k")"; [ -n "$v" ] && [ -e "$v" ] && KEYFILES+=("$v"); done
[ "$BACKEND" = json ] || warn "Speicher „$BACKEND“: Die Datenbank sichert dieses Skript nicht – bitte vorher selbst sichern (mysqldump/pg_dump)."

count_records() { # Anzahl Einträge je Kerndatei (nur JSON-Speicher) als „datei=n“-Zeilen
  [ "$BACKEND" = json ] || return 0
  "$NODE" -e '
    const fs=require("fs"),p=require("path"),d=process.argv[1]
    for (const f of ["rbac_users.json","templates.json","risks.json","assets.json","suppliers.json","measures.json","findings.json","public-incidents.json","soa.json","training.json"]) {
      try { const j=JSON.parse(fs.readFileSync(p.join(d,f),"utf8")); console.log(f+"="+(Array.isArray(j)?j.length:Object.keys(j).length)) } catch {}
    }' "$1"
}
app_url() { local port ssl; port="$(envval "$ENVF" PORT)"; ssl="$(envval "$ENVF" SSL_CERT_FILE)"; echo "$([ -n "$ssl" ] && echo https || echo http)://127.0.0.1:${port:-3000}"; }
running_version() { curl -fsSk --max-time 5 "$(app_url)/api/version" 2>/dev/null | pkgver; }
wait_up() { local want="$1" v=""; for _ in $(seq 1 60); do v="$(running_version || true)"; [ -n "$v" ] && break; sleep 2; done; [ "$v" = "$want" ]; }
set_owner() { # Rechte wie zuvor: gehärtet (root-Besitz, Betriebsanleitung Abschnitt 2) oder Dienstkonto
  local dir="$1"
  if [ "$HARDENED" = 1 ]; then
    chown -R root:"$SGROUP" "$dir"; chmod -R u=rwX,g=rX,o= "$dir"
    [ "$DATA_INSIDE" = 1 ] && { chown -R "$SUSER:$SGROUP" "$dir/data"; chmod 700 "$dir/data"; }
    chown root:"$SGROUP" "$dir/.env"; chmod 640 "$dir/.env"
  else chown -R "$SUSER:$SGROUP" "$dir"; chmod 600 "$dir/.env"; fi
}
HARDENED=0; [ "$(stat -c %U "$APP/server/index.js")" = root ] && HARDENED=1
TS="$(date +%Y%m%d-%H%M%S)"

# ── Nur Daten aus einer Sicherung zurückspielen (Programmversion bleibt) ──
if [ "$MODE" = restore ]; then
  step "Daten aus Sicherung zurückspielen"
  if [ -n "$FROM" ]; then BK="$FROM"; [ -f "$BK" ] || die "Sicherung nicht gefunden: $BK"
  else
    BK="$(ls -1t "$BACKUP_ROOT"/isms-backup-"$CUR"-*.tar.gz 2>/dev/null | head -n1 || true)"
    if [ -z "$BK" ]; then
      BK="$(ls -1t "$BACKUP_ROOT"/isms-backup-*.tar.gz 2>/dev/null | head -n1 || true)"
      [ -n "$BK" ] || die "Keine Sicherung in $BACKUP_ROOT gefunden. Eigene Sicherung mit --from DATEI angeben."
      warn "Keine Sicherung der installierten Version $CUR – die neueste ist $(basename "$BK")."
    fi
  fi
  [ -f "$BK.sha256" ] && { ( cd "$(dirname "$BK")" && sha256sum -c "$(basename "$BK").sha256" >/dev/null ) || die "Prüfsumme der Sicherung stimmt nicht."; }
  rel="${DATA#/}"
  grep -q "^$rel/" <<<"$(tar -tzf "$BK")" || die "Die Sicherung enthält kein Datenverzeichnis $DATA."
  info "Daten aus $(basename "$BK") nach $DATA (die jetzigen Daten bleiben als $DATA.ersetzt-$TS liegen)"
  [ "$YES" = 1 ] || { read -r -p "Jetzt zurückspielen? [ja/N] " a; [ "$a" = ja ] || die "Abgebrochen – nichts wurde geändert."; }
  systemctl stop "$SERVICE" || true; systemctl reset-failed "$SERVICE" 2>/dev/null || true
  mv "$DATA" "$DATA.ersetzt-$TS"
  tar -xzf "$BK" -C / "$rel"
  chown -R "$SUSER:$SGROUP" "$DATA"; chmod 700 "$DATA"
  systemctl start "$SERVICE"
  wait_up "$CUR" && ok "Daten zurückgespielt, Version $CUR läuft. Bitte im Browser anmelden und prüfen." \
                 || die "Version $CUR antwortet nach dem Zurückspielen nicht – bitte journalctl -u $SERVICE prüfen. Die ersetzten Daten liegen in $DATA.ersetzt-$TS."
  exit 0
fi

# ── Zurück zur vorigen Version ──
if [ "$MODE" = rollback ]; then
  step "Zurück zur vorigen Version"
  PREV="$(ls -1dt "$APP".prev-* 2>/dev/null | head -n1 || true)"; [ -n "$PREV" ] || die "Keine vorige Version gefunden ($APP.prev-*)."
  PV="$(pkgver < "$PREV/package.json")"
  # Nur eine Sicherung derselben Version passt zu deren Datenformat (nicht einfach die neueste)
  BK="$(ls -1t "$BACKUP_ROOT"/isms-backup-"$PV"-*.tar.gz 2>/dev/null | head -n1 || true)"
  [ -n "$BK" ] || die "Keine Sicherung der Version $PV in $BACKUP_ROOT gefunden – ohne passende Daten wird nicht zurückgeschaltet."
  info "Vorige Version $PV ($PREV), Daten aus $BK"
  [ "$YES" = 1 ] || { read -r -p "Jetzt $CUR durch $PV ersetzen und die Daten aus der Sicherung zurückspielen? Änderungen seit dem Update gehen dabei verloren. [ja/N] " a; [ "$a" = ja ] || die "Abgebrochen."; }
  ( cd "$BACKUP_ROOT" && sha256sum -c "$(basename "$BK").sha256" >/dev/null ) || die "Prüfsumme der Sicherung stimmt nicht."
  systemctl stop "$SERVICE"
  mv "$APP" "$APP.failed-$TS"; mv "$PREV" "$APP"
  if [ "$DATA_INSIDE" = 0 ]; then mv "$DATA" "$DATA.failed-$TS"; fi
  tar -xzf "$BK" -C /
  systemctl start "$SERVICE"
  wait_up "$PV" && ok "Zurückgeschaltet auf $PV, Daten aus der Sicherung. Die bisherige Fassung $CUR liegt in $APP.failed-$TS." || die "Version $PV antwortet nicht – bitte journalctl -u $SERVICE prüfen."
  exit 0
fi

# ── Zielversion beschaffen ──
step "Neue Version"
WORK="$(mktemp -d /tmp/isms-update-XXXXXX)"; trap 'rm -rf "$WORK"' EXIT
if [ -n "$FILE" ]; then
  [ -f "$FILE" ] || die "Datei nicht gefunden: $FILE"; cp "$FILE" "$WORK/release.tar.gz"; SRC="Datei $FILE"
  if [ -z "$SHA_EXPECT" ] && [ -f "$(dirname "$FILE")/SHA256SUMS" ]; then SHA_EXPECT="$(grep " [*]\{0,1\}$(basename "$FILE")\$" "$(dirname "$FILE")/SHA256SUMS" | cut -d' ' -f1 || true)"; fi
else
  API="https://api.github.com/repos/$REPO/releases/$([ "$VERSION" = latest ] && echo latest || echo "tags/v$VERSION")"
  curl -fsSL --max-time 20 -H 'Accept: application/vnd.github+json' "$API" -o "$WORK/rel.json" || die "Release-Angaben nicht abrufbar ($API). Ohne Internet: Archiv selbst laden und --file verwenden."
  URL="$("$NODE" -e 'const r=require(process.argv[1]);const a=(r.assets||[]).find(a=>/^isms-builder-v.*\.tar\.gz$/.test(a.name));console.log(a?a.browser_download_url:"")' "$WORK/rel.json")"
  SUMS="$("$NODE" -e 'const r=require(process.argv[1]);const a=(r.assets||[]).find(a=>a.name==="SHA256SUMS");console.log(a?a.browser_download_url:"")' "$WORK/rel.json")"
  [ -n "$URL" ] || die "Im Release ist kein Archiv isms-builder-v*.tar.gz."
  info "Lade $(basename "$URL")"; curl -fsSL --max-time 600 "$URL" -o "$WORK/release.tar.gz" || die "Download fehlgeschlagen."
  if [ -z "$SHA_EXPECT" ] && [ -n "$SUMS" ]; then curl -fsSL --max-time 30 "$SUMS" -o "$WORK/SHA256SUMS" && SHA_EXPECT="$(grep " [*]\{0,1\}$(basename "$URL")\$" "$WORK/SHA256SUMS" | cut -d' ' -f1 || true)"; fi
  SRC="$URL"
fi
GOT="$(sha256sum "$WORK/release.tar.gz" | cut -d' ' -f1)"
if [ -n "$SHA_EXPECT" ]; then [ "$GOT" = "$SHA_EXPECT" ] || die "Prüfsumme stimmt nicht (erwartet $SHA_EXPECT, erhalten $GOT)."; ok "Prüfsumme bestätigt"
else warn "Keine Prüfsumme verfügbar (SHA256SUMS fehlt). SHA-256 des Archivs: $GOT – bitte mit der Release-Seite vergleichen oder --sha256 angeben."
     [ "$MODE" = apply ] && [ "$YES" != 1 ] && { read -r -p "Ohne Prüfsumme fortfahren? [ja/N] " a; [ "$a" = ja ] || die "Abgebrochen."; }; fi
msg="$(archive_check "$WORK/release.tar.gz")" || die "Archiv abgelehnt: $msg"
NEWV="$(archive_version "$WORK/release.tar.gz" | pkgver)"; [ -n "$NEWV" ] || die "Version im Archiv nicht lesbar."
ok "Quelle: $SRC · Version $NEWV"
if [ "$NEWV" = "$CUR" ]; then ok "Bereits auf $CUR – nichts zu tun."; exit 0; fi
if verlt "$NEWV" "$CUR" && [ "$ALLOW_DOWNGRADE" != 1 ]; then die "$NEWV ist älter als $CUR. Zurück nur mit --rollback (mit passender Datensicherung) oder bewusst mit --allow-downgrade."; fi

BEFORE="$(count_records "$DATA")"
NEED=$(( $(du -sk "$APP" | cut -f1) * 2 + 400000 )); FREE=$(df -Pk "$(dirname "$APP")" | awk 'NR==2{print $4}')
[ "$FREE" -gt "$NEED" ] || die "Zu wenig Platz: frei $((FREE/1024)) MB, nötig etwa $((NEED/1024)) MB."

step "Plan"
echo "  1. Sicherung nach $BACKUP_ROOT: Daten ($DATA), .env$([ ${#KEYFILES[@]} -gt 0 ] && echo ", ${#KEYFILES[@]} Schlüssel-/Zertifikatsdatei(en)")"
echo "  2. $NEWV neben der Anwendung entpacken, npm ci (dauert einige Minuten)"
echo "  3. Dienst stoppen, .env und Daten übernehmen, umschalten ($CUR bleibt als $APP.prev-$TS)"
echo "  4. Starten und prüfen: Dienst läuft, Version $NEWV, Anzahl der Datensätze unverändert – sonst automatisch zurück"
[ "$MODE" = check ] && { echo; ok "Prüfung ohne Änderung beendet. Ausführen mit: sudo bash $0 --apply$([ "$VERSION" != latest ] && echo " --version $VERSION")$([ -n "$FILE" ] && echo " --file $FILE")"; exit 0; }
[ "$YES" = 1 ] || { read -r -p "Update von $CUR auf $NEWV jetzt ausführen? [ja/N] " a; [ "$a" = ja ] || die "Abgebrochen – nichts wurde geändert."; }

# ── 1. Sicherung (Pflicht) ──
step "1. Sicherung"
mkdir -p "$BACKUP_ROOT"; chmod 700 "$BACKUP_ROOT"
BK="$BACKUP_ROOT/isms-backup-$CUR-$TS.tar.gz"
REL=(); for p in "$DATA" "$ENVF" "${KEYFILES[@]}"; do REL+=("${p#/}"); done
tar -czf "$BK" -C / "${REL[@]}" || die "Sicherung fehlgeschlagen – es wurde nichts geändert."
tar -tzf "$BK" >/dev/null || die "Sicherung nicht lesbar – es wurde nichts geändert."
( cd "$BACKUP_ROOT" && sha256sum "$(basename "$BK")" > "$(basename "$BK").sha256" ); chmod 600 "$BK" "$BK.sha256"
ok "Gesichert: $BK ($(du -h "$BK" | cut -f1))"

# ── 2. Neue Version vorbereiten (die laufende Anwendung bleibt unberührt) ──
step "2. Neue Version vorbereiten"
NEW="$APP.new-$TS"; mkdir -p "$NEW"; tar -xzf "$WORK/release.tar.gz" -C "$NEW" --no-same-owner
[ "$(pkgver < "$NEW/package.json")" = "$NEWV" ] || die "Entpacktes Archiv passt nicht zur Version."
cp -p "$ENVF" "$NEW/.env"
for k in "${KEYFILES[@]}"; do case "$k" in "$APP"/*) mkdir -p "$NEW/$(dirname "${k#$APP/}")"; cp -p "$k" "$NEW/${k#$APP/}";; esac; done
chown -R "$SUSER:$SGROUP" "$NEW"
SH="$(getent passwd "$SUSER" | cut -d: -f6)"; [ -d "$SH" ] || SH="$WORK"
runuser -u "$SUSER" -- env HOME="$SH" PATH="$(dirname "$NODE"):/usr/bin:/bin" sh -c "cd '$NEW' && '$NPM' ci --omit=dev --no-fund --no-audit" > "$WORK/npm.log" 2>&1 \
  || { tail -n 20 "$WORK/npm.log"; rm -rf "$NEW"; die "npm ci fehlgeschlagen – die laufende Version ist unverändert."; }
ok "Abhängigkeiten installiert"

# ── 3. Umschalten ──
step "3. Umschalten"
systemctl stop "$SERVICE"
if [ "$DATA_INSIDE" = 1 ]; then
  rel="${DATA#$APP/}"; mkdir -p "$NEW/$rel"
  # Nutzerdaten übernehmen; die Demo-Bundles kommen aus dem neuen Release
  ( shopt -s dotglob nullglob; for e in "$DATA"/*; do [ "$(basename "$e")" = demo-bundles ] && continue; cp -a "$e" "$NEW/$rel/"; done )
fi
set_owner "$NEW"
mv "$APP" "$APP.prev-$TS"; mv "$NEW" "$APP"
ok "$CUR → $APP.prev-$TS, $NEWV → $APP"

# ── 4. Starten und prüfen ──
step "4. Starten und prüfen"
systemctl start "$SERVICE" || true
problem=""
wait_up "$NEWV" || problem="Version $NEWV antwortet nicht"
if [ -z "$problem" ]; then
  AFTER="$(count_records "$DATA")"
  while IFS='=' read -r f n; do [ -z "$f" ] && continue; m="$(sed -n "s/^$f=//p" <<<"$AFTER")"; [ -n "$m" ] && [ "$m" -ge "$n" ] || problem="${problem:+$problem; }$f vorher $n, nachher ${m:-fehlt}"; done <<<"$BEFORE"
fi
if [ -n "$problem" ]; then
  warn "Prüfung fehlgeschlagen: $problem – schalte automatisch zurück."
  journalctl -u "$SERVICE" -n 15 --no-pager 2>/dev/null | sed 's/^/    /' || true
  systemctl stop "$SERVICE" || true
  mv "$APP" "$APP.failed-$TS"; mv "$APP.prev-$TS" "$APP"
  [ "$DATA_INSIDE" = 0 ] && { mv "$DATA" "$DATA.failed-$TS"; tar -xzf "$BK" -C /; }
  systemctl start "$SERVICE"
  wait_up "$CUR" && die "Update nicht übernommen. $CUR läuft wieder mit den bisherigen Daten. Die fehlgeschlagene Fassung liegt in $APP.failed-$TS." \
                 || die "Update nicht übernommen und $CUR antwortet nicht. Sicherung: $BK – bitte journalctl -u $SERVICE prüfen."
fi
ok "Dienst läuft, Version $NEWV, Datensätze vollständig"

# ── Aufräumen: nur die letzten $KEEP Fassungen und Sicherungen behalten ──
ls -1dt "$APP".prev-* 2>/dev/null | tail -n +"$((KEEP+1))" | while read -r d; do rm -rf "$d"; done
ls -1t "$BACKUP_ROOT"/isms-backup-*.tar.gz 2>/dev/null | tail -n +"$((KEEP+1))" | while read -r f; do rm -f "$f" "$f.sha256"; done
echo
ok "Update auf $NEWV abgeschlossen."
echo "   Sicherung:      $BK"
echo "   Vorige Version: $APP.prev-$TS   (zurück mit: sudo bash $APP/scripts/update.sh --rollback)"
[ -d "$APP.prev-$TS/.git" ] && echo "   Hinweis: Diese Installation stammte aus „git clone“ und nutzt ab jetzt Release-Archive. Bitte kein „git pull“ mehr – künftig nur noch dieses Skript."
echo "   Bitte die Update-Hinweise der Version lesen (README, Abschnitt „Upgrading“) und im Browser kurz anmelden."
