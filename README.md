# Clause — Parano1d ABI 3 Contract IDE

**Clause** is a browser-based IDE, Z3 `QF_BV` formal verifier, deterministic 16-instruction step debugger, and 699-byte `NOIDOBJ3` opening decompiler for **Parano1d ABI 3 proof-native contracts**.

![Clause — Parano1d ABI 3 Contract IDE](docs/clause-ide.png)

## Core Capabilities

- **Multi-File Workspace & CodeMirror 6 Editor:** Edit `.pruv` contracts with syntax highlighting, diagnostics, `dev` / `mainnet` parameter profiles, line-to-instruction hover linking, lossless `μNOID` → `NOID` inline hints, and opcode-cost inlay hints (`+2 ops`, `+1 op`).
- **Formal Verification & Native Encoding:** Wraps real `pruv` and `z3 -in -smt2` (`QF_BV`) to verify feasibility (`Query 1`) and negated postconditions (`Query 2`, with `(get-model)` counterexample extraction), plus the Rust `clause-encoder` binary (pinned to `ignotusnemo/parano1d` commit `6a483f5d9510a7cceec9dbc9df73793f5eda38d2`) to produce canonical 699-byte `NOIDOBJ3` openings, `o1…` addresses, `code_id`, and `state_hex`.
- **16-Instruction Deterministic Step Debugger & Lifecycle Timeline:** Step through all 16 fixed ABI 3 slots offline using `@clause/abi3`, inspect register mutations and preflight checks, and simulate the full contract lifecycle across **6 templates × 5 scenarios (30 total)** — `Spending Budget`, `Timelocked Vault`, `Refundable Payment`, `Allowance Wallet`, `Recurring Payment`, and `Tranche Vesting` (each with an `Inject Bug` variant).
- **Security Audit Drawer:** Deterministic boundary checks covering Deadline Boundary, Fee Ceiling, Arithmetic Extremes, Recovery Reachability, and Terminal Close Semantics, with one-click jump into the Step Debugger.
- **699-Byte `NOIDOBJ3` Decompiler:** Decodes raw 1,398-hex-char openings client-side into a segmented byte map, plain-English live rights, authorities, policy caps, mode flags, and all 16 instructions.
- **Desktop Wallet Interop (`parano1d-contract` v1):** Exports and strictly validates exact 5-key `parano1d-contract` v1 files (`format`, `version`, `name`, `opening_hex`, `proof`) compatible with the Parano1d desktop wallet (`F7 → Open file`).
- **GitHub Import & Shareable Snapshots:** Imports `.pruv`, params, and opening files from `github.com` URLs or `owner/repo[/subpath][@ref]` shorthand (up to 25 files, 128 KiB per file, including the `ignotusnemo/parano1d/noid_pruv/examples` preset), and encodes workspace state into URL-safe `#s=z.…` (`deflate-raw`) snapshots with an `#s=r.…` base64url fallback.

## Architecture & Security

```text
clause/
├── packages/abi3          # Pure-TS lossless u64 (BigInt), bech32m o1… & 699B NOIDOBJ3 codec, parano1d-contract v1, ABI 3 VM, auditor, lifecycle, 6 templates × 5 scenarios
├── apps/api               # Stateless Hono API wrapping pruv, z3, clause-encoder, static assets, and opt-in loopback /api/rpc-proxy
├── apps/web               # SvelteKit 5 + Tailwind v4 + CodeMirror 6 IDE (static build via adapter-static)
└── tools/clause-encoder   # Rust encoder linking noid_poseidon2b + noid_tx at pinned parano1d rev 6a483f5d
```

- **Zero-Node Default:** Editing, 699-byte `NOIDOBJ3` decoding, deterministic stepping, security auditing, `parano1d-contract` v1 import/export, and `#s=z.…` permalinks run 100% client-side with zero database and no Parano1d node required.
- **Sandboxed Verification API:** `apps/api` spawns `pruv`, `z3`, and `clause-encoder` with `shell: false`, isolated per-request `fs.mkdtemp` directories (`0600` files) removed in `finally`, a default concurrency semaphore of `2` jobs (`1` concurrent Z3 job), an in-memory per-IP rate limit of `60` POST requests/minute, a `64 KiB` body/source cap on compiler routes (`2,237,632` bytes on `/api/rpc-proxy`; `128 KiB` stdin cap in `clause-encoder`; `2 MiB` output buffer cap), and bounded timeouts (`30s` `pruv`/`z3` & proxy upstream with `redirect: "manual"`, `10s` `clause-encoder`).
- **Lossless `u64` Handling:** Amounts (`μNOID`), heights, counters, and immediates use `BigInt` internally. Clause API routes (`/api/compile`, `/api/verify`, `/api/smt`, `/api/encode`) strictly reject raw JSON numbers and require canonical decimal strings (`"0"`..`"18446744073709551615"`). For live `parano1d` `paranoid_createObject` calls, `toCreateObjectRpcPayload` + `serializeJsonLossless` wrap `{ kind: "custom_program", definition: { ... } }`, keep `state` and `program[].immediate` as quoted canonical decimal strings, and emit policy fields (`deadline_height`, `max_fee_micronoid`, `max_payout_micronoid`, `min_retained_micronoid`) as lossless unquoted JSON `u64` integers.
- **BYO-RPC Security Model:**
  - **Read-Only Allowlist (default):** `paranoid_getContractProtocol`, `paranoid_createObject`, `paranoid_getObjectStatus`, `paranoid_getObjectInstances`, `paranoid_verifyReceipt`, and `paranoid_verifyObjectReceipt`.
  - **Local Owner Mode (opt-in, loopback only):** Requires explicitly enabling Local Owner Mode and targeting `127.0.0.1`, `localhost`, or `[::1]`. Unlocks only `paranoid_walletWatchObject`, `paranoid_walletFundObject`, `paranoid_previewObjectCall`, and `paranoid_walletCallObject` (bound to all 4 `expected_*` review guards from preview: `expected_txid`, `expected_call_height`, `expected_authority`, `expected_recovery`).
  - **Proxy Guardrails:** `POST /api/rpc-proxy` is disabled (`403`) unless `CLAUSE_ENABLE_LOCAL_RPC_PROXY=1`, strictly requires a loopback target with an explicit port (`1..65535`), rejects embedded credentials, query strings, hashes, non-root paths, and batch JSON-RPC arrays, and allowlists only the 10 methods listed above. General wallet spend methods remain permanently blocked.
  - **Receipt Bounds:** Client-side validation caps payment receipts at `131,072` bytes (`128 KiB`), contract call receipts at `1,110,624` bytes, and HTTP bodies at `2,237,632` bytes.

## How to Run

### 1. Local Native (`pnpm` / `npm`)

Requires **Node `>=22.0.0`** and **`pnpm@12.15.0`**. Live compilation, formal verification, and encoding additionally require `pruv`, `z3`, and `clause-encoder` (`cargo build --release` in `tools/clause-encoder`).

**Development mode** (runs `@clause/api` on `:8787` and `@clause/web` on `:5173`, proxying `/api` to `http://127.0.0.1:8787`):

```bash
pnpm install
pnpm dev
# CLAUSE_ENABLE_LOCAL_RPC_PROXY=1 pnpm dev
```

**Built single-origin local mode** (optionally enable the loopback RPC proxy via `start:local` or `CLAUSE_ENABLE_LOCAL_RPC_PROXY=1`):

```bash
pnpm build

# Standard (RPC proxy disabled)
CLAUSE_STATIC_DIR="$PWD/apps/web/build" pnpm --filter @clause/api start

# With opt-in loopback Local Owner Mode RPC proxy enabled
CLAUSE_STATIC_DIR="$PWD/apps/web/build" pnpm --filter @clause/api start:local
# equivalent with npm:
# CLAUSE_STATIC_DIR="$PWD/apps/web/build" npm --prefix apps/api run start:local
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) in your browser (not `http://0.0.0.0:8787`).

### 2. Docker

The multi-stage `Dockerfile` builds pinned `pruv`, `clause-encoder`, `@clause/abi3`, `@clause/api`, and the static `@clause/web` bundle, then runs them with Debian `z3` under a non-root `clause` user sized for a `512 MiB` memory limit.

**Standard zero-node container** (recommended default):

```bash
docker build -t clause:local .
docker run --rm -p 127.0.0.1:8787:8787 --memory=512m clause:local
```

Or via Docker Compose (`docker-compose.yml`, binds `127.0.0.1:8787:8787` with `mem_limit: 512m`):

```bash
docker compose up -d --build
```

**Linux local-node mode** (connects the loopback RPC proxy to a `parano1d` node running on the host, e.g. `http://127.0.0.1:9601`):

```bash
docker run --rm --network host -e CLAUSE_ENABLE_LOCAL_RPC_PROXY=1 --memory=512m clause:local
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) in your browser (not `http://0.0.0.0:8787`).

> **Local Node & CORS Note:** `parano1d` rejects browser CORS `OPTIONS` preflights (`403`), so direct browser-to-node RPC from a standard browser session is blocked. Local browser-to-node workflows require enabling the opt-in loopback proxy (`CLAUSE_ENABLE_LOCAL_RPC_PROXY=1` on `POST /api/rpc-proxy`). Hosted and cloud deployments must keep `CLAUSE_ENABLE_LOCAL_RPC_PROXY` disabled and remain zero-node by default (unless pointed at a CORS-enabled read-only RPC gateway).

## Environment Variables

| Variable | Package | Default | Description |
| :--- | :--- | :--- | :--- |
| `PRUV_BIN` | `apps/api` | `pruv` (checks `~/.local/bin`, `~/.cargo/bin`; Docker: `/usr/local/bin/pruv`) | Path to compiled `pruv` binary |
| `Z3_BIN` | `apps/api` | `z3` (checks `~/.local/bin`, `~/.cargo/bin`; Docker: `/usr/bin/z3`) | Path to `z3` SMT solver binary |
| `CLAUSE_ENCODER_BIN` | `apps/api` | `clause-encoder` (checks `tools/clause-encoder/target/{release,debug}`, `~/.local/bin`; Docker: `/usr/local/bin/clause-encoder`) | Path to `clause-encoder` Rust binary |
| `PORT` | `apps/api` | `8787` | API listen port |
| `HOST` | `apps/api` | `0.0.0.0` | API bind address |
| `CLAUSE_STATIC_DIR` | `apps/api` | `""` (disabled; Docker: `/app/apps/web/build`) | Optional path to built SvelteKit static assets |
| `CLAUSE_CORS_ORIGIN` | `apps/api` | `*` | Comma-separated origin allowlist for split deployments |
| `CLAUSE_MAX_CONCURRENT_JOBS` | `apps/api` | `2` | Maximum concurrent compiler/encoder/verifier jobs |
| `CLAUSE_MAX_Z3_JOBS` | `apps/api` | `1` | Maximum concurrent Z3 solver processes (capped at `CLAUSE_MAX_CONCURRENT_JOBS`) |
| `CLAUSE_ENABLE_LOCAL_RPC_PROXY` | `apps/api` | unset (disabled) | Set to `1` to enable loopback-only `POST /api/rpc-proxy` |
| `VITE_API_URL` | `apps/web` | `""` (same-origin `/api`) | Optional explicit API origin for static builds (`VITE_API_BASE_URL` also accepted) |
| `VITE_API_PROXY_TARGET` | `apps/web` | `http://127.0.0.1:8787` | Dev/preview proxy target for `/api` |

## Verification Commands

```bash
pnpm -r typecheck
pnpm -r test
pnpm -r build
pnpm --filter @clause/web test:e2e
```
