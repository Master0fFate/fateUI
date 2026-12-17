import * as Popover from '@radix-ui/react-popover';
import { Mic, Monitor } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LiveControlPreferences } from '../../../shared/contracts/liveControl';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import { useRuntimeStore } from '../../stores/runtimeStore';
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
  const owner = useRef<{ id?: string; starting: boolean }>();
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
    const origin: { id?: string; starting: boolean } = { starting: false };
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

  const description = active ? 'End Live Control preview' : live
    ? `Start Live Control preview · ${microphone ? 'English Live test audio' : 'Sample phrases, no microphone'} · Sample list only`
    : dictationIssue ?? 'Start voice recording';
  const Icon = live ? Monitor : Mic;
  return <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <AppTooltip content={`${description} · Right-click or Shift+F10 to change mode`} wrapTrigger>
        <Popover.Anchor asChild>
          <button ref={trigger} type="button" className="voice-button live-voice-trigger" data-state={active ? 'recording' : 'idle'}
            aria-label={description} aria-pressed={Boolean(active)} aria-busy={busy} aria-haspopup="menu" aria-expanded={open}
            aria-keyshortcuts="Shift+F10" onContextMenu={(event) => { event.preventDefault(); endPress(); setOpen(true); }}
            onKeyDown={(event) => {
              if (event.repeat && event.key === 'Enter') event.preventDefault();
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
    {session && createPortal(<>
      <LiveControlBar preview={preview} session={session} trigger={trigger} />
      {active && <SamplePreview preview={preview} session={active} />}
    </>, document.body, session.id)}
  </>;
}
