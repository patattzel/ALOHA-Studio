#!/usr/bin/env bash
# Pinned direct Lua dependencies for both Linux packages and CI.
set -euo pipefail
luarocks --lua-version=5.1 install luafilesystem 1.8.0-1
luarocks --lua-version=5.1 install etlua 1.3.0-1
luarocks --lua-version=5.1 install pgmoon 1.18.0-1
luarocks --lua-version=5.1 install lapis 1.20.0-1
luarocks --lua-version=5.1 install lsqlite3 0.9.7-1
luajit -e 'require("lfs"); require("lsqlite3"); require("etlua"); require("pgmoon")'
