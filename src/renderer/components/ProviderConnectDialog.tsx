import { getDesktopApi, getDesktopApiOptional } from '../platform/api';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, ArrowRight, Check, ExternalLink, KeyRound, LoaderCircle, LogOut, RefreshCw, Search, ShieldCheck, Trash2, WifiOff, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type {
  ModelsDevMutationResult,
  ModelsDevProviderDetail,
  ModelsDevProviderSummary,
  ProviderLoginState,
} from '../../shared/contracts/ipc';
import { useRuntimeStore } from '../stores/runtimeStore';
import { IconButton } from './IconButton';
import { restoreTriggerFocus } from './AppTooltip';
import { ProviderLogo, prefetchProviderLogos } from './ProviderLogo';
import { SelectControl } from './SelectControl';

/**
 * The one provider window in Fate UI. Used by /login ("Connect a provider",
 * including the first-run flow) and by Settings → AI settings → Add provider.
 *
 * A single searchable list holds every provider two ways:
 * - Sign-in providers from the Pi runtime (OAuth / API key methods, sign-out).
 * - The live models.dev catalog (~190 providers); picking one adds it with
 *   its full model list and an optional API key.
 *
 * The sign-in list stays usable independently of the remote catalog.
 */

interface ProviderConnectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Optional settings-style toast for add/remove outcomes. */
  onNotice?: (kind: 'success' | 'error', title: string, message: string) => void;
  /** Fires after a models.dev provider was added (models refresh themselves through RuntimeState). */
  onAdded?: () => void;
}

interface SelectableProvider {
  readonly kind: 'builtin' | 'catalog';
  readonly id: string;
  readonly name: string;
  readonly methods: readonly ('oauth' | 'api_key')[];
  readonly configured: boolean;
  readonly managed: boolean;
  readonly modelCount: number | null;
}

const API_LABELS: Record<string, string> = {
  'openai-completions': 'OpenAI-compatible',
  'anthropic-messages': 'Anthropic',
  'google-generative-ai': 'Google',
  'google-vertex': 'Vertex AI',
  'bedrock-converse-stream': 'Bedrock',
  'mistral-conversations': 'Mistral',
};

export const modelsDevApiLabel = (api: string): string => API_LABELS[api] ?? api;

function methodLabel(methods: readonly ('oauth' | 'api_key')[]): string {
  const parts = methods.map((method) => (method === 'oauth' ? 'OAuth' : 'API key'));
  return parts.join(' · ');
}

function providerStatus(row: SelectableProvider): string {
  if (row.kind === 'builtin') return row.configured ? 'Connected' : methodLabel(row.methods);
  // Catalog membership alone cannot establish that credentials exist.
  if (row.managed) return 'Added';
  return row.configured ? 'Configured' : `${row.modelCount} models`;
}

type CatalogFailure = { message: string; retryable: boolean; offline?: boolean };
type CatalogState =
  | { status: 'loading' | 'unsupported' }
  | { status: 'ready'; providers: ModelsDevProviderSummary[] }
  | { status: 'failed'; error: CatalogFailure };

// Electron can wrap a serialized AppError in its own exception. Use the
// payload to distinguish recovery options, never as display copy.
function catalogFailure(error: unknown, fallback: string): CatalogFailure {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const payload = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '');
  let retryable = true;
  let message = payload;
  if (payload.startsWith('{')) {
    try {
      const parsed = JSON.parse(payload) as { message?: unknown; retryable?: unknown; code?: unknown };
      retryable = parsed.retryable !== false;
      if (typeof parsed.message === 'string') message = parsed.message;
      if (parsed.code === 'RUN_ACTIVE') return { message: 'Wait for the current operation to finish.', retryable };
    } catch { /* An unrecognized error still gets a safe fallback. */ }
  }
  if (/\bPI_OFFLINE\b/u.test(message)) return { message: 'Offline mode', retryable: false, offline: true };
  if (/\boffline\b/iu.test(message)) return { message: 'models.dev is offline', retryable };
  return { message: fallback, retryable };
}

function useProviderCatalog() {
  const [catalog, setCatalog] = useState<CatalogState>({ status: 'loading' });
  const [ready, setReady] = useState(false);
  const [request, setRequest] = useState(0);

  useEffect(() => {
    let active = true;
    // The catalog tells us whether remote logos are allowed. Never hold
    // local sign-in behind a slow catalog or logo download for over 200ms.
    const timer = setTimeout(() => setReady(true), 200);
    async function load() {
      const desktop = getDesktopApiOptional();
      if (typeof desktop?.listModelsDevProviders !== 'function') {
        setCatalog({ status: 'unsupported' });
        setReady(true);
        return;
      }
      setCatalog({ status: 'loading' });
      try {
        const { providers } = await desktop.listModelsDevProviders();
        if (!active) return;
        setCatalog({ status: 'ready', providers });
        const builtins = useRuntimeStore.getState().runtime.providerLogin?.providers ?? [];
        await prefetchProviderLogos([...builtins, ...providers].map((provider) => provider.id), 200);
      } catch (error) {
        if (active) setCatalog({ status: 'failed', error: catalogFailure(error, 'Catalog unavailable') });
      } finally {
        if (active) setReady(true);
      }
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [request]);
  return { catalog, ready, retry: () => setRequest((current) => current + 1) };
}

export function ProviderConnectDialog(props: ProviderConnectDialogProps) {
  // Each opening owns its own catalog, pending requests and form values.
  return props.open ? <OpenProviderConnectDialog {...props} /> : null;
}

function OpenProviderConnectDialog({ onOpenChange, onNotice, onAdded }: ProviderConnectDialogProps) {
  const providerLogin = useRuntimeStore((state) => state.runtime.providerLogin);
  const [loginOnOpen] = useState(providerLogin);
  const [initialLogin, setInitialLogin] = useState<ProviderLoginState | 'loading' | 'failed' | undefined>(
    () => loginOnOpen?.providers.length ? undefined : 'loading',
  );
  const managedProviders = useRuntimeStore((state) => state.runtime.modelsDevManaged) ?? [];
  const { catalog, ready, retry } = useProviderCatalog();
  const listId = useId();
  const search = useRef<HTMLInputElement>(null);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState('');
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectionRevision = useRef(0);
  const [detail, setDetail] = useState<ModelsDevProviderDetail | null>(null);
  const [detailError, setDetailError] = useState<CatalogFailure | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  // Sign-in flow state (ported from the former provider-login dialog).
  const [value, setValue] = useState('');
  const [started, setStarted] = useState(false);
  const [pendingStart, setPendingStart] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // Auto-close may only fire after the flow went active (working /
  // awaiting-input) and settled back to idle — otherwise a stale pre-start
  // snapshot plus an already-configured provider would close instantly.
  const loginAttemptRef = useRef<{ providerId: string; sawActive: boolean } | null>(null);

  // The initialization reply can arrive before the first runtime event.
  // Once a newer event arrives, it owns both the provider list and prompts.
  const initial = providerLogin === loginOnOpen ? initialLogin : undefined;
  const login: ProviderLoginState = (typeof initial === 'object' ? initial : providerLogin) ??
    { status: 'idle', providers: [], providerId: null, providerName: null, method: null, prompt: null, message: null, deviceCode: null };
  const loginUnavailable = initial === 'failed' || (login.status === 'error' && !login.providerId);
  const loginActive = login.status === 'working' || login.status === 'awaiting-input';
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);

  useEffect(() => {
    let active = true;
    // /login already initialized the sign-in options; Home and Settings may not have.
    if (!loginOnOpen?.providers.length) {
      const request = getDesktopApiOptional()?.initializeProviderLogin?.();
      if (!request) setInitialLogin(undefined);
      void request?.then((state) => { if (active) setInitialLogin(state.providerLogin); })
        .catch(() => { if (active) setInitialLogin('failed'); });
    }
    return () => {
      active = false;
      selectionRevision.current++;
      if (loginAttemptRef.current) {
        loginAttemptRef.current = null;
        void getDesktopApiOptional()?.cancelProviderLogin().catch(() => onNotice?.('error', 'Sign-in cancellation', 'Cancellation could not be confirmed. Check provider sign-in before retrying.'));
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginOnOpen]);

  useEffect(() => {
    const attempt = loginAttemptRef.current;
    if (!started || !attempt || login.providerId !== attempt.providerId) return;
    if (loginActive) attempt.sawActive = true;
    if (attempt.sawActive && login.status === 'idle') {
      loginAttemptRef.current = null;
      if (login.message) onNotice?.('success', 'Provider connected', login.message);
      onOpenChange(false);
    }
  }, [login.status, login.providers, login.providerId, login.message, onOpenChange, onNotice, started, loginActive]);

  const builtinById = useMemo(() => new Map(login.providers.map((provider) => [provider.id, provider])), [login.providers]);
  const managedIds = useMemo(() => new Set(managedProviders.map((managed) => managed.id)), [managedProviders]);

  const rows = useMemo<SelectableProvider[]>(() => {
    const merged: SelectableProvider[] = login.providers.map((provider) => ({
      kind: 'builtin' as const,
      id: provider.id,
      name: provider.name,
      methods: provider.methods,
      configured: provider.configured,
      managed: managedIds.has(provider.id),
      modelCount: null,
    }));
    for (const summary of catalog.status === 'ready' ? catalog.providers : []) {
      // Providers the Pi runtime already serves are reached through their
      // sign-in row; showing a second disabled catalog row is noise.
      if (builtinById.has(summary.id)) continue;
      merged.push({
        kind: 'catalog' as const,
        id: summary.id,
        name: summary.name,
        methods: summary.envVar ? ['api_key' as const] : [],
        configured: summary.status !== 'available',
        managed: managedIds.has(summary.id) || summary.status === 'managed',
        modelCount: summary.modelCount,
      });
    }
    return merged.sort((left, right) => left.name.localeCompare(right.name));
  }, [login.providers, catalog, builtinById, managedIds]);

  const trimmedQuery = query.trim().toLowerCase();
  const visible = trimmedQuery
    ? rows.filter((row) => row.name.toLowerCase().includes(trimmedQuery) || row.id.toLowerCase().includes(trimmedQuery))
    : rows;
  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const selectedBuiltin = selected?.kind === 'builtin' ? builtinById.get(selected.id) ?? null : null;
  const selectedManaged = managedProviders.find((managed) => managed.id === selectedId) ?? null;
  const highlightedIndex = visible.findIndex((row) => row.id === highlightedId);
  const highlightedOption = highlightedIndex < 0 ? undefined : `${listId}-${highlightedIndex}`;
  useLayoutEffect(() => {
    if (highlightedOption && !selected) document.getElementById(highlightedOption)?.scrollIntoView({ block: 'nearest' });
  }, [highlightedOption, selected]);
  useLayoutEffect(() => {
    if (selected?.kind === 'catalog') detailTitle.current?.focus({ preventScroll: true });
  }, [selected?.id, selected?.kind]);

  const openDetail = (row: SelectableProvider) => {
    const revision = ++selectionRevision.current;
    setHighlightedId(row.id);
    setSelectedId(row.id);
    setDetail(null); setDetailError(null); setApiKey(''); setAddError(null);
    setAdding(false); setRemoving(false);
    setValue(''); setStartError(null);
    if (row.kind !== 'catalog') return;
    const desktop = getDesktopApiOptional();
    if (typeof desktop?.getModelsDevProvider !== 'function') {
      setDetailError({ message: 'Provider details unavailable', retryable: false });
      return;
    }
    void desktop.getModelsDevProvider(row.id)
      .then((result) => {
        if (selectionRevision.current !== revision) return;
        if (result.id === row.id) setDetail(result);
        else setDetailError({ message: 'Provider details unavailable', retryable: true });
      })
      .catch((error: unknown) => {
        if (selectionRevision.current === revision) setDetailError(catalogFailure(error, 'Provider details unavailable'));
      });
  };

  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!visible.length || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const { key } = event;
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter') return;
    event.preventDefault();
    if (key === 'Enter') {
      const row = visible[highlightedIndex] ?? visible[0];
      if (row) openDetail(row);
      return;
    }
    const index = key === 'ArrowDown' ? (highlightedIndex + 1) % visible.length
      : highlightedIndex <= 0 ? visible.length - 1 : highlightedIndex - 1;
    setHighlightedId(visible[index]!.id);
  };

  const add = () => {
    if (!selectedId || adding || !detail || detail.id !== selectedId) return;
    const revision = selectionRevision.current;
    setAdding(true); setAddError(null);
    const trimmedKey = apiKey.trim();
    const expected = { baseUrl: detail.baseUrl, envVar: detail.envVar, api: detail.api };
    getDesktopApiOptional()?.addModelsDevProvider({ providerId: selectedId, expected, ...(trimmedKey && { apiKey: trimmedKey }) })
      .then((result: ModelsDevMutationResult) => {
        if (selectionRevision.current !== revision) return;
        onNotice?.('success', `${result.providerName} added`, `${result.modelCount} models added to Fate UI.`);
        onAdded?.();
        onOpenChange(false);
      })
      .catch((error: unknown) => {
        if (selectionRevision.current === revision) setAddError(catalogFailure(error, 'Provider add failed').message);
      })
      .finally(() => { if (selectionRevision.current === revision) setAdding(false); });
  };

  const removeManaged = () => {
    if (!selectedId || removing) return;
    const revision = selectionRevision.current;
    setRemoving(true);
    getDesktopApiOptional()?.removeModelsDevProvider(selectedId)
      .then((result: ModelsDevMutationResult) => {
        if (selectionRevision.current !== revision) return;
        onNotice?.('success', `${result.providerName} removed`, 'The provider and its models were removed from Fate UI provider storage.');
        setSelectedId(null);
        if (catalog.status === 'ready') retry();
      })
      .catch((error: unknown) => {
        if (selectionRevision.current === revision) setAddError(catalogFailure(error, 'Provider removal failed').message);
      })
      .finally(() => { if (selectionRevision.current === revision) setRemoving(false); });
  };

  const start = (method: 'oauth' | 'api_key') => {
    if (!selectedBuiltin || !getDesktopApiOptional() || pendingStart) return;
    const attempt = { providerId: selectedBuiltin.id, sawActive: false };
    loginAttemptRef.current = attempt;
    setStarted(true);
    setValue('');
    setStartError(null);
    setPendingStart(true);
    void getDesktopApi().startProviderLogin({ providerId: attempt.providerId, method })
      .then((state) => {
        if (loginAttemptRef.current !== attempt) return;
        const result = state.providerLogin;
        if (result?.status === 'error') {
          setStartError(result.message ?? 'Provider sign-in could not start. Try again.');
        } else if (result?.providerId === attempt.providerId) {
          attempt.sawActive = result.status === 'working' || result.status === 'awaiting-input';
          if (result.status === 'idle') {
            loginAttemptRef.current = null;
            if (result.message) onNotice?.('success', 'Provider connected', result.message);
            onOpenChange(false);
          }
        }
      })
      .catch(() => {
        if (loginAttemptRef.current === attempt) setStartError('Provider sign-in could not start. Try again.');
      })
      .finally(() => { if (loginAttemptRef.current === attempt) setPendingStart(false); });
  };

  const respond = () => {
    if (!login.prompt || !getDesktopApiOptional()) return;
    const answer = value;
    const attempt = loginAttemptRef.current;
    setStartError(null);
    void getDesktopApi().respondProviderLogin({ promptId: login.prompt.id, value: answer })
      .then((state) => {
        if (loginAttemptRef.current !== attempt) return;
        if (state.providerLogin?.status === 'error') {
          setStartError(state.providerLogin.message ?? 'The sign-in response could not be accepted. Try again.');
        } else setValue((current) => current === answer ? '' : current);
      })
      .catch(() => {
        if (loginAttemptRef.current === attempt) setStartError('The sign-in response could not be accepted. Check the active prompt and try again.');
      });
  };

  const cancelLogin = () => {
    const shouldCancel = (loginActive && login.providerId === selectedBuiltin?.id) || pendingStart || loginAttemptRef.current !== null;
    loginAttemptRef.current = null;
    setStarted(false);
    setPendingStart(false);
    setValue('');
    setStartError(null);
    if (shouldCancel) void getDesktopApiOptional()?.cancelProviderLogin()
      .catch(() => onNotice?.('error', 'Sign-in cancellation', 'Cancellation could not be confirmed. Check provider sign-in before retrying.'));
  };

  const close = () => {
    cancelLogin();
    onOpenChange(false);
  };

  const currentLogin = login.providerId === selectedBuiltin?.id;
  const blockingPrompt = currentLogin && login.status === 'awaiting-input' && login.prompt && login.prompt.type !== 'manual_code' ? login.prompt : null;
  const manualPrompt = currentLogin && login.prompt?.type === 'manual_code' ? login.prompt : null;
  const working = pendingStart || (currentLogin && loginActive);
  const workingMessage = pendingStart && (!currentLogin || login.status === 'idle') ? 'Starting sign-in…' : login.message ?? 'Working…';

  return (
    <Dialog.Root open={ready} onOpenChange={(next) => { if (!next) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="provider-dialog-overlay" />
        <Dialog.Content className="provider-dialog-content" aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            if (!search.current) return;
            event.preventDefault();
            search.current.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocus.current;
            returnFocus.current = null;
            restoreTriggerFocus(target);
          }}>
          <div className="provider-dialog-head">
            {selected ? (
              <IconButton type="button" label="Back" terminalLabel="back" onClick={() => {
                selectionRevision.current++;
                setSelectedId(null);
                setDetail(null);
                setApiKey('');
                cancelLogin();
              }}><ArrowLeft size={16} /></IconButton>
            ) : (
              <Dialog.Title className="provider-dialog-title">Connect a provider</Dialog.Title>
            )}
            <IconButton type="button" label="Close" terminalLabel="x" onClick={close}><X size={16} /></IconButton>
          </div>

          {startError && <p className="provider-dialog-error" role="alert">{startError}</p>}
          {!selected && (
            <>
              {loginUnavailable && <p className="provider-dialog-error" role="alert">Provider sign-in options could not load.</p>}
              <div className="provider-dialog-search">
                <Search size={14} aria-hidden="true" />
                <input
                  ref={search}
                  value={query}
                  onChange={(event) => { setQuery(event.target.value); setHighlightedId(null); }}
                  onKeyDown={navigate}
                  placeholder={rows.length ? `Search ${rows.length} providers` : 'Search providers'}
                  autoFocus
                  aria-label="Search providers"
                  aria-controls={listId}
                  aria-activedescendant={highlightedOption}
                  aria-autocomplete="list"
                />
              </div>
              <div id={listId} className="provider-dialog-list" role="listbox" aria-label="Providers">
                {visible.map((row, index) => (
                  <button
                    key={`${row.kind}:${row.id}`}
                    id={`${listId}-${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === highlightedIndex}
                    className="provider-dialog-row"
                    data-kind={row.kind}
                    data-configured={row.configured || undefined}
                    onClick={() => openDetail(row)}
                  >
                    {catalog.status === 'ready' && <ProviderLogo providerId={row.id} size={16} />}
                    <span className="provider-dialog-row-name">{row.name}</span>
                    <span className="provider-dialog-row-meta">{providerStatus(row)}</span>
                  </button>
                ))}
              </div>
              {visible.length === 0 && initial !== 'loading' && catalog.status !== 'loading' && (
                <div className="provider-dialog-state" role="status">{trimmedQuery ? `No provider matches “${query.trim()}”.` : 'No providers available.'}</div>
              )}
              {(catalog.status === 'loading' || initial === 'loading') && (
                <div className="provider-dialog-foot" role="status">
                  <LoaderCircle className="provider-dialog-spinner" size={13} aria-hidden="true" />
                  {initial === 'loading' ? 'Loading providers…' : 'Loading catalog…'}
                </div>
              )}
              {catalog.status === 'failed' && (
                <div className="provider-dialog-foot" role="status">
                  {catalog.error.offline && <WifiOff size={13} aria-hidden="true" />}
                  <span>{catalog.error.message}</span>
                  {rows.length > 0 && <span>· Built-in providers only</span>}
                  {catalog.error.retryable && (
                    <IconButton type="button" label="Retry" terminalLabel="retry" onClick={() => { search.current?.focus(); retry(); }}>
                      <RefreshCw size={14} />
                    </IconButton>
                  )}
                </div>
              )}
              {catalog.status === 'ready' && (
                <div className="provider-dialog-foot"><a href="https://models.dev" target="_blank" rel="noreferrer">models.dev <ExternalLink size={10} /></a></div>
              )}
            </>
          )}

          {selected && selected.kind === 'builtin' && (
            <div className="provider-dialog-detail">
              <div className="provider-dialog-detail-head">
                {catalog.status === 'ready' && <ProviderLogo providerId={selected.id} size={22} />}
                <div>
                  <Dialog.Title className="provider-dialog-title">{selected.name}</Dialog.Title>
                  <small>{selected.id} · {methodLabel(selected.methods) || 'Sign-in'}</small>
                </div>
              </div>
              {login.status === 'error' && login.providerId === selected.id && !startError && <p className="provider-dialog-error" role="alert">{login.message}</p>}
              {login.status === 'idle' && login.providerId === selected.id && login.message && <p className="provider-dialog-prompt-message" role="status">{login.message}</p>}
              {blockingPrompt ? (
                <form className="provider-dialog-prompt" onSubmit={(event) => { event.preventDefault(); respond(); }}>
                  <p className="provider-dialog-prompt-message">{blockingPrompt.message}</p>
                  {blockingPrompt.type === 'select' ? (
                    <div className="provider-dialog-key provider-dialog-key--form">
                      <span>Choose an option</span>
                      <SelectControl
                        label="Login method"
                        value={value}
                        options={(blockingPrompt.options ?? []).map((option) => ({ value: option.id, label: option.label }))}
                        placeholder="Select…"
                        autoFocus
                        className="provider-dialog-select"
                        contentClassName="provider-dialog-select-content"
                        onValueChange={setValue}
                      />
                    </div>
                  ) : (
                    <label className="provider-dialog-key provider-dialog-key--form">
                      <span>{blockingPrompt.type === 'secret' ? 'Credential' : 'Response'}</span>
                      <input autoFocus type={blockingPrompt.type === 'secret' ? 'password' : 'text'} value={value} maxLength={20_000} placeholder={blockingPrompt.placeholder} autoComplete="off" onChange={(event) => setValue(event.target.value)} />
                    </label>
                  )}
                  <div className="provider-dialog-actions">
                    <span className="provider-dialog-assurance"><ShieldCheck size={13} aria-hidden="true" /> Stored locally</span>
                    <IconButton type="submit" label="Continue" terminalLabel="continue" disabled={!value}><ArrowRight size={16} /></IconButton>
                  </div>
                </form>
              ) : working ? (
                <div className="provider-dialog-working">
                  <LoaderCircle className="provider-dialog-spinner" size={17} aria-hidden="true" />
                  <div>
                    <strong>{selected.name} sign-in</strong>
                    <p>{workingMessage}</p>
                    {currentLogin && login.deviceCode && <code>{login.deviceCode.userCode}</code>}
                  </div>
                  <IconButton type="button" label="Cancel" terminalLabel="cancel" onClick={close}><X size={16} /></IconButton>
                </div>
              ) : (
                <div className="provider-dialog-methods">
                  {selected.methods.map((method, index) => (
                    <button key={method} autoFocus={index === 0} type="button" className="provider-dialog-method" onClick={() => start(method)}>
                      {method === 'oauth' ? <ExternalLink size={15} /> : <KeyRound size={15} />}
                      <span>
                        <strong>{method === 'oauth' ? 'Sign in in browser' : 'Use an API key'}</strong>
                        <small>{method === 'oauth' ? 'Provider sign-in page' : 'Stored locally'}</small>
                      </span>
                    </button>
                  ))}
                  {selected.configured && (
                    <IconButton type="button" terminalLabel="sign out" label={`Sign out of ${selected.name}`} onClick={() => void getDesktopApiOptional()?.logoutProvider(selected.id).catch(() => undefined)}>
                      <LogOut size={15} />
                    </IconButton>
                  )}
                  {selectedManaged && (
                    <IconButton type="button" terminalLabel="remove" label="Remove from Fate UI" disabled={removing} onClick={removeManaged}>
                      {removing ? <LoaderCircle className="provider-dialog-spinner" size={15} /> : <Trash2 size={15} />}
                    </IconButton>
                  )}
                  {addError && <p className="provider-dialog-error" role="alert">{addError}</p>}
                </div>
              )}
              {manualPrompt && (
                <details className="provider-dialog-manual">
                  <summary>Paste sign-in code</summary>
                  <form onSubmit={(event) => { event.preventDefault(); respond(); }}>
                    <p>{manualPrompt.message}</p>
                    <label className="provider-dialog-key provider-dialog-key--form">
                      <span>Code or URL</span>
                      <input type="text" value={value} maxLength={20_000} placeholder={manualPrompt.placeholder} autoComplete="off" onChange={(event) => setValue(event.target.value)} />
                    </label>
                    <div className="provider-dialog-actions">
                      <IconButton type="submit" label="Submit code" terminalLabel="submit" disabled={!value}><ArrowRight size={16} /></IconButton>
                    </div>
                  </form>
                </details>
              )}
            </div>
          )}

          {selected && selected.kind === 'catalog' && (
            <div className="provider-dialog-detail">
              <div className="provider-dialog-detail-head">
                <ProviderLogo providerId={selected.id} size={22} />
                <div>
                  <Dialog.Title className="provider-dialog-title" tabIndex={-1} ref={detailTitle}>{detail?.name ?? selected.name}</Dialog.Title>
                  <small>{selected.id} · {detail ? modelsDevApiLabel(detail.api) : '…'}</small>
                </div>
              </div>
              {!detail && !detailError && <div className="provider-dialog-state"><LoaderCircle className="provider-dialog-spinner" size={16} aria-hidden="true" /><span>Loading provider details…</span></div>}
              {detailError && (
                <div className="provider-dialog-state provider-dialog-state--error" role="alert">
                  <span>{detailError.message}</span>
                  {detailError.retryable && <IconButton type="button" label="Retry" terminalLabel="retry" onClick={() => openDetail(selected)}><RefreshCw size={14} /></IconButton>}
                </div>
              )}
              {detail && (
                <>
                  <dl className="provider-dialog-facts">
                    <div><dt>Endpoint</dt><dd><code>{detail.baseUrl}</code></dd></div>
                    <div><dt>API key</dt><dd>{detail.envVar ? <code>{detail.envVar}</code> : 'Not published'}</dd></div>
                    {detail.docUrl && <div><dt>Docs</dt><dd><a href={detail.docUrl} target="_blank" rel="noreferrer">Provider page <ExternalLink size={11} /></a></dd></div>}
                  </dl>
                  <div className="provider-dialog-models" aria-label="Models">
                    {detail.models.slice(0, 8).map((model) => (
                      <div className="provider-dialog-model" key={model.id}>
                        <span className="provider-dialog-model-name">{model.name}</span>
                        <span className="provider-dialog-model-meta">
                          {model.reasoning ? 'reasoning' : 'standard'}
                          {model.imageInput ? ' · images' : ''}
                          {model.toolCall ? ' · tools' : ''}
                          {` · ${Math.round(model.contextWindow / 1000)}k`}
                          {model.costInput > 0 || model.costOutput > 0 ? ` · $${model.costInput}/$${model.costOutput} per M` : ''}
                        </span>
                      </div>
                    ))}
                    {detail.models.length > 8 && <div className="provider-dialog-model provider-dialog-model--more">+ {detail.models.length - 8} more models</div>}
                  </div>
                  {selectedManaged ? (
                    <>
                      {addError && <p className="provider-dialog-error" role="alert">{addError}</p>}
                      <div className="provider-dialog-actions">
                        <span className="provider-dialog-assurance"><ShieldCheck size={13} aria-hidden="true" /> Added to Fate UI</span>
                        <IconButton type="button" terminalLabel="remove" label="Remove from Fate UI" disabled={removing} onClick={removeManaged}>
                          {removing ? <LoaderCircle className="provider-dialog-spinner" size={15} /> : <Trash2 size={15} />}
                        </IconButton>
                      </div>
                    </>
                  ) : (
                    <>
                      <label className="provider-dialog-key">
                        <KeyRound size={14} aria-hidden="true" />
                        <span>API key <em>Optional · or set <code>{detail.envVar ?? 'the provider env var'}</code></em></span>
                        <input
                          type="password"
                          value={apiKey}
                          onChange={(event) => setApiKey(event.target.value)}
                          placeholder={detail.envVar ? `${detail.envVar} value` : 'Provider API key'}
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </label>
                      {addError && <p className="provider-dialog-error" role="alert">{addError}</p>}
                      <div className="provider-dialog-actions">
                        <span className="provider-dialog-assurance"><ShieldCheck size={13} aria-hidden="true" /> Stored locally</span>
                        <IconButton type="button" label={adding ? 'Adding…' : `Add ${detail.models.length} models`} terminalLabel={adding ? 'adding' : `add ${detail.models.length}`} onClick={add} disabled={adding || detail.models.length === 0}>
                          {adding ? <LoaderCircle className="provider-dialog-spinner" size={15} /> : <Check size={16} />}
                        </IconButton>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
