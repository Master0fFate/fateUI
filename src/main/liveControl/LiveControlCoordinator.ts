import { randomUUID } from 'node:crypto';
import type { LiveControlActivity, LiveControlFeed, LiveControlInput, LiveControlScope, LiveControlState } from '../../shared/contracts/liveControl';
import type { SpeechStreamUpdate } from '../../shared/contracts/ipc';
import { COMPUTER_STOP_LABEL } from '../computer/computerStop';
import type { LiveControlPreferenceStore } from './LiveControlPreferences';
import { fixtureSpeech, LiveControlIntentReader, MAX_LOCAL_COMMITTED_CHARS, type LocalIntent } from './liveControlIntent';

const MAX_CAPTURE_MS = 180_000;
const CAPTURE_SETUP_MS = 20_000;
const STOPPED_MS = 700;
const MAX_PENDING_SCROLLS = 8;

type View = NonNullable<LiveControlState['session']>;
type Phase = View['phase'];
type Scroll = Extract<LocalIntent, 'scroll-down' | 'scroll-up'>;

export interface LiveControlPeer {
  readonly id: number;
  valid(): boolean;
  focused(): boolean;
  send(state: LiveControlState): void;
  watch(pause: (reason: string) => void, stop: () => void): () => void;
}

export interface LiveControlCapture {
  readonly deviceId: string | null;
  start(): Promise<void>;
  feed(audio: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
}

export interface LiveControlAuthorization {
  current(): boolean;
  record(activity: LiveControlActivity): void;
}

interface Options {
  readonly source: LiveControlState['source'];
  readonly preferences: LiveControlPreferenceStore;
  readonly localGeneration: () => number | null;
  readonly authorize: (scope: LiveControlScope) => Promise<LiveControlAuthorization | null>;
  readonly reserve: () => (() => void) | null;
  readonly emergencyStop: (stop: () => void) => (() => void) | null;
  readonly prepareCapture: (peer: LiveControlPeer, id: string, valid: () => boolean, update: (value: SpeechStreamUpdate) => void) => Promise<LiveControlCapture>;
  readonly publishPreferences: () => void;
  readonly shellIssue: string | null;
}

type Capture = {
  readonly id: string;
  readonly reader: LiveControlIntentReader;
  readonly generation: number;
  readonly cancelSetup: () => void;
  engine: LiveControlCapture | null;
  phase: 'preparing' | 'offered' | 'ready';
  deadline: { at: number; reason: string; timer: ReturnType<typeof setTimeout> };
};

type Session = {
  readonly peer: LiveControlPeer;
  readonly host: number;
  readonly view: View;
  grant: LiveControlAuthorization | null;
  activity: Omit<LiveControlActivity, 'outcome'>;
  detach: () => void;
  release: () => void;
  capture: Capture | null;
  pending: ReturnType<typeof setImmediate> | null;
  scrolls: { direction: Scroll; generation: number; enqueued: number; quickCommand: boolean }[];
};

export class LiveControlCoordinator {
  private session: Session | null = null;
  private stopped: { peerId: number; view: View; timeout: ReturnType<typeof setTimeout> } | null = null;
  private revision = 0;
  private generation = 0;
  private changingScope = 0;
  private disposed = false;

  constructor(private readonly options: Options) {}

  get hasSession(): boolean { return this.session !== null; }

  async admitDictation(claim: () => void): Promise<void> {
    if (this.options.source) {
      const host = this.options.localGeneration();
      await this.options.preferences.load();
      if (host === null || host !== this.options.localGeneration() || this.disposed || this.session || this.changingScope || this.options.preferences.issue
        || this.options.preferences.value.mode !== 'dictation') throw new Error('Choose Dictation before recording a draft.');
    }
    claim();
  }

  async read(peer: LiveControlPeer): Promise<LiveControlState> {
    if (this.options.source) await this.options.preferences.load();
    this.recheck();
    return this.state(peer.id);
  }

  snapshot(peerId: number): LiveControlState { return this.state(peerId); }

  recheck(): void {
    const session = this.session;
    if (!session) return;
    if (!this.current(session)) this.stop(session, 'Live Control ended because the window, host, chat or access changed.');
    else if (session.capture && !session.peer.focused()) this.suspendSession(session, 'paused', 'Window changed');
    else if (session.capture && performance.now() >= session.capture.deadline.at) this.suspendSession(session, 'paused', session.capture.deadline.reason);
  }

  suspend(reason: string): void {
    const session = this.session;
    if (session) this.suspendSession(session, 'paused', reason);
  }

  endForChatTurn(): void {
    const session = this.session;
    if (session) this.stop(session, 'Live Control ended when the chat started a turn.');
  }

  dispose(): void {
    this.disposed = true;
    if (this.session) this.stop(this.session, null, false);
    this.clearStopped();
  }

  async control(peer: LiveControlPeer, input: LiveControlInput): Promise<LiveControlState> {
    if (!this.options.source || this.disposed) return this.state(peer.id);
    if (input.action === 'stop') {
      const owned = this.session;
      if (owned?.peer.id === peer.id && owned.view.id === input.id) this.stop(owned, 'Stopped');
      return this.state(peer.id);
    }
    this.recheck();
    const host = this.options.localGeneration();
    if (host === null || !peer.valid()) return this.state(peer.id);
    if (input.action === 'start') {
      await this.start(peer, input.scope, host);
    } else if (input.action === 'select-mode' || input.action === 'set-preferences') {
      const active = this.session;
      if (active && active.peer.id !== peer.id) return this.state(peer.id, 'Another window owns Live Control.');
      const changesScope = input.action === 'select-mode' || input.values.listening !== undefined || input.values.processing !== undefined;
      if (changesScope) this.changingScope++;
      try {
        if (active && changesScope) this.stop(active, 'Stopped');
        await this.options.preferences.patch(input.action === 'select-mode' ? { mode: input.mode } : input.values,
          () => !this.disposed && peer.valid() && host === this.options.localGeneration());
      } catch {
        return this.state(peer.id, 'Live Control preferences could not be saved.');
      } finally {
        if (changesScope) this.changingScope--;
      }
      this.revision++;
      this.options.publishPreferences();
    } else {
      const session = this.session;
      if (session && this.matches(session, peer.id, input)) await this.act(session, input);
    }
    return this.state(peer.id);
  }

  async feed(peer: LiveControlPeer, input: LiveControlFeed): Promise<void> {
    this.recheck();
    const session = this.session;
    if (!session || !this.matches(session, peer.id, input) || !peer.valid()) return;
    const capture = session.capture;
    if (!capture || capture.id !== input.captureId || capture.phase !== 'ready' || !this.canListen(session)) return;
    for (const sample of new Float32Array(input.audio)) {
      if (!Number.isFinite(sample) || Math.abs(sample) > 1) {
        this.suspendSession(session, 'paused', 'Microphone audio is invalid.');
        return;
      }
    }
    try { await capture.engine?.feed(input.audio); }
    catch {
      if (this.captureCurrent(session, capture)) this.suspendSession(session, 'paused', 'Microphone input stopped. Resume to try again.');
    }
  }

  private async start(peer: LiveControlPeer, scope: LiveControlScope, host: number): Promise<void> {
    await this.options.preferences.load();
    if (this.disposed || host !== this.options.localGeneration() || !peer.valid()) return;
    if (this.options.preferences.issue) throw new Error(this.options.preferences.issue);
    if (this.changingScope) throw new Error('Wait for the Live Control setting to finish saving.');
    if (this.options.preferences.value.mode !== 'live-control') throw new Error('Select Live Control before starting.');
    if (!peer.focused()) throw new Error('Focus this Fate UI window to start Live Control.');
    if (this.session) throw new Error('Live Control already has an owner.');
    const release = this.options.reserve();
    if (!release) throw new Error('Turn off ordinary Computer Use before starting the Live Control preview.');
    this.clearStopped();
    const session: Session = {
      peer, host, grant: null, activity: { version: 1, up: 0, down: 0, takeovers: 0, workMs: 0 },
      detach: () => undefined, release, capture: null, pending: null, scrolls: [],
      view: { id: randomUUID(), generation: ++this.generation, phase: 'starting', microphone: 'off', capture: null,
        status: 'Checking local access…', fixturePosition: 0, scrollCount: 0, held: false },
    };
    this.session = session;
    try {
      session.detach = peer.watch((reason) => {
        if (this.session !== session) return;
        if (!session.grant) this.stop(session, reason);
        else this.suspendSession(session, 'paused', reason);
      }, () => this.stop(session, null, false));
      this.emit(session);
      const grant = await this.options.authorize(scope);
      if (this.session !== session) return;
      if (!grant?.current()) throw new Error('Open a trusted local root chat with Full access.');
      session.grant = grant;
      if (!this.current(session) || !peer.focused()) throw new Error('The active window, host or chat changed.');
      const unregister = this.options.emergencyStop(() => this.stop(session, 'Stopped'));
      if (!unregister) throw new Error(`${COMPUTER_STOP_LABEL} is unavailable. Release the shortcut and try again.`);
      session.release = () => { try { unregister(); } finally { release(); } };
      await this.listen(session);
    } catch (error) {
      if (this.session === session) {
        this.stop(session, null, false);
        throw error;
      }
    }
  }

  private async act(session: Session, input: Exclude<LiveControlInput, { action: 'start' | 'stop' | 'select-mode' | 'set-preferences' }>): Promise<void> {
    const { phase, held } = session.view;
    if (input.action === 'pause') {
      this.suspendSession(session, 'paused', 'Microphone off');
    } else if (input.action === 'takeover') {
      if (phase !== 'paused' && phase !== 'takeover') this.suspendSession(session, 'takeover', 'Resume to return to the sample.');
    } else if (input.action === 'release') {
      if (held) {
        this.invalidate(session);
        this.update(session, phase === 'waiting' ? 'waiting' : 'hold', null);
      }
    } else if (input.action === 'resume' || input.action === 'press') {
      if (!session.grant || !session.peer.focused()) return;
      if (input.action === 'resume' && (phase === 'paused' || phase === 'takeover' || phase === 'waiting')) {
        if (phase === 'waiting') this.update(session, this.listeningPhase(session), null);
        else await this.listen(session);
      } else if (input.action === 'press' && !held && this.options.preferences.value.listening === 'push-to-talk'
        && (phase === 'hold' || phase === 'waiting')) {
        session.view.held = true;
        await this.listen(session, phase === 'waiting');
      }
    } else if (input.action === 'fixture-phrase') {
      if (this.options.source !== 'fixture' || !this.canListen(session)) return;
      if (input.quickCommand && (!this.quickCommandsAllowed(session) || input.phrase === 'repeat-partial' || input.phrase === 'unclear')) return;
      const reader = new LiveControlIntentReader();
      const count = input.phrase === 'repeat-partial' ? 5 : 1;
      const sample = fixtureSpeech[input.phrase];
      for (let index = 0; index < count; index++) {
        for (const intent of reader.read(input.phrase === 'unclear' ? `${sample}.` : sample)) this.interpret(session, intent, input.quickCommand);
      }
    } else {
      const capture = session.capture;
      if (capture?.id !== input.captureId) return;
      if (input.action === 'capture-lost') {
        this.suspendSession(session, 'paused', 'Microphone unavailable. Check the input device, then resume.');
      } else if (capture.phase === 'offered' && this.captureCurrent(session, capture)) {
        capture.phase = 'ready';
        session.view.microphone = 'on';
        clearTimeout(capture.deadline.timer);
        capture.deadline = this.captureDeadline(session, MAX_CAPTURE_MS, 'The speech stream ended. Resume to start another.');
        this.update(session, phase === 'waiting' ? 'waiting' : 'listening', null);
      }
    }
  }

  private async listen(session: Session, waiting = false): Promise<void> {
    if (!this.current(session) || !session.grant || !session.peer.focused()) return;
    if (this.listeningPhase(session) === 'hold') {
      this.update(session, waiting ? 'waiting' : 'hold', null);
      return;
    }
    if (this.options.source === 'fixture') {
      this.update(session, waiting ? 'waiting' : 'listening', null);
      return;
    }
    if (session.capture) return;
    let cancelSetup!: () => void;
    const cancelled = new Promise<void>((resolve) => { cancelSetup = resolve; });
    const capture: Capture = {
      id: randomUUID(), generation: session.view.generation, reader: new LiveControlIntentReader(), engine: null, phase: 'preparing', cancelSetup,
      deadline: this.captureDeadline(session, CAPTURE_SETUP_MS, 'Speech setup timed out. Resume to retry.'),
    };
    session.capture = capture;
    this.update(session, waiting ? 'waiting' : 'starting', 'Preparing local speech…');
    await Promise.race([this.prepareCapture(session, capture), cancelled]);
  }

  private async prepareCapture(session: Session, capture: Capture): Promise<void> {
    const valid = () => this.captureCurrent(session, capture);
    try {
      const engine = await this.options.prepareCapture(session.peer, capture.id, valid, (update) => this.recognized(session, capture, update));
      if (!valid()) { await engine.close(); return; }
      capture.engine = engine;
      await engine.start();
      if (!valid()) return;
      capture.phase = 'offered';
      session.view.capture = { id: capture.id, deviceId: engine.deviceId };
      session.view.microphone = 'starting';
      this.emit(session);
    } catch (error) {
      if (!valid()) return;
      const message = capture.engine ? 'Local speech could not start. Check the installed model, then resume.' : 'Local speech is unavailable.';
      this.suspendSession(session, 'paused', error instanceof LiveControlSetupError ? error.message : message);
    }
  }

  private captureDeadline(session: Session, milliseconds: number, reason: string): Capture['deadline'] {
    const at = performance.now() + milliseconds;
    const timer = setTimeout(() => {
      if (session.capture?.deadline.timer !== timer) return;
      this.recheck();
      if (session.capture?.deadline.timer === timer) this.suspendSession(session, 'paused', reason);
    }, milliseconds);
    timer.unref();
    return { at, reason, timer };
  }

  private recognized(session: Session, capture: Capture, update: SpeechStreamUpdate): void {
    if (!this.captureCurrent(session, capture)) return;
    if (update.state !== 'active') {
      this.suspendSession(session, 'paused', update.state === 'error' ? 'Local speech stopped. Resume to try again.' : 'The speech stream ended. Resume to start another.');
      return;
    }
    if (capture.phase !== 'ready' || !this.canListen(session)) return;
    if (update.committed.length > MAX_LOCAL_COMMITTED_CHARS) {
      this.suspendSession(session, 'paused', 'The speech stream reached its limit. Resume to continue.');
      return;
    }
    const intents = capture.reader.read(update.committed);
    if (intents.includes('stop')) { this.stop(session, 'Stopped'); return; }
    for (const intent of intents) this.interpret(session, intent);
  }

  private interpret(session: Session, intent: LocalIntent, quickCommand = false): void {
    if (!this.canListen(session)) return;
    if (intent === 'stop') this.stop(session, 'Stopped');
    else if (intent === 'pause') this.suspendSession(session, 'paused', 'Microphone off');
    else if (intent === 'wait') {
      this.clearPending(session);
      this.update(session, 'waiting', null);
    } else if (intent === 'continue') {
      if (session.view.phase === 'waiting' && session.peer.focused() && this.current(session)) this.update(session, this.listeningPhase(session), null);
    } else if (intent === 'cancel') {
      this.clearPending(session);
      this.update(session, session.view.phase === 'waiting' ? 'waiting' : this.listeningPhase(session), 'Pending action cancelled.');
    } else if (session.view.phase !== 'waiting') {
      if (intent === 'unclear') this.update(session, session.pending ? 'thinking' : this.listeningPhase(session), 'Try saying that again');
      else this.scroll(session, intent, quickCommand);
    }
  }

  private scroll(session: Session, direction: Scroll, quickCommand: boolean): void {
    if (session.scrolls.length >= MAX_PENDING_SCROLLS) {
      this.suspendSession(session, 'paused', 'Too many queued phrases. Resume to try one at a time.');
      return;
    }
    session.scrolls.push({ direction, generation: session.view.generation, enqueued: performance.now(), quickCommand });
    if (!session.pending) this.nextScroll(session);
  }

  private nextScroll(session: Session): void {
    session.pending = setImmediate(() => {
      session.pending = null;
      const action = session.scrolls.shift();
      if (!action || !this.canDispatch(session, action.generation)) { this.clearPending(session); return; }
      let status = null;
      if (!action.quickCommand || this.quickCommandsAllowed(session)) {
        this.update(session, 'executing', null);
        if (!this.canDispatch(session, action.generation)) { this.clearPending(session); return; }
        const position = session.view.fixturePosition;
        const down = action.direction === 'scroll-down';
        const next = Math.max(0, Math.min(39, position + (down ? 1 : -1)));
        session.view.fixturePosition = next;
        if (next !== position) {
          session.view.scrollCount++;
          session.activity[down ? 'down' : 'up']++;
          session.activity.workMs += Math.round(performance.now() - action.enqueued);
        }
        status = next === position ? 'End of sample' : down ? 'Scrolled down' : 'Scrolled up';
      }
      if (session.scrolls.length) this.nextScroll(session);
      else this.update(session, this.listeningPhase(session), status);
    });
    this.update(session, 'thinking', null);
  }

  private canDispatch(session: Session, generation: number): boolean {
    this.recheck();
    return this.session === session && session.grant !== null && session.peer.focused() && session.view.generation === generation
      && (session.view.phase === 'thinking' || session.view.phase === 'executing');
  }

  private quickCommandsAllowed(session: Session): boolean {
    const { listening, pushToTalkQuickCommands } = this.options.preferences.value;
    return listening === 'push-to-talk' && pushToTalkQuickCommands && session.view.held;
  }

  private listeningPhase(session: Session): 'hold' | 'listening' {
    return this.options.preferences.value.listening === 'push-to-talk' && !session.view.held ? 'hold' : 'listening';
  }

  private canListen(session: Session): boolean {
    if (!this.current(session)) { this.recheck(); return false; }
    const { phase, held } = session.view;
    return session.grant !== null && session.peer.focused() && (this.options.preferences.value.listening === 'continuous' || held)
      && (phase === 'listening' || phase === 'thinking' || phase === 'executing' || phase === 'waiting');
  }

  private captureCurrent(session: Session, capture: Capture): boolean {
    if (session.capture !== capture) return false;
    this.recheck();
    return this.session === session && session.capture === capture && capture.generation === session.view.generation;
  }

  private current(session: Session): boolean {
    return !this.disposed && this.session === session && session.peer.valid()
      && session.host === this.options.localGeneration() && (session.grant?.current() ?? true);
  }

  private matches(session: Session, peerId: number, input: { id: string; generation: number }): boolean {
    return this.current(session) && session.peer.id === peerId && session.view.id === input.id && session.view.generation === input.generation;
  }

  private clearPending(session: Session): void {
    if (session.pending) clearImmediate(session.pending);
    session.pending = null;
    session.scrolls.length = 0;
  }

  private invalidate(session: Session): void {
    this.clearPending(session);
    session.view.generation = ++this.generation;
    session.view.held = false;
    const capture = session.capture;
    session.capture = null;
    session.view.capture = null;
    session.view.microphone = 'off';
    if (capture) {
      clearTimeout(capture.deadline.timer);
      capture.cancelSetup();
      void capture.engine?.close().catch(() => undefined);
    }
  }

  private suspendSession(session: Session, phase: 'paused' | 'takeover', reason: string): void {
    if (this.session !== session) return;
    if (!session.grant) { this.stop(session, reason); return; }
    if (session.view.phase === phase && session.view.status === reason) return;
    if (phase === 'takeover') session.activity.takeovers++;
    this.invalidate(session);
    this.update(session, phase, reason);
  }

  private update(session: Session, phase: Phase, status: string | null): void {
    session.view.phase = phase;
    session.view.status = status;
    this.emit(session);
  }

  private stop(session: Session, reason: string | null, show = true): void {
    if (this.session !== session) return;
    this.session = null;
    const outcome = reason === 'Stopped' && !session.pending ? 'stopped' : 'interrupted';
    this.invalidate(session);
    session.detach();
    session.release();
    this.clearStopped();
    if (show && session.peer.valid()) {
      const timeout = setTimeout(() => {
        this.clearStopped();
        this.revision++;
        if (session.peer.valid()) session.peer.send(this.state(session.peer.id));
      }, STOPPED_MS);
      timeout.unref();
      this.stopped = { peerId: session.peer.id, view: { ...session.view, phase: 'stopped', status: reason }, timeout };
    }
    this.emit(session);
    if (session.activity.up || session.activity.down || session.activity.takeovers) session.grant?.record({ ...session.activity, outcome });
  }

  private clearStopped(): void {
    if (this.stopped) clearTimeout(this.stopped.timeout);
    this.stopped = null;
  }

  private emit(session: Session): void {
    this.revision++;
    if (session.peer.valid()) session.peer.send(this.state(session.peer.id));
  }

  private state(peerId: number, issue?: string): LiveControlState {
    const { source, preferences, shellIssue } = this.options;
    const visible = !this.disposed && this.options.localGeneration() !== null ? source : null;
    const view = this.session?.peer.id === peerId ? this.session.view : this.stopped?.peerId === peerId ? this.stopped.view : null;
    return { revision: this.revision, source: visible, preferences: preferences.value,
      issue: issue ?? preferences.issue ?? shellIssue, session: visible && view ? { ...view } : null };
  }
}

export class LiveControlSetupError extends Error {}
