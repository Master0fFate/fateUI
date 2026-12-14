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
| 0:22 | The model popover opens at Max. The pointer moves to Persistence and a blue pulse travels across the entire effort slider. |
| 0:25 | “Make it yours.” The same workspace moves through four appearances. |
| 0:32 | “Fate UI. Your coding agent. Your workspace.” |
| 0:35 | “Build on your terms.” The address is [github.com/Master0fFate/fateUI](https://github.com/Master0fFate/fateUI). |

## What was recorded

The new cut uses the Persistence Electron renderer in a temporary Linux workspace. A local demo provider supplied the agent events and answer data. The composer, team panels, code review, chart and table, effort slider and skins are actual UI captures at 2× or 3× scale. The effort animation uses frames from the running desktop. The cursor, camera, typography and transitions were animated for the film. The time between actions is editorial.

The sample search function was tested against six queries before and after the edit. The cases covered mixed case, whitespace, an exact match and an empty query after trimming. Two passed before and all six passed after. These are counts from the demo project.

## Comparison film

Each of the 52 pairs gets three seconds with its own chapter. The first and last chapters are the opening and credits. The comparison uses the original scored soundtrack. Historical screenshots show the earlier controls. The new frames include hunk Undo, the effort picker, a live Activity timer and recovery in a 320-pixel viewport. [Shot list](../shots.csv) · [Open the viewer locally](../index.html)

## Video checks

The [previous README showcase](https://github.com/user-attachments/assets/d72c03b5-6162-41fd-b8f9-7a11fe950bb1) supplied the score and timing. The new edit keeps all 1,833 AAC packets. The encoded audio and decoded stereo samples matched the original in separate SHA-256 checks. All 2,344 frames decoded successfully. The chaptered comparison film has its own score and a separate set of [52 screenshot pairs](../screenshots/). All 9,720 frames decoded. We checked 104 sample frames against the corresponding original PNGs and verified each chapter against the shot list.

| Check | Result |
| --- | --- |
| Showcase | 39.067 s · 1920 × 1080 · 60 fps · H.264 High · BT.709 · AAC stereo at 48 kHz |
| Showcase size | 21,447,896 bytes |
| Showcase SHA-256 | `44db77a5a25844da82c09050a6a4606514cadcece01bd114cd4f0614f0bcf816` |
| Original and new AAC payload SHA-256 | `4a792b9282d3aca67bb6066bd0302919df885d65b4683777e6fbf67d2016d556` |
| Comparison film | 2:42 · 1920 × 1080 · 60 fps · 9,720 frames · 54 chapters including opening and closing |
| Comparison film size | 52,072,926 bytes |
| Comparison film SHA-256 | `20f51c569c9131f41dee65cd5f2e896146d7e965d1618425b6037567315b3b59` |
| Comparison score AAC SHA-256 | `abdc7c54306886c144d14091050a301d06095e2c1b730e9f23c8e19ee1da62d4` |

Use FFmpeg from the repository root to verify the compressed soundtrack without re-encoding.

```sh
ffmpeg -v error -i persistence-update/fateUI-showcase-1080p60.mp4 -map 0:a:0 -c copy -f hash -hash sha256 -
```
