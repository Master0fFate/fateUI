import { app, BrowserWindow, desktopCapturer, globalShortcut, screen, systemPreferences } from 'electron';
import type { ComputerActionInput, ComputerActionOutput, ComputerUseOwner, ComputerUsePort, LogPort } from '../../core/ports';
import type { ComputerUseState } from '../../shared/contracts/ipc';
import { ComputerOverlay } from './ComputerOverlay';
import { COMPUTER_STOP_ACCELERATOR as STOP_ACCELERATOR, COMPUTER_STOP_LABEL as STOP_LABEL } from './computerStop';
import { desktopPrivilege } from './elevation';
import type { InputDriver, InputStep, MouseButton } from './InputDriver';
import { parseKeyCombo, parseKeySequence, parseModifiers, type KeyCombo, type Modifier } from './keys';
import { LinuxInputDriver } from './LinuxInputDriver';
import { MacInputDriver } from './MacInputDriver';
import { captureRegion, captureScreen, displayIsCurrent, fromScreenPoint, orderedDisplays, screenTarget, toScreenPoint, type ScreenTarget } from './ScreenCapture';
import { WindowsInputDriver } from './WindowsInputDriver';

const SETTLE_MS = 450;
const POINTER_TRAVEL_MS = 220;
const IDLE_AFTER_MS = 15_000;
const TEXT_CHUNK = process.platform === 'win32' ? 16 : 64;
const SUPPORTED = process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux';

const SHORTCUT_ISSUE = `Free ${STOP_LABEL} for emergency stop, then turn computer use on again.`;
const PERMISSION_ISSUE = 'Open a trusted local chat with Full access, then turn computer use on again.';
const DISPLAY_ISSUE = 'The selected display changed. Check the displays, then turn computer use on again.';
const CLEANUP_ISSUE = 'Computer use stopped because input cleanup could not be confirmed.';

type Point = { x: number; y: number };
type HeldInput = Extract<InputStep, { op: 'key' | 'button' }>;
type Activation = { driver: InputDriver; authorized: (sessionId?: string) => boolean; ready: boolean };
type Lease = { owner: ComputerUseOwner; stop: AbortController };

const clickCounts: Partial<Record<ComputerActionInput['action'], [MouseButton, number, string]>> = {
  left_click: ['left', 1, 'Click'],
  right_click: ['right', 1, 'Right click'],
  middle_click: ['middle', 1, 'Middle click'],
  double_click: ['left', 2, 'Double click'],
  triple_click: ['left', 3, 'Triple click'],
};

export class ComputerUseService implements ComputerUsePort {
  private activation: Activation | null = null;
  private lease: Lease | null = null;
  private preview: symbol | null = null;
  private pending = 0;
  private disposed = false;
  private retirement: Promise<void> | null = null;
  private cleanupUnconfirmed = false;
  private issue: string | null = null;
  private overlay: ComputerOverlay | null = null;
  private actions: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private selectedDisplay: ScreenTarget['display'] | null = null;
  private readonly held = new Map<string, HeldInput>();
  private inputs: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(state: ComputerUseState) => void>();

  constructor(private readonly logs: LogPort, private readonly ordinaryAvailable = true) {
    app.on('browser-window-created', (_event, window) => window.once('closed', () => {
      if (this.activation && !BrowserWindow.getAllWindows().some((candidate) => candidate instanceof BrowserWindow && !candidate.isDestroyed())) void this.setEnabled(false);
    }));
  }

  getState(): ComputerUseState {
    const privilege = desktopPrivilege();
    const issue = privilege === 'standard' ? this.issue : 'Computer use requires a verified standard user account. Reopen Fate UI without administrator rights.';
    return { supported: SUPPORTED && this.ordinaryAvailable, enabled: this.isEnabled(), active: this.overlay !== null, elevated: privilege === 'elevated', issue, stopShortcut: STOP_LABEL };
  }

  onState(listener: (state: ComputerUseState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  isEnabled(): boolean {
    return this.activation?.ready === true;
  }

  reserveLiveControlPreview(): (() => void) | null {
    if (this.disposed || this.activation || this.pending || this.preview || this.cleanupUnconfirmed || desktopPrivilege() !== 'standard') return null;
    const reservation = Symbol();
    this.preview = reservation;
    return () => { if (this.preview === reservation) this.preview = null; };
  }

  async setEnabled(enabled: boolean, authorized?: Activation['authorized']): Promise<ComputerUseState> {
    if (!enabled) {
      await this.turnOff(null);
      return this.getState();
    }
    if (!this.ordinaryAvailable) throw new Error('Native Computer Use is off in the isolated Live Control preview.');
    if (this.preview) throw new Error('Stop Live Control before turning on computer use.');
    if (this.pending || this.disposed || this.cleanupUnconfirmed) throw new Error('Computer use is unavailable while starting or stopping, or if input cleanup is unconfirmed.');
    this.pending++;
    try {
      await this.turnOn(authorized);
      return this.getState();
    } finally {
      this.pending--;
    }
  }

  async perform(input: ComputerActionInput, signal?: AbortSignal, owner?: ComputerUseOwner): Promise<ComputerActionOutput> {
    if (!this.isEnabled()) throw new Error('Computer use is off. Ask the user to turn it on from the composer.');
    if (!owner?.sessionId) throw new Error(PERMISSION_ISSUE);
    if (signal?.aborted) throw new Error('Computer use was cancelled.');
    if (this.lease && this.lease.owner.sessionId !== owner.sessionId) throw new Error('Another session is using the desktop.');
    this.lease ??= { owner, stop: new AbortController() };
    const lease = this.lease;
    const next = this.actions.then(() => this.execute(input, lease, signal));
    this.actions = next.catch(() => undefined);
    return next;
  }

  release(sessionId: string): void {
    if (this.lease?.owner.sessionId === sessionId) this.deactivate();
  }

  async dispose(): Promise<{ status: 'settled' | 'incomplete' }> {
    this.disposed = true;
    await this.turnOff(null);
    return { status: this.cleanupUnconfirmed ? 'incomplete' : 'settled' };
  }

  private async turnOn(authorized?: Activation['authorized']): Promise<void> {
    if (this.activation) return;
    if (desktopPrivilege() !== 'standard') return this.publish(null);
    if (!authorized?.()) return this.publish(PERMISSION_ISSUE);
    const driver = driverFor();
    if (!driver) return this.publish('Computer use is not available on this platform.');
    const activation: Activation = { driver, authorized, ready: false };
    let registered = false;
    try {
      registered = !globalShortcut.isRegistered(STOP_ACCELERATOR) && globalShortcut.register(STOP_ACCELERATOR, () => {
        if (this.activation === activation) this.interrupt();
      });
    } catch { registered = false; }
    if (!registered) {
      driver.dispose();
      return this.publish(SHORTCUT_ISSUE);
    }
    this.activation = activation;
    try {
      let issue = await driver.check();
      if (this.activation !== activation) return;
      if (!issue && !authorized()) return this.turnOff(PERMISSION_ISSUE);
      if (!issue) issue = await screenCaptureIssue();
      if (this.activation !== activation) return;
      if (issue || !authorized() || desktopPrivilege() !== 'standard') return this.turnOff(issue ?? PERMISSION_ISSUE);
      if (!globalShortcut.isRegistered(STOP_ACCELERATOR)) return this.turnOff(SHORTCUT_ISSUE);
      activation.ready = true;
      this.publish(null);
    } catch (error) {
      if (this.activation === activation) await this.turnOff('Computer use could not start.');
      throw error;
    }
  }

  private turnOff(issue: string | null): Promise<void> {
    const activation = this.activation;
    if (!activation) return this.retirement ?? Promise.resolve();
    this.pending++;
    this.activation = null;
    const retirement = Promise.resolve().then(async () => { await this.actions; await this.inputs; }).finally(() => {
      try { activation.driver.dispose(); }
      catch { this.noteCleanupFailure('The input driver could not be released.'); }
      finally { this.pending--; this.retirement = null; }
    });
    this.retirement = retirement;
    try { globalShortcut.unregister(STOP_ACCELERATOR); }
    catch { this.noteCleanupFailure('The emergency shortcut could not be released.'); }
    this.deactivate(activation.driver);
    this.publish(issue);
    return retirement;
  }

  private noteCleanupFailure(message: string): void {
    this.cleanupUnconfirmed = true;
    this.logs.write('warn', 'computer-use', message);
    if (this.activation) void this.turnOff(CLEANUP_ISSUE);
    else this.publish(CLEANUP_ISSUE);
  }

  private publish(issue: string | null): void {
    this.issue = this.cleanupUnconfirmed ? CLEANUP_ISSUE : issue;
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }

  private async activate(lease: Lease): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.overlay) return;
    const overlay = new ComputerOverlay(STOP_LABEL, () => {
      if (this.lease === lease) this.interrupt();
    });
    this.overlay = overlay;
    await overlay.show();
    if (this.lease === lease) this.publish(null);
  }

  private deactivate(driver = this.activation?.driver): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.lease?.stop.abort();
    if (this.lease && driver) {
      this.inputs = this.inputs.then(async () => {
        let failed = false;
        for (const step of [...this.held.values()].reverse()) {
          try { await driver.run([{ ...step, down: false }]); }
          catch { failed = true; }
        }
        this.held.clear();
        if (failed) this.noteCleanupFailure('A held input could not be released.');
      });
    }
    this.lease = null;
    this.selectedDisplay = null;
    this.overlay?.hide();
    this.overlay = null;
    if (this.activation) this.publish(this.issue);
  }

  private interrupt(): void {
    const owner = this.lease?.owner;
    void this.setEnabled(false);
    void owner?.stop().catch((error) => {
      this.logs.write('warn', 'computer-use', `The session could not be stopped from the overlay: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private admitted(signal: AbortSignal): InputDriver {
    signal.throwIfAborted();
    const activation = this.activation;
    let issue = PERMISSION_ISSUE;
    try {
      if (!this.cleanupUnconfirmed && activation?.ready && this.lease && activation.authorized(this.lease.owner.sessionId) && desktopPrivilege() === 'standard') {
        issue = SHORTCUT_ISSUE;
        if (globalShortcut.isRegistered(STOP_ACCELERATOR)) {
          issue = DISPLAY_ISSUE;
          if (!this.selectedDisplay || displayIsCurrent(this.selectedDisplay)) return activation.driver;
        }
      }
    } catch { this.logs.write('warn', 'computer-use', 'Computer use authorization could not be verified.'); }
    void this.turnOff(issue);
    throw new Error(issue);
  }

  private async execute(input: ComputerActionInput, lease: Lease, outer?: AbortSignal): Promise<ComputerActionOutput> {
    const signal = lease.stop.signal;
    const cancel = () => { if (this.lease === lease) this.deactivate(); };
    try {
      outer?.throwIfAborted();
      outer?.addEventListener('abort', cancel, { once: true });
      await this.inputs;
      this.admitted(signal);
      await this.activate(lease);
      const output = await this.dispatch(this.admitted(signal), input, signal);
      this.admitted(signal);
      return output;
    } catch (error) {
      const stopped = signal.aborted;
      cancel();
      await this.inputs;
      if (this.cleanupUnconfirmed) throw new Error(CLEANUP_ISSUE);
      if (stopped) throw new Error('Computer use stopped. Do not continue the task on screen.');
      throw error;
    } finally {
      outer?.removeEventListener('abort', cancel);
      if (this.lease === lease) this.idleTimer = setTimeout(() => this.deactivate(), IDLE_AFTER_MS);
    }
  }

  private run(steps: readonly InputStep[], signal: AbortSignal): Promise<void> {
    const next = this.inputs.then(async () => {
      const batches = this.activation?.driver instanceof LinuxInputDriver ? steps.map((step) => [step]) : [steps];
      for (const batch of batches) await this.send(this.admitted(signal), batch);
    });
    this.inputs = next.catch(() => undefined);
    return next;
  }

  private async send(driver: InputDriver, steps: readonly InputStep[]): Promise<void> {
    const presses = steps.filter((step): step is HeldInput => step.op === 'button' || step.op === 'key');
    for (const step of presses) if (step.down) this.held.set(inputId(step), step);
    try {
      await driver.run(steps);
    } catch (error) {
      if (presses.length || steps.some((step) => step.op === 'text')) this.noteCleanupFailure('The input driver did not confirm a key or button operation.');
      throw error;
    }
    for (const step of presses) if (!step.down) this.held.delete(inputId(step));
  }

  private async dispatch(driver: InputDriver, input: ComputerActionInput, signal: AbortSignal): Promise<ComputerActionOutput> {
    const target = this.target(input.display);
    const click = clickCounts[input.action];
    if (click) {
      const [button, count, label] = click;
      const point = await this.pointer(driver, target, input.coordinate, label, signal);
      const modifiers = parseModifiers(input.text);
      const presses = Array.from({ length: count }, (_, index): InputStep[] => [
        { op: 'button', button, down: true, clicks: index + 1 },
        { op: 'button', button, down: false, clicks: index + 1 },
      ]).flat();
      this.overlay?.ripple(point);
      await this.run([...modifierSteps(modifiers, true), ...presses, ...modifierSteps(modifiers, false)], signal);
      return this.settle(target, `${label} at ${describe(target, point)}.`, signal);
    }
    switch (input.action) {
      case 'list_displays':
        return { text: describeDisplays(), display: target.number };
      case 'screenshot':
        return this.observe(target, `Screenshot of display ${target.number}.`, signal);
      case 'zoom': {
        if (!input.region) throw new Error('zoom needs region [x1, y1, x2, y2].');
        const region = input.region;
        const image = await this.conceal(signal, () => captureRegion(target, region));
        return { text: `Zoomed into [${input.region.join(', ')}] of display ${target.number}. Keep using coordinates from regular screenshots.`, display: target.number, image };
      }
      case 'cursor_position': {
        const cursor = screen.getCursorScreenPoint();
        const index = orderedDisplays().findIndex((display) => display.id === screen.getDisplayNearestPoint(cursor).id);
        const current = screenTarget(orderedDisplays()[index]!, index + 1);
        const [x, y] = fromScreenPoint(current, cursor);
        return { text: `Cursor at (${x}, ${y}) on display ${current.number}.`, display: current.number };
      }
      case 'mouse_move': {
        const point = await this.pointer(driver, target, required(input.coordinate, 'mouse_move needs coordinate.'), 'Move', signal);
        return this.settle(target, `Moved to ${describe(target, point)}.`, signal);
      }
      case 'left_click_drag': {
        const end = toScreenPoint(target, required(input.coordinate, 'left_click_drag needs coordinate.'));
        const start = await this.pointer(driver, target, input.startCoordinate, 'Drag', signal);
        this.overlay?.pointTo(end, 'Drag');
        const path = Array.from({ length: 12 }, (_, index): InputStep => {
          const progress = (index + 1) / 12;
          const point = this.native(driver, { x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress });
          return { op: 'move', ...point, held: 'left' };
        });
        const group = driver instanceof MacInputDriver ? 3 : 1;
        await this.run([{ op: 'button', button: 'left', down: true, clicks: 1 }], signal);
        await delay(60, signal);
        for (let i = 0; i < path.length; i += group) {
          await this.run(path.slice(i, i + group), signal);
          if (group === 1) await delay(16, signal);
        }
        await delay(60, signal);
        await this.run([{ op: 'button', button: 'left', down: false, clicks: 1 }], signal);
        return this.settle(target, `Dragged from ${describe(target, start)} to ${describe(target, end)}.`, signal);
      }
      case 'left_mouse_down':
      case 'left_mouse_up': {
        const down = input.action === 'left_mouse_down';
        const point = await this.pointer(driver, target, input.coordinate, down ? 'Press' : 'Release', signal);
        await this.run([{ op: 'button', button: 'left', down, clicks: 1 }], signal);
        return this.settle(target, `Left button ${down ? 'pressed' : 'released'} at ${describe(target, point)}.`, signal);
      }
      case 'scroll': {
        const direction = input.scrollDirection ?? 'down';
        const amount = input.scrollAmount ?? 3;
        const point = await this.pointer(driver, target, input.coordinate, `Scroll ${direction}`, signal);
        const modifiers = parseModifiers(input.text);
        const delta = { dx: direction === 'left' ? -amount : direction === 'right' ? amount : 0, dy: direction === 'up' ? -amount : direction === 'down' ? amount : 0 };
        await this.run([...modifierSteps(modifiers, true), { op: 'scroll', ...delta }, ...modifierSteps(modifiers, false)], signal);
        return this.settle(target, `Scrolled ${direction} ${amount} at ${describe(target, point)}.`, signal);
      }
      case 'type': {
        const text = required(input.text, 'type needs text.');
        this.overlay?.pointTo(screen.getCursorScreenPoint(), 'Type');
        const characters = [...text];
        for (let start = 0; start < characters.length; start += TEXT_CHUNK) {
          await this.run([{ op: 'text', text: characters.slice(start, start + TEXT_CHUNK).join('') }], signal);
        }
        return this.settle(target, `Typed ${characters.length} characters.`, signal);
      }
      case 'key': {
        const keys = required(input.text, 'key needs text, for example "ctrl+s".');
        const sequence = parseKeySequence(keys);
        this.overlay?.pointTo(screen.getCursorScreenPoint(), keys);
        if (driver instanceof MacInputDriver) driver.validateKeys(sequence.flatMap((combo) => combo.key ? [combo.key] : []));
        for (const [index, combo] of sequence.entries()) {
          if (index) await delay(40, signal);
          await this.run([...comboSteps(combo, true), ...comboSteps(combo, false)], signal);
        }
        return this.settle(target, `Pressed ${keys}.`, signal);
      }
      case 'hold_key': {
        const combo = parseKeyCombo(required(input.text, 'hold_key needs text, for example "shift".'));
        const seconds = Math.min(input.duration ?? 1, 10);
        this.overlay?.pointTo(screen.getCursorScreenPoint(), `Hold ${input.text}`);
        if (driver instanceof MacInputDriver && combo.key) driver.validateKeys([combo.key]);
        await this.run(comboSteps(combo, true), signal);
        await delay(Math.round(seconds * 1000), signal);
        await this.run(comboSteps(combo, false), signal);
        return this.settle(target, `Held ${input.text} for ${seconds}s.`, signal);
      }
      case 'wait': {
        const seconds = input.duration ?? 1;
        await delay(seconds * 1000, signal);
        return this.observe(target, `Waited ${seconds}s.`, signal);
      }
      default:
        throw new Error(`Unknown computer action ${input.action}.`);
    }
  }

  private target(number: number | undefined): ScreenTarget {
    const displays = orderedDisplays();
    const selected = this.selectedDisplay;
    if (number === undefined && selected) {
      const index = displays.findIndex((display) => display.id === selected.id);
      if (index >= 0) return screenTarget(selected, index + 1);
      void this.turnOff(DISPLAY_ISSUE);
      throw new Error(DISPLAY_ISSUE);
    }
    const choice = number ?? 1;
    const display = displays[choice - 1];
    if (!display) throw new Error(`Display ${choice} does not exist. ${describeDisplays()}`);
    this.selectedDisplay = { ...display, bounds: { ...display.bounds } };
    return screenTarget(this.selectedDisplay, choice);
  }

  private async pointer(driver: InputDriver, target: ScreenTarget, coordinate: readonly [number, number] | undefined, label: string, signal: AbortSignal): Promise<Point> {
    if (!coordinate) {
      const current = screen.getCursorScreenPoint();
      this.overlay?.pointTo(current, label);
      return current;
    }
    const point = toScreenPoint(target, coordinate);
    this.overlay?.pointTo(point, label);
    await delay(POINTER_TRAVEL_MS, signal);
    await this.run([{ op: 'move', ...this.native(driver, point), held: this.held.has('button:left') ? 'left' : null }], signal);
    return point;
  }

  private native(driver: InputDriver, point: Point): Point {
    return driver.usesNativePixels ? screen.dipToScreenPoint(point) : point;
  }

  private async settle(target: ScreenTarget, text: string, signal: AbortSignal): Promise<ComputerActionOutput> {
    await delay(SETTLE_MS, signal);
    return this.observe(target, text, signal);
  }

  private async observe(target: ScreenTarget, text: string, signal: AbortSignal): Promise<ComputerActionOutput> {
    const image = await this.conceal(signal, () => captureScreen(target));
    return { text: `${text}\nDisplay ${target.number} screenshot, ${target.width}×${target.height}.`, display: target.number, image };
  }

  private conceal<T>(signal: AbortSignal, capture: () => Promise<T>): Promise<T> {
    this.admitted(signal);
    if (!this.overlay) throw new Error('The computer use overlay is unavailable.');
    return this.overlay.conceal(() => {
      this.admitted(signal);
      return capture().catch((error: unknown) => {
        this.admitted(signal);
        throw error;
      });
    });
  }
}

function inputId(step: HeldInput): string {
  if (step.op === 'button') return `button:${step.button}`;
  return typeof step.key === 'string' ? `key:${step.key}` : `char:${step.key.char}`;
}

function driverFor(): InputDriver | null {
  if (process.platform === 'win32') return new WindowsInputDriver();
  if (process.platform === 'darwin') return new MacInputDriver();
  if (process.platform === 'linux') return new LinuxInputDriver();
  return null;
}

async function screenCaptureIssue(): Promise<string | null> {
  if (process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('screen') === 'granted') return null;
  await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => undefined);
  return 'Allow Fate UI in System Settings › Privacy & Security › Screen Recording, then restart Fate UI.';
}

function modifierSteps(modifiers: readonly Modifier[], down: boolean): InputStep[] {
  const ordered = down ? modifiers : [...modifiers].reverse();
  return ordered.map((key) => ({ op: 'key', key, down }));
}

function comboSteps(combo: KeyCombo, down: boolean): InputStep[] {
  const key: InputStep[] = combo.key ? [{ op: 'key', key: combo.key, down }] : [];
  return down ? [...modifierSteps(combo.modifiers, true), ...key] : [...key, ...modifierSteps(combo.modifiers, false)];
}

function describe(target: ScreenTarget, point: Point): string {
  const [x, y] = fromScreenPoint(target, point);
  return `(${x}, ${y})`;
}

function describeDisplays(): string {
  return orderedDisplays().map((display, index) => {
    const target = screenTarget(display, index + 1);
    return `Display ${index + 1}${index === 0 ? ' (primary)' : ''}: ${display.bounds.width}×${display.bounds.height} at ${Math.round(display.scaleFactor * 100)}% scale, screenshots ${target.width}×${target.height}.`;
  }).join('\n');
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined || value === '') throw new Error(message);
  return value;
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
