import { describe, expect, it } from 'vitest';
import type { AgentTeam } from '../../../shared/contracts/multiAgent';
import type { TaskList } from '../../../shared/contracts/tasks';
import { buildMonitorDashboard, type MonitorInputs } from './MonitorDashboard';

const inputs = (patch: Partial<MonitorInputs> = {}): MonitorInputs => ({
  projectPath: '/trusted', sessionId: 'root', sessionAvailable: true, teams: [], tasks: null, goal: null, now: 1000, ...patch,
});

describe('monitor dashboard projection', () => {
  it('returns an unchanged marker without dropping health or source state', () => {
    const first = buildMonitorDashboard(inputs());
    const next = buildMonitorDashboard(inputs({ now: 2000 }), { sinceRevision: first.revision });
    expect(next.unchanged).toBe(true);
    expect(next.items).toEqual([]);
    expect(next.checkedAt).toBe(2000);
    expect(next.counts).toEqual(first.counts);
    expect(buildMonitorDashboard(inputs({ tasksAvailable: false }), { sinceRevision: first.revision }).unchanged).toBe(false);
  });

  it('keeps combined team/event keys bounded without losing full drill-down references', () => {
    const teamId = 't'.repeat(200);
    const nodeId = 'n'.repeat(200);
    const teams = [{ id: teamId, name: 'Team', nodes: [{ id: nodeId, depth: 1, path: '/root/worker', status: 'active', updatedAt: 99 }],
      timeline: [{ id: 'e'.repeat(200), type: 'error', summary: 'Failed', timestamp: 98 }] }] as unknown as AgentTeam[];
    const dashboard = buildMonitorDashboard(inputs({ teams }), { section: 'teams' });
    expect(dashboard.items[0]?.id.length).toBeLessThan(250);
    expect(dashboard.items[0]?.ref).toEqual({ kind: 'team-node', id: nodeId, teamId });
    expect(buildMonitorDashboard(inputs({ teams }), { section: 'activity' }).items[0]?.id.length).toBeLessThan(250);
  });

  it('surfaces a failed root tool in the overview even when work is otherwise normal', () => {
    const dashboard = buildMonitorDashboard(inputs({ rootActivity: [{ id: 'failure', title: 'Tool bash', detail: 'Failed', state: 'attention', timestamp: 77 }] }));
    expect(dashboard.overall).toBe('attention');
    expect(dashboard.items[0]?.title).toBe('Tool bash');
  });

  it('combines team and task warnings without loading transcript data', () => {
    const teams = [{ id: 'team', name: 'Team', nodes: [{ id: 'node', depth: 1, path: '/root/worker', status: 'interrupted', updatedAt: 99, lastError: 'Timed out' }], timeline: [] }] as unknown as AgentTeam[];
    const tasks = { tasks: [{ id: 'task', title: 'Review', detail: 'Blocked by test', status: 'blocked', updatedAt: 88 }] } as unknown as TaskList;
    const dashboard = buildMonitorDashboard(inputs({ teams, tasks }));
    expect(dashboard.counts.attention).toBe(2);
    expect(dashboard.items.map((item) => item.ref.kind)).toEqual(['team-node', 'task']);
  });
});
