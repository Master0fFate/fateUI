import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSkillsFromDir } from '@earendil-works/pi-coding-agent';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { profileToolsForPermission, suggestedResourceName, userResourceInputSchema } from '../../shared/contracts/userResources';
import { discoverSubagentProfiles } from '../pi/SubagentProfiles';
import { childToolsForPermission } from '../pi/PiToolPolicy';
import { teamSkillDefaults } from '../pi/TeamSkillDefaults';
import { UserResourceService } from './UserResourceService';

let root: string;
let service: UserResourceService;
const skill = { kind: 'skill', name: 'shop-hours', description: 'Store: "East side" #42', instructions: 'Consult hours.md.', manual: true } as const;
const agent = { kind: 'agent', name: 'reviewer', description: 'Review opening hours.', instructions: 'Use only posted hours.', permission: 'read-only' } as const;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'fate-resources-')));
  service = new UserResourceService(root);
});
afterEach(() => fs.rm(root, { force: true, recursive: true, maxRetries: 3 }));

describe('user resource creation', () => {
  it('only lists on request, separates manual skills from teams and edits a portable team in place', async () => {
    expect(await service.list('skill')).toEqual({ names: [], limited: false });
    expect(await fs.readdir(root)).toEqual([]);
    await service.create(skill);
    await service.create(agent);
    await service.create({ ...agent, name: 'auditor' });
    const kind = 'team' as const;
    const team = { kind, name: 'release-review', description: 'Release notes.', instructions: 'Consult the team.\n\n---\nVerify.',
      team: { members: ['user/reviewer', 'user/auditor'], order: 'sequential', delegation: 'read-only', verification: 'strict' } as const };
    const resource = { ...team, team: { ...team.team, members: [...team.team.members] } };
    const file = await service.create(resource);
    expect(await service.list('team')).toEqual({ names: ['release-review'], limited: false });
    expect((await service.list('skill')).names).toEqual(['shop-hours']);
    expect((await service.list('agent')).names).toEqual(['auditor', 'reviewer']);
    const doc = await service.read(kind, team.name);
    expect(doc.resource).toEqual(resource);
    const changed = { ...resource, team: { ...resource.team, order: 'parallel' as const, verification: 'inherit' as const } };
    await service.update(changed, doc.revision);
    const next = await service.read(kind, team.name);
    expect(next.resource).toEqual(changed);
    expect(next.revision).not.toEqual(doc.revision);
    expect((await fs.readFile(file, 'utf8')).match(/Use these profiles/gu)).toHaveLength(1);
    expect(await fs.readdir(path.dirname(file))).toEqual(['SKILL.md']);
    expect(await teamSkillDefaults('/skill:release-review', [{ name: team.name, filePath: file, disableModelInvocation: true }],
      { agentStrategy: 'auto', verificationLevel: 'normal' })).toEqual({ agentStrategy: 'read-only', verificationLevel: 'normal' });
    await expect(service.update(resource, doc.revision)).rejects.toThrow('changed');
    await fs.unlink(path.join(root, 'agents', 'auditor.md'));
    await expect(service.update(resource, next.revision)).rejects.toThrow('profile changed');
    expect((await service.read(kind, team.name)).resource).toEqual(changed);
  });

  it('restores profile scope exactly and serializes conflicting editor saves', async () => {
    const profile = { ...agent, skills: [], tools: ['read' as const], model: 'offline/lab/alpha', thinkingLevel: 'xhigh' as const };
    const file = await service.create(profile);
    const saved = await service.read(agent.kind, agent.name);
    expect(saved.resource).toEqual(profile);
    expect(userResourceInputSchema.safeParse({ action: 'update', resource: profile }).success).toBe(false);
    expect(userResourceInputSchema.safeParse({ action: 'read', kind: 'agent', name: '../other' }).success).toBe(false);
    expect(userResourceInputSchema.safeParse({ action: 'update', ...saved, path: file }).success).toBe(false);
    const competing = await Promise.allSettled(['First', 'Second'].map((instructions) =>
      service.update({ ...profile, instructions }, saved.revision)));
    expect(competing.map((item) => item.status)).toEqual(['fulfilled', 'rejected']);
    expect((await service.read(agent.kind, agent.name)).resource).toEqual({ ...profile, instructions: 'First' });
    expect(await fs.readdir(path.dirname(file))).toEqual(['reviewer.md']);
  });

  it('keeps hand-edited Markdown and links outside the editor even with an old revision', async () => {
    const file = await service.create(skill);
    const saved = await service.read(skill.kind, skill.name);
    expect(saved.resource).toEqual(skill);
    const external = (await fs.readFile(file, 'utf8')).replace('description:', 'custom: keep-me\ndescription:');
    await fs.writeFile(file, external);
    expect((await service.list('skill')).names).toEqual([]);
    await expect(service.read(skill.kind, skill.name)).rejects.toThrow();
    await expect(service.update({ ...skill, manual: false }, saved.revision)).rejects.toThrow('changed');
    expect(await fs.readFile(file, 'utf8')).toEqual(external);
    const profile = await service.create(agent);
    const opened = await service.read('agent', agent.name);
    const linked = path.join(root, 'linked.md');
    await fs.link(profile, linked);
    await expect(service.update({ ...agent, instructions: 'Different' }, opened.revision)).rejects.toThrow('changed');
    expect(await fs.readFile(linked, 'utf8')).not.toContain('Different');
    expect((await service.list('agent')).names).toEqual([]);
  });

  it('creates portable Pi Markdown with a single manual-only skill and no sidecar', async () => {
    expect(suggestedResourceName('  Café • 2 HOURS ')).toBe('cafe-2-hours');
    const file = await service.create(skill);
    expect(file).toBe(path.join(root, 'skills', 'shop-hours', 'SKILL.md'));
    const loaded = loadSkillsFromDir({ dir: path.join(root, 'skills'), source: 'test' });
    expect(loaded.skills).toMatchObject([{ name: skill.name, description: skill.description, disableModelInvocation: true }]);
    expect(await fs.readdir(path.dirname(file))).toEqual(['SKILL.md']);
    expect(await fs.readFile(file, 'utf8')).toContain('\n---\n\nConsult hours.md.\n');
  });

  it('round-trips an agent profile through the actual discovery path and keeps explicit empty constraints', async () => {
    const file = await service.create({ ...agent, model: 'sample/lab/review', tools: ['read', 'read'], skills: [skill.name], thinkingLevel: 'max' });
    await service.create({ ...agent, name: 'planner', tools: [], skills: [], permission: 'inherit' });
    const profiles = await discoverSubagentProfiles(path.join(root, 'project'), root);
    expect(profiles.find((item) => item.selector === 'user/reviewer')).toMatchObject({
      systemPrompt: agent.instructions, modelReference: 'sample/lab/review', permission: 'read-only', skills: ['shop-hours'], tools: ['read'], thinkingLevel: 'max', filePath: file,
    });
    const planner = profiles.find((item) => item.selector === 'user/planner');
    expect(planner).toMatchObject({ tools: [], skills: [] });
    expect(planner?.permission).toBeUndefined();
    for (const limit of ['read-only', 'edit', 'inherit'] as const) {
      expect(profileToolsForPermission(limit)).toEqual(childToolsForPermission(limit === 'inherit' ? 'full-access' : limit));
    }
  });

  it('rejects invalid names, paths, metadata, keys and oversized documents before a write', async () => {
    for (const name of ['', '.', '..', '/../secret', '..\\secrets', 'bad.md', 'nul', 'com1', 'chat:', 'a-']) {
      await expect(service.create({ ...skill, name })).rejects.toThrow();
    }
    await expect(service.create({ ...skill, description: 'safe\n---\nname: injected' })).rejects.toThrow();
    await expect(service.create({ ...agent, instructions: '語'.repeat(26_000) })).rejects.toThrow('64 KiB');
    expect(userResourceInputSchema.safeParse({ action: 'open', kind: 'skill', path: '/secret' }).success).toBe(false);
    for (const extra of [{ permission: 'full-access' }, { skills: ['../secret'] }, { tools: ['shell'] }, { thinkingLevel: 'persistence' }, { path: '/x' }]) {
      expect(userResourceInputSchema.safeParse({ action: 'create', resource: { ...agent, ...extra } }).success).toBe(false);
    }
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('stores an ordered team as a portable, manual Pi skill and never relaxes saved Persistence policy', async () => {
    const team = {
      kind: 'team' as const, name: 'review-pair', description: 'Check the release.', instructions: 'Verify the draft.',
      team: { members: ['user/reviewer', 'user/auditor'], order: 'sequential' as const, verification: 'strict' as const, delegation: 'read-only' as const },
    };
    await service.create(agent);
    await expect(service.create(team)).rejects.toThrow('agent profile changed');
    await service.create({ ...agent, name: 'auditor' });
    expect(await service.profiles()).toEqual(['user/auditor', 'user/reviewer']);
    const file = await service.create(team);
    const original = await fs.readFile(file, 'utf8');
    expect(original).toContain('user/reviewer, user/auditor');
    expect(original).toContain('dependsOn and includeDependencyResults');
    expect(original).not.toContain(agent.instructions);
    const loaded = loadSkillsFromDir({ dir: path.join(root, 'skills'), source: 'test' });
    const direct = '/skill:review-pair';
    const normal = { agentStrategy: 'auto', verificationLevel: 'normal' } as const;
    expect(loaded.skills[0]?.disableModelInvocation).toBe(true);
    expect(await teamSkillDefaults(direct, loaded.skills, normal)).toEqual({ agentStrategy: 'read-only', verificationLevel: 'strict' });
    expect(await teamSkillDefaults('Run ' + direct + ' twice ' + direct, loaded.skills, { ...normal, agentStrategy: 'off' }))
      .toEqual({ agentStrategy: 'off', verificationLevel: 'strict' });
    expect(await teamSkillDefaults('Review a project', loaded.skills, normal)).toEqual(normal);
    expect(await teamSkillDefaults(direct + '-other', loaded.skills, normal)).toEqual(normal);
    await fs.writeFile(file, original.replace('read-only', 'full-access'));
    await expect(teamSkillDefaults(direct, loaded.skills, normal)).rejects.toThrow('Persistence settings');
    expect(normal.agentStrategy).toBe('auto');
  });

  it('loads the shipped release-review team through both Pi and the profile catalog', async () => {
    const dir = path.resolve('examples/teams/release-review');
    const profiles = await discoverSubagentProfiles(root, dir);
    const example = profiles.filter((entry) => entry.source === 'user');
    expect(example.map((entry) => entry.selector)).toEqual(['user/release-auditor', 'user/release-reviewer']);
    expect(example.every((entry) => entry.permission === 'read-only' && entry.tools?.includes('read'))).toBe(true);
    const { skills } = loadSkillsFromDir({ dir: path.join(dir, 'skills'), source: 'test' });
    expect(skills.map((item) => item.name).sort()).toEqual(['check-release-notes', 'release-review']);
    expect(await teamSkillDefaults('/skill:release-review Check CHANGELOG.md', skills, {
      agentStrategy: 'auto', verificationLevel: 'normal',
    })).toEqual({ agentStrategy: 'read-only', verificationLevel: 'strict' });
    const text = await fs.readFile(skills.find((item) => item.name === 'release-review')!.filePath, 'utf8');
    for (const profile of example) {
      expect(text).toContain(profile.selector);
      for (const name of profile.skills ?? []) expect(skills.some((item) => item.name === name && !item.disableModelInvocation)).toBe(true);
    }
  });

  it('respects frontmatter names and refuses to hide profiles beyond the discovery limit', async () => {
    const folder = await service.folder('agent');
    const original = await service.create(agent);
    await fs.rename(original, path.join(folder, 'hours.md'));
    await expect(service.create(agent)).rejects.toThrow('already taken');
    await Promise.all(Array.from({ length: 199 }, (_, i) => fs.writeFile(path.join(folder, 'test-' + i + '.md'), '')));
    await expect(service.create({ ...agent, name: 'zzz' })).rejects.toThrow('200 profiles');
    await expect(fs.stat(path.join(folder, 'zzz.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  for (const resource of [skill, agent]) {
    it('never overwrites a concurrent ' + resource.kind + ' or a subsequent edit', async () => {
      const results = await Promise.allSettled([service.create(resource), service.create({ ...resource, instructions: 'Other' })]);
      const successes = results.filter((result) => result.status === 'fulfilled');
      expect(successes).toHaveLength(1);
      const file = successes[0]!.value;
      expect((await fs.readFile(file, 'utf8')).trimEnd().endsWith(results[0]!.status === 'fulfilled' ? resource.instructions : 'Other')).toBe(true);
      await fs.writeFile(file, 'user edit');
      await expect(service.create(resource)).rejects.toThrow('already taken');
      expect(await fs.readFile(file, 'utf8')).toBe('user edit');
    });
    it('will not create or open a redirected ' + resource.kind + ' folder', async () => {
      const target = path.join(root, 'other');
      await fs.mkdir(target);
      await fs.symlink(target, path.join(root, resource.kind + 's'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(service.folder(resource.kind)).rejects.toThrow();
      await expect(service.create(resource)).rejects.toThrow();
      expect(await fs.readdir(target)).toEqual([]);
    });
  }
});
