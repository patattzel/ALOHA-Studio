# Shared by the two privileged entrypoints. All IDs are resolved inside the installation.
cd "$CODE_DIR"
TEST_GID=$(id -g aloha-test)
GUIDANCE_GID=$(getent group aloha-guidance | cut -d: -f3)
# Studio may create WAL files while inspecting a draft. Let the preview
# worker keep writing even after a restart with legacy 0640 sidecars.
for owner in "${CLOUDRON_UID}" "$(id -u aloha-test)"; do
  setpriv --reuid="${owner}" --regid="${AGENT_GID}" --clear-groups --no-new-privs \
    node "${CODE_DIR}/scripts/prepare-preview-db.mjs" "${DATA_DIR}/app/preview"
done

# Install native CLI guidance without writing to agent-controlled paths as root.
HOME="${DATA_DIR}/agent-home" setpriv --reuid="${AGENT_UID}" --regid="${AGENT_GID}" --clear-groups --no-new-privs \
  -- node --input-type=module -e 'import {installGuides} from "./dist/server/agents/workspace-guide.js"; installGuides(process.env.HOME)'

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
export ALOHA_TEST_UID="$(id -u aloha-test)" ALOHA_TEST_GID="$TEST_GID" ALOHA_GUIDANCE_GID="$GUIDANCE_GID"

# Start minimal privilege launcher daemon (Unix socket only, zero network sockets)
node --no-warnings=ExperimentalWarning "${CODE_DIR}/dist/server/launcher-daemon.js" &
LAUNCHER_PID=$!

STUDIO_PID=""
cleanup() {
  trap - EXIT TERM INT
  if [[ -n "$STUDIO_PID" ]]; then kill -TERM "$STUDIO_PID" 2>/dev/null || true; fi
  kill -TERM "$LAUNCHER_PID" 2>/dev/null || true
  wait || true
}
trap cleanup EXIT
trap 'exit 0' TERM INT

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

test -S "$LAUNCHER_SOCK" || { echo "Launcher unavailable" >&2; exit 1; }

# Drop root privileges for Studio Control Plane + Live App Router while keeping supplementary aloha-app GID
HOME="${DATA_DIR}/studio" NODE_COMPILE_CACHE=/tmp/node-compile-cache setpriv \
  --reuid="${CLOUDRON_UID}" \
  --regid="${CLOUDRON_GID}" \
  --groups="${APP_GID},${AGENT_GID},${TEST_GID},${GUIDANCE_GID}" \
  --no-new-privs \
  -- node --no-warnings=ExperimentalWarning "${CODE_DIR}/dist/server/index.js" &
STUDIO_PID=$!

wait -n "${LAUNCHER_PID}" "${STUDIO_PID}"
exit $?
