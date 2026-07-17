#!/bin/bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ ! -f "$SCRIPT_DIR/.env" ]]; then
  echo "Missing $SCRIPT_DIR/.env. Copy .env.example to .env and fill required secrets." >&2
  exit 1
fi

cd "$SCRIPT_DIR"

run_with_dotenv() {
  DOTENV_CONFIG_PATH="$SCRIPT_DIR/.env" \
    DOTENV_CONFIG_OVERRIDE=true \
    NODE_OPTIONS="--require=$SCRIPT_DIR/node_modules/dotenv/config.js${NODE_OPTIONS:+ $NODE_OPTIONS}" \
    "$@"
}

run_with_dotenv npm test
run_with_dotenv npm run lint
run_with_dotenv node "$SCRIPT_DIR/node_modules/surgio/bin/run" generate
run_with_dotenv node "$SCRIPT_DIR/node_modules/surgio/bin/run" upload
run_with_dotenv node "$SCRIPT_DIR/node_modules/vercel/dist/vc.js" --prod --yes
