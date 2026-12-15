#!/usr/bin/env bash
# Requires the frozen checkout's dependencies. Contacts only models.dev.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
node scripts/run-benchmark.mjs models-dev
