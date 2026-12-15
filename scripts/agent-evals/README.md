# Agent workflow evidence

The Playwright journeys run through the desktop bridge and the production provider protocol. They cover session recovery, routing, scoped learning and user-created resources. From a checkout with frozen dependencies, run the desktop suite once with `pnpm test`. The corresponding journeys live in [tests/e2e](../../tests/e2e/).

| Workflow | Evidence |
| --- | --- |
| Project learning | [Consent, approval and a new session](../../tests/e2e/learning.spec.ts) |
| Provider and Persistence | [Authentication, model selection, real files, completion and restart](../../tests/e2e/provider-hyp3rc0d3.spec.ts) |
| Project and session boundaries | [Opening, switching and retaining sessions](../../tests/e2e/pi-desktop.spec.ts) |
| Model catalog | [Home and project model choices](../../tests/e2e/home-models.spec.ts) |
| Authoring | [Settings editors](../../tests/e2e/settings-editors.spec.ts) and [skins](../../tests/e2e/skin-creator.spec.ts) |

These checks use controlled provider responses. A pass establishes the observed application behavior. It cannot measure a live model’s quality or cost.

## Historical learning reports

For existing version 1 learning grades, `node scripts/agent-evals/learning-report.mjs grade.json metadata.json new-result.json` imports a grade with externally supplied run metadata. The tool checks the input shape and refuses to overwrite the result. It does not contact a provider. The old standalone component grader has been retired.
