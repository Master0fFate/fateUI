#!/usr/bin/env bash
# Linux. Run after building the production desktop in this checkout.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
for binary in node python3 git strace du; do command -v "$binary" >/dev/null; done
if [[ ! -x node_modules/.bin/playwright || ! -d dist/renderer ]]; then
  echo 'Install the frozen dependencies and build the production desktop first.' >&2
  exit 1
fi
turns=${1:-108}
backend=${2:-native-durable}
observer=${3:-events}
reply_delay_ms=${4:-0}
[[ "$reply_delay_ms" =~ ^(0|[1-9][0-9]{0,3}|10000)$ ]] || { echo 'Use a synthetic delay of 0–10000 ms.' >&2; exit 1; }
case "$observer" in
  poll|events) ;;
  *) echo 'Choose poll or events.' >&2; exit 1 ;;
esac
case "$backend" in
  native-durable) ;;
  legacy-json) [[ -f dist/cli/main.js ]] || { echo 'Run pnpm build:cli first.' >&2; exit 1; } ;;
  *) echo 'Choose native-durable or legacy-json.' >&2; exit 1 ;;
esac
[[ "$turns" =~ ^[1-9][0-9]{0,2}$ && "$turns" -le 360 ]] || { echo 'Use 1–360 turns.' >&2; exit 1; }
base=persistence-update/benchmarks
run=$(mktemp -d /tmp/fate-sustained.XXXXXXXX)
spec=$(mktemp tests/e2e/sustained-XXXXXXXX.spec.ts)
trap 'rm -f -- "$spec" "$run/test.trace"' EXIT
cp "$base/sustained.spec.ts.inc" "$spec"
mkdir "$run/home"
echo "Local report and screenshots in $run"
# The trace contains paths. Keep it private and discard it after aggregation.
display=()
if [[ -z "${DISPLAY:-}" ]]; then display=(xvfb-run -a); fi
env -i PATH="$PATH" HOME="$run/home" LC_ALL=C.UTF-8 DISPLAY="${DISPLAY:-}" XAUTHORITY="${XAUTHORITY:-}" \
  FATE_BENCH_DELAY_MS="$reply_delay_ms" \
  PI_OFFLINE=1 FATE_E2E_SOFTWARE_RENDERING=1 GIT_TERMINAL_PROMPT=0 FATE_BENCH_TURNS="$turns" FATE_BENCH_BACKEND="$backend" FATE_BENCH_OBSERVER="$observer" \
  "${display[@]}" strace -qq -f -ttt -yy -s 0 \
  -e trace=write,writev,pwrite64,pwritev,pwritev2,ftruncate,truncate,fsync,fdatasync,msync,copy_file_range,rename,renameat,renameat2 \
  -o "$run/test.trace" node_modules/.bin/playwright test --workers=1 --output="$run/screenshots" "$spec" \
  2>&1 | tee "$run/test.log"
python3 -B "$base/sustained.py" "$run/test" | tee "$run/report.json"
