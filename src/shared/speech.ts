import type { SpeechModelId } from './contracts/ipc';

/** Match the bundled speech catalog without probing native GPU devices at startup. */
export function supportsLiveSpeech(id: SpeechModelId): boolean {
  return id === 'parakeet-unified';
}

/** Local speech PCM is always 16 kHz mono Float32. */
export const SPEECH_SAMPLE_RATE = 16_000;
export const SPEECH_PCM_BYTES_PER_SAMPLE = Float32Array.BYTES_PER_ELEMENT;

export function validateSpeechModelLanguage(modelId: string, language: string | undefined): void {
  if ((modelId === 'cohere-transcribe-nano' || modelId === 'cohere-transcribe-2')
    && language && language !== 'auto'
    && !['en', 'fr', 'de', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar'].includes(language)) {
    throw new Error(`The selected Cohere voice model does not support the selected language (${language}). Choose a supported language or another voice model in settings.`);
  }
}

/** One IPC/native stream feed can contain at most two seconds of PCM. */
export const MAX_SPEECH_STREAM_FEED_SAMPLES = SPEECH_SAMPLE_RATE * 2;

/**
 * A continuously slow streaming engine cannot retain an unlimited recording.
 * Keep at most five bounded feeds (ten seconds) at either async boundary,
 * including the feed being processed. Exceeding this is a clear failure, never
 * silent audio loss; normal stop still drains every accepted sample in order.
 */
export const MAX_SPEECH_STREAM_BACKLOG_SAMPLES = MAX_SPEECH_STREAM_FEED_SAMPLES * 5;
