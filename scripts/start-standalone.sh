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
STUDIO_USER=aloha-studio
source "$CODE_DIR/scripts/prepare-data.sh"
source "$CODE_DIR/scripts/run-services.sh"
