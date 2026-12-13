import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionManager, type AgentSession } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it } from 'vitest';
import { PiSessionRepository, projectSessionDirectory } from '../PiSessionRepository';
import { readSessionSnapshot } from '../SessionSnapshotReader';
import { AgentTeamCoordinator } from './AgentTeamCoordinator';
import { addEnvelope, createTeamRuntime, ledgerSnapshot, projectTeam } from './AgentTeamStore';
import { packCheckpoint, packedTeamBytes, unpackTeam } from './TeamCheckpointCodec';
import { persistTeamCheckpoint } from './TeamCheckpoints';

const roots: string[] = [];
const model = { provider: 'test', id: 'm', name: 'Model', reasoning: false, contextWindow: 16_384 };
async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'fate-checkpoint-')));
  roots.push(root);
  const sessions = path.join(root, 'sessions');
  const directory = projectSessionDirectory(root, sessions);
  const manager = SessionManager.create(root, directory);
  manager.appendMessage({ role: 'user', content: 'Test agent storage', timestamp: 1000 });
  const sessionId = manager.getSessionId();
  const team = createTeamRuntime(sessionId, root, model, 'high', 'edit', { now: 10 });
  const node = team.state.rootNodeId;
  addEnvelope(team, { kind: 'MESSAGE', authorNodeId: node, recipientNodeId: node, content: '€₿'.repeat(2_000), triggerTurn: false }).state = 'consumed';
  return { root, directory, sessions, manager, sessionId, team, file: manager.getSessionFile()!, node };
}
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { force: true, recursive: true, maxRetries: 3 });
});

describe('Agent Team checkpoint storage', () => {
  it('round-trips UTF-8, bounds expansions and rejects damaged payloads while reading older events', async () => {
    const { team } = await fixture();
    const event = ledgerSnapshot(team, 'test');
    const packed = packCheckpoint(event);
    const value = packed.payload.team as { encoding: string; data: string; bytes: number };
    expect(value.encoding).toBe('fate-team-zlib-v1');
    expect(packedTeamBytes(value)).toBe(Buffer.byteLength(JSON.stringify(event.payload.team)));
    expect(unpackTeam(value)).toEqual(event.payload.team);
    expect(unpackTeam(event.payload.team)).toBe(event.payload.team);
    expect(unpackTeam(value, value.bytes - 1)).toBeNull();
    expect(unpackTeam({ ...value, bytes: 9000 })).toBeNull();
    expect(unpackTeam({ ...value, bytes: 100_000_000 })).toBeNull();
    expect(unpackTeam({ ...value, data: value.data.slice(0, -4) })).toBeNull();
    expect(unpackTeam({ ...value, encoding: 'unexpected' })).toBeNull();
    expect(packCheckpoint(packed)).toBe(packed);
  });

  it('does not resurrect an older plain checkpoint when the packed replacement is damaged', async () => {
    const { root, manager, sessionId, team, file, sessions } = await fixture();
    const marker = 'fate-agent-team-event';
    manager.appendCustomEntry(marker, ledgerSnapshot(team, 'older'));
    team.sequence++;
    const broken = packCheckpoint(ledgerSnapshot(team, 'newer'));
    const payload = broken.payload.team as { data: string };
    payload.data = payload.data.slice(0, -4);
    manager.appendCustomEntry(marker, broken);
    const preview = await readSessionSnapshot(file, sessionId, root);
    expect(preview?.branch.filter(item => item.customType === marker).map(item => item.data)).toEqual([undefined, undefined]);
    expect(preview?.previewNotice).toContain('child-agent state');
    expect((await new PiSessionRepository(undefined, sessions).readColdTeams(root, sessionId)).state).toBe('unknown');
  });

  it('restores a paused team on the active fork in Pi, preview, and cold deletion readers', async () => {
    const { root, directory, sessions, manager, sessionId, team, file } = await fixture();
    persistTeamCheckpoint(manager, ledgerSnapshot(team, 'first'));
    const fork = manager.getLeafId()!;
    team.state.name = 'Sibling';
    team.sequence += 5;
    persistTeamCheckpoint(manager, ledgerSnapshot(team, 'sibling'));
    manager.branch(fork);
    team.state.name = 'Selected';
    team.state.status = 'paused';
    team.sequence -= 3;
    persistTeamCheckpoint(manager, ledgerSnapshot(team, 'selected'));
    const original = await fs.readFile(file);
    const expected = projectTeam(team);
    const repo = new PiSessionRepository(undefined, sessions);
    const saved = await repo.readColdTeams(root, sessionId);
    expect(saved.state).toBe('ok');
    if (saved.state === 'ok') {
      expect(saved.teams.get(team.state.id)).toEqual(expected);
      expect(saved.inactiveTeams).toBeUndefined();
    }
    const deletion = await repo.readColdTeams(root, sessionId, undefined, 'session');
    expect(deletion).toMatchObject({ state: 'ok', inactiveTeams: [{ id: team.state.id, name: 'Sibling' }] });
    if (deletion.state === 'ok') expect(deletion.teams.get(team.state.id)).toEqual(expected);
    const preview = await readSessionSnapshot(file, sessionId, root);
    const selected = preview?.branch.at(-1)?.data as { payload: { team: unknown } };
    expect(selected.payload.team).toEqual(expected);
    expect(preview?.branch[1]?.data).toBeUndefined();
    const session = { sessionId, sessionManager: SessionManager.open(file, directory, root), model } as unknown as AgentSession;
    const owner = new AgentTeamCoordinator({
      resolveRoot: () => ({ session, projectPath: root, permissionLevel: 'edit' }),
      emit: () => undefined, persist: () => undefined,
    }, root);
    await owner.restoreRoot(session);
    expect(owner.getTeams(sessionId)[0]).toMatchObject({ name: 'Selected', status: 'paused', envelopes: expected.envelopes });
    expect(await fs.readFile(file)).toEqual(original);
  });

  it('compacts one large retirement while keeping the parent conversation and newest state readable', async () => {
    const { root, sessions, manager, sessionId, team, file, node } = await fixture();
    const noise = randomBytes(15_000).toString('base64');
    addEnvelope(team, { kind: 'MESSAGE', authorNodeId: node, recipientNodeId: node, content: noise, triggerTurn: false });
    for (let i = 0; i < 32; ++i) {
      team.sequence++;
      persistTeamCheckpoint(manager, ledgerSnapshot(team, 'test'));
    }
    const before = (await fs.stat(file)).size;
    team.envelopes.clear();
    team.sequence++;
    persistTeamCheckpoint(manager, ledgerSnapshot(team, 'node.released'));
    expect((await fs.stat(file)).size).toBeLessThan(before / 10);
    const preview = await readSessionSnapshot(file, sessionId, root);
    expect(preview?.previewNotice).toBeUndefined();
    expect(preview?.branch[0]?.message).toMatchObject({ content: 'Test agent storage' });
    expect(preview?.branch.at(-1)?.data).toMatchObject({ payload: { team: { id: team.state.id, envelopes: [] } } });
    const saved = await new PiSessionRepository(undefined, sessions).readColdTeams(root, sessionId);
    expect(saved.state).toBe('ok');
    if (saved.state === 'ok') expect(saved.teams.get(team.state.id)?.envelopes).toEqual([]);
  });
});
