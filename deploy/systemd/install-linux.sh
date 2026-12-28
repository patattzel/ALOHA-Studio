#!/usr/bin/env bash
# Run from a reviewed checkout on a dedicated Ubuntu 24.04 machine.
set -euo pipefail
umask 022
cd "$(dirname "$0")/../.."
source /etc/os-release
[[ $EUID == 0 && $ID == ubuntu && $VERSION_ID == 24.04 && -d /run/systemd/system ]] ||
  { echo 'Requires sudo on Ubuntu 24.04 with systemd.' >&2; exit 1; }
target=/opt/aloha-studio
conf=/etc/aloha-studio/studio.env
unit=aloha-studio.service
if [[ ! -f $target/.installed-by-aloha ]]; then
  for item in "$target" /var/lib/aloha-studio /etc/aloha-studio /opt/aloha-browsers /etc/systemd/system/$unit; do
    [[ ! -e "$item" && ! -L "$item" ]] || { echo "Already exists: $item" >&2; exit 1; }
  done
  for name in aloha-studio aloha-app aloha-agent aloha-test aloha-guidance; do
    if getent passwd "$name" >/dev/null || getent group "$name" >/dev/null; then
      echo "Existing account or group: $name" >&2; exit 1
    fi
  done
fi
mkdir -p /opt
exec 9>/run/aloha-install.lock
flock -n 9 || exit 1
stage=$(mktemp -d /opt/aloha-build.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
chmod 0755 "$stage"
# Only package tracked application inputs. Never include the checkout's .env or data.
git -c safe.directory="$PWD" archive HEAD package.json package-lock.json tsconfig*.json vite.config.ts \
  CloudronManifest.json logo.svg scripts src templates vendor lua deploy | tar -x -C "$stage"
bash "$stage/deploy/build-linux.sh"
touch "$stage/.installed-by-aloha"
install -d -m 0750 /etc/aloha-studio
if [[ ! -e "$conf" ]]; then
  printf '%s\n' 'HOST=127.0.0.1' 'PORT=3000' 'ALOHA_STUDIO_ORIGIN=http://127.0.0.1:3000' >"$conf"
  chmod 0600 "$conf"
fi
if [[ -d "$target" ]]; then
  systemctl stop "$unit"
  mv "$target" "$stage/previous"
fi
mv "$stage" "$target"
trap - EXIT
if [[ -d "$target/previous" ]]; then
  rm -rf -- "$target/previous"
fi
install -m 0644 "$target/deploy/systemd/$unit" "/etc/systemd/system/$unit"
systemctl daemon-reload
systemctl enable --now "$unit"
curl --retry 40 --retry-all-errors --retry-delay 1 --max-time 5 -fsS \
  "http://127.0.0.1:$(sed -n 's/^PORT=//p' "$conf")/health" | grep -q '"ok":true'
echo "Studio is running. Read the owner password with sudo cat /var/lib/aloha-studio/studio/admin-bootstrap-password.txt"
