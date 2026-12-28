FROM mcp/desktop-commander:latest

RUN if command -v apt-get >/dev/null 2>&1; then \
    apt-get update && apt-get install -y --no-install-recommends \
        bash \
        git \
        curl \
        ca-certificates \
        build-essential \
        clang \
        cmake \
        ninja-build \
        pkg-config \
        gdb \
        strace \
        jq \
        ripgrep \
        fuse3 \
        libfuse3-dev \
        libssl-dev \
        zlib1g-dev \
        libffi-dev \
        libbz2-dev \
        libreadline-dev \
        libsqlite3-dev \
        xz-utils \
        gh \
    && rm -rf /var/lib/apt/lists/*; \
elif command -v apk >/dev/null 2>&1; then \
    apk add --no-cache \
        bash \
        git \
        curl \
        ca-certificates \
        build-base \
        clang \
        cmake \
        ninja \
        pkgconf \
        gdb \
        strace \
        jq \
        ripgrep \
        fuse3 \
        fuse3-dev \
        openssl-dev \
        zlib-dev \
        libffi-dev \
        bzip2-dev \
        readline-dev \
        sqlite-dev \
        xz-dev \
        github-cli; \
    else \
        echo "Unsupported package manager" && exit 1; \
    fi

# mise
RUN curl -fsSL https://mise.run | MISE_INSTALL_PATH=/usr/local/bin/mise sh

# miseのインストール先・設定先を固定
ENV MISE_DATA_DIR=/opt/mise
ENV MISE_CONFIG_DIR=/opt/mise
ENV MISE_CACHE_DIR=/opt/mise/cache
ENV PATH="/opt/mise/shims:/usr/local/bin:${PATH}"

# 共通ランタイム
RUN mise use --global \
      python@3.13 \
      node@26 \
      go@1.25 \
  && mise install

# Supergateway and authenticated sandbox telemetry
RUN npm install -g supergateway

COPY sandbox-metrics.js /usr/src/app/sandbox-metrics.js
COPY sandbox-memory.js /usr/src/app/sandbox-memory.js
COPY config/desktop-commander.json /usr/src/app/config/desktop-commander.json
COPY scripts/init-desktop-commander-config.sh /usr/local/bin/init-desktop-commander-config
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/init-desktop-commander-config

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]