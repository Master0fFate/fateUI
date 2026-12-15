# Installer retry and restart

The packaged 3.0.1 beta downloaded the installer three times after a refused handoff, one retry and a restart into the same version. The packaged 3.0.2-beta candidate downloaded it once. That saved **460,001,334 bytes of installer transfers** in this sequence. Both builds checked the release checksum again after reopening.

| Linux x64, one run per build | Shipped 3.0.1 beta | 3.0.2-beta |
|---|---:|---:|
| Installer downloads through retry | 2 | 1 |
| Additional installer downloads on restart | 1 | 0 |
| Total installer payload | 690,002,001 B | 230,000,667 B |
| Staged installer files after restart | 2 | 1 |
| Staged installer bytes after restart | 460,001,334 B | 230,000,667 B |

The benchmark uses two packaged Electron executables, isolated profiles in Linux shared memory, and the real desktop IPC, installer stream and SHA-256 verifier. It simulates the GitHub metadata, an inert byte stream matching the [shipped AppImage size](../qa/3.0.1-beta/verified-build.json), and a file manager that refuses the first handoff. No installer is executed. Both handoff attempts go through native confirmation with an automated response in the isolated process.

These are application payload and file sizes. The results exclude HTTPS and metadata overhead, filesystem write amplification and physical drive wear. The restart deliberately keeps the older app version to check reuse. The separate [upgrade journey](../qa/3.0.2/README.md) checks cleanup once the installed version catches up.

## Reproduce

From the checkout with frozen dependencies installed, pass two trusted unpacked Linux executables. Use a standard user account and at least 690 MB of available space in `/dev/shm`.

```sh
xvfb-run -a node persistence-update/benchmarks/update-retry.cjs /path/to/old/fate-ui /path/to/new/fate-ui
```

[Measured values](update-retry.json) · [Benchmark](update-retry.cjs)
