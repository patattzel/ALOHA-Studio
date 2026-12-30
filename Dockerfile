# syntax=docker/dockerfile:1
ARG BASE_IMAGE=cloudron/base:6.0.1
FROM ${BASE_IMAGE} AS runtime

# Install OpenResty, LuaJIT, LuaRocks 5.1, Lapis, lsqlite3, etlua, pgmoon, sqlite3, postgresql-client, zstd, curl, xz-utils, procps
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    rm -f /etc/apt/sources.list.d/*redis*; \
    mkdir -p /etc/postgresql-common; echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.conf; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      curl xz-utils gnupg ca-certificates lsb-release git procps python3 \
      sqlite3 postgresql postgresql-client poppler-utils zstd \
      luajit lua5.1 lua-socket lua-sec \
      util-linux; \
    curl -fsSL https://openresty.org/package/pubkey.gpg | gpg --batch --yes --dearmor -o /usr/share/keyrings/openresty.gpg; \
    ARCH="$(dpkg --print-architecture)"; \
    CODENAME="$(. /etc/os-release && echo "${VERSION_CODENAME:-noble}")"; \
    case "${CODENAME}" in \
      focal|jammy|noble) ;; \
      *) CODENAME="noble" ;; \
    esac; \
    if [ "${ARCH}" = "arm64" ]; then \
      OR_REPO="https://openresty.org/package/arm64/ubuntu"; \
    else \
      OR_REPO="https://openresty.org/package/ubuntu"; \
    fi; \
    echo "deb [arch=${ARCH} signed-by=/usr/share/keyrings/openresty.gpg] ${OR_REPO} ${CODENAME} main" > /etc/apt/sources.list.d/openresty.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends openresty; \
    openresty -v; \
    rm -rf /var/lib/apt/lists/* /tmp/*

COPY deploy/install-node.sh /tmp/install-node.sh
RUN bash /tmp/install-node.sh /usr/local/node-24 && rm /tmp/install-node.sh
ENV PATH="/usr/local/node-24/bin:${PATH}"

# Pre-create unprivileged cloudron (UID 1000) and isolated aloha-app (UID/GID 2000) for --read-only rootfs
RUN set -eux; \
    if ! getent group cloudron >/dev/null; then groupadd --gid 1000 cloudron || groupadd --system cloudron; fi; \
    if ! id -u cloudron >/dev/null 2>&1; then \
      useradd --uid 1000 --gid cloudron --home-dir /app/data --shell /usr/sbin/nologin cloudron || \
      useradd --system --gid cloudron --home-dir /app/data --shell /usr/sbin/nologin cloudron; \
    fi; \
    if ! getent group aloha-app >/dev/null; then groupadd --gid 2000 aloha-app; fi; \
    if ! id -u aloha-app >/dev/null 2>&1; then \
      useradd --uid 2000 --gid 2000 --no-create-home --home-dir /app/data/app --shell /usr/sbin/nologin aloha-app; \
    fi; \
    if ! getent group aloha-agent >/dev/null; then groupadd --gid 2001 aloha-agent; fi; \
    if ! id -u aloha-agent >/dev/null 2>&1; then \
      useradd --uid 2001 --gid 2001 --no-create-home --home-dir /app/data/agent-home --shell /bin/bash aloha-agent; \
    fi; \
    usermod -aG aloha-app cloudron || true; \
    groupadd --gid 2003 aloha-guidance; \
    groupadd --gid 2002 aloha-test; \
    useradd --uid 2002 --gid 2002 --no-create-home --home-dir /tmp --shell /usr/sbin/nologin aloha-test

RUN npm install -g opencode-ai@1.19.6 && npm cache clean --force
WORKDIR /app/code
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/aloha-browsers
FROM runtime AS rocks
COPY deploy/install-rocks.sh /tmp/install-rocks.sh
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential libsqlite3-dev libluajit-5.1-dev liblua5.1-0-dev luarocks libssl-dev \
    && bash /tmp/install-rocks.sh

FROM runtime AS dependencies
COPY package.json package-lock.json ./
RUN npm ci --include=dev

FROM dependencies AS build
COPY vendor ./vendor
COPY scripts/prepare-guest.mjs scripts/aloha-check.lua scripts/build-kernbox-runtime.sh ./scripts/
COPY --from=rocks /usr/local/share/lua/5.1/etlua.lua /usr/local/share/lua/5.1/etlua.lua
RUN node scripts/prepare-guest.mjs && bash scripts/build-kernbox-runtime.sh
COPY tsconfig*.json vite.config.ts ./
COPY src ./src
COPY scripts ./scripts
COPY CloudronManifest.json DESCRIPTION.md POSTINSTALL.md CHANGELOG.md logo.png logo.svg ./
RUN npm run build && npm run cloudron:verify && npm prune --omit=dev \
    && chmod -R a+rX vendor scripts dist node_modules && find dist -name '*.map' -delete

FROM runtime AS production
RUN --mount=type=bind,from=dependencies,source=/app/code/node_modules,target=/app/code/node_modules \
    node node_modules/playwright-core/cli.js install --with-deps firefox \
    && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*
COPY --from=rocks /usr/local/share/lua/ /usr/local/share/lua/
COPY --from=rocks /usr/local/lib/lua/ /usr/local/lib/lua/
COPY --from=rocks /usr/local/lib/luarocks/ /usr/local/lib/luarocks/
COPY --from=rocks /usr/share/lua/5.1/luarocks/ /usr/share/lua/5.1/luarocks/
COPY --from=rocks /usr/local/bin/lapis /usr/local/bin/lapis
RUN luajit -e 'require("lfs"); require("lsqlite3"); require("pgmoon"); require("etlua")'
COPY --from=build /app/code/node_modules/ ./node_modules/
COPY --from=build /app/code/vendor/ ./vendor/
COPY --from=build /app/code/dist/ ./dist/
COPY --from=build /app/code/scripts/ ./scripts/
COPY package.json CloudronManifest.json logo.svg ./
COPY lua ./lua
COPY templates ./templates
COPY start.sh ./start.sh
RUN ln -s /app/code/scripts/aloha-ui.mjs /usr/local/bin/aloha-ui \
    && ln -s /app/code/scripts/aloha-agent.mjs /usr/local/bin/aloha-agent \
    && ln -s /app/code/scripts/aloha-context /usr/local/bin/aloha-context \
    && chmod -R a+rX templates lua \
    && chmod 0755 scripts/research-render.mjs scripts/aloha-agent.mjs start.sh scripts/aloha-context scripts/aloha-ui.mjs \
    && mkdir -p /app/data /run/aloha /tmp/node-compile-cache

ENV NODE_ENV="production" \
    PORT="3000" \
    LIVE_PORT="3001" \
    ALOHA_DATA_DIR="/app/data" \
    ALOHA_RUN_DIR="/run/aloha"

EXPOSE 3000 3001

CMD ["/app/code/start.sh"]
