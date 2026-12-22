#!/usr/bin/env bash
# Pin the ARM64 userland independently of the Studio host architecture.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/tools"
while read -r digest name; do
  if [[ -n "${APK_CACHE:-}" ]]; then
    cp "$APK_CACHE/$name" "$tmp/$name"
  else
    curl -fsSL --retry 3 "https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/$name" -o "$tmp/$name"
  fi
  echo "$digest  $tmp/$name" | sha256sum -c -
  tar --warning=no-unknown-keyword -xzf "$tmp/$name" -C "$tmp/tools" --exclude='.*'
done <<'APKS'
ba1835eec3ad8a120efd3d5020e561d53553a0513763a08f509e3ce6d4baa9ca  libgcc-14.2.0-r6.apk
419b375e8a4345e7172b1f0f3a3c57db61374f5408cdb875d9e860bd4c243aca  libncursesw-6.5_p20250503-r0.apk
38b662d81f13205a9136c624de34ac212f48b5aa9194ea228b813591d7d36a58  luajit-2.1_p20240815-r1.apk
d616c430bcbe0bf452b7f6ea2669f2cad14e85644a7599f4f495115d021742ef  musl-1.2.5-r13.apk
334af29dbf6b5a71a87af4d6a58e2967a8f711a51d00093de0e1498daf83ceb2  readline-8.2.13-r1.apk
fa8720a459a2d177c91ea2db890bc6a4b9126aec7107a067e819d737481ad36d  sqlite-3.49.2-r2.apk
APKS
cp "${ETLUA_PATH:-/usr/local/share/lua/5.1/etlua.lua}" "$tmp/tools/etlua.lua"
cp scripts/aloha-check.lua "$tmp/tools/"
tar -C "$tmp" -czf vendor/kernbox-runtime.tar.gz tools
