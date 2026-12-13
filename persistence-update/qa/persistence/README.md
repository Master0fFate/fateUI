# Persistence in the desktop app

[Watch both slider treatments at 60 fps](effort.mp4) · [Activity during a run](activity.png) · [Usage and recovery](../../../docs/goalmax.md) · [Write measurements](../../benchmarks/persistence.md)

## What we exercised

| Workflow | Observed result |
| --- | --- |
| First project, keyboard only | End selected Persistence. Two steps back selected Max and X High. Selecting a model without reasoning preserved the objective and sent native effort off. |
| Stalled provider | The fixture deliberately returned the same answer four times. Exactly four requests, one user message and a visible Needs input state. The Activity capture shows this history and the subsequent request. |
| Fresh request in the same chat | Cancelling, changing to Orchard Spring and choosing Persistence created another goal at Max. Pause prevented another request while the in-flight response settled. |
| Real Pi SDK, fixture provider | A user-created shop-hours skill under Hyp3rc0d3 continued after the first answer, read the project file under Read only and completed against evidence. Reopening made no further provider calls. No paid provider was used for this check. |
| Existing paused work | The goal, task list and draft returned without automatic execution. |
| Long session | A simulated 40 hours included a delegated wait. Visible time advanced past 24 hours, stopped when inactive and caught up when the window returned. This uses a controlled clock. |
| Concurrent controls | Stop during admission, a second starter, late verification and failed publication cannot turn an unaccepted draft into a runnable goal. |
| Real SQLite | A fresh desktop selected Pi Durable. A process killed after a FULL commit preserved its acknowledged state. An uncommitted transaction rolled back. Existing stores keep their original selection. |
| Reduced motion | The full-width rail becomes static. The level remains legible without animation. |

## Personal skins

[Create a skin](skin-creator.png) · [Custom pack before](custom-skin-before.png) · [Same pack after](custom-skin-after.png)

A new [desktop test](../../../tests/e2e/skin-creator.spec.ts) caught a mismatch when applying a Default-based pack. In the first build the composer acquired a filled background, text shrank from 15 to 14 px and line height fell from 24 to 21 px. The two captures show the same Home draft in the same window. The fix made inherited styles follow the component base. The 1280 × 800 retest matched all five geometry and color checks. Dither, a custom 3.7-second wave, Static, operating-system reduced motion, reset, app reload and switching back to Default passed.

The filesystem test exports a design to a new folder, refuses to overwrite it and imports it into a clean profile. It also checks that no personal assets or operational settings enter the exported file. Both official presets and version 1 and 2 packs were exercised in Electron.

## Reproduce

Run the [Home and chat suite](../../../tests/e2e/home-models.spec.ts) and [provider suite](../../../tests/e2e/provider-hyp3rc0d3.spec.ts) against the production Electron build with the repository's Playwright setup. Focus with `-g 'Persistence|returning to a saved session'`. The tests use isolated application data. The provider test registers a local reply sequence and uses Pi's tool loop.

The [coordinator tests](../../../src/main/pi/goalmaxxing/GoalMaxCoordinator.test.ts) exercise progress, interruption, evidence, completion and explicit controls. The [state](../../../tests/v2/durableState.test.ts), [startup](../../../tests/v2/nativeStateComposition.test.ts) and [process termination](../../../tests/v2/durableStorage.test.ts) cases exercise live SQLite.

## Design references and limits

The [public Codex goal extension](https://github.com/openai/codex/tree/9596d6e4c133bab37753d10b1595fc7c8d772d38/codex-rs/ext/goal) describes how to return to the original objective, distinguish progress from repeated statements and require current evidence. Fate uses its own coordinator and [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable) state. It preserves the native model contract. The original brief remains available in bounded pages after a long context is compacted.

Reopening checks trust, access, workspace state and possible unfinished effects. An interrupted Persistence turn needs review. This avoids resending a write whose result the model may never have seen. Nothing runs with the app closed. A storage acknowledgement cannot prove that a third-party service completed a request. No test establishes tolerance of every hardware failure, correctness for every model or 40 hours of real provider availability.
