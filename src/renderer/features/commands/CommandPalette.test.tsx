import { useLayoutEffect } from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import * as Dialog from '@radix-ui/react-dialog';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PiDesktopApi, RuntimeState } from '../../../shared/contracts/ipc';
import { useBrowserStore } from '../../stores/browserStore';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useResourceSearch } from '../resources/resourceSearch';
import { CommandPalette } from './CommandPalette';

const ready = (overrides: Partial<RuntimeState> = {}): RuntimeState => ({
  status: 'ready',
  project: { path: '/project', name: 'project', trusted: true },
  sessionId: 's1',
  sessionFile: '/sessions/s1.jsonl',
  streaming: false,
  model: null,
  models: [],
  thinkingLevel: 'medium',
  permissionLevel: 'edit',
  messages: [],
  commands: [{ name: 'review', description: 'Review current changes', source: 'prompt' }],
  sessions: [],
  error: null,
  ...overrides,
});

describe('CommandPalette resource search', () => {
  beforeEach(() => {
    useRuntimeStore.getState().setRuntime(ready());
    useUiStore.setState({ paletteOpen: true, sidebarCollapsed: false, sidebarTab: 'sessions', inspectorCollapsed: false, composerDraftRequest: null, toast: null });
    useWorkspaceStore.setState({ projectPath: '/project', directories: {}, selectedFile: null, preview: null, error: null });
    useBrowserStore.getState().reset();
  });

  afterEach(() => Reflect.deleteProperty(window, 'piDesktop'));

  it('closes on one Escape above an already-open image dialog without dismissing that dialog', async () => {
    const user = userEvent.setup();
    useUiStore.getState().setPaletteOpen(false);
    render(<>
      <Dialog.Root open>
        <Dialog.Portal><Dialog.Content><Dialog.Title>Project preview</Dialog.Title><button type="button">Image focus</button></Dialog.Content></Dialog.Portal>
      </Dialog.Root>
      <CommandPalette />
    </>);
    act(() => useUiStore.getState().setPaletteOpen(true));
    expect(document.querySelector('.command-palette')).toBeVisible();
    screen.getByText('Image focus').focus();
    await user.keyboard('{Escape}');
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeVisible();
  });

  it('opens the approved left-sidebar destinations from commands', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.click(screen.getByRole('option', { name: 'Open resources' }));

    expect(useUiStore.getState()).toMatchObject({ paletteOpen: false, sidebarCollapsed: false, sidebarTab: 'resources' });
  });

  it('searches project files through the confined backend and opens their real preview', async () => {
    const searchFiles = vi.fn(async () => ({ entries: [{ path: 'src/App.tsx', name: 'App.tsx', kind: 'file' as const, symlink: false }], truncated: false }));
    const listFiles = vi.fn(async () => ({ path: '', entries: [], truncated: false }));
    const readFile = vi.fn(async () => ({ path: 'src/App.tsx', name: 'App.tsx', size: 12, state: 'text' as const, content: 'export {}', language: 'typescript', openable: true }));
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { searchFiles, listFiles, readFile } as unknown as PiDesktopApi });
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.type(screen.getByRole('textbox', { name: 'Search commands and resources' }), 'App');
    await waitFor(() => expect(searchFiles).toHaveBeenCalledWith('App', 40));
    await user.click(await screen.findByRole('option', { name: /App\.tsx/u }));

    await waitFor(() => expect(readFile).toHaveBeenCalledWith('src/App.tsx'));
    expect(useWorkspaceStore.getState().selectedFile).toBe('src/App.tsx');
    expect(useUiStore.getState()).toMatchObject({ paletteOpen: false, inspectorTab: 'files', inspectorCollapsed: false });
  });

  it('does not leave file results from the previous query actionable while the next search is pending', async () => {
    const result = (name: string) => ({
      entries: [{ path: 'src/' + name, name, kind: 'file' as const, symlink: false }], truncated: false,
    });
    let finishPrefix!: (value: ReturnType<typeof result>) => void;
    const prefix = new Promise<ReturnType<typeof result>>((resolve) => { finishPrefix = resolve; });
    const searchFiles = vi.fn((query: string) => {
      if (query === 'o') return prefix;
      if (query === 'old') return Promise.resolve(result('old.ts'));
      return new Promise(() => undefined);
    });
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { searchFiles } as unknown as PiDesktopApi });
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole('textbox', { name: 'Search commands and resources' });

    await user.type(input, 'o');
    await waitFor(() => expect(searchFiles).toHaveBeenCalledWith('o', 40));
    await user.type(input, 'ld');
    expect(await screen.findByRole('option', { name: /old\.ts/u })).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, 'new');

    await waitFor(() => expect(searchFiles).toHaveBeenCalledWith('new', 40));
    await act(async () => { finishPrefix(result('obsolete.ts')); });
    expect(screen.queryByRole('option', { name: /old\.ts|obsolete\.ts/u })).not.toBeInTheDocument();
  });

  it('scopes file actions to the query and trusted project on the very first render', async () => {
    const searchFiles = vi.fn(async (query: string) => ({
      entries: [{ path: 'src/' + query, name: query, kind: 'file' as const, symlink: false }], truncated: false,
    }));
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { searchFiles } as unknown as PiDesktopApi });
    const frames: string[][] = [];
    const { rerender } = renderHook((query: string) => {
      const { items } = useResourceSearch(query);
      useLayoutEffect(() => { frames.push(items.filter((item) => item.kind === 'file').map((item) => item.path)); });
    }, { initialProps: 'old.ts' });
    await waitFor(() => expect(frames.at(-1)).toEqual(['src/old.ts']));
    frames.length = 0;
    rerender('new.ts');
    expect(frames[0]).toEqual([]);
    await waitFor(() => expect(frames.at(-1)).toEqual(['src/new.ts']));
    frames.length = 0;
    act(() => useRuntimeStore.getState().setRuntime(ready({ project: { path: '/other', trusted: true, name: 'other' } })));
    expect(frames[0]).toEqual([]);
    await waitFor(() => expect(frames.at(-1)).toEqual(['src/new.ts']));
    frames.length = 0;
    act(() => useRuntimeStore.getState().setRuntime(ready({ project: { path: '/other', trusted: false, name: 'other' } })));
    expect(frames[0]).toEqual([]);
  });

  it('does not expose directory matches as broken file actions', async () => {
    const searchFiles = vi.fn(async () => ({
      entries: [
        { path: 'src/target-folder', name: 'target-folder', kind: 'directory' as const, symlink: false },
        { path: 'src/target.ts', name: 'target.ts', kind: 'file' as const, symlink: false },
      ],
      truncated: false,
    }));
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { searchFiles } as unknown as PiDesktopApi });
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.type(screen.getByRole('textbox', { name: 'Search commands and resources' }), 'target');
    await waitFor(() => expect(searchFiles).toHaveBeenCalledWith('target', 40));

    expect(await screen.findByRole('option', { name: /target\.ts/u })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /target-folder/u })).not.toBeInTheDocument();
  });

  it('disables contextual commands instead of closing on a no-op', async () => {
    useRuntimeStore.getState().setRuntime(ready({ status: 'disconnected', project: null, sessionId: null }));
    const user = userEvent.setup();
    render(<CommandPalette />);

    const focus = screen.getByRole('option', { name: 'Focus composer' });
    expect(focus).toBeDisabled();
    expect(focus).toHaveAttribute('title', 'Open and trust a project before focusing the composer.');

    const input = screen.getByRole('textbox', { name: 'Search commands and resources' });
    await user.type(input, 'Thinking level: high');
    const thinking = await screen.findByRole('option', { name: 'Thinking level: high' });
    expect(thinking).toBeDisabled();
    expect(useUiStore.getState().paletteOpen).toBe(true);
  });

  it('keeps model and reasoning staging available while streaming when the next model supports it', async () => {
    const current = { provider: 'test', id: 'reasoning', name: 'Reasoning', reasoning: true, contextWindow: 100_000 };
    const runtime = ready({ streaming: true, model: current, pendingModel: null, models: [current] });
    useRuntimeStore.getState().setRuntime(runtime);
    const setThinkingLevel = vi.fn(async () => ({ ...runtime, pendingThinkingLevel: 'high' as const }));
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { setThinkingLevel } as unknown as PiDesktopApi });
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.type(screen.getByRole('textbox', { name: 'Search commands and resources' }), 'Thinking level: high');
    const thinking = await screen.findByRole('option', { name: 'Thinking level: high' });
    expect(thinking).toBeEnabled();
    await user.click(thinking);

    await waitFor(() => expect(setThinkingLevel).toHaveBeenCalledWith('high'));
    expect(useRuntimeStore.getState().runtime.pendingThinkingLevel).toBe('high');
  });

  it('uses the pending model to disable invalid reasoning commands', async () => {
    const current = { provider: 'test', id: 'reasoning', name: 'Reasoning', reasoning: true, contextWindow: 100_000 };
    const next = { provider: 'test', id: 'plain', name: 'Plain', reasoning: false, contextWindow: 100_000 };
    useRuntimeStore.getState().setRuntime(ready({ streaming: true, model: current, pendingModel: next, models: [current, next] }));
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.type(screen.getByRole('textbox', { name: 'Search commands and resources' }), 'Thinking level: high');
    const thinking = await screen.findByRole('option', { name: 'Thinking level: high' });
    expect(thinking).toBeDisabled();
    expect(thinking).toHaveAttribute('title', 'The model selected for the next message does not support reasoning.');
  });

  it('surfaces command failures and still permits a connected project to create its first session', async () => {
    useRuntimeStore.getState().setRuntime(ready({ sessionId: null, sessionFile: null }));
    const newSession = vi.fn(async () => { throw new Error(JSON.stringify({ message: 'Session storage is read-only.' })); });
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { newSession } as unknown as PiDesktopApi });
    const user = userEvent.setup();
    render(<CommandPalette />);

    expect(screen.getByRole('option', { name: /New session/u })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'Focus composer' })).toBeEnabled();
    await user.click(screen.getByRole('option', { name: /New session/u }));

    await waitFor(() => expect(useUiStore.getState().toast).toMatchObject({
      kind: 'error', title: 'New session failed', message: 'Session storage is read-only.',
    }));
  });

  it('inserts a Pi resource into the composer instead of sending or replacing it', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.type(screen.getByRole('textbox', { name: 'Search commands and resources' }), 'review');
    await user.click(await screen.findByRole('option', { name: /\/review/u }));

    expect(useUiStore.getState().composerDraftRequest).toMatchObject({ text: '/review ', mode: 'insert' });
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });
});
