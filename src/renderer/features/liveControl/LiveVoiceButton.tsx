import * as Popover from '@radix-ui/react-popover';
import { Mic, Monitor } from 'lucide-react';
import { Component, createRef, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LiveControlPreferences } from '../../../shared/contracts/liveControl';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import { getDesktopConnectionState, getLiveControlApiOptional } from '../../platform/api';
import { useDesktopHomeStore } from '../../platform/desktopHome';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { LiveControlBar } from './LiveControlBar';
import { SamplePreview } from './SamplePreview';
import { useLiveControlCapture } from './useLiveControlCapture';
import type { LivePreview } from './useLiveControl';
import './liveControl.css';

type Mode = LiveControlPreferences['mode'];
const modes = [
  { mode: 'dictation', label: 'Dictation', icon: Mic },
  { mode: 'live-control', label: 'Live Control', icon: Monitor },
] as const;

interface OverlayProps {
  stopped: boolean;
  onStopFocus: () => void;
  children: ReactNode;
}

class LiveOverlay extends Component<OverlayProps, unknown, HTMLElement> {
  private readonly root = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(previous: OverlayProps) {
    if (previous.stopped || !this.props.stopped) return null;
    const focused = document.activeElement;
    return focused instanceof HTMLElement && this.root.current?.contains(focused) ? focused : null;
  }

  override componentDidUpdate(_previous: OverlayProps, _state: unknown, focused?: HTMLElement | null) {
    if (focused && (!focused.isConnected || focused.matches(':disabled'))
      && (document.activeElement === document.body || document.activeElement === focused)) this.props.onStopFocus();
  }

  override render() {
    return <div ref={this.root} className="live-overlay">{this.props.children}</div>;
  }
}

interface Owner {
  id?: string;
  starting: boolean;
  navigation?: number | undefined;
  connection?: number | undefined;
}

interface Props {
  preview: LivePreview;
  projectPath: string | undefined;
  sessionId: string | null;
  dictationIssue: string | null;
  onDictate: () => void;
  onError: (message: string | null) => void;
}

export function LiveVoiceButton({ preview, projectPath, sessionId, dictationIssue, onDictate, onError }: Props) {
  const { api, state, send, error } = preview;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ownedId, setOwnedId] = useState<string>();
  const home = useDesktopHomeStore();
  const owner = useRef<Owner>();
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const press = useRef<{ timer: number; x: number; y: number }>();
  const suppressClick = useRef(false);
  const mode = state.preferences.mode;
  const live = mode === 'live-control';
  const session = state.session && state.session.id === ownedId ? state.session : null;
  const active = session && session.phase !== 'stopped' ? session : null;
  const microphone = state.source === 'microphone';
  useLiveControlCapture(microphone ? api : undefined, microphone ? active : null);

  function endPress() {
    window.clearTimeout(press.current?.timer);
    press.current = undefined;
  }

  useLayoutEffect(() => {
    const origin: Owner = { starting: false };
    owner.current = origin;
    return () => {
      endPress();
      owner.current = undefined;
      if (origin.id) void api.controlLiveControl({ action: 'stop', id: origin.id }).catch(() => undefined);
    };
  }, [api]);

  useLayoutEffect(() => {
    const origin = owner.current;
    if (!origin) return;
    if (origin.starting && !origin.id && state.session?.phase === 'starting') {
      origin.id = state.session.id;
      setOwnedId(origin.id);
    } else if (!origin.starting && !active) {
      delete origin.id;
      if (!session) setOwnedId(undefined);
    }
  }, [state.session, active, session, busy]);

  const issue = error || state.issue;
  useEffect(() => { if (!active && issue) onError(issue); }, [active, issue, onError]);

  async function activate() {
    if (active) { void send({ action: 'stop', id: active.id }); return; }
    if (busy || owner.current?.starting) return;
    if (!live) {
      if (dictationIssue) onError(dictationIssue);
      else onDictate();
      return;
    }
    const origin = owner.current;
    const { runtime, pendingSessionSwitch } = useRuntimeStore.getState();
    if (!origin || pendingSessionSwitch || !projectPath || !sessionId || runtime.project?.path !== projectPath || runtime.sessionId !== sessionId) {
      onError('Open a local chat to start Live Control.');
      return;
    }
    onError(null);
    origin.starting = true;
    origin.navigation = home?.getState().navigation;
    origin.connection = getDesktopConnectionState()?.generation;
    setBusy(true);
    const started = await send({ action: 'start', scope: { projectPath, sessionId } });
    const created = started?.session;
    origin.starting = false;
    if (owner.current !== origin || (started && started.source !== state.source)) {
      if (created && !origin.id) void api.controlLiveControl({ action: 'stop', id: created.id }).catch(() => undefined);
      return;
    }
    setBusy(false);
    if (created && !origin.id) {
      origin.id = created.id;
      setOwnedId(created.id);
    }
  }

  async function select(next: Mode) {
    setOpen(false);
    if (mode === next || busy) return;
    setBusy(true);
    onError(null);
    await send({ action: 'select-mode', mode: next });
    setBusy(false);
  }

  function restoreAfterStop() {
    const origin = owner.current;
    const { runtime, pendingSessionSwitch } = useRuntimeStore.getState();
    const { settingsOpen, paletteOpen } = useUiStore.getState();
    if (!origin || origin.id !== session?.id || !live || open || pendingSessionSwitch || settingsOpen || paletteOpen
      || runtime.project?.path !== projectPath || runtime.sessionId !== sessionId || !runtime.project?.trusted || runtime.permissionLevel !== 'full-access'
      || origin.navigation !== home?.getState().navigation || origin.connection !== getDesktopConnectionState()?.generation || getLiveControlApiOptional() !== api
      || trigger.current?.closest('[inert], [aria-hidden="true"]') || document.querySelector('[aria-modal="true"]:not([data-state="closed"]), dialog[open]')) return;
    restoreTriggerFocus(trigger.current);
  }

  const description = active ? 'End Live Control preview' : live ? 'Start Live Control preview' : 'Start voice recording';
  const Icon = live ? Monitor : Mic;
  return <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <AppTooltip content={active ? description : 'Choose a voice mode\nRight-click or press Shift+F10'} wrapTrigger>
        <Popover.Anchor asChild>
          <button ref={trigger} type="button" className="voice-button live-voice-trigger" data-state={active ? 'recording' : 'idle'}
            aria-label={description} aria-description={live ? undefined : dictationIssue ?? undefined}
            aria-pressed={Boolean(active)} aria-busy={busy} aria-haspopup="menu" aria-expanded={open}
            aria-keyshortcuts="Shift+F10" onContextMenu={(event) => { event.preventDefault(); endPress(); setOpen(true); }}
            onKeyDown={(event) => {
              if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
              if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
                event.preventDefault(); setOpen(true);
              }
            }}
            onPointerDown={(event) => {
              endPress();
              suppressClick.current = false;
              if (event.button !== 0 || !event.isPrimary) return;
              press.current = { x: event.clientX, y: event.clientY, timer: window.setTimeout(() => {
                suppressClick.current = true; setOpen(true);
              }, 500) };
            }}
            onPointerMove={(event) => {
              const start = press.current;
              if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) endPress();
            }}
            onPointerUp={endPress} onPointerCancel={endPress} onPointerLeave={endPress} onBlur={endPress}
            onClick={(event) => {
              if (open || (event.detail > 0 && suppressClick.current)) { suppressClick.current = false; return; }
              void activate();
            }}>
            <Icon size={17} aria-hidden="true" />
          </button>
        </Popover.Anchor>
      </AppTooltip>
      <Popover.Portal>
        <Popover.Content ref={choices} role="menu" aria-label="Voice mode" aria-orientation="horizontal" className="live-voice-menu"
          side="top" sideOffset={18} collisionPadding={8}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            restoreTriggerFocus(choices.current?.querySelector('button[aria-checked="true"]'));
          }}
          onCloseAutoFocus={(event) => { event.preventDefault(); restoreTriggerFocus(trigger.current); }}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const buttons = event.currentTarget.querySelectorAll('button');
            const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : document.activeElement === buttons[0] ? 1 : 0;
            buttons[index]?.focus();
          }}>
          {modes.map(({ mode: value, label, icon: Glyph }) => <AppTooltip content={label} key={value}>
            <button type="button" role="menuitemradio" aria-label={label} aria-checked={mode === value}
              tabIndex={mode === value ? 0 : -1} onClick={() => void select(value)}>
              <Glyph size={18} aria-hidden="true" />
            </button>
          </AppTooltip>)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    {session && createPortal(<LiveOverlay stopped={session.phase === 'stopped' && session.status === 'Stopped'} onStopFocus={restoreAfterStop}>
      <LiveControlBar preview={preview} session={session} trigger={trigger} />
      {active && <div className="live-sample-dock"><SamplePreview preview={preview} session={active} /></div>}
    </LiveOverlay>, document.body, session.id)}
  </>;
}
