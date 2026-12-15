#!/usr/bin/env bash
# Run from a full, dependency-installed clone. Source extraction and workload
# setup are outside the measured interval. Checkout data must use RAM.
set -euo pipefail
export LC_ALL=C
root=$(git rev-parse --show-toplevel)
cd "$root"
evidence="$root/persistence-update/benchmarks"
ref=$(git rev-parse --verify --end-of-options "${1:-HEAD}^{commit}")
test -f node_modules/vite/package.json || { echo "Install the pinned dependencies first." >&2; exit 1; }
test "$(stat -f -c %T /dev/shm)" = tmpfs || { echo "Use a Linux tmpfs at /dev/shm." >&2; exit 1; }
# Each tracked file consumes a block, a directory entry and an inode per
# checkout. Reserve headroom for the project, Git indexes and session files.
count=${FATE_BENCH_AGENTS:-60}
files=${FATE_BENCH_FILES:-9500}
[[ "$count" =~ ^[1-9][0-9]?$ && "$files" =~ ^[1-9][0-9]{0,3}$ && "$count" -le 60 && "$files" -le 9500 ]]
if (( $(stat -f -c '%a * %S' /dev/shm) < (count+1)*files*6144 + 268435456 || $(stat -f -c '%d' /dev/shm) < (count+1)*(files+200) )); then
  echo "Use a larger tmpfs or reduce FATE_BENCH_AGENTS and FATE_BENCH_FILES." >&2
  exit 1
fi
work=$(mktemp -d /dev/shm/fate-worktree-bench.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
# Load code from a trusted local revision only. Never check out a different
# ref in the user's working copy. Both heads use the installed lockfile.
git archive "$ref" package.json packages scripts src tsconfig.json | tar -xf - -C "$work"
ln -s "$root/node_modules" "$work/node_modules"
ln -s "$root/packages/openui/node_modules" "$work/packages/openui/node_modules"
cd "$work"
mkdir -p persistence-update/benchmarks
cp "$root/scripts/run-benchmark.mjs" "$root/scripts/isolated-environment.mjs" scripts/
cp "$evidence/agent-worktrees.ts" persistence-update/benchmarks/
export TMPDIR="$work" HOME="$work" XDG_CONFIG_HOME="$work/config" PI_OFFLINE=1
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
echo "Revision $ref"
node scripts/run-benchmark.mjs agent-worktrees
