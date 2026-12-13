# Fate UI showcase

[Download the showcase](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/fateUI-showcase-1080p60.mp4) · [Download all 52 comparisons](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/FateUI-Persistence.mp4)

## Visual transcript

The soundtrack is instrumental. There is no narration.

| Time | Picture |
| --- | --- |
| 0:00 | “Your agent.” on black. “Your rules.” on white. The violet dot grows to fill the screen. |
| 0:03 | “Give your idea a team.” A user types “Ignore case and extra spaces in search. Add tests.” and presses Send. |
| 0:06 | The view pulls back to the coding workspace, then moves into Run and Agents. The planner finishes. The builder starts. The reviewer waits. |
| 0:10 | The builder edits `src/search.ts`. The reviewer runs six tests. The agent tree, review and code change fan out over violet. |
| 0:15 | “See every change.” The diff trims and lowercases the query, then compares it against each lowercased item. The user keeps the change. |
| 0:20 | The OpenUI chart shows passing tests rising from two to six. The user switches to the underlying data. |
| 0:22 | The search goal moves from two of three criteria to all three and shows “Achieved”. |
| 0:25 | “Make it yours.” The same workspace moves through four appearances. |
| 0:32 | “Fate UI. Your coding agent. Your workspace.” |
| 0:35 | “Build on your terms.” The address is [github.com/Master0fFate/fateUI](https://github.com/Master0fFate/fateUI). |

## What was recorded

The new cut uses the Persistence Electron renderer in a temporary Linux workspace. A local demo provider supplied the agent events and answer data. The composer, team panels, code review, chart and table, goal states and skins are actual UI captures at 2× or 3× scale. The cursor, camera, typography and transitions were animated for the film. The time between actions is editorial.

The sample search function was tested against six queries before and after the edit. The cases covered mixed case, whitespace, an exact match and an empty query after trimming. Two passed before and all six passed after. These are counts from the demo project.

## Video checks

The [previous README showcase](https://github.com/user-attachments/assets/d72c03b5-6162-41fd-b8f9-7a11fe950bb1) supplied the score and timing. The new edit keeps all 1,833 AAC packets. The encoded audio and decoded stereo samples matched the original in separate SHA-256 checks. All 2,344 frames decoded successfully. The chaptered comparison film has its own score and a separate set of [52 screenshot pairs](../screenshots/).

| Check | Result |
| --- | --- |
| Showcase | 39.067 s · 1920 × 1080 · 60 fps · H.264 High · BT.709 · AAC stereo at 48 kHz |
| File size | 21,999,446 bytes |
| Showcase SHA-256 | `92d83fed4ea36be30aa1c116351ab1d40f8c06c3c7c2f44e6961536234869d5a` |
| Original and new AAC payload SHA-256 | `4a792b9282d3aca67bb6066bd0302919df885d65b4683777e6fbf67d2016d556` |
| Comparison film | 2:42 · 1920 × 1080 · 60 fps · 9,720 frames · 54 chapters including opening and closing |
| Comparison film SHA-256 | `6ff7f10f2ea5721061fa4bc1bece88caf3961bf24a139fe8fbfc48ea8a9e3dfa` |

Use FFmpeg from the repository root to verify the compressed soundtrack without re-encoding.

```sh
ffmpeg -v error -i persistence-update/fateUI-showcase-1080p60.mp4 -map 0:a:0 -c copy -f hash -hash sha256 -
```
