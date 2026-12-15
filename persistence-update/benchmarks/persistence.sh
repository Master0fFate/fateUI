#!/usr/bin/env bash
# Run in a checkout with the matching frozen dependencies and a Linux /proc mount.
set -euo pipefail
case "${1:-writes}" in
  writes) workload=persistence ;;
  checkpoints) workload=checkpoints ;;
  reads) workload=persistence-reads ;;
  *) printf 'Usage: %s [writes|checkpoints|reads]\n' "$0" >&2; exit 2 ;;
esac
here=$(cd -- "$(dirname -- "$0")" && pwd)
cd "$(git rev-parse --show-toplevel)"
node "$here/../../scripts/run-benchmark.mjs" "$workload"
