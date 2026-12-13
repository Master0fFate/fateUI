import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type AgentSession, ModelRuntime, SessionManager, loadSkillsFromDir } from '@earendil-works/pi-coding-agent';
import { createSdkChildSession, type ChildSessionInput } from './SubagentSessionFactory';
import { parentSkillScope } from './ChildSessionBinding';
import { resolveChildSkills } from './SubagentSkills';

let root: string;
const sessions: AgentSession[] = [];
async function writeSkill(name: string, text: string, extra = '') {
  await fs.mkdir(path.join(root, 'skills', name), { recursive: true });
  await fs.writeFile(path.join(root, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Check ${name}.\n${extra}---\n${text}`);
}
const approved = () => loadSkillsFromDir({ dir: path.join(root, 'skills'), source: 'test' }).skills;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-child-binding-'));
  await writeSkill('review', 'CHECK_EACH_CONDITION', 'required-tools: read\n');
  await writeSkill('audit', 'AUDIT_TOOL');
  await writeSkill('manual', 'USER_ONLY', 'disable-model-invocation: true\n');
});
afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

async function start(input: ChildSessionInput) {
  const session = await createSdkChildSession(input);
  sessions.push(session);
  if (!input.sessionFile) session.sessionManager.appendMessage({ role: 'user', content: 'Review', timestamp: Date.now() });
  return session;
}

async function options(): Promise<ChildSessionInput> {
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(root, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  return {
    projectPath: root, agentDir: path.join(root, 'agent'), approvedSkills: approved(), modelRuntime, model: modelRuntime.getModels()[0]!,
    teamIdentity: { teamId: 'team-one', nodeId: 'reader', depth: 1, maxDepth: 16, path: '/root/reader', parentPath: '/root' },
    thinkingLevel: 'off', permissionLevel: 'read-only', agentName: 'reader', profileSystemPrompt: '',
    toolNames: ['read'], skillMode: 'all', selectedSkills: [], sessionDirectory: path.join(root, 'private'),
  };
}

describe('private child context', () => {
  it('restores a reviewer and its nested skill boundary with no duplicate binding or copied skill file', async () => {
    const input = await options();
    const reader = await start({
      ...input, skillMode: 'selected', selectedSkills: await resolveChildSkills(approved(), ['review'], 'selected', true),
      profileSystemPrompt: 'READ_THE_CHECKLIST', instructions: 'Only use the primary source.',
    });
    const nested: ChildSessionInput = {
      ...input, teamIdentity: { ...input.teamIdentity!, nodeId: 'child', path: '/root/reader/child', parentPath: '/root/reader', depth: 2 },
      agentName: 'direct', sessionDirectory: path.join(root, 'nested'),
    };
    const child = await start({
      ...nested, approvedSkills: reader.resourceLoader.getSkills().skills,
      parentSkillNames: parentSkillScope(reader),
    });
    const readerFile = reader.sessionFile!;
    const childFile = child.sessionFile!;
    expect(await fs.readFile(readerFile, 'utf8')).not.toContain('CHECK_EACH_CONDITION');
    const before = await fs.readFile(readerFile, 'utf8');
    for (const session of sessions.splice(0)) session.dispose();
    const restored = await start({ ...input, sessionFile: readerFile });
    const grandchild = await start({ ...nested, sessionFile: childFile });
    expect(restored.systemPrompt).toContain('READ_THE_CHECKLIST');
    expect(restored.systemPrompt).toContain('Only use the primary source.');
    expect(restored.systemPrompt).toContain('CHECK_EACH_CONDITION');
    for (const session of [restored, grandchild]) {
      expect(session.resourceLoader.getSkills().skills.map((item) => item.name)).toEqual(['review']);
      expect(parentSkillScope(session)).toEqual(['review']);
      expect(session.systemPrompt).not.toContain('AUDIT_TOOL');
    }
    expect(await fs.readFile(readerFile, 'utf8')).toBe(before);
    await expect(start({ ...input, sessionFile: readerFile, toolNames: [] })).rejects.toThrow('requires child tools');
    await expect(start({ ...input, sessionFile: readerFile, approvedSkills: [] })).rejects.toThrow('not available');
    await expect(start({ ...nested, sessionFile: readerFile })).rejects.toThrow('mismatched');
    await writeSkill('review', 'CHANGED_ON_DISK');
    await expect(start({ ...input, sessionFile: readerFile })).rejects.toThrow('skill changed');
  });

  it('keeps skills disabled after restart and on older private transcripts with no recorded scope', async () => {
    const input = await options();
    const disabled = await start({ ...input, skillMode: 'none' });
    const legacy = SessionManager.create(root, path.join(root, 'older'));
    legacy.appendMessage({ role: 'user', content: 'previous task', timestamp: Date.now() });
    const file = disabled.sessionFile!;
    disabled.dispose();
    sessions.pop();
    for (const sessionFile of [file, legacy.getSessionFile()!]) {
      const session = await start({ ...input, sessionFile });
      expect(session.resourceLoader.getSkills().skills).toEqual([]);
      expect(parentSkillScope(session)).toEqual([]);
    }
    await expect(resolveChildSkills(approved(), ['manual'], 'selected', true)).rejects.toThrow('explicit user invocation');
  });
});
