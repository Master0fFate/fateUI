#!/usr/bin/env bash
# Frozen checkout. Two public Pi providers only. No account or model calls.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
node scripts/run-benchmark.mjs pi-catalog
