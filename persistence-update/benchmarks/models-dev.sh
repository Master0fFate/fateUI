#!/usr/bin/env bash
# Requires the frozen checkout's dependencies. Contacts only models.dev.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
spec=$(mktemp src/main/pi/modelsdev/public-XXXXXXXX.test.ts)
trap 'rm -f -- "$spec"' EXIT
cp persistence-update/benchmarks/models-dev.test.ts.inc "$spec"
node node_modules/vitest/vitest.mjs run --silent=false --maxWorkers=1 "$spec"
