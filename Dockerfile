ARG BASE_IMAGE=cloudron/base:6.0.1
FROM ${BASE_IMAGE}

ARG NODE_VERSION=24.24.0

# Install OpenResty, LuaJIT, LuaRocks 5.1, Lapis, lsqlite3, etlua, pgmoon, sqlite3, postgresql-client, zstd, curl, xz-utils, procps
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    rm -f /etc/apt/sources.list.d/*redis*; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      curl xz-utils gnupg ca-certificates lsb-release build-essential git procps python3 \
      sqlite3 libsqlite3-dev postgresql-client poppler-utils zstd \
      luajit libluajit-5.1-dev lua5.1 liblua5.1-0-dev luarocks \
      libssl-dev util-linux; \
    curl -fsSL https://openresty.org/package/pubkey.gpg | gpg --batch --yes --dearmor -o /usr/share/keyrings/openresty.gpg; \
    ARCH="$(dpkg --print-architecture)"; \
    CODENAME="$(. /etc/os-release && echo "${VERSION_CODENAME:-noble}")"; \
    case "${CODENAME}" in \
      focal|jammy|noble) ;; \
      *) CODENAME="noble" ;; \
    esac; \
    if [ "${ARCH}" = "arm64" ]; then \
      OR_REPO="http://openresty.org/package/arm64/ubuntu"; \
    else \
      OR_REPO="http://openresty.org/package/ubuntu"; \
    fi; \
    echo "deb [arch=${ARCH} signed-by=/usr/share/keyrings/openresty.gpg] ${OR_REPO} ${CODENAME} main" > /etc/apt/sources.list.d/openresty.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends openresty; \
    openresty -v; \
    luarocks --lua-version=5.1 install lapis; \
    luarocks --lua-version=5.1 install lsqlite3; \
    luarocks --lua-version=5.1 install etlua; \
    luarocks --lua-version=5.1 install pgmoon; \
    rm -rf /var/lib/apt/lists/* /tmp/*

# Ensure Node.js >= 24 LTS cleanly across amd64 and arm64
RUN set -eux; \
    MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"; \
    if [ "${MAJOR}" -lt 24 ]; then \
      ARCH="$(dpkg --print-architecture)"; \
      case "${ARCH}" in \
        amd64) NODE_ARCH="x64" ;; \
        arm64) NODE_ARCH="arm64" ;; \
        *) echo "Unsupported architecture: ${ARCH}" >&2; exit 1 ;; \
      esac; \
      curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz" -o /tmp/node.tar.xz; \
      mkdir -p /usr/local/node-24; \
      tar -xJf /tmp/node.tar.xz -C /usr/local/node-24 --strip-components=1; \
      rm -f /tmp/node.tar.xz; \
    fi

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

# Pre-install OpenCode CLI for out-of-the-box BYO-CLI usage (optional/graceful)
RUN npm install -g opencode-ai && npm cache clean --force || true

WORKDIR /app/code

COPY package.json package-lock.json ./
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/aloha-browsers
RUN npm ci --include=dev \
    && node node_modules/playwright-core/cli.js install --with-deps firefox \
    && rm -rf /var/lib/apt/lists/*

COPY tsconfig.json tsconfig.server.json tsconfig.web.json vite.config.ts ./
COPY src ./src
COPY lua ./lua
COPY templates ./templates
COPY vendor ./vendor
COPY scripts/prepare-guest.mjs ./scripts/
RUN node scripts/prepare-guest.mjs
COPY scripts ./scripts
COPY CloudronManifest.json DESCRIPTION.md POSTINSTALL.md CHANGELOG.md logo.png logo.svg ./
COPY start.sh /app/code/start.sh

RUN ln -s /app/code/scripts/aloha-ui.mjs /usr/local/bin/aloha-ui \
    && ln -s /app/code/scripts/aloha-agent.mjs /usr/local/bin/aloha-agent \
    && ln -s /app/code/scripts/aloha-context /usr/local/bin/aloha-context \
    && bash scripts/build-kernbox-runtime.sh \
    && npm run build \
    && npm run cloudron:verify \
    && npm prune --omit=dev \
    && npm cache clean --force \
    && chmod -R a+rX templates lua vendor scripts dist package.json \
    && chmod 0755 /app/code/scripts/aloha-agent.mjs /app/code/start.sh /app/code/scripts/aloha-context /app/code/scripts/aloha-ui.mjs \
    && mkdir -p /app/data /run/aloha /tmp/node-compile-cache \
    && (rm -rf /run/root.npm/* /root/.npm/* /tmp/node-compile-cache/* 2>/dev/null || true)

ENV NODE_ENV="production" \
    PORT="3000" \
    LIVE_PORT="3001" \
    ALOHA_DATA_DIR="/app/data" \
    ALOHA_RUN_DIR="/run/aloha"

EXPOSE 3000 3001

CMD ["/app/code/start.sh"]
