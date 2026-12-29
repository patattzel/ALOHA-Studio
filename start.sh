#!/usr/bin/env bash
set -euo pipefail
umask 0007

DATA_DIR="${ALOHA_DATA_DIR:-/app/data}"
RUN_DIR="${ALOHA_RUN_DIR:-/run/aloha}"
LAUNCHER_SOCK="${ALOHA_LAUNCHER_SOCKET:-${RUN_DIR}/launcher.sock}"

CLOUDRON_UID=$(id -u cloudron)
CLOUDRON_GID=$(id -g cloudron)
APP_UID=$(id -u aloha-app)
APP_GID=$(id -g aloha-app)
AGENT_UID=$(id -u aloha-agent)
AGENT_GID=$(id -g aloha-agent)
[[ $EUID == 0 && -z ${ALOHA_DISABLE_SETPRIV:-} ]] ||
  { echo "Cloudron requires privilege separation." >&2; exit 1; }
CODE_DIR=/app/code
STUDIO_USER=cloudron
source "$CODE_DIR/scripts/prepare-data.sh"
source "$CODE_DIR/scripts/run-services.sh"
