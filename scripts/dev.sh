#!/usr/bin/env bash
set -euo pipefail

# Some environments (CI, non-interactive shells) don't source ~/.zshrc where PATH is set.
SOLANA_BIN_DIR="${SOLANA_BIN_DIR:-$HOME/.local/share/solana/install/active_release/bin}"
if [[ -d "$SOLANA_BIN_DIR" ]]; then
  export PATH="$SOLANA_BIN_DIR:$PATH"
fi

if ! command -v solana-test-validator >/dev/null 2>&1; then
  echo "missing solana-test-validator (install Solana CLI first)"
  exit 1
fi

if ! command -v anchor >/dev/null 2>&1; then
  echo "missing anchor CLI (https://www.anchor-lang.com/docs/installation)"
  exit 1
fi

pnpm demo:setup

cleanup() {
  if [[ -n "${VALIDATOR_PID:-}" ]]; then
    kill "${VALIDATOR_PID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

solana-test-validator --reset >/tmp/solana-test-validator.log 2>&1 &
VALIDATOR_PID=$!

echo "waiting for localnet RPC..."
for _ in {1..60}; do
  if curl -sSf -X POST -H 'Content-Type: application/json' \
    --data '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' \
    http://127.0.0.1:8899 >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

node scripts/airdrop.mjs

anchor build
anchor deploy

pnpm dev
