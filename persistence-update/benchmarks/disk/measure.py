#!/usr/bin/env python3
"""Measure a local Linux build from the root of a Fate UI checkout."""
import argparse
import collections
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from write_summary import read_run, writes

HERE = Path(__file__).resolve().parent
TRACE = (
    "write,writev,pwrite64,pwritev,pwritev2,truncate,ftruncate,fsync,fdatasync,"
    "msync,copy_file_range,sendfile,rename,renameat,renameat2"
)
DESKTOP = {
    "stream-native": ["native-durable", "stream", "10", "200"],
    "stream-legacy": ["legacy-json", "stream", "8", "200"],
    "long-native": ["native-durable", "stream", "30", "8192"],
    "long-legacy": ["legacy-json", "stream", "30", "8192"],
    "large-line": ["legacy-json", "stream", "5", "250880"],
    "large-line-native": ["native-durable", "stream", "5", "250880"],
    "small-native": ["native-durable", "stream", "5", "8"],
    "terminal-native": ["native-durable", "pty", "8", "200"],
    "small": ["legacy-json", "stream", "5", "8"],
    "medium": ["legacy-json", "stream", "5", "2048"],
    "terminal": ["legacy-json", "pty", "8", "200"],
    "idle-legacy": ["legacy-json", "idle"],
    "idle-native": ["native-durable", "idle"],
    "home": ["legacy-json", "home"],
}
WEB = {
    "chat-native": ["native-durable", "chat", "10"],
    "chat-legacy": ["legacy-json", "chat", "10"],
    "web-observer": ["legacy-json", "observer", "150"],
    "web-controller": ["native-durable", "controller", "150"],
}


def ledger_totals(stem):
    with open(stem + ".log") as source:
        rows = [json.loads(line) for line in source if line.startswith('{"name"')]
    totals = collections.Counter()
    with open(stem + ".trace") as source:
        for _, name, op, size in writes(source):
            if "fate-ledger-probe-" in name and ".jsonl" in name and "write" in op:
                totals["usage" if "/usage/" in name else "attestations"] += size
    assert {row["name"] for row in rows} == {"usage", "attestations"}
    for row in rows:
        row["tracedBytes"] = totals[row["name"]] - row["initialBytes"]
        assert row["tracedBytes"] == row["bytes"]
    return rows


def check(case, row):
    if case == "ledgers":
        assert all(r["replacements"] == 1 for r in row), row
        return
    groups = row["fileGroups"]
    if row["scenario"] == "web-chat":
        assert not row["bytesDuringTicks"], row["bytesDuringTicks"]
        assert row["savedReplyBytes"] == row["generatedBytes"]
        return
    if case in WEB or row["scenario"] in ("home", "idle", "pty"):
        unexpected = [key for key in groups if key.split("/")[0] not in ("profile", "Chromium-temp")]
        assert not unexpected, unexpected
    if case in ("large-line", "large-line-native"):
        assert row["partial"] and groups["pi-bash"]["bytes"] <= 16 * 1024 * 1024
    if case in ("stream-native", "stream-legacy", "medium", "long-native", "long-legacy"):
        ticks = row["bytesDuringTicks"]
        assert ticks["pi-bash"] == 8 * row["seconds"]
        assert not any(key.startswith(("data/", "agent/")) for key in ticks), ticks
    if case in ("small", "small-native", "terminal", "terminal-native"):
        assert "pi-bash" not in groups


def measure(case, args):
    if case == "ledgers":
        command = ["node", str(HERE / "ledger.cjs")]
    elif case in WEB:
        command = ["node", str(HERE / "web.cjs"), str(args.cli.resolve()), *WEB[case]]
    else:
        command = ["node", str(HERE / "desktop.cjs"), str(args.desktop.resolve()), *DESKTOP[case]]
        if DESKTOP[case][1] in ("idle", "home"):
            command.append(str(args.idle or (120 if args.before else 300)))

    with tempfile.TemporaryDirectory(prefix="fate-io-") as root:
        env = {k: os.environ[k] for k in ("PATH", "DISPLAY", "XAUTHORITY", "LANG", "LC_ALL") if k in os.environ}
        env.update(HOME=root, TMPDIR=root, PI_OFFLINE="1", GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0")
        stem = str(Path(root) / case)
        trace = ["strace", "-f", "-qq", "-ttt", "-yy", "-s", "0", "-e", "trace=" + TRACE, "-o", stem + ".trace"]
        with open(stem + ".log", "w") as log:
            subprocess.run([*trace, *command], env=env, stdout=log, check=True)
        result = ledger_totals(stem) if case == "ledgers" else read_run(stem)
        if not args.before:
            check(case, result)
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", action="append", choices=["ledgers", *DESKTOP, *WEB])
    parser.add_argument("--desktop", type=Path, default=Path("release/linux-unpacked/fate-ui"))
    parser.add_argument("--cli", type=Path, default=Path("dist/cli/main.js"))
    parser.add_argument("--before", action="store_true", help="Allow the older capture and retention behavior.")
    parser.add_argument("--idle", type=int, help="Override the desktop idle sample count, 1 to 600.")
    args = parser.parse_args()
    if not __debug__ or sys.platform != "linux" or not Path("package.json").is_file():
        parser.error("Use normal Python on Linux from the checkout root.")
    if args.idle is not None and not 1 <= args.idle <= 600:
        parser.error("Choose 1 to 600 seconds.")
    cases = args.case or ["ledgers", *(case for case in DESKTOP if case != "home")]
    if not args.case and not args.before:
        cases += WEB
    if any(case in DESKTOP for case in cases) and (not args.desktop.is_file() or not os.getenv("DISPLAY")):
        parser.error("Desktop cases need a packaged build and a local display. Try xvfb-run -a.")
    if any(case in WEB for case in cases) and not args.cli.is_file():
        parser.error("Build the web client and CLI first.")
    os.umask(0o077)
    results = {}
    for case in cases:
        print(case, file=sys.stderr, flush=True)
        results[case] = measure(case, args)
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
