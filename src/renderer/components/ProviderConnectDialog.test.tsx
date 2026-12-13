import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ModelsDevListResult,
  ModelsDevMutationResult,
  ModelsDevProviderDetail,
  PiDesktopApi,
  ProviderLoginState,
} from '../../shared/contracts/ipc';
import { useRuntimeStore } from '../stores/runtimeStore';
import { resetLogoProbeCacheForTests } from './ProviderLogo';
import { ProviderConnectDialog } from './ProviderConnectDialog';

const loginState: ProviderLoginState = {
  status: 'idle',
  providers: [
    { id: 'anthropic', name: 'Anthropic', methods: ['oauth', 'api_key'], configured: true },
    { id: 'amazon-bedrock', name: 'Amazon Bedrock', methods: ['api_key'], configured: false },
    { id: 'xai', name: 'xAI', methods: ['oauth', 'api_key'], configured: false },
  ],
  providerId: null, providerName: null, method: null, prompt: null, message: null, deviceCode: null,
};

const catalog: ModelsDevListResult = {
  fetchedAt: 1,
  providers: [
    { id: 'anthropic', name: 'Anthropic', modelCount: 9, envVar: 'ANTHROPIC_API_KEY', baseUrl: 'https://api.anthropic.com/v1', api: 'anthropic-messages', docUrl: null, status: 'configured' },
    { id: 'crof', name: 'CrofAI', modelCount: 20, envVar: 'CROF_API_KEY', baseUrl: 'https://crof.ai/v1', api: 'openai-completions', docUrl: null, status: 'available' },
    { id: 'nvidia', name: 'NVIDIA', modelCount: 12, envVar: 'NVIDIA_API_KEY', baseUrl: 'https://integrate.api.nvidia.com/v1', api: 'openai-completions', docUrl: null, status: 'available' },
  ],
};

const crofDetail: ModelsDevProviderDetail = {
  id: 'crof', name: 'CrofAI', baseUrl: 'https://crof.ai/v1', envVar: 'CROF_API_KEY', api: 'openai-completions', docUrl: null,
  models: [{ id: 'kimi-k3', name: 'Kimi K3', reasoning: true, toolCall: true, structuredOutput: true, imageInput: true, contextWindow: 1_000_000, maxTokens: 262_144, effortValues: ['none', 'low', 'high', 'max'], costInput: 2, costOutput: 8 }],
};

const nvidiaDetail: ModelsDevProviderDetail = {
  id: 'nvidia', name: 'NVIDIA', baseUrl: 'https://integrate.api.nvidia.com/v1', envVar: 'NVIDIA_API_KEY', api: 'openai-completions', docUrl: null,
  models: [{ id: 'llama-x', name: 'Llama X', reasoning: false, toolCall: true, structuredOutput: false, imageInput: false, contextWindow: 128_000, maxTokens: 16_384, effortValues: [], costInput: 0, costOutput: 0 }],
};

const mutation: ModelsDevMutationResult = { providerId: 'crof', providerName: 'CrofAI', modelCount: 20, state: {} as ModelsDevMutationResult['state'] };

let bridge: Record<string, unknown>;

function setRuntime(patch: Record<string, unknown>) {
  useRuntimeStore.getState().setRuntime({
    status: 'ready', project: null, sessionId: null, sessionFile: null, streaming: false,
    model: null, models: [], thinkingLevel: 'medium', messages: [], commands: [], error: null,
    providerLogin: loginState,
    ...patch,
  });
}

beforeEach(() => {
  bridge = {
    initializeProviderLogin: vi.fn(async () => ({ ...loginState } as never)),
    startProviderLogin: vi.fn(async () => ({ ...loginState } as never)),
    cancelProviderLogin: vi.fn(async () => ({ ...loginState } as never)),
    respondProviderLogin: vi.fn(async () => ({ ...loginState } as never)),
    logoutProvider: vi.fn(async () => ({ ...loginState } as never)),
    listModelsDevProviders: vi.fn(async () => catalog),
    getModelsDevProvider: vi.fn(async (providerId: string) => (providerId === 'nvidia' ? nvidiaDetail : crofDetail)),
    addModelsDevProvider: vi.fn(async (input: { providerId: string; apiKey?: string }) => ({ providerId: input.providerId, providerName: input.providerId === 'nvidia' ? 'NVIDIA' : 'CrofAI', modelCount: input.providerId === 'nvidia' ? 12 : 20, state: {} } as never)),
    removeModelsDevProvider: vi.fn(async () => mutation),
  };
  Object.defineProperty(window, 'piDesktop', { configurable: true, writable: true, value: bridge });
  setRuntime({});
});

afterEach(() => {
  delete (window as { piDesktop?: unknown }).piDesktop;
  resetLogoProbeCacheForTests();
});

describe('ProviderConnectDialog opening gate', () => {
  it('waits out the logo prefetch budget before mounting, then appears fully formed', async () => {
    // jsdom Images never fire, so the 200ms budget is the only ready path.
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    expect(screen.queryByText('Connect a provider')).toBeNull();
    expect(await screen.findByText('Connect a provider', {}, { timeout: 2_000 })).toBeInTheDocument();
  });
});

describe('ProviderConnectDialog list', () => {
  it('merges sign-in and catalog providers into one list with methods on the right', async () => {
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    expect(await screen.findByText('Amazon Bedrock')).toBeInTheDocument();
    // Right-side meta shows the sign-in method for builtin providers.
    expect(screen.getByText('API key')).toBeInTheDocument(); // amazon-bedrock
    expect(screen.getByText('OAuth · API key')).toBeInTheDocument(); // xai
    expect(screen.getByText('Connected')).toBeInTheDocument(); // anthropic
    expect(screen.getByText('20 models')).toBeInTheDocument(); // crof
    // The catalog row for a builtin provider is suppressed (no duplicate noise).
    const crofRows = screen.getAllByText('CrofAI');
    expect(crofRows).toHaveLength(1);
  });

  it('loads fresh lists on open and filters by query', async () => {
    // Settings path: no sign-in list yet, so the dialog initializes it itself.
    setRuntime({ providerLogin: { ...loginState, providers: [] } });
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await screen.findByText('CrofAI');
    expect(bridge.listModelsDevProviders).toHaveBeenCalledTimes(1);
    expect(bridge.initializeProviderLogin).toHaveBeenCalledTimes(1);
    await userEvent.type(screen.getByLabelText('Search providers'), 'nvid');
    expect(screen.getByText('NVIDIA')).toBeInTheDocument();
    expect(screen.queryByText('CrofAI')).not.toBeInTheDocument();
  });

  it('shows a retry state when the catalog cannot load', async () => {
    bridge.listModelsDevProviders = vi.fn(async () => { throw new Error(JSON.stringify({ message: 'models.dev is offline' })); });
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    expect(await screen.findByText('models.dev is offline')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('renders provider logos as currentColor masks', async () => {
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await screen.findByText('CrofAI');
    const bedrockRow = screen.getByText('Amazon Bedrock').closest('.provider-dialog-row')!;
    const logo = bedrockRow.querySelector('.provider-logo') as HTMLElement;
    expect(logo).not.toBeNull();
    expect(logo.querySelector('img')).toBeNull();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('ProviderConnectDialog catalog availability', () => {
  it('keeps built-ins searchable in offline mode without offering a futile retry or exposing IPC details', async () => {
    const user = userEvent.setup();
    const logoRequest = vi.spyOn(HTMLImageElement.prototype, 'src', 'set');
    const payload = JSON.stringify({ code: 'PI_RUNTIME_ERROR', message: 'models.dev is disabled because PI_OFFLINE is set.', retryable: true });
    bridge.listModelsDevProviders = vi.fn().mockRejectedValue(new Error(`Error invoking remote method 'modelsdev:list': Error: ${payload}`));
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);

    const search = await screen.findByRole('textbox', { name: 'Search providers' });
    expect(screen.getByRole('status')).toHaveTextContent(/offline mode.*built-in providers/i);
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/modelsdev:list|PI_OFFLINE|PI_RUNTIME_ERROR|retryable|loaded live/i);
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    await user.type(search, 'missing');
    expect(screen.getByText(/no provider matches/i)).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, '  AMAZON-bedrock  {Enter}');
    expect(await screen.findByRole('button', { name: /use an api key/i })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(screen.getByRole('textbox')).toHaveValue('  AMAZON-bedrock  ');
    expect(logoRequest).not.toHaveBeenCalled();
  });

  it('initializes local sign-in before a project exists and handles a missing catalog bridge', async () => {
    setRuntime({ providerLogin: null });
    const init = deferred<{ providerLogin: ProviderLoginState }>();
    bridge.initializeProviderLogin = vi.fn().mockReturnValue(init.promise);
    delete bridge.listModelsDevProviders;
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    expect(await screen.findByRole('status')).toHaveTextContent(/loading providers/i);
    await act(async () => init.resolve({ providerLogin: loginState }));
    expect(screen.getByText('Amazon Bedrock')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/loaded live/i);
  });

  it('keeps an updated runtime list when a slow initialization returns older sign-in options', async () => {
    setRuntime({ providerLogin: undefined });
    const init = deferred<{ providerLogin: ProviderLoginState }>();
    bridge.initializeProviderLogin = vi.fn().mockReturnValue(init.promise);
    delete bridge.listModelsDevProviders;
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await screen.findByText('Loading providers…');
    act(() => setRuntime({ providerLogin: { ...loginState, providers: loginState.providers.filter((row) => row.id === 'xai') } }));
    await act(async () => init.resolve({ providerLogin: loginState }));
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option')).toHaveTextContent('xAI');
  });

  it('suppresses retry for a permanent failure and keeps the sign-in options', async () => {
    bridge.listModelsDevProviders = vi.fn().mockRejectedValue(new Error(JSON.stringify({
      code: 'INVALID_REQUEST', retryable: false, message: 'Internal reason /private/logs',
    })));
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    expect(await screen.findByText('Amazon Bedrock')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Catalog unavailable');
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/INVALID_REQUEST|private/i);
  });

  it('redacts a transient failure and keeps the selected built-in when a retry inserts new rows before it', async () => {
    const user = userEvent.setup();
    const next = deferred<ModelsDevListResult>();
    bridge.listModelsDevProviders = vi.fn().mockRejectedValueOnce(new Error('fetch failed at /private/logs'))
      .mockReturnValueOnce(next.promise);
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    const retry = await screen.findByRole('button', { name: /retry/i });
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/private|loaded live/i);
    await user.click(retry);
    expect(screen.getByRole('textbox')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('xAI');
    await act(async () => next.resolve(catalog));
    expect(screen.getByText('NVIDIA')).toBeInTheDocument();
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('xAI');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('xAI');
    expect(bridge.getModelsDevProvider).not.toHaveBeenCalled();
  });

  it('discards a late catalog across close and reopen and clears the previous query and selection', async () => {
    const user = userEvent.setup();
    const old = deferred<ModelsDevListResult>();
    bridge.listModelsDevProviders = vi.fn().mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ ...catalog, providers: catalog.providers.filter((row) => row.id !== 'crof') });
    const view = (open: boolean) => <ProviderConnectDialog open={open} onOpenChange={() => undefined} />;
    const { rerender } = render(view(true));
    await user.type(await screen.findByRole('textbox'), 'bedrock');
    await user.click(screen.getByText('Amazon Bedrock'));
    rerender(view(false));
    rerender(view(true));
    expect(await screen.findByText('NVIDIA')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('');
    await act(async () => old.resolve(catalog));
    expect(screen.queryByText('CrofAI')).toBeNull();
    expect(screen.getByText('NVIDIA')).toBeInTheDocument();
  });

  it('ignores a previous detail request after going back and selecting a different provider', async () => {
    const user = userEvent.setup();
    const old = deferred<ModelsDevProviderDetail>();
    bridge.getModelsDevProvider = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(nvidiaDetail);
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await user.click(await screen.findByText('CrofAI'));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByText('NVIDIA'));
    expect(await screen.findByText('Llama X')).toBeInTheDocument();
    await act(async () => old.resolve(crofDetail));
    expect(screen.queryByText('Kimi K3')).toBeNull();
    expect(screen.getByPlaceholderText('NVIDIA_API_KEY value')).toBeInTheDocument();
  });
});

describe('ProviderConnectDialog sign-in flow', () => {
  it('cancels a pending login on Escape, returns focus, and ignores a late completion on reopen', async () => {
    const user = userEvent.setup();
    const started = deferred<{ providerLogin: ProviderLoginState }>();
    bridge.startProviderLogin = vi.fn().mockReturnValue(started.promise);
    function Launcher() {
      const [open, setOpen] = useState(false);
      return <>
        <button type="button" onClick={() => setOpen(true)}>Connect</button>
        <ProviderConnectDialog open={open} onOpenChange={setOpen} />
      </>;
    }
    render(<Launcher />);
    const launcher = screen.getByRole('button', { name: 'Connect' });
    await user.click(launcher);
    await user.click(await screen.findByText('Amazon Bedrock'));
    await user.click(screen.getByRole('button', { name: /use an api key/i }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(launcher).toHaveFocus());
    expect(bridge.cancelProviderLogin).toHaveBeenCalledTimes(1);
    await user.click(launcher);
    expect(await screen.findByRole('textbox')).toHaveFocus();
    await act(async () => started.resolve({ providerLogin: { ...loginState, providerId: 'amazon-bedrock' } }));
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Connect a provider');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(launcher).toHaveFocus());
    expect(bridge.cancelProviderLogin).toHaveBeenCalledTimes(1);
  });

  it('shows the sign-in methods for a builtin provider and starts an API-key login', async () => {
    const user = userEvent.setup();
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await user.click(await screen.findByText('Amazon Bedrock'));
    expect(await screen.findByRole('button', { name: /use an api key/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /use an api key/i }));
    expect(bridge.startProviderLogin).toHaveBeenCalledWith({ providerId: 'amazon-bedrock', method: 'api_key' });
  });

  it('shows sign-out for connected providers and a working state during login', async () => {
    const user = userEvent.setup();
    setRuntime({
      providerLogin: { ...loginState, status: 'working', providerId: 'xai', providerName: 'xAI', message: 'A secure browser window opened.' },
    });
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await user.click(await screen.findByText('xAI'));
    expect(await screen.findByText('A secure browser window opened.')).toBeInTheDocument();
  });

  it('renders the secret prompt form when the SDK asks for a credential', async () => {
    const user = userEvent.setup();
    setRuntime({
      providerLogin: { ...loginState, status: 'awaiting-input', providerId: 'amazon-bedrock', prompt: { id: 'p1', type: 'secret', message: 'Enter API key', placeholder: 'sk-...' } },
    });
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await user.click(await screen.findByText('Amazon Bedrock'));
    const field = await screen.findByPlaceholderText('sk-...');
    expect(screen.getByRole('button', { name: /continue/i })).toBeDisabled();
    await userEvent.type(field, 'sk-test');
    expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled();
  });

  it('uses the themed select for SDK option prompts and submits the selected value', async () => {
    const user = userEvent.setup();
    setRuntime({
      providerLogin: {
        ...loginState,
        status: 'awaiting-input',
        providerId: 'amazon-bedrock',
        providerName: 'Amazon Bedrock',
        prompt: {
          id: 'p1',
          type: 'select',
          message: 'Select Amazon Bedrock login method:',
          options: [
            { id: 'oauth', label: 'Browser sign-in' },
            { id: 'api_key', label: 'API key' },
          ],
        },
      },
    });
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await user.click(await screen.findByText('Amazon Bedrock'));

    const select = await screen.findByRole('combobox', { name: 'Login method' });
    expect(select).toHaveTextContent('Select…');
    expect(select).toHaveFocus();
    expect(screen.getByRole('button', { name: /continue/i })).toBeDisabled();

    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Browser sign-in' }));
    expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(bridge.respondProviderLogin).toHaveBeenCalledWith({ promptId: 'p1', value: 'oauth' });
  });

  it('offers removal for models.dev-managed providers from the catalog detail', async () => {
    const user = userEvent.setup();
    setRuntime({ modelsDevManaged: [{ id: 'crof', name: 'CrofAI', baseUrl: 'https://crof.ai/v1', envVar: 'CROF_API_KEY', api: 'openai-completions', modelCount: 20, addedAt: 1, checkedAt: 1, credentialConfigured: false }] });
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    expect(await screen.findByRole('option', { name: /CrofAI/i })).toHaveTextContent('Added');
    await user.click(await screen.findByText('CrofAI'));
    const remove = await screen.findByRole('button', { name: /remove from fate ui/i });
    // The add flow is replaced by removal for already-managed providers.
    expect(screen.queryByRole('button', { name: /add \d+ models/i })).not.toBeInTheDocument();
    await user.click(remove);
    await waitFor(() => expect(bridge.removeModelsDevProvider).toHaveBeenCalledWith('crof'));
  });
});

describe('ProviderConnectDialog add flow', () => {
  it('keeps the active provider open after a previous add finishes in the background', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const pending = deferred<ModelsDevMutationResult>();
    bridge.addModelsDevProvider = vi.fn().mockReturnValue(pending.promise);
    render(<ProviderConnectDialog open onOpenChange={onOpenChange} />);
    await user.click(await screen.findByText('CrofAI'));
    await user.click(await screen.findByRole('button', { name: /add \d+ models/i }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByText('NVIDIA'));
    await act(async () => pending.resolve(mutation));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('NVIDIA');
    expect(screen.getByRole('button', { name: /add \d+ models/i })).toBeEnabled();
  });

  it('adds a catalog provider with an optional API key', async () => {
    const onNotice = vi.fn();
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<ProviderConnectDialog open onOpenChange={onOpenChange} onNotice={onNotice} />);
    await user.click(await screen.findByText('NVIDIA'));
    await user.type(await screen.findByPlaceholderText('NVIDIA_API_KEY value'), 'nvkey');
    await user.click(await screen.findByRole('button', { name: /add \d+ models/i }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(bridge.addModelsDevProvider).toHaveBeenCalledWith({
      providerId: 'nvidia', apiKey: 'nvkey',
      expected: { baseUrl: 'https://integrate.api.nvidia.com/v1', envVar: 'NVIDIA_API_KEY', api: 'openai-completions' },
    });
    expect(onNotice).toHaveBeenCalledWith('success', 'NVIDIA added', expect.any(String));
  });

  it('surfaces add errors inline', async () => {
    bridge.addModelsDevProvider = vi.fn(async () => { throw new Error(JSON.stringify({ message: 'Provider add failed' })); });
    const user = userEvent.setup();
    render(<ProviderConnectDialog open onOpenChange={() => undefined} />);
    await user.click(await screen.findByText('NVIDIA'));
    await user.click(await screen.findByRole('button', { name: /add \d+ models/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Provider add failed');
  });
});
