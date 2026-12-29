#!/usr/bin/env bash
# Shared Ubuntu 24.04 build for a dedicated VPS or the standalone image.
set -euo pipefail
umask 0022
cd "$(dirname "$0")/.."
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 && $EUID == 0 ]] || exit 1
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends curl xz-utils gnupg ca-certificates build-essential git procps python3 \
  sqlite3 libsqlite3-dev postgresql-client poppler-utils zstd luajit libluajit-5.1-dev lua5.1 liblua5.1-0-dev \
  luarocks libssl-dev util-linux passwd
case "$(dpkg --print-architecture)" in
  amd64) nodearch=x64; repo=ubuntu; sha=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  arm64) nodearch=arm64; repo=arm64/ubuntu; sha=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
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
for rock in lapis lsqlite3 etlua pgmoon; do
  luarocks --lua-version=5.1 install "$rock"
done
tmp=$(mktemp -d)
trap 'rm -f "$tmp/node.tar.xz"; rmdir "$tmp"' EXIT
curl -fsSL --retry 3 "https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-$nodearch.tar.xz" -o "$tmp/node.tar.xz"
echo "$sha  $tmp/node.tar.xz" | sha256sum -c -
mkdir -p node bin
tar -xJf "$tmp/node.tar.xz" -C node --strip-components=1
export PATH="$PWD/node/bin:$PATH" PLAYWRIGHT_BROWSERS_PATH=/opt/aloha-browsers
for account in aloha-studio aloha-app aloha-agent aloha-test; do
  if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
  fi
  [[ $(id -u "$account") -gt 0 && $(id -gn "$account") == "$account" ]]
done
getent group aloha-guidance >/dev/null || groupadd --system aloha-guidance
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

