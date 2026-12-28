#!/usr/bin/env bash
set -euo pipefail
umask 0007
CODE_DIR=/opt/aloha-studio
DATA_DIR=/var/lib/aloha-studio
RUN_DIR=/run/aloha
LAUNCHER_SOCK=$RUN_DIR/launcher.sock
export PATH="$CODE_DIR/node/bin:$CODE_DIR/bin:/usr/local/openresty/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export ALOHA_STANDALONE=1 NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/opt/aloha-browsers
export HOST="${HOST:-127.0.0.1}" PORT="${PORT:-3000}" LIVE_PORT=3001
[[ $EUID == 0 && -z ${ALOHA_DISABLE_SETPRIV:-} && -z ${ALOHA_DEV_AUTH:-} && -z ${ALOHA_DEV_PASSWORD:-} ]] ||
  { echo "Start via Compose or systemd. Dev auth and disabling setpriv are forbidden." >&2; exit 1; }

CLOUDRON_UID=$(id -u aloha-studio)
CLOUDRON_GID=$(id -g aloha-studio)
APP_UID=$(id -u aloha-app)
APP_GID=$(id -g aloha-app)
AGENT_UID=$(id -u aloha-agent)
AGENT_GID=$(id -g aloha-agent)
# Root only manages children of root-owned paths. Never recurse into a draft,
# database or agent home from the privileged supervisor.
directory() {
  [[ ! -L "$4" ]] || { echo "Refusing linked directory: $4" >&2; exit 1; }
  install -d -m "$1" -o "$2" -g "$3" "$4"
}
directory 0755 root root "$DATA_DIR"
directory 0755 root root "$DATA_DIR/app"
directory 0700 aloha-studio aloha-studio "$DATA_DIR/studio"
directory 0755 aloha-studio aloha-app "$DATA_DIR/tools"
directory 0700 aloha-agent aloha-agent "$DATA_DIR/agent-home"
for d in repo preview; do directory 2770 aloha-studio aloha-agent "$DATA_DIR/app/$d"; done
directory 2750 aloha-studio aloha-test "$DATA_DIR/app/checks"
directory 2750 aloha-studio aloha-agent "$DATA_DIR/app/reviews"
directory 2750 aloha-studio aloha-app "$DATA_DIR/app/published"
for d in data uploads; do directory 2770 aloha-app aloha-app "$DATA_DIR/app/$d"; done

setpriv --reuid="$CLOUDRON_UID" --regid="$CLOUDRON_GID" --clear-groups --no-new-privs \
  mkdir -p "$DATA_DIR/tools/bin" "$DATA_DIR/studio/snapshots" "$DATA_DIR/studio/app-repo.git"
HOME="$DATA_DIR/agent-home" setpriv --reuid="$AGENT_UID" --regid="$AGENT_GID" --clear-groups --no-new-privs \
  /bin/bash --noprofile --norc -ec '
    umask 077
    cd "$HOME"
    mkdir -p .config .local/bin .local/share .gemini/antigravity-cli
    if [ ! -e .gemini/antigravity-cli/settings.json ]; then
      echo "{\"agentMode\":\"accept-edits\"}" > .gemini/antigravity-cli/settings.json
    fi
    if [ ! -e .bashrc ]; then echo "PS1=\"aloha:\\W $ \"" > .bashrc; fi
  '
# sqlite3 creates 0644 files even with a group-friendly umask. Prepare the
# database and any legacy sidecars as their actual owners before opening it.
for owner in "$APP_UID" "$CLOUDRON_UID"; do
  setpriv --reuid="$owner" --regid="$APP_GID" --clear-groups --no-new-privs \
    node "$CODE_DIR/scripts/prepare-preview-db.mjs" "$DATA_DIR/app/data" live
done
setpriv --reuid="$APP_UID" --regid="$APP_GID" --clear-groups --no-new-privs \
  sqlite3 "$DATA_DIR/app/data/app.db" "PRAGMA journal_mode=WAL;" >/dev/null
source "$CODE_DIR/scripts/run-services.sh"
