# Root only manages children of root-owned paths. Never recurse into a draft,
# database or agent home from the privileged supervisor.
directory() {
  [[ ! -L "$4" ]] || { echo "Refusing linked directory: $4" >&2; exit 1; }
  install -d -m "$1" -o "$2" -g "$3" "$4"
}
directory 0755 root root "$DATA_DIR"
directory 0755 root root "$DATA_DIR/app"
directory 0700 "$STUDIO_USER" "$CLOUDRON_GID" "$DATA_DIR/studio"
directory 0755 "$STUDIO_USER" aloha-app "$DATA_DIR/tools"
directory 0700 aloha-agent aloha-agent "$DATA_DIR/agent-home"
for d in repo preview; do directory 2770 "$STUDIO_USER" aloha-agent "$DATA_DIR/app/$d"; done
directory 2750 "$STUDIO_USER" aloha-test "$DATA_DIR/app/checks"
directory 2750 "$STUDIO_USER" aloha-agent "$DATA_DIR/app/reviews"
directory 2750 "$STUDIO_USER" aloha-app "$DATA_DIR/app/published"
for d in data uploads; do directory 2770 aloha-app aloha-app "$DATA_DIR/app/$d"; done

# Never copy repository-controlled Git config, filters or hooks into Studio.
if [[ ! -f "$DATA_DIR/studio/app-repo.git/HEAD" && -e "$DATA_DIR/app/repo/.git" ]]; then
  echo "Legacy Git metadata must be migrated offline before starting Studio." >&2
  exit 1
fi
setpriv --reuid="$CLOUDRON_UID" --regid="$CLOUDRON_GID" --clear-groups --no-new-privs \
  mkdir -p "$DATA_DIR/studio/snapshots" "$DATA_DIR/studio/app-repo.git"
# The service umask used to leave tools/bin at 0770 with the Studio group.
# Prepare and repair only this directory as Studio. The agent can execute
# managed commands but cannot replace them or modify the tool registry.
setpriv --reuid="$CLOUDRON_UID" --regid="$AGENT_GID" --clear-groups --no-new-privs \
  /bin/bash --noprofile --norc -ec '
    [[ ! -L "$1" ]] || { echo "Refusing linked CLI directory" >&2; exit 1; }
    install -d -m 0750 -g "$(id -g)" "$1"
  ' bash "$DATA_DIR/tools/bin"
env -i HOME="$DATA_DIR/agent-home" PATH="$PATH" setpriv --reuid="$AGENT_UID" --regid="$AGENT_GID" --clear-groups --no-new-privs \
  /bin/bash --noprofile --norc -ec '
    umask 077
    set -C
    cd "$HOME"
    mkdir -p .config .local/bin .local/share .gemini/antigravity-cli
    if [ ! -e .gemini/antigravity-cli/settings.json ] && [ ! -L .gemini/antigravity-cli/settings.json ]; then
      echo "{\"agentMode\":\"accept-edits\"}" > .gemini/antigravity-cli/settings.json
    fi
    if [ ! -e .bashrc ] && [ ! -L .bashrc ]; then echo "PS1=\"aloha:\\W $ \"" > .bashrc; fi
  '
# sqlite3 creates 0644 files even with a group-friendly umask. Prepare the
# database and any legacy sidecars as their actual owners before opening it.
for owner in "$APP_UID" "$CLOUDRON_UID"; do
  setpriv --reuid="$owner" --regid="$APP_GID" --clear-groups --no-new-privs \
    node "$CODE_DIR/scripts/prepare-preview-db.mjs" "$DATA_DIR/app/data" live
done
setpriv --reuid="$APP_UID" --regid="$APP_GID" --clear-groups --no-new-privs \
  sqlite3 "$DATA_DIR/app/data/app.db" "PRAGMA journal_mode=WAL;" >/dev/null

env -i PATH="$PATH" setpriv --reuid="$AGENT_UID" --regid="$AGENT_GID" --clear-groups --no-new-privs \
  node "$CODE_DIR/scripts/prepare-workspace.mjs" "$DATA_DIR/app/repo"
