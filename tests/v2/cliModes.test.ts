import { describe, expect, it, vi } from 'vitest';
import { parseCliArgs } from '../../src/cli/args';

describe('strict CLI mode grammar', () => {
  it('preserves desktop paths, Unicode, spaces and explicit option terminator', () => {
    expect(parseCliArgs(['../zażółć path;$(false)', '--new-instance'])).toEqual({ mode: 'desktop', project: '../zażółć path;$(false)', newInstance: true });
    expect(parseCliArgs(['--', 'serve'])).toEqual({ mode: 'desktop', project: 'serve', newInstance: false });
    expect(parseCliArgs(['./serve']).mode).toBe('desktop');
    expect(parseCliArgs(['--project=project with spaces']).mode).toBe('desktop');
  });
  it.each([['--unknown'], ['serve'], ['serve','--profile','x','--profile','y'], ['serve','--profile','x','--no-auth'],
    ['serve','--profile','x','web'], ['--web','--workspace'], ['a','b'], ['--new-instance','--new-instance'],
    ['init','--profile','x','--workspace','/x'], ['provider','login','--profile','x','--token','secret']])('rejects before effects: %s', (...args) => {
    expect(() => parseCliArgs(args)).toThrow();
  });
  it('requires explicit host-local storage, cap and unsandboxed terminal choices at initialization only', () => {
    const init = ['init', '--profile', 'safe', '--workspace', '/fixture', '--trust-workspace'];
    expect(parseCliArgs([...init, '--state-persistence', 'native-durable', '--max-permission', 'edit',
      '--manual-terminal', '--accept-unsandboxed-shell'], 'server')).toMatchObject({ mode: 'init', options: {
      'state-persistence': 'native-durable', 'max-permission': 'edit', 'manual-terminal': true, 'accept-unsandboxed-shell': true } });
    for (const flags of [
      ['--state-persistence', 'automatic'], ['--max-permission', 'root'], ['--manual-terminal'],
      ['--accept-unsandboxed-shell'], ['--manual-terminal', '--accept-unsandboxed-shell'],
      ['--max-permission', 'read-only', '--manual-terminal', '--accept-unsandboxed-shell'],
      ['--max-permission', 'edit', '--manual-terminal=true', '--accept-unsandboxed-shell'],
    ]) expect(() => parseCliArgs([...init, ...flags], 'server')).toThrow();
    expect(() => parseCliArgs(['serve', '--profile', 'safe', '--max-permission', 'full-access'], 'server')).toThrow();
    expect(() => parseCliArgs(['web', '--profile', 'safe', '--workspace', '/fixture', '--trust-workspace',
      '--manual-terminal', '--accept-unsandboxed-shell'], 'server')).toThrow();
  });
  it('rejects secret command-line values and keeps the companion Node-only', () => {
    expect(() => parseCliArgs(['doctor','--profile',`fc1_${'a'.repeat(43)}`])).toThrow();
    expect(() => parseCliArgs(['connect','host'], 'server')).toThrow(/desktop/i);
    expect(() => parseCliArgs(['project'], 'server')).toThrow();
    expect(parseCliArgs(['serve','--profile','safe'], 'server').mode).toBe('serve');
  });
});

describe('companion setup and recovery', () => {
  it('accepts short help flags without starting a host', async () => {
    const { cliHelp, runCli } = await import('../../src/cli/main');
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await runCli(['-h']);
    await runCli(['web', '-h']);
    expect(output.mock.calls[0]?.[0]).toBe(`${cliHelp}\n`);
    expect(output.mock.calls[1]?.[0]).toMatch(/^fate-server web .*\n$/u);
    await expect(runCli(['init', '-h', '--profile', 'x'])).rejects.toThrow();
    expect(output).toHaveBeenCalledTimes(2);
  });

  it('prints only web usage for web --help and rejects unknown modes without suggesting desktop', async () => {
    const { runCli } = await import('../../src/cli/main');
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await runCli(['help']);
    await runCli(['web', '--help']);
    expect(output.mock.calls[0]?.[0]).toMatch(/fate-server web .*\[--port PORT\]/u);
    expect(output.mock.calls[1]?.[0]).toMatch(/^fate-server web .*\[--port PORT\].*\n$/u);
    await expect(runCli(['iniit'])).rejects.toThrow(/Unknown.*fate-server help/u);
    await expect(runCli(['iniit', '--help'])).rejects.toThrow(/Unknown/u);
    await expect(runCli(['web', '--help', '--profile', 'x'])).rejects.toThrow();
    expect(output).toHaveBeenCalledTimes(2);
    expect(parseCliArgs(['iniit'])).toMatchObject({ mode: 'desktop', project: 'iniit' });
  });

  it('keeps recovery advice independent of untrusted error messages', async () => {
    const { SetupOperatorError } = await import('../../src/cli/setupErrors');
    const error = new SetupOperatorError('workspaceUnavailable');
    error.message = 'private workspace';
    expect(error.operatorMessage).not.toContain('private workspace');
    expect(error.operatorMessage).toContain('directory');
  });

  it('distinguishes setup failures without changing the saved profile', async () => {
    const { runCli } = await import('../../src/cli/main');
    const { readHostProfile } = await import('../../src/cli/profile');
    const workspace = mkdtempSync(path.join(privateTestRoot(), 'private workspace '));
    const profile = ['--profile', 'cli-recovery', '--trust-workspace', '--workspace'];
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await expect(runCli(['init', ...profile, path.join(workspace, 'missing')])).rejects.toMatchObject({
      operatorMessage: expect.stringMatching(/existing.*directory/u),
    });
    await runCli(['init', ...profile, workspace]);
    await expect(runCli(['init', ...profile, workspace, '--port', '47119'])).rejects.toMatchObject({
      operatorMessage: expect.stringMatching(/already exists.*doctor/u),
    });
    await expect(runCli(['web', ...profile, privateTestRoot()])).rejects.toMatchObject({
      operatorMessage: expect.stringMatching(/registered workspace/u),
    });
    await expect(runCli(['web', ...profile, workspace, '--port', '47119'])).rejects.toMatchObject({
      operatorMessage: expect.stringMatching(/omit --port/iu),
    });
    expect(output).toHaveBeenCalledTimes(1);
    expect((await readHostProfile('cli-recovery')).config).toMatchObject({ port: 47819, maxPermission: 'read-only' });
  });
});

describe('native connection launch metadata', () => {
  it('has a fixed read-only companion discovery query and refuses additional arguments', async () => {
    const { runCli } = await import('../../src/cli/main');
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await runCli(['--launcher-entry']);
    expect(output).toHaveBeenCalledTimes(1);
    expect(String(output.mock.calls[0]![0])).toContain('"version":1');
    expect(String(output.mock.calls[0]![0])).toContain('main.ts');
    expect(String(output.mock.calls[0]![0])).toMatch(/^[\x00-\x7f]+$/u);
    expect(JSON.parse(String(output.mock.calls[0]![0]))).toMatchObject({ version: 1, entry: expect.any(String) });
    await expect(runCli(['--launcher-entry', 'doctor'])).rejects.toThrow();
    expect(output).toHaveBeenCalledTimes(1);
  });
  it('only exposes fixed provider guidance, even if an error message is changed', async () => {
    const { ProviderLoginOperatorError } = await import('../../src/cli/providerLogin');
    const error = new ProviderLoginOperatorError('unsupportedProvider');
    error.message = 'synthetic-untrusted-sdk-response';
    expect(error.operatorMessage).toContain('unavailable in this Pi SDK');
    expect(error.operatorMessage).not.toContain('synthetic-untrusted-sdk-response');
    expect(new ProviderLoginOperatorError('interactive').operatorMessage).toContain('interactive host terminal');
    expect(new ProviderLoginOperatorError('cancelled').operatorMessage).toContain('retains SDK ownership');
  });
  it('accepts only one bounded profile selector', async () => {
    const { parseConnectionProfile } = await import('../../src/main/launchProject');
    expect(parseConnectionProfile(['--connection-profile=host'])).toBe('host');
    expect(() => parseConnectionProfile(['--connection-profile=--evil'])).toThrow();
    expect(() => parseConnectionProfile(['--connection-profile=a','--connection-profile=b'])).toThrow();
  });
});

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { privateTestRoot } from './helpers/isolatedEnvironment';

// Git's installed POSIX shell on Windows checks only the POSIX wrapper.
// Native cmd/PowerShell launchers have separate checks, not a substitute pass.
const posixShell = process.platform === 'win32'
  ? execFileSync('where.exe', ['sh.exe'], { encoding: 'utf8' }).trim().split(/\r?\n/u)[0]!
  : '/bin/sh';
const shellPath = (value: string) => process.platform === 'win32' ? value.replaceAll('\\', '/') : value;

describe('actual POSIX desktop launcher', () => {
  it.each(['fate-linux', 'fate'])('%s explains local and connection modes before installation', (name) => {
    const invoke = (...args: string[]) => spawnSync(posixShell, [`build/cli/${name}`, ...args], { encoding: 'utf8' });
    for (const flag of ['--help', '-h']) {
      const help = invoke(flag);
      expect(help.status).toBe(0);
      expect(help.stderr).toBe('');
      expect(help.stdout).toContain('--project PATH');
      expect(help.stdout).toContain('--new-instance');
      expect(help.stdout).toContain('current directory');
      expect(help.stdout).toContain('fate connect PROFILE');
      expect(help.stdout).toContain('fate-server --help');
      const connect = invoke('connect', flag);
      expect(connect.status).toBe(0);
      expect(connect.stdout).toMatch(/^fate connect PROFILE\n.*Settings.*Hosts/u);
    }
    expect(invoke('--wrong').stderr).toContain('fate --help');
    expect(invoke('--help', 'extra').status).toBe(1);
    expect(invoke('connect', '--help', 'extra').status).toBe(1);
  });

  it('preserves literal metacharacters, -- and new-instance forwarding', () => {
    const root = mkdtempSync(path.join(privateTestRoot(), 'launcher-'));
    try {
      const cli = path.join(root, 'Contents/Resources/cli');
      mkdirSync(cli, { recursive: true }); mkdirSync(path.join(root, 'Contents/MacOS'), { recursive: true });
      copyFileSync('build/cli/fate', path.join(cli, 'fate'));
      writeFileSync(path.join(root, 'Contents/MacOS/fate-ui'), '#!/bin/sh\nprintf "<%s>\\n" "$@"\n', { mode: 0o700 });
      const literal = 'zażółć path;$(touch NEVER_CREATED)';
      expect(execFileSync(posixShell, [shellPath(path.join(cli, 'fate')), literal, '--new-instance'], { encoding: 'utf8' }))
        .toBe(`<--project=${literal}>\n<--new-instance>\n`);
      expect(execFileSync(posixShell, [shellPath(path.join(cli, 'fate')), '--', 'serve'], { encoding: 'utf8' })).toBe('<--project=serve>\n');
      expect(execFileSync(posixShell, [shellPath(path.join(cli, 'fate')), '--', '--help'], { encoding: 'utf8' })).toBe('<--project=--help>\n');
      expect(execFileSync(posixShell, [shellPath(path.join(cli, 'fate')), 'help'], { encoding: 'utf8' })).toBe('<--project=help>\n');
      const denied = spawnSync(posixShell, [shellPath(path.join(cli, 'fate')), '--unknown'], { encoding: 'utf8' });
      expect(denied.status).toBe(1); expect(denied.stdout).toBe('');
      for (const profile of ['_host', 'a'.repeat(65), `fc1_${'a'.repeat(43)}`]) {
        const invalid = spawnSync(posixShell, [shellPath(path.join(cli, 'fate')), 'connect', profile], { encoding: 'utf8' });
        expect(invalid.status).toBe(1); expect(invalid.stdout).toBe('');
      }
      const credential = spawnSync(posixShell, [shellPath(path.join(cli, 'fate')), `fc1_${'a'.repeat(43)}`], { encoding: 'utf8' });
      expect(credential.status).toBe(1); expect(credential.stdout).toBe('');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it('reports the missing Node companion before an Electron launch', () => {
    const result = spawnSync(posixShell, ['build/cli/fate-linux', 'serve', '--profile', 'fixture'],
      { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
    expect(result.status).toBe(1); expect(result.stderr).toMatch(/separate fate-server Node package/);
  });
});
