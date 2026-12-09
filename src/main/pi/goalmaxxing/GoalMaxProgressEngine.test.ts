import { describe, expect, it } from 'vitest';
import { classifyGoalMaxTool, goalMaxCommandKind, isReadOnlyWorkspaceCommand, parseGoalMaxPorcelain } from './GoalMaxProgressEngine';

describe('GoalMax progress evidence', () => {
  it('recognizes verification commands without treating plans as progress', () => {
    expect(classifyGoalMaxTool('bash', JSON.stringify({ command: 'pnpm typecheck && pnpm test' }), 'passed', false)).toMatchObject({ kind: 'command', meaningful: false, verification: false, exitCode: 0 });
    expect(classifyGoalMaxTool('bash', JSON.stringify({ command: 'pnpm test:e2e' }), 'passed', false)).toMatchObject({ kind: 'test', verification: true });
    expect(classifyGoalMaxTool('read', JSON.stringify({ path: 'README.md' }), 'text', false)).toMatchObject({ kind: 'runtime', investigation: true, meaningful: false, path: 'README.md' });
    expect(classifyGoalMaxTool('goalmax_report', '{}', 'reported', false)).toBeNull();
    expect(classifyGoalMaxTool('goalmax_complete', '{}', 'requested', false)).toBeNull();
  });

  it('classifies long commands with shell metacharacters without stalling', () => {
    const prefix = 'git status --porcelain=v1 --untracked-files=all ';
    for (const suffix of ['; echo done', '&& echo done', '| head -n 20', '> out.txt', '$(whoami)', '`whoami`', '2>&1 | tail -5']) {
      expect(goalMaxCommandKind(prefix + suffix)).toBe('command');
      expect(isReadOnlyWorkspaceCommand(prefix + suffix)).toBe(false);
    }
    expect(goalMaxCommandKind('a'.repeat(400) + ' ; echo hi')).toBe('command');
    expect(classifyGoalMaxTool('bash', JSON.stringify({ command: prefix + '| head -n 20' }), 'output', false)).toMatchObject({ kind: 'command', verification: false });
  });

  it('still tokenizes quoted commands and rejects unsafe ones', () => {
    expect(goalMaxCommandKind('pnpm vitest run "some file.test.ts"')).toBe('test');
    expect(goalMaxCommandKind("echo '$HOME'")).toBe('command');
    expect(goalMaxCommandKind('git log --format="%H %s"')).toBe('command');
    expect(goalMaxCommandKind('echo "unterminated')).toBe('command');
    expect(goalMaxCommandKind("echo 'unterminated")).toBe('command');
    expect(goalMaxCommandKind('echo one\necho two')).toBe('command');
    expect(goalMaxCommandKind('echo $HOME')).toBe('command');
    expect(isReadOnlyWorkspaceCommand('git status --porcelain=v1 -z --untracked-files=all')).toBe(true);
    expect(isReadOnlyWorkspaceCommand('ls -la src')).toBe(true);
  });

  it('keeps the current path from Git rename records', () => {
    expect(parseGoalMaxPorcelain('R  src/new.ts\0src/old.ts\0 M src/changed.ts\0')).toEqual([
      { status: 'R ', filePath: 'src/new.ts' },
      { status: ' M', filePath: 'src/changed.ts' },
    ]);
  });

  it('fingerprints repeated failures and records file mutations', () => {
    const first = classifyGoalMaxTool('bash', JSON.stringify({ command: 'pnpm test' }), 'same failure', true);
    const second = classifyGoalMaxTool('bash', JSON.stringify({ command: 'pnpm test' }), 'same failure', true);
    expect(first?.failureFingerprint).toBe(second?.failureFingerprint);
    expect(first).toMatchObject({ kind: 'test', meaningful: false, exitCode: 1 });
    expect(classifyGoalMaxTool('edit', JSON.stringify({ path: 'src/app.ts' }), 'done', false)).toMatchObject({ kind: 'file', path: 'src/app.ts', meaningful: true, investigation: false });
    expect(classifyGoalMaxTool('bash', JSON.stringify({ command: 'git diff --stat' }), 'src/app.ts | 2 +-', false)).toMatchObject({ kind: 'command', investigation: true, meaningful: false });
  });
});
