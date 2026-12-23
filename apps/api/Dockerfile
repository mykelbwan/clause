# Multi-stage non-root container for Clause API (Node 22 + pruv + z3)
FROM rust:1.86-slim-bookworm AS pruv-builder
RUN apt-get update && apt-get install -y --no-install-recommends git pkg-config ca-certificates && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 https://github.com/ignotusnemo/parano1d.git /src/parano1d
WORKDIR /src/parano1d
RUN cargo build --release --locked -p noid_pruv

FROM node:22-slim AS api-builder
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
WORKDIR /app
COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/abi3/package.json packages/abi3/tsconfig.json ./packages/abi3/
COPY packages/abi3/src ./packages/abi3/src
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/
COPY apps/api/src ./apps/api/src
RUN pnpm install --no-frozen-lockfile && pnpm --filter @clause/abi3 build && pnpm --filter @clause/api build

FROM node:22-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends z3 ca-certificates && rm -rf /var/lib/apt/lists/*
RUN groupadd --system clause && useradd --system --gid clause --create-home clause
COPY --from=pruv-builder /src/parano1d/target/release/pruv /usr/local/bin/pruv
WORKDIR /app
COPY --from=api-builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=api-builder /app/node_modules ./node_modules
COPY --from=api-builder /app/packages/abi3/package.json ./packages/abi3/package.json
COPY --from=api-builder /app/packages/abi3/dist ./packages/abi3/dist
COPY --from=api-builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=api-builder /app/apps/api/dist ./apps/api/dist
COPY --from=api-builder /app/apps/api/node_modules ./apps/api/node_modules

ENV NODE_ENV=production \
    PORT=8787 \
    PRUV_BIN=/usr/local/bin/pruv \
    Z3_BIN=/usr/bin/z3

USER clause
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/index.js"]
