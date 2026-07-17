#!/bin/bash

set -e
set -o pipefail

set -a
. ./.env
set +a

npm test
npm run lint
npx surgio generate
