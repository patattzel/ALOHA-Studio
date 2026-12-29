#!/usr/bin/env bash
# Keep the version and both checksums together. Never run an unverified archive.
set -euo pipefail
target=${1:?target directory required}
case "$(dpkg --print-architecture)" in
  amd64) nodearch=x64; sha=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  arm64) nodearch=arm64; sha=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
  *) echo 'Requires amd64 or arm64' >&2; exit 1 ;;
esac
tmp=$(mktemp -d)
trap 'rm -f "$tmp/node.tar.xz"; rmdir "$tmp"' EXIT
curl -fsSL --retry 3 "https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-$nodearch.tar.xz" -o "$tmp/node.tar.xz"
echo "$sha  $tmp/node.tar.xz" | sha256sum -c -
mkdir -p "$target"
tar -xJf "$tmp/node.tar.xz" -C "$target" --strip-components=1
