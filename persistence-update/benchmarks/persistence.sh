#!/usr/bin/env bash
# Run in a checkout with the matching frozen dependencies and a Linux /proc mount.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
spec=$(mktemp tests/v2/persistence-XXXXXXXX.test.ts)
trap 'rm -f -- "$spec"' EXIT
sed '/^describe(/,$d' tests/v2/durableState.test.ts > "$spec"
cat "$(dirname "$0")/persistence.test.ts.inc" >> "$spec"
node scripts/run-v2-tests.mjs "$spec" --maxWorkers=1
