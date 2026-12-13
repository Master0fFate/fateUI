# Changelog

## Unreleased

### Storage and recovery

- Automatic shell logs now keep up to **16 MiB per command**. Larger results retain the beginning, an omitted-byte count and the latest output. Redirect output to a file if you need the full log.
- Crash recovery skips file replacements when only the event cursor or timestamp changes. In the [Linux disk tests](persistence-update/benchmarks/disk-writes.md), ten 8-byte updates after a 200 KiB burst added exactly 80 log bytes. Recovery writes across the command fell from 14 to 2.
- Added idle checks for the desktop and web host. The Linux runs recorded zero writes to Fate UI data files while idle. Chromium still wrote to its own profile.
- Full usage and file-change histories now trim the oldest records in batches. This leaves slightly less history for Usage and Rewind. Adding 32 records to each full history wrote **96.9% fewer bytes** in the benchmark.

### Workspace

- Home keeps your draft through folder selection, provider setup and cancelled approvals. The composer uses aligned outline icons and drops the redundant mark beside the model name.
- Find messages in the current chat with **Ctrl+F** or **⌘F**. Expand files and diffs without losing your review notes or draft.
- Reverting a file or rejecting a hunk now asks for confirmation. Worktree removal checks for local changes before deleting files.
- Repeat search time across 640 generated chats fell from 396 ms to 21 ms in the [session benchmark](persistence-update/benchmarks/performance.html).

### Pi and web hosts

- Updated the Pi coding agent, Pi AI, Pi Durable and Chord from 1.5.0 to 1.10.0. **Stop the host and back up its profile before upgrading.** Pi Durable upgrades writable databases to schema 3. Older builds require the pre-upgrade backup. See the [upgrade guide](docs/sdk-compatibility.md#upgrading-from-pi-15-to-110).
- Fixed new Pi sessions failing to load in the browser or appearing signed out after claiming control. Conversation IDs now accept both UUIDv4 and UUIDv7.

[QA results](persistence-update/qa/storage.md) · [52 before-and-after comparisons](persistence-update/README.md) · [Previous release notes](.github/release-notes/)
