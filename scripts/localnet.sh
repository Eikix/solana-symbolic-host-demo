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

exec solana-test-validator --reset
