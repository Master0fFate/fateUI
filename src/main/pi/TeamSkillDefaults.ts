import { parseFrontmatter } from '@earendil-works/pi-coding-agent';
import type { PersistenceDefaults } from '../../shared/contracts/goalmaxxing';
import { teamPersistenceSchema } from '../../shared/contracts/userResources';
import { MAX_PRELOADED_SKILL_BYTES, readSkill } from './SkillFiles';

type ManualSkill = { name: string; filePath: string; disableModelInvocation: boolean };

/** Read policy only for manual resources explicitly selected by the user.
 * A team can narrow the saved defaults, never authorize more delegation. */
export async function teamSkillDefaults(text: string, skills: readonly ManualSkill[], defaults: PersistenceDefaults) {
  const available = new Map(skills.filter((skill) => skill.disableModelInvocation).map((skill) => [skill.name, skill]));
  const result = { ...defaults };
  let size = 0;
  let count = 0;
  for (const match of text.matchAll(/(?:^|\s)\/skill:([^\s/]+)(?=\s|$)/gu)) {
    const name = match[1]!;
    const skill = available.get(name);
    if (!skill) continue;
    available.delete(name);
    if (++count > 64) throw new Error('Tag up to 64 skills per message.');
    const content = await readSkill(skill);
    size += Buffer.byteLength(content);
    if (size > MAX_PRELOADED_SKILL_BYTES) throw new Error('Tagged skills together exceed the 1 MiB preload limit.');
    const { frontmatter } = parseFrontmatter<Record<string, unknown>>(content);
    if (!Object.hasOwn(frontmatter, 'fate-persistence')) continue;
    const parsed = teamPersistenceSchema.safeParse(frontmatter['fate-persistence']);
    if (!parsed.success || frontmatter['disable-model-invocation'] !== true || frontmatter.name !== name) {
      throw new Error('Check the Persistence settings in ' + name + '/SKILL.md before starting.');
    }
    if (parsed.data.delegation === 'read-only' && result.agentStrategy === 'auto') result.agentStrategy = 'read-only';
    if (parsed.data.verification === 'strict') result.verificationLevel = 'strict';
  }
  return result;
}
