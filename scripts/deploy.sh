#!/usr/bin/env bash
set -euo pipefail

# Some environments (CI, non-interactive shells) don't source ~/.zshrc where PATH is set.
SOLANA_BIN_DIR="${SOLANA_BIN_DIR:-$HOME/.local/share/solana/install/active_release/bin}"
if [[ -d "$SOLANA_BIN_DIR" ]]; then
  export PATH="$SOLANA_BIN_DIR:$PATH"
fi

if ! command -v anchor >/dev/null 2>&1; then
  echo "missing anchor CLI (https://www.anchor-lang.com/docs/installation)"
  exit 1
fi

if ! command -v solana >/dev/null 2>&1; then
  echo "missing solana CLI (https://solana.com/docs/intro/installation)"
  exit 1
fi

pnpm demo:setup

anchor build
anchor deploy
