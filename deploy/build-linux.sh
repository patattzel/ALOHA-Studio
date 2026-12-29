#!/usr/bin/env bash
# Shared Ubuntu 24.04 build for a dedicated VPS or the standalone image.
set -euo pipefail
umask 0022
cd "$(dirname "$0")/.."
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 && $EUID == 0 ]] || exit 1
export DEBIAN_FRONTEND=noninteractive
# Docker reuses the runtime stage. Native installs build everything on the host.
[[ ${1:-all} == all || ${1:-all} == runtime ]] || exit 1
apt-get update
apt-get install -y --no-install-recommends curl xz-utils gnupg ca-certificates git procps python3 \
  sqlite3 postgresql-client poppler-utils zstd luajit lua5.1 lua-socket lua-sec util-linux passwd
case "$(dpkg --print-architecture)" in
  amd64) repo=ubuntu ;;
  arm64) repo=arm64/ubuntu ;;
  *) echo 'Requires amd64 or arm64' >&2; exit 1 ;;
esac
# On a dedicated VPS prevent the package's example web server binding port 80.
if ! command -v openresty >/dev/null; then
  if [[ -d /run/systemd/system ]]; then systemctl mask openresty.service; fi
  curl -fsSL --retry 3 https://openresty.org/package/pubkey.gpg |
    gpg --batch --yes --dearmor -o /usr/share/keyrings/aloha-openresty.gpg
  echo "deb [signed-by=/usr/share/keyrings/aloha-openresty.gpg] https://openresty.org/package/$repo noble main" \
    >/etc/apt/sources.list.d/aloha-openresty.list
  apt-get update
  apt-get install -y --no-install-recommends openresty
fi
bash deploy/install-node.sh node
mkdir -p bin
export PATH="$PWD/node/bin:$PATH" PLAYWRIGHT_BROWSERS_PATH=/opt/aloha-browsers
for account in aloha-studio aloha-app aloha-agent aloha-test; do
  if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
  fi
  [[ $(id -u "$account") -gt 0 && $(id -gn "$account") == "$account" ]]
done
getent group aloha-guidance >/dev/null || groupadd --system aloha-guidance
[[ ${1:-all} != runtime ]] || exit 0
apt-get install -y --no-install-recommends build-essential libsqlite3-dev libluajit-5.1-dev liblua5.1-0-dev luarocks libssl-dev
bash deploy/install-rocks.sh
npm ci --include=dev
node node_modules/playwright-core/cli.js install --with-deps firefox
node scripts/prepare-guest.mjs
bash scripts/build-kernbox-runtime.sh
npm run build
npm prune --omit=dev
ln -sf ../scripts/aloha-ui.mjs bin/aloha-ui
ln -sf ../scripts/aloha-agent.mjs bin/aloha-agent
ln -sf ../scripts/aloha-context bin/aloha-context
chmod -R a+rX scripts dist lua vendor templates node_modules /opt/aloha-browsers
chmod 755 scripts/{aloha-ui.mjs,aloha-agent.mjs,aloha-context,start-standalone.sh}

