#!/usr/bin/env bash
set -euo pipefail

python3 -m pre_commit install -t pre-commit -t pre-push
python3 -m pre_commit install-hooks

echo "pre-commit hooks installed"
