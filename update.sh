#!/bin/bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ ! -f "$SCRIPT_DIR/.env" ]]; then
  echo "Missing $SCRIPT_DIR/.env. Copy .env.example to .env and fill required secrets." >&2
  exit 1
fi

set -a
. "$SCRIPT_DIR/.env"
set +a

cd "$SCRIPT_DIR"

npm test
npm run lint
npx surgio generate
