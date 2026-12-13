import * as Tooltip from '@radix-ui/react-tooltip';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HomeChatOptions } from '../../../shared/contracts/executionHome';
import * as platform from '../../platform/api';
import { DesktopHomeProvider, useDesktopHomeStore } from '../../platform/desktopHome';
import { ExecutionHostContext, type ExecutionHost } from '../../platform/executionHost';
import { useUiStore } from '../../stores/uiStore';
import { useOpenResource } from '../resources/resourceSearch';
import { ExecutionHome } from './ExecutionHome';

const host = { state: { kind: 'local', generation: 1 }, profiles: [], busy: false, error: null } as unknown as ExecutionHost;
function ReadyHome() {
  const store = useDesktopHomeStore()!;
  useLayoutEffect(() => {
    store.setState({ text: 'Change shop hours', local: {
      generation: 1, selectionId: '5c50b588-639b-4b1f-bba6-aee831d37b86', path: '/shop', name: 'Shop',
      branch: 'main', branches: ['main'],
    } });
  }, [store]);
  return <ExecutionHome />;
}

const options: HomeChatOptions = {
  models: ['April', 'May'].map((name) => ({ provider: 'Test', name, id: name, reasoning: false, thinkingLevel: 'off' })),
  defaultModel: 'Test/April', defaultPermission: 'edit', maximumPermission: 'full-access',
};

afterEach(() => {
  vi.restoreAllMocks();
  useUiStore.setState({ settingsOpen: false });
});

it('opens a deferred login only in the same Home draft and on the same device', async () => {
  const connection = vi.spyOn(platform, 'getDesktopConnectionState').mockReturnValue(host.state);
  vi.spyOn(platform, 'getDesktopApiOptional').mockReturnValue({
    initializeProviderLogin: vi.fn(),
  } as unknown as platform.RendererFateApi['desktop']);
  const deferred = vi.fn<(show: () => void) => void>();
  const { result } = renderHook(() => ({ home: useDesktopHomeStore()!, open: useOpenResource(deferred) }), { wrapper: DesktopHomeProvider });
  const { home, open } = result.current;
  const login = { id: 'pi:login', kind: 'pi', commandName: 'login', source: 'builtin', title: '/login', subtitle: '' } as const;
  await open(login);
  expect(home.getState().providerGeneration).toBeNull();
  home.getState().openSession();
  home.getState().openHome();
  deferred.mock.calls[0]![0]();
  expect(home.getState().providerGeneration).toBeNull();
  await open(login);
  connection.mockReturnValue(null);
  deferred.mock.calls[1]![0]();
  expect(home.getState().providerGeneration).toBeNull();
  connection.mockReturnValue(host.state);
  await open(login);
  deferred.mock.calls[2]![0]();
  expect(home.getState().providerGeneration).toBe(1);
});

it('does not send with a stale model or access level while refreshing defaults after Settings', async () => {
  const refresh = Promise.withResolvers<HomeChatOptions>();
  const getHomeChatOptions = vi.fn().mockResolvedValueOnce(options).mockReturnValue(refresh.promise);
  const startHomeChat = vi.fn().mockResolvedValue({ status: 'not-started' });
  const api = { desktop: { getHomeChatOptions, startHomeChat } } as unknown as platform.RendererFateApi;
  vi.spyOn(platform, 'getDesktopConnectionState').mockReturnValue(host.state);
  vi.spyOn(platform, 'getFateApiOptional').mockReturnValue(api);
  vi.spyOn(platform, 'getDesktopApiOptional').mockReturnValue(api.desktop);
  render(<Tooltip.Provider><ExecutionHostContext.Provider value={host}>
    <DesktopHomeProvider><ReadyHome /></DesktopHomeProvider>
  </ExecutionHostContext.Provider></Tooltip.Provider>);
  const editor = screen.getByRole('textbox', { name: 'Message to Pi' });
  const send = screen.getByRole('button', { name: 'Send message' });
  await screen.findByRole('button', { name: 'Model: April' });
  expect(send).toBeEnabled();
  act(() => useUiStore.getState().setSettingsOpen(true));
  act(() => useUiStore.getState().setSettingsOpen(false));
  expect(getHomeChatOptions).toHaveBeenCalledTimes(2);
  expect.soft(send).toBeDisabled();
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(startHomeChat).not.toHaveBeenCalled();
  expect(editor).toHaveValue('Change shop hours');
  await act(async () => refresh.resolve({ ...options, defaultModel: 'Test/May', defaultPermission: 'read-only' }));
  expect(screen.getByRole('button', { name: 'Model: May' })).toBeEnabled();
  expect(send).toBeEnabled();
  await act(async () => { fireEvent.click(send); });
  expect(startHomeChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    choices: expect.objectContaining({ model: { provider: 'Test', id: 'May' }, level: 'read-only' }),
  }));
});
