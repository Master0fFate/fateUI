import { describe, expect, it } from 'vitest';
import { classifyPersistenceTool, persistenceCheckRan, persistenceCommandKind, isReadOnlyWorkspaceCommand, parsePersistencePorcelain } from './PersistenceProgressEngine';

describe('Persistence progress evidence', () => {
  it('recognizes verification commands without treating plans as progress', () => {
    expect(classifyPersistenceTool('bash', JSON.stringify({ command: 'pnpm typecheck && pnpm test' }), 'passed', false)).toMatchObject({ kind: 'command', meaningful: false, verification: false, exitCode: 0 });
    expect(classifyPersistenceTool('bash', JSON.stringify({ command: 'pnpm test:e2e' }), 'passed', false)).toMatchObject({ kind: 'test', verification: true });
    expect(classifyPersistenceTool('read', JSON.stringify({ path: 'README.md' }), 'text', false)).toMatchObject({ kind: 'runtime', investigation: true, meaningful: false, path: 'README.md' });
    expect(classifyPersistenceTool('persistence_report', '{}', 'reported', false)).toBeNull();
    expect(classifyPersistenceTool('persistence_complete', '{}', 'requested', false)).toBeNull();
  });

  it('recognizes Python test modules through the launcher, bytecode flags and a virtual environment', () => {
    const ok = '..........................................\r\n----------------------------------------------------------------------\r\nRan 42 tests in 0.036s\r\n\r\nOK\r\n';
    for (const command of ['PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s tests', 'python -B -m unittest', 'py -3.12 -m unittest -v',
      'py.exe -3 -B -m unittest tests.test_app', 'python3.11 -m unittest discover -q', '".venv/Scripts/python.exe" -m unittest',
      'env PYTHONUTF8=1 PYTHONDONTWRITEBYTECODE=1 .venv/bin/python -m unittest discover -s "test folder"']) {
      expect(classifyPersistenceTool('bash', JSON.stringify({ command }), ok, false), command)
        .toMatchObject({ kind: 'test', exitCode: 0, meaningful: true, verification: true });
    }
    const test = (command: string, output: string, error = false) => classifyPersistenceTool('bash', JSON.stringify({ command }), output, error);
    expect(test('python3 -m unittest', 'Ran 1 test in 0.000s\n\nOK')).toMatchObject({ verification: true });
    expect(test('python3 -m unittest', 'Ran 2 tests in 0.38s\n\nOK (skipped=1)')).toMatchObject({ verification: true });
    expect(test('python -m unittest', ok, true)).toMatchObject({ kind: 'test', exitCode: 1, verification: false });
    expect(test('python -m pytest -q', '42 passed in 0.4s')).toMatchObject({ kind: 'test', verification: true });
    expect(test('python -m pytest -q', 'no tests ran in 0.1s')).toMatchObject({ verification: false });
    expect(test('pytest -qq', '..s..    [100%]')).toMatchObject({ verification: true });
    expect(test('pytest -qq', 'sss    [100%]')).toMatchObject({ verification: false });
    expect(test('python -m unittest -v', 'Ran 42 tests in 0.036s\n\n\x1b[32mOK\x1b[0m')).toMatchObject({ verification: true });
  });

  it('retains the unittest report when buffered test output arrives after OK', () => {
    const command = 'PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s tests';
    const report = 'Ran 42 tests in 0.036s\r\n\r\nOK (skipped=1)';
    for (const log of ['Server stopped', 'Usage: service [options]', 'x'.repeat(12_000), 'A report: Ran jobs']) {
      const result = classifyPersistenceTool('bash', JSON.stringify({ command }), '.\r\n' + report + '\r\n' + log, false)!;
      expect(result).toMatchObject({ kind: 'test', verification: true, exitCode: 0 });
      expect(result.summary).toContain(report);
      expect(result.summary.length).toBeLessThanOrEqual(8_000);
      expect(persistenceCheckRan(command, result.summary)).toBe(true);
    }
    for (const suffix of ['\nRan 0 tests in 0.001s\n\nOK', '\nFAILED (errors=1)', '\nRan 3 tests in 0.1s\n\nOK (skipped=3)']) {
      expect(persistenceCheckRan(command, report + suffix)).toBe(false);
    }
    expect(persistenceCheckRan(command, 'not a summary: ' + report)).toBe(false);
  });

  it('rejects empty or skipped Python suites, informational runs and shell wrappers that can mask failure', () => {
    const classify = (command: string, output: string) => classifyPersistenceTool('bash', JSON.stringify({ command }), output, false);
    for (const command of ['python -m unittest --help', 'python -m unittest -h', 'python -V -m unittest',
      'python -m unittest discover && echo OK', 'python -m unittest || true', 'python -m unittest | head',
      'echo python -m unittest', 'echo PYTHONDONTWRITEBYTECODE=1 python -m unittest', 'python -c "pass" -m unittest',
      'python app.py -m unittest', 'python -m pytest --collect-only', 'python -m unittest_fake', 'python -m unittest; exit 0',
      'PYTHONDONTWRITEBYTECODE=$(echo 1) python -m unittest', 'env python -m unittest\ntrue']) {
      expect(classify(command, 'Ran 2 tests in 0.38s\n\nOK'), command).toMatchObject({ kind: 'command', verification: false });
    }
    for (const output of ['', 'Usage: python -m unittest', 'OK', 'Ran 2 tests in 0.001s\n\nFAILED (failures=1)',
      'Ran 0 tests in 0.000s\n\nOK', 'Ran 3 tests in 0.000s\n\nOK (skipped=3)', 'Ran 42 tests in 0.1s\n\nOK\nRan 0 tests in 0.0s\n\nOK',
      'Ran 3 tests in ...s\n\nOK', 'Passed 3 tests', 'Ran 1 test in 0.004s\n\nOKAY']) {
      expect(classify('python -m unittest discover -s tests', output), output).toMatchObject({ kind: 'command', verification: false });
    }
  });

  it('classifies long commands with shell metacharacters without stalling', () => {
    const prefix = 'git status --porcelain=v1 --untracked-files=all ';
    for (const suffix of ['; echo done', '&& echo done', '| head -n 20', '> out.txt', '$(whoami)', '`whoami`', '2>&1 | tail -5']) {
      expect(persistenceCommandKind(prefix + suffix)).toBe('command');
      expect(isReadOnlyWorkspaceCommand(prefix + suffix)).toBe(false);
    }
    expect(persistenceCommandKind('a'.repeat(400) + ' ; echo hi')).toBe('command');
    expect(classifyPersistenceTool('bash', JSON.stringify({ command: prefix + '| head -n 20' }), 'output', false)).toMatchObject({ kind: 'command', verification: false });
  });

  it('still tokenizes quoted commands and rejects unsafe ones', () => {
    expect(persistenceCommandKind('pnpm vitest run "some file.test.ts"')).toBe('test');
    expect(persistenceCommandKind("echo '$HOME'")).toBe('command');
    expect(persistenceCommandKind('git log --format="%H %s"')).toBe('command');
    expect(persistenceCommandKind('echo "unterminated')).toBe('command');
    expect(persistenceCommandKind("echo 'unterminated")).toBe('command');
    expect(persistenceCommandKind('echo one\necho two')).toBe('command');
    expect(persistenceCommandKind('echo $HOME')).toBe('command');
    expect(isReadOnlyWorkspaceCommand('git status --porcelain=v1 -z --untracked-files=all')).toBe(true);
    expect(isReadOnlyWorkspaceCommand('ls -la src')).toBe(true);
  });

  it('keeps the current path from Git rename records', () => {
    expect(parsePersistencePorcelain('R  src/new.ts\0src/old.ts\0 M src/changed.ts\0')).toEqual([
      { status: 'R ', filePath: 'src/new.ts' },
      { status: ' M', filePath: 'src/changed.ts' },
    ]);
  });

  it('fingerprints repeated failures and records file mutations', () => {
    const first = classifyPersistenceTool('bash', JSON.stringify({ command: 'pnpm test' }), 'same failure', true);
    const second = classifyPersistenceTool('bash', JSON.stringify({ command: 'pnpm test' }), 'same failure', true);
    expect(first?.failureFingerprint).toBe(second?.failureFingerprint);
    expect(first).toMatchObject({ kind: 'test', meaningful: false, exitCode: 1 });
    expect(classifyPersistenceTool('edit', JSON.stringify({ path: 'src/app.ts' }), 'done', false)).toMatchObject({ kind: 'file', path: 'src/app.ts', meaningful: true, investigation: false });
    expect(classifyPersistenceTool('bash', JSON.stringify({ command: 'git diff --stat' }), 'src/app.ts | 2 +-', false)).toMatchObject({ kind: 'command', investigation: true, meaningful: false });
  });
});
