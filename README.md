# Solana symbolic host contract demo

Minimal “host contract + coprocessor” pipeline (FHEVM-style), but on Solana:

1) **User tx** (`request_{add,sub,mul}`) creates a *pending* result account (PDA) and emits a log event
2) **Off-chain coprocessor** listens to logs, computes off-chain, and submits a **fulfillment tx** (`submit_result`)
3) **UI** visualizes request → events → coprocessor action → fulfillment → final on-chain state

The key constraint is respected: **the program never computes `a + b`** (only hashes).

## Pipeline diagram

```mermaid
sequenceDiagram
  participant UI as Playground (browser)
  participant P as calculator_host (program)
  participant R as Result(handle) PDA
  participant C as Toy coprocessor (Node/TS)

  UI->>P: request_{add,sub,mul}(a,b,nonce,handle) (no math)
  P->>R: init Result(handle)=Pending
  P-->>UI: returnData(handle)
  P-->>UI: log OpRequested(handle, op, a, b)

  C-->>P: subscribe program logs (ws)
  C->>C: compute off-chain: a op b
  C->>P: submit_result(handle, result) (signed by coprocessor key)
  P->>R: Result(handle)=Fulfilled(result)
  P-->>UI: log OpFulfilled(handle, result)

  UI-->>R: subscribe account notifications (Pending/Fulfilled + result)
```

## Design notes: `msg!` logs vs PDAs (the point of this demo)

This repo is about **symbolic execution UX** (return a deterministic `handle` immediately) and the **async pipeline** that resolves it.

Solana gives you two practical ways to “tell the coprocessor what to do”:

### Option A: `msg!` logs as the trigger (event-ish)

- **Pros:** cheapest on-chain footprint, great latency, nice for UX timelines.
- **Cons:** logs are not a first-class, replayable stream like EVM `eth_getLogs`. A WS disconnect can make you miss work unless you run your own ingestion/indexing.

### Option B: PDAs as the trigger (state-ish)

- **Pros:** replayable by design; a coprocessor can recover by scanning on-chain `Pending` state. Easy to be restart-safe/idempotent.
- **Cons:** state costs money (rent/bytes/writes) and needs a cleanup story at scale (close-on-fulfill, batching, queues, etc.).

### What we do here (hybrid)

- **Source of truth:** PDAs (`Config` + `Result(handle)`), so the protocol is not fragile.
- **Fast path/observability:** `msg!` logs for the UI timeline + quick coprocessor detection.

More details: `docs/notes/logs-vs-pdas.md`

<details>
  <summary>Optional: cleanup (TTL) diagram (not implemented)</summary>

  Zoomable SVG: [`docs/diagrams/ttl-sequence.svg`](docs/diagrams/ttl-sequence.svg)
</details>

## Repo layout

- `programs/calculator-host`: Anchor program (`calculator_host`)
- `sdk`: shared TS helpers (handle derivation, PDA derivation, instruction encoding, account decoding)
- `coprocessor`: toy Node/TS coprocessor + WebSocket stream to the UI
- `playground`: Vite+React UI showing the async pipeline (Kit-based burner wallet)

## Deterministic handle

Handle = `sha256(domain || op || a || b || requester || nonce || program_id)`

- `domain` = `"calculator-host:v1"` (domain separation)
- `op` supports:
  - **ADD** (`0`)
  - **SUB** (`1`)
  - **MUL** (`2`)
- `a`, `b` are `i64` little-endian
- `nonce` is `u64` little-endian

The handle is used as the seed for `Result(handle)` PDA: `["result", handle]`.

## Why `demo:setup` patches `declare_id!`

On Solana, a program’s **program id is baked into the binary** (Anchor uses `declare_id!(...)`), and it must match the keypair you deploy with.

For a public demo we don’t want to commit any private keys, so `pnpm demo:setup` generates a **local-only** program deploy keypair under `target/` and then patches:

- `programs/calculator-host/src/lib.rs` (`declare_id!(...)`)
- `Anchor.toml` (`programs.localnet.calculator_host`)
- `sdk/src/constants.ts` (`PROGRAM_ID`)

This is standard for demos, but not how you’d ship a real protocol: in production you pin program ids per network and never rewrite source files as part of normal operation.

## Run locally (localnet)

### Prereqs

- Node (>= 20.18) + pnpm
- Rust toolchain
- Solana CLI (for `solana-test-validator`)
- Anchor CLI (for `anchor build` / `anchor deploy`)

### Solana JS note

This repo uses **Anza Kit** (`@solana/kit`, the successor/rename of web3.js 2.x), not `@solana/web3.js` 1.x.

### One command (optional)

If you have Solana + Anchor installed:

```bash
./scripts/dev.sh
```

### Step-by-step

### 1) Install deps

```bash
pnpm install
```

### 2) Generate demo keys + sync program id

```bash
pnpm demo:setup
```

This generates:

- `.demo/keys/admin.json` (config authority; local only, gitignored)
- `.demo/keys/coprocessor.json` (authorized fulfiller; local only, gitignored)
- `target/deploy/calculator_host-keypair.json` (program deploy keypair; local only, gitignored)

And patches these tracked files to match the locally-generated program id:

- `programs/calculator-host/src/lib.rs` (`declare_id!(...)`)
- `Anchor.toml` (`programs.localnet.calculator_host`)
- `sdk/src/constants.ts` (`PROGRAM_ID`)

Tip: this makes your working tree dirty after setup; don’t commit those diffs (they’re localnet-only).

### 3) Start local validator

Terminal 1:

```bash
./scripts/localnet.sh
```

### 4) Airdrop SOL to admin + coprocessor

Terminal 2:

```bash
pnpm demo:airdrop
```

This funds the local admin + coprocessor signers so they can initialize config and send fulfillment transactions.

### 5) Build + deploy the program

Terminal 2:

```bash
./scripts/deploy.sh
```

### 6) Start the coprocessor

Terminal 3:

```bash
pnpm -C coprocessor dev
```

It:
- subscribes to `calculator_host` logs
- detects `OpRequested`
- checks if `Result(handle)` is already fulfilled (idempotent)
- computes `a + b` off-chain
- submits `submit_result(handle, result)` signed by the coprocessor key
- streams a timeline to the UI via WebSocket (`ws://127.0.0.1:8787`)

### 7) Start the playground UI

Terminal 4:

```bash
pnpm -C playground dev
```

Open the printed URL (default is `http://localhost:5173`).

If you already have something running on that port:

```bash
pnpm -C playground dev -- --port 5180
```

The UI uses a built-in burner wallet. If you don't have SOL yet, click **“Airdrop 2 SOL”** in the header.

## Notes

- If the UI says “Config PDA not found”, start `coprocessor` first (it auto-initializes config if missing).
- Restarting `coprocessor` is safe: it checks on-chain state and won’t re-fulfill fulfilled handles.
- To fully reset: stop the validator and restart `./scripts/localnet.sh` (it uses `--reset`), then rerun steps 4–7.

## Git hooks

```bash
./scripts/install-hooks.sh
```
