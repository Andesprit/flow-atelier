#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
uv run --locked --no-dev --group docs python scripts/docs/generate_reference.py docs/reference
uv run --locked --no-dev --group docs zensical build --clean --config-file zensical.toml "$@"
uv run --locked --no-dev --group docs python scripts/docs/stamp.py
