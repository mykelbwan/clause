# syntax=docker/dockerfile:1.7
# Reproducible single-container build for Clause (512 MB free-tier ready)
# Stage 1: Build pinned pruv + clause-encoder in --release
FROM rust:1.96.0-slim-trixie AS rust-builder

ARG PARANO1D_COMMIT=6a483f5d9510a7cceec9dbc9df73793f5eda38d2

ENV CARGO_NET_RETRY=10 \
    CARGO_HTTP_MULTIPLEXING=true \
    CARGO_HTTP_TIMEOUT=120

RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do \
      if [ -f "$f" ]; then sed -i 's|http://|https://|g' "$f"; fi; \
    done \
    && apt-get -o Acquire::Retries=5 update \
    && apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
      git \
      ca-certificates \
      build-essential \
      pkg-config \
    && rm -rf /var/lib/apt/lists/*

# Clone exact upstream parano1d commit (no host cache dependency)
RUN git init /src/parano1d \
    && git -C /src/parano1d remote add origin https://github.com/ignotusnemo/parano1d.git \
    && git -C /src/parano1d fetch --depth 1 origin "${PARANO1D_COMMIT}" \
    && git -C /src/parano1d checkout --detach "${PARANO1D_COMMIT}"

WORKDIR /src/parano1d
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    cargo build --release --locked -p noid_pruv

# Build clause-encoder reusing the already-cloned /src/parano1d checkout
COPY tools/clause-encoder /src/clause-encoder
WORKDIR /src/clause-encoder
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    mkdir -p .cargo && printf '%s\n' \
      '[patch."https://github.com/ignotusnemo/parano1d.git"]' \
      'noid_poseidon2b = { path = "/src/parano1d/noid_poseidon2b" }' \
      'noid_tx = { path = "/src/parano1d/noid_tx" }' \
      > .cargo/config.toml \
    && cargo build --release

# Stage 2: Build @clause/abi3, @clause/api, and @clause/web static bundle
FROM node:22-trixie-slim AS node-builder

RUN npm install -g --fetch-retries=5 --fetch-retry-mintimeout=2000 --fetch-retry-maxtimeout=30000 pnpm@12.15.0 && (for i in 1 2 3 4 5; do pnpm --version && exit 0; echo "pnpm fetch failed ($i/5)"; sleep 3; done; exit 1)
WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/abi3/package.json packages/abi3/tsconfig.json ./packages/abi3/
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/
COPY apps/web/package.json apps/web/tsconfig.json apps/web/svelte.config.js apps/web/vite.config.ts ./apps/web/

RUN pnpm install --frozen-lockfile --config.manage-package-manager-versions=false --config.fetch-retries=5 --config.fetch-retry-mintimeout=2000 --config.fetch-retry-maxtimeout=30000

COPY packages/abi3/src ./packages/abi3/src
COPY apps/api/src ./apps/api/src
COPY apps/web/src ./apps/web/src

RUN pnpm --filter @clause/abi3 build \
    && pnpm --filter @clause/api build \
    && pnpm --filter @clause/web build

# Stage 3: Slim non-root Debian runtime with z3 (512 MB safe defaults)
FROM node:22-trixie-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
      z3 \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system clause \
    && useradd --system --gid clause --create-home clause

COPY --from=rust-builder /src/parano1d/target/release/pruv /usr/local/bin/pruv
COPY --from=rust-builder /src/clause-encoder/target/release/clause-encoder /usr/local/bin/clause-encoder

WORKDIR /app
COPY --from=node-builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=node-builder /app/node_modules ./node_modules
COPY --from=node-builder /app/packages/abi3/package.json ./packages/abi3/package.json
COPY --from=node-builder /app/packages/abi3/dist ./packages/abi3/dist
COPY --from=node-builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=node-builder /app/apps/api/dist ./apps/api/dist
COPY --from=node-builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=node-builder /app/apps/web/build ./apps/web/build

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    PRUV_BIN=/usr/local/bin/pruv \
    Z3_BIN=/usr/bin/z3 \
    CLAUSE_ENCODER_BIN=/usr/local/bin/clause-encoder \
    CLAUSE_STATIC_DIR=/app/apps/web/build \
    CLAUSE_MAX_CONCURRENT_JOBS=2 \
    CLAUSE_MAX_Z3_JOBS=1

USER clause
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || '8787') + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/api/dist/index.js"]
