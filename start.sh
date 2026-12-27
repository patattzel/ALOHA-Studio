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
AGENT_UID=$(id -u aloha-agent 2>/dev/null || echo "${APP_UID}")
AGENT_GID=$(id -g aloha-agent 2>/dev/null || echo "${APP_GID}")

# Persistent directory hierarchy & DAC boundaries on Cloudron /app/data
install -d -m 0755 -o root -g root "${DATA_DIR}"
install -d -m 0700 -o "${CLOUDRON_UID}" -g "${CLOUDRON_GID}" "${DATA_DIR}/studio" "${DATA_DIR}/studio/snapshots" "${DATA_DIR}/studio/app-repo.git"
install -d -m 0755 -o "${CLOUDRON_UID}" -g "${APP_GID}" "${DATA_DIR}/tools" "${DATA_DIR}/tools/bin"
install -d -m 0700 -o "${AGENT_UID}" -g "${AGENT_GID}" "${DATA_DIR}/agent-home" "${DATA_DIR}/agent-home/.config" "${DATA_DIR}/agent-home/.local" "${DATA_DIR}/agent-home/.local/bin" "${DATA_DIR}/agent-home/.local/share" "${DATA_DIR}/agent-home/.gemini" "${DATA_DIR}/agent-home/.gemini/antigravity-cli"
if [ ! -f "${DATA_DIR}/agent-home/.gemini/antigravity-cli/settings.json" ]; then
  printf '{\n  "agentMode": "accept-edits"\n}\n' > "${DATA_DIR}/agent-home/.gemini/antigravity-cli/settings.json"
  chmod 0600 "${DATA_DIR}/agent-home/.gemini/antigravity-cli/settings.json"
fi
if [ ! -f "${DATA_DIR}/agent-home/.bashrc" ]; then
  printf '%s\n' "export PS1='\[\e[38;5;43m\]aloha\[\e[0m\]:\[\e[38;5;249m\]\W\[\e[0m\]\$ '" > "${DATA_DIR}/agent-home/.bashrc"
  chmod 0600 "${DATA_DIR}/agent-home/.bashrc"
fi
install -d -m 0751 -o "${CLOUDRON_UID}" -g "${APP_GID}" "${DATA_DIR}/app"
install -d -m 2770 -o "${CLOUDRON_UID}" -g "${AGENT_GID}" "${DATA_DIR}/app/repo" "${DATA_DIR}/app/preview"
install -d -m 2750 -o "${CLOUDRON_UID}" -g aloha-test "${DATA_DIR}/app/checks"
install -d -m 2750 -o "${CLOUDRON_UID}" -g "${AGENT_GID}" "${DATA_DIR}/app/reviews"
install -d -m 2770 -o "${APP_UID}" -g "${APP_GID}" "${DATA_DIR}/app/data" "${DATA_DIR}/app/uploads"
install -d -m 2750 -o "${CLOUDRON_UID}" -g "${APP_GID}" "${DATA_DIR}/app/published"

# Migrate any legacy .git directory out of app/repo into Studio-owned 0700 storage
if [ -d "${DATA_DIR}/app/repo/.git" ]; then
  if [ ! -f "${DATA_DIR}/studio/app-repo.git/HEAD" ]; then
    cp -a "${DATA_DIR}/app/repo/.git/." "${DATA_DIR}/studio/app-repo.git/" || true
  fi
  rm -rf "${DATA_DIR}/app/repo/.git"
fi

chown -R "${CLOUDRON_UID}:${CLOUDRON_GID}" "${DATA_DIR}/studio"
chown -R "${CLOUDRON_UID}:${APP_GID}" "${DATA_DIR}/tools" "${DATA_DIR}/app/published"
chown -R "${AGENT_UID}:${AGENT_GID}" "${DATA_DIR}/agent-home"
chown -R "${CLOUDRON_UID}:${AGENT_GID}" "${DATA_DIR}/app/repo"
chown -R "${APP_UID}:${APP_GID}" "${DATA_DIR}/app/data" "${DATA_DIR}/app/uploads"
chmod g+s "${DATA_DIR}/app/repo" "${DATA_DIR}/app/data" "${DATA_DIR}/app/uploads" "${DATA_DIR}/app/published"
chmod -R g+rwX "${DATA_DIR}/app/repo" "${DATA_DIR}/app/data" "${DATA_DIR}/app/uploads"

# Pre-create SQLite WAL databases if absent so Cloudron sqlite localstorage backup never fails on fresh installs
if [ ! -f "${DATA_DIR}/studio/events.db" ]; then
  sqlite3 "${DATA_DIR}/studio/events.db" "PRAGMA journal_mode=WAL;"
  chown "${CLOUDRON_UID}:${CLOUDRON_GID}" "${DATA_DIR}/studio/events.db"*
  chmod 0600 "${DATA_DIR}/studio/events.db"*
fi
if [ ! -f "${DATA_DIR}/app/data/app.db" ]; then
  sqlite3 "${DATA_DIR}/app/data/app.db" "PRAGMA journal_mode=WAL;"
  chown "${APP_UID}:${APP_GID}" "${DATA_DIR}/app/data/app.db"*
  chmod 0660 "${DATA_DIR}/app/data/app.db"*
fi

# Studio may create WAL files while inspecting a draft. Let the preview
# worker keep writing even after a restart with legacy 0640 sidecars.
for owner in "${CLOUDRON_UID}" "$(id -u aloha-test)"; do
  setpriv --reuid="${owner}" --regid="${AGENT_GID}" --clear-groups --no-new-privs \
    node /app/code/scripts/prepare-preview-db.mjs "${DATA_DIR}/app/preview"
done

# Install native CLI guidance without writing to agent-controlled paths as root.
HOME="${DATA_DIR}/agent-home" setpriv --reuid="${AGENT_UID}" --regid="${AGENT_GID}" --clear-groups --no-new-privs \
  -- node --input-type=module -e 'import {installGuides} from "/app/code/dist/server/agents/workspace-guide.js"; installGuides(process.env.HOME)'

# Ephemeral /run & /tmp directories for --read-only rootfs compatibility
install -d -m 0755 -o root -g root "${RUN_DIR}"
install -m 0444 /dev/null "${RUN_DIR}/browser.lock"
install -d -m 2750 -o "${CLOUDRON_UID}" -g "${APP_GID}" "${RUN_DIR}/bridge"
install -d -m 2750 -o "${CLOUDRON_UID}" -g aloha-guidance "${RUN_DIR}/guidance"
install -d -m 2770 -o "${APP_UID}" -g "${APP_GID}" "${RUN_DIR}/live-sockets" "${RUN_DIR}/nginx-live" "${RUN_DIR}/nginx-next"
install -d -m 2770 -o "${CLOUDRON_UID}" -g "${AGENT_GID}" "${RUN_DIR}/sockets" "${RUN_DIR}/nginx-preview"
install -d -m 2770 -o "${CLOUDRON_UID}" -g aloha-test "${RUN_DIR}/checks" "${RUN_DIR}/nginx-test"
install -d -m 0700 -o "${CLOUDRON_UID}" -g "${CLOUDRON_GID}" /tmp/node-compile-cache
install -d -m 0700 -o "${AGENT_UID}" -g "${AGENT_GID}" /tmp/aloha-agent-cache
install -d -m 0700 -o aloha-test -g aloha-test /tmp/aloha-test

export ALOHA_DATA_DIR="${DATA_DIR}"
export ALOHA_RUN_DIR="${RUN_DIR}"
export ALOHA_LAUNCHER_SOCKET="${LAUNCHER_SOCK}"
export ALOHA_CLOUDRON_GID="${CLOUDRON_GID}"
export ALOHA_APP_UID="${APP_UID}"
export ALOHA_APP_GID="${APP_GID}"
export ALOHA_AGENT_UID="${AGENT_UID}"
export ALOHA_AGENT_GID="${AGENT_GID}"
export ALOHA_AGENT_HOME="${DATA_DIR}/agent-home"
export NODE_COMPILE_CACHE="/tmp/node-compile-cache"

# Start minimal privilege launcher daemon (Unix socket only, zero network sockets)
node --no-warnings=ExperimentalWarning /app/code/dist/server/launcher-daemon.js &
LAUNCHER_PID=$!

cleanup() {
  if kill -0 "${LAUNCHER_PID}" 2>/dev/null; then
    kill -TERM "${LAUNCHER_PID}" 2>/dev/null || true
    wait "${LAUNCHER_PID}" 2>/dev/null || true
  fi
}
trap cleanup TERM INT EXIT

for _ in $(seq 1 50); do
  if [ -S "${LAUNCHER_SOCK}" ]; then
    break
  fi
  if ! kill -0 "${LAUNCHER_PID}" 2>/dev/null; then
    echo "[aloha] Launcher daemon exited unexpectedly during startup." >&2
    exit 1
  fi
  sleep 0.1
done

# Drop root privileges for Studio Control Plane + Live App Router while keeping supplementary aloha-app GID
HOME="${DATA_DIR}/studio" setpriv \
  --reuid="${CLOUDRON_UID}" \
  --regid="${CLOUDRON_GID}" \
  --groups="${APP_GID},${AGENT_GID},2002,2003" \
  --no-new-privs \
  -- node --no-warnings=ExperimentalWarning /app/code/dist/server/index.js &
STUDIO_PID=$!

wait -n "${LAUNCHER_PID}" "${STUDIO_PID}"
EXIT_CODE=$?
kill -TERM "${STUDIO_PID}" "${LAUNCHER_PID}" 2>/dev/null || true
wait || true
exit "${EXIT_CODE}"
