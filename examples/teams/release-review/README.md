# Release review team

This example uses one manual team skill, two read-only user profiles and a separate review skill. Everything is Markdown. It contains no credentials or provider settings.

1. Open **Settings → AI settings → Skills & teams**. Open the **Agent profiles** folder. Copy the two Markdown files from [agents](agents) into that folder.
2. Open the **Skills** folder. Copy both directories from [skills](skills) there. Keep each `SKILL.md` inside its named folder. Check for name conflicts first.
3. In an idle trusted chat, run `/reload` or open a new chat. Choose **Read only** for the root if the whole session should be read-only.
4. Choose **Persistence** on the effort slider. Send `/skill:release-review Review CHANGELOG.md for the next release.`

The first reviewer checks the draft. The auditor verifies its claims against the source. The root reviews the results. The model decides how to execute the instructions and needs tool support to delegate. You can inspect actual launches in **Run**.

The team requests read-only delegation and strict verification on new Persistence objectives. Delegation **Off** stays off. Neither profile can write, and neither changes the root's permissions. Outside Persistence the two profiles keep their limits, while the team instructions run as an ordinary Pi skill.

To adapt this example, change the Markdown instructions, add a profile model such as `model: provider/model-id`, or narrow the allowed tools and skills. For an independent project-specific team use project profile selectors in the skill body. See [agent profiles](../../../docs/agent-orchestration.md#reusable-agent-profiles).
