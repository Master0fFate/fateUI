import { z } from 'zod';
import type { AgentSession, SessionManager } from '@earendil-works/pi-coding-agent';
import { assertSkillTools, resolveChildSkills } from './SubagentSkills';
import type { ChildSessionInput } from './SubagentSessionFactory';

// Child context belongs to its private Pi transcript. Keep it out of root
// checkpoints, client views and the model's ordinary message history.
const entryName = 'fate-child-context-v1';
const skillName = z.string().min(1).max(64);
const bindingSchema = z.object({
  team: z.string().min(1).max(160), node: z.string().min(1).max(160),
  mode: z.enum(['all', 'selected', 'none']),
  scope: z.array(skillName).max(64).optional(),
  selected: z.array(z.object({ name: skillName, digest: z.string().regex(/^[0-9a-f]{64}$/u) }).strict()).max(64),
  preload: z.boolean(),
  profile: z.string().max(64 * 1024).optional(),
  instructions: z.string().max(200_000).optional(),
}).strict();

const scopes = new WeakMap<AgentSession, readonly string[]>();

/** Undefined inherits the root catalog. An empty array grants no discovery. */
export function parentSkillScope(parent: AgentSession): readonly string[] | undefined {
  return scopes.get(parent);
}

export function recordChildScope(session: AgentSession, input: ChildSessionInput): void {
  const names = input.skillMode === 'none' ? [] : input.skillMode === 'selected'
    ? input.selectedSkills.map((skill) => skill.name) : input.parentSkillNames;
  if (names) scopes.set(session, names);
}

export async function bindChildContext(input: ChildSessionInput, manager: SessionManager): Promise<ChildSessionInput> {
  const { teamId, nodeId } = input.teamIdentity ?? {};
  if (!teamId || !nodeId) return input;
  if (!input.sessionFile) {
    // One entry before the first turn. Never persist SKILL.md bodies or
    // file paths. The current root must approve every skill again on reopen.
    const data = bindingSchema.parse({
      team: teamId, node: nodeId, mode: input.skillMode,
      scope: input.skillMode === 'all' ? input.parentSkillNames : undefined,
      selected: input.selectedSkills.map(({ name, digest }) => ({ name, digest })),
      preload: input.selectedSkills.some((skill) => skill.content !== undefined),
      profile: input.profileSystemPrompt || undefined, instructions: input.instructions,
    });
    manager.appendCustomEntry(entryName, data);
    return input;
  }

  const saved = manager.getEntries().find((entry) => entry.type === 'custom' && entry.customType === entryName);
  if (!saved || saved.type !== 'custom') {
    // Older versions didn't persist a skill boundary. In particular a
    // grandchild must never acquire the root's full library on cold restart.
    return { ...input, skillMode: 'none', selectedSkills: [] };
  }
  const parsed = bindingSchema.safeParse(saved.data);
  if (!parsed.success || parsed.data.team !== teamId || parsed.data.node !== nodeId) {
    throw new Error('This child session has an invalid or mismatched context. Start a fresh agent.');
  }
  const { mode, selected, scope, profile, instructions, preload } = parsed.data;
  const approvedSkills = (input.approvedSkills ?? []).filter((skill) => !scope || scope.includes(skill.name));
  const selectedSkills = await resolveChildSkills(approvedSkills, selected.map((record) => record.name), mode, preload);
  if (selected.some((record, index) => selectedSkills[index]?.digest !== record.digest)) {
    throw new Error('A selected skill changed since the agent was created. Review it and start a fresh agent.');
  }
  assertSkillTools(selectedSkills, input.toolNames);
  return {
    ...input, skillMode: mode, selectedSkills, approvedSkills, parentSkillNames: scope,
    profileSystemPrompt: profile ?? '', ...(instructions !== undefined ? { instructions } : {}),
  };
}
