#!/usr/bin/env bash
# Frozen checkout. Two public Pi providers only. No account or model calls.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
spec=$(mktemp src/main/pi/public-XXXXXXXX.test.ts)
trap 'rm -f -- "$spec"' EXIT
cp persistence-update/benchmarks/pi-catalog.test.ts.inc "$spec"
node node_modules/vitest/vitest.mjs run --silent=false --maxWorkers=1 "$spec"
