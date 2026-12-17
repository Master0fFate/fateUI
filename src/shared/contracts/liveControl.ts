import { z } from 'zod';
import { MAX_SPEECH_STREAM_FEED_SAMPLES, SPEECH_PCM_BYTES_PER_SAMPLE } from '../speech';

export const liveControlChannels = {
  getState: 'live-control:get-state',
  control: 'live-control:control',
  feed: 'live-control:feed',
  state: 'live-control:state',
} as const;

const mode = z.enum(['dictation', 'live-control']);
const listening = z.enum(['continuous', 'push-to-talk']);
const processing = z.enum(['hybrid', 'local-only']);
const position = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict();
const id = z.string().uuid();
const generation = z.number().int().nonnegative();
const preferences = {
  mode,
  listening,
  processing,
  rememberPosition: z.boolean(),
  position: position.nullable(),
  overlayScale: z.number().min(1).max(1.5),
  pushToTalkQuickCommands: z.boolean(),
};

export const liveControlPreferencesSchema = z.object(preferences).strict();
export const defaultLiveControlPreferences: LiveControlPreferences = {
  mode: 'dictation', listening: 'continuous', processing: 'hybrid', rememberPosition: true, position: null, overlayScale: 1,
  pushToTalkQuickCommands: false,
};

export const liveControlScopeSchema = z.object({
  projectPath: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(256),
}).strict();

export const liveControlFixturePhraseSchema = z.enum(['scroll-down', 'scroll-up', 'repeat-partial', 'wait', 'continue', 'cancel', 'stop', 'unclear']);
const lease = { id, generation };
const capture = { ...lease, captureId: id };

export const liveControlInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), scope: liveControlScopeSchema }).strict(),
  z.object({ action: z.literal('stop'), id }).strict(),
  z.object({ action: z.literal('pause'), ...lease }).strict(),
  z.object({ action: z.literal('resume'), ...lease }).strict(),
  z.object({ action: z.literal('takeover'), ...lease }).strict(),
  z.object({ action: z.literal('press'), ...lease }).strict(),
  z.object({ action: z.literal('release'), ...lease }).strict(),
  z.object({ action: z.literal('capture-ready'), ...capture }).strict(),
  z.object({ action: z.literal('capture-lost'), ...capture }).strict(),
  z.object({ action: z.literal('fixture-phrase'), ...lease, phrase: liveControlFixturePhraseSchema, quickCommand: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal('select-mode'), mode }).strict(),
  z.object({ action: z.literal('set-preferences'), values: z.object(preferences).omit({ mode: true }).partial().strict() }).strict(),
]);

export const liveControlFeedSchema = z.object({
  ...capture,
  audio: z.custom<ArrayBuffer>((value) => Object.prototype.toString.call(value) === '[object ArrayBuffer]')
    .refine((value) => value.byteLength > 0 && value.byteLength <= MAX_SPEECH_STREAM_FEED_SAMPLES * SPEECH_PCM_BYTES_PER_SAMPLE
      && value.byteLength % SPEECH_PCM_BYTES_PER_SAMPLE === 0, 'Audio must be bounded 16 kHz Float32 PCM.'),
}).strict();

export const liveControlStateSchema = z.object({
  revision: generation,
  source: z.enum(['fixture', 'microphone']).nullable(),
  preferences: liveControlPreferencesSchema,
  issue: z.string().min(1).max(300).nullable(),
  session: z.object({
    ...lease,
    phase: z.enum(['listening', 'thinking', 'executing', 'paused', 'takeover', 'waiting', 'hold', 'starting', 'stopped']),
    microphone: z.enum(['off', 'starting', 'on']),
    capture: z.object({ id, deviceId: z.string().max(1024).nullable() }).strict().nullable(),
    status: z.string().min(1).max(300).nullable(),
    fixturePosition: z.number().int().min(0).max(39),
    scrollCount: generation,
    held: z.boolean(),
  }).strict().nullable(),
}).strict();

export const LIVE_CONTROL_ACTIVITY = 'fate-live-control-activity';
export const liveControlActivitySchema = z.object({
  version: z.literal(1),
  up: generation,
  down: generation,
  takeovers: generation,
  workMs: generation,
  outcome: z.enum(['stopped', 'interrupted']),
}).strict();

export type LiveControlActivity = z.infer<typeof liveControlActivitySchema>;
export type LiveControlPreferences = z.infer<typeof liveControlPreferencesSchema>;
export type LiveControlScope = z.infer<typeof liveControlScopeSchema>;
export type LiveControlFixturePhrase = z.infer<typeof liveControlFixturePhraseSchema>;
export type LiveControlInput = z.infer<typeof liveControlInputSchema>;
export type LiveControlFeed = z.infer<typeof liveControlFeedSchema>;
export type LiveControlState = z.infer<typeof liveControlStateSchema>;

export interface LiveControlApi {
  getLiveControlState(): Promise<LiveControlState>;
  controlLiveControl(input: LiveControlInput): Promise<LiveControlState>;
  feedLiveControl(input: LiveControlFeed): Promise<void>;
  onLiveControlState(listener: (state: LiveControlState) => void): () => void;
}
