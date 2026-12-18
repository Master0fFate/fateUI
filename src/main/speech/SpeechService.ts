import { createWriteStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { SpeechDownloadProgress, SpeechModelId, SpeechStatus, SpeechStreamUpdate, SpeechTranscription } from '../../shared/contracts/ipc';
import { MAX_SPEECH_STREAM_BACKLOG_SAMPLES, MAX_SPEECH_STREAM_FEED_SAMPLES, SPEECH_PCM_BYTES_PER_SAMPLE, SPEECH_SAMPLE_RATE } from '../../shared/speech';
import { combineSampleBatch, takeSampleBatch } from '../../shared/speechQueue';
import type { AppLogService } from '../logging/AppLogService';
import type { Backend, StreamUpdate } from 'transcribe-cpp';
import { MAX_LOCAL_COMMITTED_CHARS, type LiveControlSpeechEnd, type LiveControlSpeechUpdate } from '../liveControl/liveControlIntent';
import { LiveControlSpeechEpoch } from '../liveControl/LiveControlSpeechEpoch';
import { speechModels, resolveModelLanguage, speechModelFileIdentity, verifySpeechModelFile, type SpeechModelDefinition } from './speechModels';

const MODEL_IDLE_TIMEOUT_MS = 5 * 60_000;
const MAX_AUDIO_SAMPLES = 16_000 * 180;
/** Parakeet-class decoders stay comfortably real-time on 4 threads (RTF ≈ 7×
 *  * on a mid-range laptop CPU). Eight threads saturated every core on small
 *  * machines — the "CPU overdrive" feel during dictation — without making the
 *  * transcript finish sooner in practice. */
const CPU_THREADS = Math.max(1, Math.min(4, Math.ceil(os.availableParallelism() / 2)));
/** The stop-time accuracy pass re-runs the whole recording on the CPU. Bound it
 *  to roughly twice the live duration (20 s floor, 120 s ceiling); when it
 *  exceeds the bound the streamed text is kept instead of hanging the stop. */
const REFINEMENT_TIMEOUT_MIN_MS = 20_000;
const REFINEMENT_TIMEOUT_MAX_MS = 120_000;
const REFINEMENT_TIMEOUT_PER_RECORDED_MS = 2;
/** A duplicate streamStop within this window after a finalized stream resolves
 *  instead of throwing, because the renderer may still be closing down a
 *  stream the service sealed itself at the recording limit. */
const DUPLICATE_STOP_GRACE_MS = 15_000;
const MAX_STREAM_CHUNK_BYTES = MAX_SPEECH_STREAM_FEED_SAMPLES * SPEECH_PCM_BYTES_PER_SAMPLE;
const LEGACY_MODEL_FILES = [
  'parakeet-tdt_ctc-110m-Q5_K_M.gguf',
  'parakeet-tdt-0.6b-v2-Q4_K_M.gguf',
  'whisper-large-v3-turbo-Q4_K_M.gguf',
  'nemotron-3.5-asr-streaming-0.6b-Q5_K_M.gguf',
  'cohere-transcribe-03-2026-Q4_K_M.gguf',
] as const;
type TranscribeModule = typeof import('transcribe-cpp');
type LoadedModel = Awaited<ReturnType<TranscribeModule['TranscribeModel']['load']>>;
type SpeechSession = ReturnType<LoadedModel['createSession']>;
type SpeechStream = Awaited<ReturnType<SpeechSession['stream']>>;
type QueuedStreamFeed = { pcm: Float32Array; resolve: () => void; reject: (error: unknown) => void };
type NativeSlot = {
  kind: 'batch' | 'live' | 'commands';
  modelId: SpeechModelId;
  controller: AbortController;
  settled: Promise<void>;
  release: () => void;
};
type CommandListener = {
  current(): boolean;
  update(value: LiveControlSpeechUpdate): void;
};
type CommandOutput = {
  kind: 'commands';
  listener: CommandListener | null;
  epoch: LiveControlSpeechEpoch;
  inFlightFeeds: QueuedStreamFeed[] | null;
};
type DictationOutput = {
  kind: 'live';
  /** Whether streamStop runs the full-recording accuracy pass. Off unless the
   *  user enabled it: the pass doubles decode work on long dictations. */
  refineFinal: boolean;
  /** Last committed text seen from the native stream. Failure and cancellation
   *  events carry it so the UI never loses text the user already saw. */
  lastCommitted: string;
  recordedAudio: Float32Array[];
  refinementAbort: AbortController | null;
};
type StreamState = {
  slot: NativeSlot;
  definition: SpeechModelDefinition;
  session: SpeechSession;
  stream: SpeechStream;
  /** Resolved language for this session; undefined = engine auto-detect. */
  language: string | undefined;
  accepting: boolean;
  pendingFeeds: QueuedStreamFeed[];
  pendingSamples: number;
  inFlightSamples: number;
  recordedSamples: number;
  draining: Promise<void> | null;
  stopping: Promise<void> | null;
  failure: unknown | null;
};

type DictationStream = StreamState & DictationOutput;
type CommandStream = StreamState & CommandOutput;
type ActiveSpeechStream = DictationStream | CommandStream;

class ModelDownloadError extends Error {}

export class SpeechService {
  private readonly downloads = new Map<SpeechModelId, Promise<void>>();
  private readonly downloadControllers = new Map<SpeechModelId, AbortController>();
  private readonly verifications = new Map<SpeechModelId, { identity: string; valid: Promise<boolean>; controller: AbortController }>();
  private readonly pendingVerifications = new Set<Promise<boolean>>();
  private loaded: { id: SpeechModelId; identity: string; model: LoadedModel } | null = null;
  private unloadTimer: NodeJS.Timeout | null = null;
  private slot: NativeSlot | null = null;
  private disposed = false;
  private readonly removing = new Set<SpeechModelId>();
  private eventSink: ((progress: SpeechDownloadProgress) => void) | null = null;
  private streamSink: ((update: SpeechStreamUpdate) => void) | null = null;
  private activeStream: ActiveSpeechStream | null = null;
  private modulePromise: Promise<TranscribeModule> | null = null;
  private backendProbe: Promise<Pick<SpeechStatus, 'backend' | 'accelerated'>> | null = null;
  private legacyCleanup: Promise<void> | null = null;
  private streamFinalizedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly logs: AppLogService,
    private readonly modelRoot = path.join(
      process.env.FATE_GUI_DATA_DIR
        ? path.resolve(process.env.FATE_GUI_DATA_DIR)
        : path.join(os.homedir(), '.pi', 'fateGUI'),
      'models',
      'speech',
    ),
    private readonly fetcher: typeof fetch = fetch,
    private readonly definitions: readonly SpeechModelDefinition[] = speechModels,
    private readonly runtimeLoader: () => Promise<TranscribeModule> = () => import('transcribe-cpp'),
    private readonly idleTimeoutMs = MODEL_IDLE_TIMEOUT_MS,
  ) {}

  setEventSink(sink: (progress: SpeechDownloadProgress) => void): void {
    this.eventSink = sink;
  }

  setStreamSink(sink: (update: SpeechStreamUpdate) => void): void {
    this.streamSink = sink;
  }

  async verifyRuntime(): Promise<void> {
    (await this.runtime()).version();
  }

  async hasVerifiedModel(modelId: SpeechModelId): Promise<boolean> {
    if (this.disposed || this.removing.has(modelId)) return false;
    return await this.verifiedIdentity(this.definition(modelId)) !== null;
  }

  async checkLiveControlModel(modelId: SpeechModelId, language: string): Promise<string | null> {
    const definition = this.definitions.find((model) => model.id === modelId);
    if (!definition?.streaming) return 'This model transcribes after recording. Choose English Live in Voice settings.';
    if (language !== 'auto' && language !== 'en') return 'English Live requires English or automatic language selection.';
    const installed = await this.hasVerifiedModel(modelId);
    if (this.disposed || this.removing.has(modelId)) return 'Live speech is unavailable.';
    return installed ? null : 'Put a verified English Live model file in the local preview. Downloads are disabled.';
  }

  async getStatus(): Promise<SpeechStatus> {
    if (this.disposed) throw new Error('Speech service is disposed.');
    await this.cleanupLegacyModels();
    const models = await Promise.all(this.definitions.map(async (definition) => {
      const installed = await this.hasVerifiedModel(definition.id).catch(() => false);
      const downloadedBytes = installed
        ? definition.bytes
        : Math.min(await this.partialSize(`${this.modelPath(definition)}.partial`).catch(() => 0), definition.bytes);
      return { ...this.publicModel(definition), installed, downloadedBytes };
    }));
    if (this.disposed) throw new Error('Speech service is disposed.');
    const backend = await this.getBackendStatus();
    return { models, ...backend };
  }

  async download(modelId: SpeechModelId): Promise<void> {
    if (this.disposed) throw new Error('Speech service is disposed.');
    if (this.removing.has(modelId)) throw new Error('The voice model is being removed.');
    const definition = this.definition(modelId);
    const existing = this.downloads.get(modelId);
    if (existing && !this.downloadControllers.get(modelId)?.signal.aborted) return existing;
    const controller = new AbortController();
    this.downloadControllers.set(modelId, controller);
    const ready = existing?.catch(() => undefined) ?? Promise.resolve();
    const operation = ready.then(() => this.downloadModel(definition, controller.signal)).finally(() => {
      if (this.downloads.get(modelId) !== operation) return;
      this.downloads.delete(modelId);
      this.downloadControllers.delete(modelId);
    });
    this.downloads.set(modelId, operation);
    return operation;
  }

  cancelDownload(modelId: SpeechModelId): boolean {
    const controller = this.downloadControllers.get(modelId);
    if (!controller || controller.signal.aborted) return false;
    controller.abort();
    return true;
  }

  async remove(modelId: SpeechModelId): Promise<void> {
    if (this.downloads.has(modelId)) throw new Error('Wait for this model download to finish before removing it.');
    if (this.slot?.modelId === modelId) throw new Error('The voice model is in use.');
    if (this.removing.has(modelId)) throw new Error('The voice model is being removed.');
    const definition = this.definition(modelId);
    this.removing.add(modelId);
    try {
      await this.invalidateVerification(modelId)?.catch(() => undefined);
      if (this.loaded?.id === modelId) this.unload();
      await Promise.all([
        fs.rm(this.modelPath(definition), { force: true }),
        fs.rm(`${this.modelPath(definition)}.partial`, { force: true }),
        fs.rm(`${this.modelPath(definition)}.verified`, { force: true }),
        fs.rm(`${this.modelPath(definition)}.verified.partial`, { force: true }),
      ]);
    } finally {
      this.removing.delete(modelId);
    }
  }

  async transcribe(modelId: SpeechModelId, audio: ArrayBuffer, language?: string): Promise<SpeechTranscription> {
    if (audio.byteLength === 0 || audio.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) throw new Error('The captured audio is malformed.');
    const pcm = new Float32Array(audio);
    if (pcm.length > MAX_AUDIO_SAMPLES) throw new Error('Voice recordings are limited to three minutes.');
    const definition = this.definition(modelId);
    const runLanguage = resolveModelLanguage(definition, language);
    const slot = this.reserve('batch', modelId);
    const { signal } = slot.controller;
    try {
      const startedAt = performance.now();
      const previous = this.loaded?.model;
      const model = await this.load(definition, signal);
      const warm = model === previous;
      signal.throwIfAborted();
      const loadMs = performance.now() - startedAt;
      const session = model.createSession({ nThreads: CPU_THREADS });
      let result: Awaited<ReturnType<typeof session.run>>;
      try {
        result = await session.run(pcm, {
          signal,
          timestamps: 'none',
          ...(runLanguage ? { language: runLanguage } : {}),
        });
        signal.throwIfAborted();
      } finally {
        session.dispose();
      }
      const elapsedMs = performance.now() - startedAt;
      this.logs.write('info', 'speech', `${definition.model} transcribed ${(pcm.length / 16_000).toFixed(1)}s of audio in ${Math.round(elapsedMs)}ms (${warm ? 'warm' : `${Math.round(loadMs)}ms load`}, ${model.device.name || model.backend}).`);
      return {
        text: result.text.trim(),
        language: result.language || runLanguage || 'unknown',
        backend: model.device.name || model.device.description || model.backend,
        accelerated: model.device.deviceType !== 'cpu',
      };
    } finally {
      slot.release();
    }
  }

  private reserve(kind: NativeSlot['kind'], modelId: SpeechModelId): NativeSlot {
    if (this.disposed) throw new Error('Speech service is disposed.');
    if (this.slot) throw new Error('Another voice transcription is already running.');
    if (this.removing.has(modelId)) throw new Error('The voice model is being removed.');
    let resolveSettled!: () => void;
    const slot = {
      kind, modelId,
      controller: new AbortController(),
      settled: new Promise<void>((resolve) => { resolveSettled = resolve; }),
      release: () => {
        if (this.slot !== slot) return;
        this.slot = null;
        if (this.loaded?.id === modelId) this.scheduleUnload();
        resolveSettled();
      },
    };
    this.slot = slot;
    return slot;
  }

  cancel(): boolean {
    if (this.slot?.kind !== 'batch') return false;
    this.slot.controller.abort();
    return true;
  }

  /** Begin a live streaming transcription. Only streaming-family models
   *  (Parakeet) support this; batch models throw. The stream holds the model's
   *  single compute slot until streamStop/streamCancel, so batch transcribe()
   *  is refused while it is active. */
  streamStart(modelId: SpeechModelId, language?: string, refine = false): Promise<void> {
    return this.startStream(modelId, language, { kind: 'live', refineFinal: refine, lastCommitted: '', recordedAudio: [], refinementAbort: null });
  }

  commandStreamStart(modelId: SpeechModelId, language: string | undefined, listener: CommandListener): Promise<void> {
    return this.startStream(modelId, language, { kind: 'commands', listener, epoch: new LiveControlSpeechEpoch(), inFlightFeeds: null });
  }

  private async startStream(modelId: SpeechModelId, language: string | undefined, output: DictationOutput | CommandOutput): Promise<void> {
    const definition = this.definition(modelId);
    if (!definition.streaming) throw new Error('Live transcription is only supported by streaming voice models.');
    const slot = this.reserve(output.kind, modelId);
    try {
      await this.openStream(slot, definition, language, output);
    } catch (error) {
      slot.release();
      if (output.kind === 'commands') throw new Error('Local command recognition could not start.');
      throw error;
    }
  }

  private async openStream(slot: NativeSlot, definition: SpeechModelDefinition, language: string | undefined, output: DictationOutput | CommandOutput): Promise<void> {
    const { signal } = slot.controller;
    const check = () => {
      signal.throwIfAborted();
      if (output.kind === 'commands' && !output.listener?.current()) throw new Error('Local command recognition cancelled.');
    };
    check();
    const model = await this.load(definition, signal);
    check();
    const session = model.createSession({ nThreads: CPU_THREADS });
    const streamLanguage = resolveModelLanguage(definition, language);
    let stream: SpeechStream;
    try {
      stream = await this.beginNativeStream(session, definition, streamLanguage);
      check();
    } catch (error) {
      session.dispose();
      throw new Error(`Live transcription could not start: ${this.message(error)}`);
    }
    this.activeStream = {
      ...output,
      slot,
      definition,
      session,
      stream,
      language: streamLanguage,
      accepting: true,
      pendingFeeds: [],
      pendingSamples: 0,
      inFlightSamples: 0,
      recordedSamples: 0,
      draining: null,
      stopping: null,
      failure: null,
    };
    if (output.kind === 'commands') return;
    this.logs.write('info', 'speech', `${definition.model} live transcription started.`);
    this.emitStream({ state: 'active', committed: '', tentative: '' });
  }

  private beginNativeStream(session: SpeechSession, definition: SpeechModelDefinition, language: string | undefined): Promise<SpeechStream> {
    return session.stream({
      timestamps: 'none',
      commitPolicy: 'stable_prefix',
      ...(language ? { language } : {}),
      // Parakeet RNN-T/TDT models use their trained buffered stream menu: it
      // batches audio at a stable cadence, keeping CPU decode real-time and
      // more accurate than per-chunk decoding. Other streaming models use
      // the engine's default stream slot.
      ...(definition.streamFamily ? { family: definition.streamFamily } : {}),
    });
  }

  /** Accept a PCM capture for the live stream. The buffer is copied before it
   *  crosses into native code, because transcribe.cpp borrows that buffer until
   *  feed() settles. When CPU inference falls behind, pending 300 ms captures
   *  are merged in original order into bounded two-second native feeds.
   *  Reaching the three-minute limit seals and finalizes the stream instead of
   *  failing it, so every accepted sample is still transcribed. */
  async streamFeed(audio: ArrayBuffer): Promise<void> {
    if (audio.byteLength === 0 || audio.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) throw new Error('The captured audio is malformed.');
    if (audio.byteLength > MAX_STREAM_CHUNK_BYTES) throw new Error('The live audio chunk is too large.');
    const active = this.activeStream;
    if (!active) {
      // A capture that arrives this shortly after a clean finalize is trailing
      // audio from the same session, not a new one; drop it quietly.
      if (performance.now() - this.streamFinalizedAt < DUPLICATE_STOP_GRACE_MS) return;
      throw new Error('No live transcription is running.');
    }
    if (!active.accepting) {
      // The stream sealed itself (recording limit) or a stop is draining. Audio
      // that arrives after the seal is trailing microphone data from a session
      // that is already finalizing, so drop it instead of failing the sender.
      return;
    }
    const samples = audio.byteLength / SPEECH_PCM_BYTES_PER_SAMPLE;
    const accepted = Math.min(samples, MAX_AUDIO_SAMPLES - active.recordedSamples);
    if (active.kind === 'commands' && accepted < samples) {
      this.finishCommands(active, 'limit');
      return;
    }
    if (active.pendingSamples + active.inFlightSamples + accepted > MAX_SPEECH_STREAM_BACKLOG_SAMPLES) {
      const error = new Error('Live transcription cannot keep up with this computer. Try a shorter recording or a faster voice model.');
      this.failStream(active, error);
      throw error;
    }
    const pcm = new Float32Array(audio.slice(0, accepted * SPEECH_PCM_BYTES_PER_SAMPLE));
    if (active.kind === 'live' && active.refineFinal && accepted) active.recordedAudio.push(pcm);
    active.recordedSamples += accepted;
    active.pendingSamples += accepted;
    if (active.kind === 'live' && accepted < samples) {
      if (accepted) active.pendingFeeds.push({ pcm, resolve: () => {}, reject: () => {} });
      this.sealStream(active);
      this.startStreamDrain(active);
      return;
    }
    return new Promise<void>((resolve, reject) => {
      active.pendingFeeds.push({ pcm, resolve, reject });
      this.startStreamDrain(active);
    });
  }

  /** Stop accepting input because the three-minute recording limit was
   *  reached, then finalize normally. The user keeps every transcribed word;
   *  only further input is refused. */
  private sealStream(active: DictationStream): void {
    if (!active.accepting) return;
    active.accepting = false;
    this.logs.write('warn', 'speech', `${active.definition.model} live transcription reached the three-minute limit; finalizing the accepted audio.`);
    this.emitStream({ state: 'finalizing', committed: active.lastCommitted, tentative: '' });
    // The seal originates here, not from a renderer stop call, so nobody may
    // await the finalize chain; keep an unhandled-rejection handler on it.
    active.stopping ??= this.finishStreamStop(active);
    void active.stopping.catch(() => undefined);
  }

  /** Stop accepting input, drain every accepted PCM capture, then finalize. */
  async streamStop(): Promise<void> {
    const active = this.activeStream;
    if (!active) {
      // The stream may have sealed itself at the recording limit and finished
      // before the renderer's stop arrived. Resolve instead of throwing so the
      // delayed teardown is not reported as an error to the user.
      if (performance.now() - this.streamFinalizedAt < DUPLICATE_STOP_GRACE_MS) return;
      throw new Error('No live transcription is running.');
    }
    if (active.kind === 'commands') return this.streamCancel();
    if (active.stopping) return active.stopping;
    active.accepting = false;
    active.stopping = this.finishStreamStop(active);
    return active.stopping;
  }

  private async finishStreamStop(active: DictationStream): Promise<void> {
    try {
      await this.waitForStreamDrain(active);
      if (active.failure) throw active.failure;
      if (this.activeStream !== active) return; // cancelled while draining
      await active.stream.finalize();
      if (this.activeStream === active) {
        const streamedText = active.stream.text.committed;
        active.lastCommitted = streamedText;
        // Signal that input is closed and the transcript is stabilizing, so the
        // UI can stop the microphone and show a finalizing state.
        this.emitStream({ state: 'finalizing', committed: streamedText, tentative: '' });
        const committed = active.refineFinal
          ? await this.refineFinalStreamText(active, streamedText)
          : streamedText;
        if (this.activeStream !== active) return;
        this.logs.write('info', 'speech', `${active.definition.model} live transcription finalized.`);
        this.streamFinalizedAt = performance.now();
        this.emitStream({ state: 'final', committed, tentative: '' });
      }
    } catch (error) {
      // Carry the last committed text so the UI keeps everything the user saw.
      if (this.activeStream === active) this.emitStream({ state: 'error', committed: active.lastCommitted, tentative: '', error: this.message(error) });
      else if (!active.failure) return;
      throw error;
    } finally {
      this.endStream(active);
      active.slot.release();
    }
  }

  /** Abort the active stream without finalizing. Safe to call when idle. */
  async streamCancel(): Promise<void> {
    const slot = this.slot;
    if (!slot || slot.kind === 'batch') return;
    if (!slot.controller.signal.aborted) {
      slot.controller.abort(new Error('Live transcription cancelled.'));
      const active = this.activeStream;
      if (active?.kind === 'commands') this.finishCommands(active, 'cancelled');
      else if (slot.kind === 'live') {
        this.emitStream({ state: 'cancelled', committed: active?.lastCommitted ?? '', tentative: '' });
        if (active) this.endStream(active);
      }
    }
    await slot.settled;
  }

  private finishCommands(active: CommandStream, state: LiveControlSpeechEnd): void {
    if (this.activeStream !== active) return;
    const listener = active.listener;
    active.listener = null;
    if (active.inFlightFeeds) {
      for (const queued of active.inFlightFeeds) queued.resolve();
      active.inFlightFeeds.length = 0;
    }
    active.slot.controller.abort();
    this.endStream(active);
    listener?.update({ state });
  }

  private commandsCurrent(active: CommandStream): boolean {
    if (this.activeStream !== active) return false;
    if (active.listener?.current() && this.activeStream === active && !active.slot.controller.signal.aborted) return true;
    this.finishCommands(active, 'cancelled');
    return false;
  }

  private consumeCommands(active: CommandStream, committed: string, stopOnly: boolean): void {
    if (committed.length > MAX_LOCAL_COMMITTED_CHARS) {
      this.finishCommands(active, 'limit');
      return;
    }
    if (committed && !active.epoch.hasVoiceEnergy) {
      this.finishCommands(active, 'error');
      return;
    }
    const intents = active.epoch.reader.read(committed);
    if (stopOnly) {
      if (intents.includes('stop')) active.listener?.update({ state: 'intents', intents: ['stop'] });
    } else if (intents.length) active.listener?.update({ state: 'intents', intents });
  }

  private commandFeedComplete(active: CommandStream, pcm: Float32Array, update: StreamUpdate): Promise<void> | void {
    if (!this.commandsCurrent(active)) return;
    active.epoch.record(pcm);
    const ending = update.isFinal || (active.recordedSamples >= MAX_AUDIO_SAMPLES && !active.pendingSamples);
    if (!ending && active.epoch.canRotate(update, active.stream)) return this.rotateCommands(active);
    const limit = ending || active.epoch.atLimit;
    if (update.committedChanged || update.isFinal) this.consumeCommands(active, active.stream.text.committed, limit);
    if (limit) this.finishCommands(active, 'limit');
  }

  private async rotateCommands(active: CommandStream): Promise<void> {
    if (!this.commandsCurrent(active)) return;
    if (!active.epoch.silent) {
      const final = await active.stream.finalize();
      if (!this.commandsCurrent(active)) return;
      const text = active.stream.text;
      if (!active.epoch.flushed(final, text)) {
        this.consumeCommands(active, text.committed, true);
        this.finishCommands(active, 'limit');
        return;
      }
    }
    active.stream.reset();
    if (!this.commandsCurrent(active)) return;
    const stream = await this.beginNativeStream(active.session, active.definition, active.language);
    if (!this.commandsCurrent(active)) {
      stream.reset();
      return;
    }
    active.stream = stream;
    active.epoch = new LiveControlSpeechEpoch();
  }

  private startStreamDrain(active: ActiveSpeechStream): void {
    if (active.draining || active.inFlightSamples || active.failure) return;
    active.draining = this.drainStreamFeeds(active).finally(() => {
      active.draining = null;
      // A normal stop closes input before it waits. Keep draining captures that
      // were already accepted, even if they arrive at this drain boundary.
      if (this.activeStream === active && !active.failure && active.pendingFeeds.length > 0) this.startStreamDrain(active);
    });
  }

  /** Feed complete, ordered batches. This is the only code path that touches a
   *  live session, so text reads cannot overlap native feed/finalize work. */
  private async drainStreamFeeds(active: ActiveSpeechStream): Promise<void> {
    while (this.activeStream === active && active.pendingFeeds.length > 0) {
      const batch = this.takeStreamBatch(active);
      const pcm = this.combineStreamBatch(batch);
      active.inFlightSamples = pcm.length;
      try {
        if (active.kind === 'commands') {
          active.inFlightFeeds = batch;
          if (!this.commandsCurrent(active)) return;
        }
        const update = await active.stream.feed(pcm);
        if (this.activeStream !== active) {
          for (const queued of batch) queued.resolve(); // cancellation intentionally abandons the stream
          return;
        }
        if (active.kind === 'commands') {
          const rotation = this.commandFeedComplete(active, pcm, update);
          if (rotation) await rotation;
        } else {
          const { committed, tentative } = active.stream.text;
          active.lastCommitted = committed;
          this.emitStream({ state: 'active', committed, tentative, backlogSeconds: this.streamBacklogSeconds(active) });
        }
        for (const queued of batch) queued.resolve();
      } catch (error) {
        if (this.activeStream !== active) {
          for (const queued of batch) queued.resolve(); // disposal is safe during a native call
          return;
        }
        const failure = active.kind === 'commands' ? new Error('Local command recognition stopped.') : error;
        for (const queued of batch) queued.reject(failure);
        batch.length = 0;
        this.failStream(active, failure instanceof Error ? failure : new Error(this.message(failure)));
        return;
      } finally {
        if (active.kind === 'commands') active.inFlightFeeds = null;
        active.inFlightSamples = 0;
        if (this.activeStream !== active && !active.stopping) active.slot.release();
      }
    }
  }

  private takeStreamBatch(active: ActiveSpeechStream): QueuedStreamFeed[] {
    return takeSampleBatch(
      active.pendingFeeds,
      MAX_SPEECH_STREAM_FEED_SAMPLES,
      (queued) => queued.pcm.length,
      (queued) => { active.pendingSamples -= queued.pcm.length; },
    );
  }

  private combineStreamBatch(batch: readonly QueuedStreamFeed[]): Float32Array {
    return combineSampleBatch(batch, (queued) => queued.pcm);
  }

  /** Accepted audio still waiting for native inference, in seconds. */
  private streamBacklogSeconds(active: ActiveSpeechStream): number {
    return Math.round(((active.pendingSamples + active.inFlightSamples) / SPEECH_SAMPLE_RATE) * 10) / 10;
  }

  private async waitForStreamDrain(active: ActiveSpeechStream): Promise<void> {
    while (this.activeStream === active) {
      if (!active.draining && !active.failure && active.pendingFeeds.length > 0) this.startStreamDrain(active);
      const draining = active.draining;
      if (!draining) return;
      await draining;
    }
  }

  /** Fail explicitly and tear down safely. A normal stop never reaches this
   *  path, so it still drains every accepted sample in order. */
  private failStream(active: ActiveSpeechStream, error: Error): void {
    if (this.activeStream !== active) return;
    active.accepting = false;
    active.failure = error;
    active.slot.controller.abort(error);
    for (const queued of active.pendingFeeds.splice(0)) queued.reject(error);
    active.pendingSamples = 0;
    // Keep the committed text in the failure event: the user keeps every word
    // that was already transcribed instead of losing the whole session.
    if (active.kind === 'commands') this.finishCommands(active, 'error');
    else {
      this.emitStream({ state: 'error', committed: active.lastCommitted, tentative: '', error: error.message });
      this.endStream(active);
    }
    // The native feed can still be in flight. Its queued promise already has a
    // handler, so it must not become an unhandled rejection after teardown.
    void active.draining?.catch(() => undefined);
  }

  /** Preserve live updates while speech arrives, then use the same model's
   *  full-recording path once at stop. Buffered streaming intentionally has a
   *  bounded context; the final pass can use the complete utterance. The pass
   *  is time-bounded; on timeout the streamed text is kept so stop never hangs. */
  private async refineFinalStreamText(active: DictationStream, streamedText: string): Promise<string> {
    if (active.recordedSamples === 0) return streamedText;
    const audio = this.joinRecordedStreamAudio(active);
    const controller = new AbortController();
    active.refinementAbort = controller;
    const recordedMs = (active.recordedSamples / SPEECH_SAMPLE_RATE) * 1_000;
    const timeoutMs = Math.min(
      REFINEMENT_TIMEOUT_MAX_MS,
      Math.max(REFINEMENT_TIMEOUT_MIN_MS, REFINEMENT_TIMEOUT_PER_RECORDED_MS * recordedMs),
    );
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    timer.unref?.();
    try {
      const result = await active.session.run(audio, {
        signal: controller.signal,
        timestamps: 'none',
        ...(active.language ? { language: active.language } : {}),
      });
      const refined = result.text.trim();
      if (refined) {
        this.logs.write('info', 'speech', `${active.definition.model} live transcript refined from the full recording.`);
        return refined;
      }
    } catch (error) {
      if (this.activeStream === active && timedOut) {
        this.logs.write('warn', 'speech', `${active.definition.model} final accuracy pass timed out after ${Math.round(timeoutMs / 1000)}s; keeping the live transcript.`);
      } else if (this.activeStream === active && !controller.signal.aborted) {
        this.logs.write('warn', 'speech', `${active.definition.model} final accuracy pass failed; keeping the live transcript: ${this.message(error)}`);
      }
    } finally {
      clearTimeout(timer);
      if (active.refinementAbort === controller) active.refinementAbort = null;
    }
    return streamedText;
  }

  private joinRecordedStreamAudio(active: DictationStream): Float32Array {
    if (active.recordedAudio.length === 1) return active.recordedAudio[0]!;
    const audio = new Float32Array(active.recordedSamples);
    let offset = 0;
    for (const chunk of active.recordedAudio) {
      audio.set(chunk, offset);
      offset += chunk.length;
    }
    return audio;
  }

  private endStream(active: ActiveSpeechStream): void {
    if (this.activeStream !== active) return;
    this.activeStream = null;
    active.accepting = false;
    if (active.kind === 'live') {
      active.refinementAbort?.abort();
      active.refinementAbort = null;
      active.recordedAudio.length = 0;
    }
    for (const queued of active.pendingFeeds.splice(0)) queued.resolve();
    active.pendingSamples = 0;
    active.recordedSamples = 0;
    try { active.session.dispose(); } catch { /* teardown is best-effort */ }
    if (!active.inFlightSamples && !active.stopping) active.slot.release();
  }

  private emitStream(update: SpeechStreamUpdate): void {
    this.streamSink?.(update);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const controller of this.downloadControllers.values()) controller.abort();
    for (const check of this.verifications.values()) check.controller.abort();
    this.verifications.clear();
    if (this.slot && this.slot.kind !== 'batch') await this.streamCancel();
    else if (this.slot) {
      this.cancel();
      await this.slot.settled;
    }
    this.unload();
    // Native device enumeration can still be using the Node environment
    // when someone closes the app just after opening Voice settings.
    await Promise.allSettled([...this.downloads.values(), ...this.pendingVerifications, this.backendProbe]);
  }

  private async downloadModel(definition: SpeechModelDefinition, signal: AbortSignal): Promise<void> {
    const target = this.modelPath(definition);
    const partial = `${target}.partial`;
    const { id: modelId, bytes: totalBytes } = definition;
    try {
      signal.throwIfAborted();
      const installed = await this.hasVerifiedModel(modelId);
      signal.throwIfAborted();
      if (installed) return;
      await fs.mkdir(this.modelRoot, { recursive: true });
      let offset = await this.partialSize(partial);
      if (offset >= totalBytes) {
        if (offset === totalBytes && await this.installPartial(definition, signal)) return;
        signal.throwIfAborted();
        await fs.rm(partial, { force: true });
        offset = 0;
      }
      await this.requireDiskSpace(definition, offset);
      signal.throwIfAborted();
      this.emit({ modelId, state: 'downloading', downloadedBytes: offset, totalBytes });
      signal.throwIfAborted();
      await this.receiveModel(definition, partial, offset, signal);
      if (!await this.installPartial(definition, signal)) {
        await fs.rm(partial, { force: true });
        throw new ModelDownloadError('Model checksum verification failed. Try the download again.');
      }
    } catch (error) {
      const downloadedBytes = Math.min(await this.partialSize(partial).catch(() => 0), totalBytes);
      if (signal.aborted) {
        this.emit({ modelId, state: 'cancelled', downloadedBytes, totalBytes });
        throw new Error('Model download cancelled.');
      }
      const code = error instanceof Error && 'code' in error ? error.code : null;
      const message = code === 'ENOSPC' || code === 'EDQUOT'
        ? `Not enough disk space for ${definition.name}. Free space and try again.`
        : error instanceof ModelDownloadError ? error.message : 'Model download failed. Check your connection and storage access, then try again.';
      this.emit({ modelId, state: 'error', downloadedBytes, totalBytes, error: message });
      throw new Error(message);
    }
  }

  private async partialSize(file: string): Promise<number> {
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1) throw new ModelDownloadError('The partial model file is not safe to update.');
      return stat.size;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 0;
      throw error;
    }
  }

  private async requireDiskSpace(definition: SpeechModelDefinition, offset: number): Promise<void> {
    const { bavail, bsize } = await fs.statfs(this.modelRoot);
    const required = definition.bytes - offset + 64 * 1024 * 1024;
    if (bavail * bsize < required) throw new ModelDownloadError(`Not enough disk space for ${definition.name}. At least ${Math.ceil(required / 1024 / 1024)} MiB must be available.`);
  }

  private async receiveModel(definition: SpeechModelDefinition, partial: string, offset: number, signal: AbortSignal): Promise<void> {
    const response = await this.fetcher(definition.url, {
      redirect: 'follow',
      signal,
      ...(offset > 0 ? { headers: { Range: `bytes=${offset}-` } } : {}),
    });
    try {
      signal.throwIfAborted();
      const append = response.status === 206;
      if (offset && response.status === 416) await fs.rm(partial, { force: true });
      if ((!append && response.status !== 200) || !response.body) throw new ModelDownloadError(`Model download failed with HTTP ${response.status}.`);
      if (append && response.headers.get('content-range') !== `bytes ${offset}-${definition.bytes - 1}/${definition.bytes}`) {
        throw new ModelDownloadError('The model server returned an invalid download range. Try again.');
      }
      if (await this.partialSize(partial) !== offset) throw new ModelDownloadError('The partial model changed during download. Try again.');
      if (!append && offset) await this.requireDiskSpace(definition, 0);
      signal.throwIfAborted();
      let downloaded = append ? offset : 0;
      let lastUpdate = 0;
      const progress = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          downloaded += chunk.length;
          if (downloaded > definition.bytes) return callback(new ModelDownloadError('The model download exceeded its declared size.'));
          const now = Date.now();
          if (now - lastUpdate > 150 || downloaded === definition.bytes) {
            lastUpdate = now;
            this.emit({ modelId: definition.id, state: 'downloading', downloadedBytes: downloaded, totalBytes: definition.bytes });
          }
          callback(null, chunk);
        },
      });
      const body = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      await pipeline(body, progress, createWriteStream(partial, { flags: append ? 'a' : 'w', mode: 0o600 }), { signal });
      if (downloaded !== definition.bytes) throw new ModelDownloadError(`Model download was incomplete (${downloaded} of ${definition.bytes} bytes).`);
    } finally {
      if (response.body && !response.body.locked) await response.body.cancel().catch(() => undefined);
    }
  }

  private async installPartial(definition: SpeechModelDefinition, signal: AbortSignal): Promise<boolean> {
    const target = this.modelPath(definition);
    const partial = `${target}.partial`;
    const marker = `${target}.verified`;
    const progress = { modelId: definition.id, downloadedBytes: definition.bytes, totalBytes: definition.bytes };
    signal.throwIfAborted();
    this.emit({ ...progress, state: 'verifying' });
    const identity = await speechModelFileIdentity(partial, definition);
    if (!identity || !await verifySpeechModelFile(partial, definition, identity, signal)) return false;
    const staged = `${marker}.partial`;
    await fs.rm(staged, { force: true });
    try {
      await fs.writeFile(staged, `${definition.sha256}\n`, { flag: 'wx', mode: 0o600, signal });
      if (await speechModelFileIdentity(partial, definition) !== identity) throw new ModelDownloadError('The verified model changed before installation. Try again.');
      signal.throwIfAborted();
      this.downloadControllers.delete(definition.id);
      await fs.rename(partial, target);
      this.invalidateVerification(definition.id);
      await fs.rename(staged, marker).catch(() => {
        this.logs.write('warn', 'speech', 'The compatibility marker could not be updated. The model was verified and installed.');
      });
    } finally {
      await fs.rm(staged, { force: true }).catch(() => undefined);
    }
    this.emit({ ...progress, state: 'installed' });
    this.logs.write('info', 'speech', `${definition.model} installed and checksum verified.`);
    return true;
  }

  private cleanupLegacyModels(): Promise<void> {
    this.legacyCleanup ??= Promise.all(LEGACY_MODEL_FILES.flatMap((fileName) => [
      fs.rm(path.join(this.modelRoot, fileName), { force: true }),
      fs.rm(path.join(this.modelRoot, `${fileName}.partial`), { force: true }),
      fs.rm(path.join(this.modelRoot, `${fileName}.verified`), { force: true }),
    ])).then(() => undefined).catch((error: unknown) => {
      this.logs.write('warn', 'speech', `Legacy voice models could not be removed: ${this.message(error)}`);
    });
    return this.legacyCleanup;
  }

  private invalidateVerification(id: SpeechModelId): Promise<boolean> | undefined {
    const check = this.verifications.get(id);
    this.verifications.delete(id);
    check?.controller.abort();
    return check?.valid;
  }

  private async verifiedIdentity(definition: SpeechModelDefinition): Promise<string | null> {
    const file = this.modelPath(definition);
    const identity = await speechModelFileIdentity(file, definition);
    const { id } = definition;
    if (!identity || this.disposed || this.removing.has(id)) {
      this.invalidateVerification(id);
      return null;
    }
    let entry = this.verifications.get(id);
    if (entry?.identity !== identity) {
      entry?.controller.abort();
      const controller = new AbortController();
      const valid = verifySpeechModelFile(file, definition, identity, controller.signal);
      this.pendingVerifications.add(valid);
      entry = { identity, controller, valid };
      this.verifications.set(id, entry);
    }
    try {
      return await entry.valid && this.verifications.get(id) === entry ? identity : null;
    } catch (error) {
      if (this.verifications.get(id) === entry) this.verifications.delete(id);
      if (entry.controller.signal.aborted || (error instanceof Error && 'code' in error && error.code === 'ENOENT')) return null;
      throw error;
    } finally {
      this.pendingVerifications.delete(entry.valid);
    }
  }

  private getBackendStatus(): Promise<Pick<SpeechStatus, 'backend' | 'accelerated'>> {
    this.backendProbe ??= this.runtime().then(async (runtime) => {
      const available = await runtime.getAvailableBackendsAsync();
      const gpu = available.find((candidate) => candidate.deviceType === 'gpu' || candidate.deviceType === 'igpu' || candidate.deviceType === 'accel');
      if (!available.length) throw new Error('No speech devices were detected.');
      if (!gpu) return { backend: 'CPU', accelerated: false };
      const name = gpu.name || gpu.description || gpu.kind;
      if (available.some((candidate) => candidate.kind === 'vulkan')) return { backend: `${name} detected · all models use CPU for Vulkan safety`, accelerated: false };
      if (available.some((candidate) => candidate.kind === 'metal')) return { backend: `${name} detected · batch models can use Metal; live models use CPU`, accelerated: true };
      return { backend: `${name} detected · automatic model backend selection`, accelerated: true };
    }).catch((error: unknown) => {
      this.logs.write('warn', 'speech', `Speech runtime unavailable: ${this.message(error)}`);
      return { backend: 'Speech runtime unavailable', accelerated: false };
    });
    return this.backendProbe;
  }

  private async load(definition: SpeechModelDefinition, signal: AbortSignal): Promise<LoadedModel> {
    const identity = await this.verifiedIdentity(definition);
    signal.throwIfAborted();
    if (!identity) throw new Error('Download the selected voice model before transcribing.');
    if (this.loaded?.id === definition.id && this.loaded.identity === identity) {
      this.clearUnloadTimer();
      return this.loaded.model;
    }
    this.unload();
    const runtime = await this.runtime();
    signal.throwIfAborted();
    try {
      const backend = await this.selectBackend(runtime, definition);
      const file = this.modelPath(definition);
      if (await speechModelFileIdentity(file, definition) !== identity) throw new Error('The model changed after verification.');
      signal.throwIfAborted();
      const model = await runtime.TranscribeModel.load(file, { backend });
      try {
        if (await speechModelFileIdentity(file, definition) !== identity) throw new Error('The model changed while loading.');
        signal.throwIfAborted();
      } catch (error) {
        model.dispose();
        throw error;
      }
      this.loaded = { id: definition.id, identity, model };
      this.logs.write('info', 'speech', `${definition.model} loaded on ${model.device.name || model.backend}.`);
      return model;
    } catch (error) {
      throw new Error(`The selected voice model could not load: ${this.message(error)}`);
    }
  }

  /** Choose the compute backend for a model. "auto" lets transcribe.cpp pick the
   *  best accelerator; we override it to CPU only where a backend is known to be
   *  unstable for this model class:
   *    - Vulkan's model loader is unstable on every platform that ships it, so
   *      it is always forced to CPU (matches the upstream note; re-confirmed
   *      2026-07: a Vulkan load of whisper-turbo hangs indefinitely on
   *      Windows with an RTX-class GPU).
   *    - Streaming-family models (Parakeet RNN-T/TDT) abort inside the Metal
   *      decode graph on macOS, while CPU is stable. Batch models (Canary,
   *      Cohere Transcribe) run fine on Metal, so they keep the accelerator. */
  private async selectBackend(runtime: TranscribeModule, definition: SpeechModelDefinition): Promise<Backend> {
    const available = await runtime.getAvailableBackendsAsync();
    if (available.some((candidate) => candidate.kind === 'vulkan')) {
      this.logs.write('warn', 'speech', `${definition.model} is using CPU because the transcribe.cpp Vulkan model loader is unstable on this platform.`);
      return 'cpu';
    }
    if (definition.streaming && available.some((candidate) => candidate.kind === 'metal')) {
      this.logs.write('warn', 'speech', `${definition.model} is using CPU because streaming voice models are unstable on the transcribe.cpp Metal backend on macOS.`);
      return 'cpu';
    }
    return 'auto';
  }

  private scheduleUnload(): void {
    this.clearUnloadTimer();
    this.unloadTimer = setTimeout(() => this.unload(), this.idleTimeoutMs);
    this.unloadTimer.unref();
  }

  private clearUnloadTimer(): void {
    if (this.unloadTimer) clearTimeout(this.unloadTimer);
    this.unloadTimer = null;
  }

  private unload(): void {
    this.clearUnloadTimer();
    this.loaded?.model.dispose();
    this.loaded = null;
  }

  private runtime(): Promise<TranscribeModule> {
    this.modulePromise ??= this.runtimeLoader();
    return this.modulePromise;
  }

  private definition(modelId: SpeechModelId): SpeechModelDefinition {
    const definition = this.definitions.find((candidate) => candidate.id === modelId);
    if (!definition) throw new Error(`Unknown speech model: ${modelId}`);
    return definition;
  }

  private modelPath(definition: SpeechModelDefinition): string {
    return path.join(this.modelRoot, definition.fileName);
  }

  private publicModel(definition: SpeechModelDefinition) {
    const { fileName: _fileName, url: _url, sha256: _sha256, streamFamily: _streamFamily, languageMap: _languageMap, defaultLanguage: _defaultLanguage, ...model } = definition;
    return model;
  }

  private emit(progress: SpeechDownloadProgress): void {
    this.eventSink?.(progress);
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
