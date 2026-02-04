# Logs vs PDAs (and why this repo exists)

This demo is intentionally “toy”, but it’s about a very real design choice for FHE-style / coprocessor-style protocols:

- **On-chain program** returns a deterministic **handle** (symbolic result placeholder).
- **Off-chain coprocessor** learns what to compute and later commits a result.
- The UX should feel instant (“I got my handle”), while the system stays correct under restarts.

## The core question

How does the coprocessor discover “work to do” on Solana?

### A) `msg!` logs (event-ish)

**Mechanics**
- Program emits `msg!` lines (or Anchor events) during the request tx.
- Coprocessor subscribes with `logsSubscribe` and parses `OpRequested`.

**Why this feels like EVM**
- It matches the host-contract mental model: *emit an instruction stream, let the coprocessor react*.

**Tradeoffs**
- ✅ Minimal on-chain state and rent.
- ✅ Great latency for UX.
- ❌ Logs are not a canonical replayable API like `eth_getLogs`.
  - WS streams are best-effort.
  - If you miss logs, you may miss work.

**What you need for protocol-grade liveness**
- Treat logs as *hints* and always re-check on-chain state before fulfilling (idempotency).
- Add a replay source:
  - run your own ingestion/indexer (e.g. RPC/validator + Geyser → DB), or
  - persist work on-chain (PDAs).

### B) PDAs (state-ish)

**Mechanics**
- `request_*` creates a PDA (receipt) with `status=Pending` and stores the symbolic instruction fields.
- Coprocessor can:
  - subscribe to account notifications (fast), and/or
  - periodically scan for `Pending` PDAs (backfill).

**Tradeoffs**
- ✅ Replayable by design: you can always recover “what’s pending” from chain state.
- ✅ Easy to make restart-safe (check status before acting).
- ❌ You pay for state:
  - account creation (rent-exempt lamports),
  - write bandwidth,
  - cleanup/retention decisions.

## The hybrid pattern (recommended default)

Use **both**, with clear responsibilities:

- **PDAs = correctness/liveness source of truth**
  - the system still works if logs are missed.
- **Logs = observability + UX**
  - the UI timeline is responsive and easy to follow.

That’s the pattern used in this demo:
- Program writes `Result(handle)` PDAs and also logs `OpRequested`/`OpFulfilled`.
- Coprocessor listens to logs for low latency, but is idempotent (it checks `Result(handle)` before fulfilling).

## Scaling note: 1 PDA per handle won’t scale forever

If you produce millions of handles/day, you need a strategy:

- **Close-on-fulfill:** keep receipts only while needed; close accounts after completion to reclaim lamports (simple).
- **Batch receipts:** one PDA holds many requests + statuses (better amortization, more complexity).
- **Sharded queues:** keepers pop work from queue PDAs (throughput-oriented, avoid hot accounts).
- **Infra-first:** rely on a DB replay log (requires running robust infra).

## What is (and isn’t) implemented in this repo

Implemented:
- Hybrid: logs + PDAs for requests/results.
- Idempotent fulfill: coprocessor checks on-chain `status` before sending `submit_result`.

Not implemented (design sketch only):
- Cleanup/retention via TTL + `close_result`/sweeps.
