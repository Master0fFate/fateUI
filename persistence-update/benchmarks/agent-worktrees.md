# 60 agents in one Git project

[Interactive chart](agent-worktrees.html) · [Raw runs](agent-worktrees.json) · [Cleanup and recovery checks](../qa/agent-worktrees.md) · [Reproduction script](agent-worktrees.sh)

**The new default created zero extra checkout files.** The previous default left **570,060 files** in the project after the agents finished and even after the session's agent storage was deleted. Strict isolation created the same 60 working copies, then removed all of them after handoff. A separate test skipped handoff and removed all 60 at session deletion.

![Extra worktrees remaining after the parent replies](agent-worktrees.png)

## What changed

Shared agents use the parent's checkout. Writers take turns there. Choose isolation for independent parallel edits. Existing saved preferences survive the upgrade. In an isolated checkout, the parent reviews changes and integrates intended work into its active branch. Cleanup requires proof that work is safe to remove. A stopped agent alone provides no such proof.

| Count after handoff | Previous default | Shared default | Strict isolation |
| --- | ---: | ---: | ---: |
| Extra registered worktrees | 60 | 0 | 0 |
| Extra regular files | 570,060 | 0 | 0 |
| Logical bytes in those files | 291,848,520 | 0 | 0 |
| Child agents in the roster | 60 | 0 | 0 |
| Parent session file in bytes | 4,800,921 | 99,368 | 99,368 |

| Lifecycle measurement | Previous default | Shared default | Strict isolation | Strict, delete before handoff |
| --- | ---: | ---: | ---: | ---: |
| Start through 60 delivered reports | 48.672 s | 2.985 s | 47.671 s | 44.875 s |
| Retire after handoff | Unavailable | 47 ms | 24.717 s | Skipped |
| Delete agent storage | 573 ms | 4 ms | 3 ms | 27.246 s |
| Extra files after deletion | 570,060 | 0 | 0 | 0 |
| Team checkpoints | 423 | 304 | 304 | 303 |
| Bytes sent by the checkpoint writer | 73,715,625 | 8,835,546 | 9,423,921 | 9,460,136 |

Each default column shows the median of three runs for each measurement. Each isolation case ran once. Sharing a checkout reduced time through delivery by **16.3×** and checkpoint writes by **88.0%** in this workload. The session file after handoff was **97.9% smaller**. Clean isolated checkouts still cost time and writes to create and remove. They can be worthwhile when edits need to run in parallel.

## What was measured

- The [earlier revision](https://github.com/Master0fFate/fateUI/commit/5b6144ed23a18754764ca18d2de3caa5e5cf1e79) and [cleanup revision](https://github.com/Master0fFate/fateUI/commit/da67f1ed23d5be05cd0115b713c99276cb78296f) used the same [test body](agent-worktrees.ts), project and installed dependencies. The fixture launched 60 agents in sequence, 40 read-only and 20 with editing permission. Each delivered one successful scripted answer. No agent made an edit. Separate [Git tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts) cover actual edits, partial integrations and conflicts.
- The coordinator, Git operations, Pi session manager and checkpoint writer ran locally. A short stand-in supplied model output. Each run checked all 60 final answers, counted live child records, queried Git registrations and measured every regular file under `.fate/worktrees`. Each checkout had 9,500 tracked 512-byte files plus a Git pointer. The original checkout, common Git database and filesystem metadata are excluded from the file count.
- The benchmark calls the same retirement method as a settled parent turn. The earlier revision lacked that method. Deletion measures `deleteRootStorage` before the outer session service unlinks the parent chat. The saved-session tests separately cover loaded and unloaded state, nested checkouts, inactive conversation forks and selective preservation of unrelated sessions.
- Team writes are cumulative Linux `/proc/self/io` **wchar** deltas around synchronous checkpoint persistence, including compaction. These count bytes submitted by the Node process. Git subprocess I/O, device write amplification, SSD wear, model latency, inventory, fixture setup and teardown are outside the measurement.
- Debian 13 x86-64, four-CPU quota, 32 GiB memory limit, Node 24.22.3, Vitest 4.1.12. The app used Git 2.47.3 and the fixture used Git 2.56.1. All disposable checkouts lived in a Linux memory filesystem to avoid writing hundreds of thousands of files to a drive.

## Reproduce

From a trusted full clone with the pinned dependencies installed, run the following in Bash on Linux. The script checks available space and inodes on `/dev/shm`, creates a temporary repository there and cleans up after itself. The baseline intentionally retains its checkouts until test teardown.

```bash
bench=persistence-update/benchmarks/agent-worktrees.sh
before=5b6144ed23a18754764ca18d2de3caa5e5cf1e79
after=da67f1ed23d5be05cd0115b713c99276cb78296f
bash "$bench" "$before"
bash "$bench" "$after"
FATE_BENCH_MODE=strict bash "$bench" "$after"
FATE_BENCH_MODE=strict FATE_BENCH_DELETE=1 bash "$bench" "$after"
```

Look for `FATE_TREE_RESULT`. Repeat each default three times for medians. On a smaller machine set `FATE_BENCH_AGENTS=6` and `FATE_BENCH_FILES=500` for a reduced test.
