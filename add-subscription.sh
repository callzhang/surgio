#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || -z "${1:-}" ]]; then
  echo 'Usage: ./add-subscription.sh "https://example.com/subscribe?token=..."'
  exit 1
fi

subscription_url="$1"
result="$(SUBSCRIPTION_URL="$subscription_url" node scripts/add-subscription.js)"
status="$(node -e "const r = JSON.parse(process.argv[1]); console.log(r.status)" "$result")"
provider_name="$(node -e "const r = JSON.parse(process.argv[1]); console.log(r.providerName)" "$result")"

echo "Subscription provider: ${provider_name}"
if [[ "$status" == "existing" ]]; then
  echo "Subscription already exists. Nothing changed."
  exit 0
fi

echo "Generating and uploading..."
./update.sh
