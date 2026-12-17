import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { SpeechModelId, SpeechModelInfo } from '../../shared/contracts/ipc';
import { validateSpeechModelLanguage } from '../../shared/speech';

export interface SpeechModelDefinition extends Omit<SpeechModelInfo, 'installed' | 'downloadedBytes'> {
  readonly fileName: string;
  readonly url: string;
  readonly sha256: string;
  /** True for models that support live streaming transcription (committed +
   *  tentative text while speaking). Batch-only models refuse streamStart. */
  readonly streaming: boolean;
  /** Native stream menu for streaming models. Parakeet RNN-T/TDT models use
   *  the buffered menu that batches audio for accuracy and real-time CPU speed.
   *  Omitted = the engine's default stream slot. */
  readonly streamFamily?: { kind: 'parakeet_buffered'; leftMs?: number; chunkMs?: number; rightMs?: number };
  /** Some engines require BCP-47 locales (en-US) while our settings store
   *  short codes (en). Map every supported short code; unmapped codes pass
   *  through unchanged. */
  readonly languageMap?: Readonly<Record<string, string>>;
  readonly defaultLanguage?: string;
}

/**
 * Local voice model catalog. Every entry is GGUF, commit-pinned on Hugging
 * Face under the `handy-computer` org (the transcribe.cpp reference quants —
 * each is WER-verified against its reference implementation), and runs through
 * the bundled `transcribe-cpp` engine on CPU/Metal.
 *
 * WER = LibriSpeech test-clean, per the transcribe.cpp model cards. RTF = how
 * many times faster than real time on an average laptop CPU (AMD Ryzen 7
 * 4750U, from the same cards).
 */
export const speechModels: readonly SpeechModelDefinition[] = [
  {
    id: 'canary-flash',
    tier: 'mini',
    name: 'Mini',
    model: 'Canary 180M Flash',
    description: 'The fastest option: instant on any hardware, with strong accuracy for English dictation.',
    detail: '159 MB · 1.90% WER · English, German, Spanish, French · RTF 21×',
    bytes: 158_704_320,
    streaming: false,
    defaultLanguage: 'en',
    fileName: 'canary-180m-flash-Q5_K_M.gguf',
    url: 'https://huggingface.co/handy-computer/canary-180m-flash-gguf/resolve/b147f9dc52b59f0998e410540a84727bd86457fd/canary-180m-flash-Q5_K_M.gguf',
    sha256: 'a87992d84aea5329fa5d70f2eb440d3ae4fe47bd774875374ec381472d348299',
  },
  {
    id: 'parakeet-unified',
    tier: 'balanced',
    name: 'English Live',
    model: 'Parakeet Unified EN 0.6B',
    description: 'Live English transcription with the best measured accuracy per watt. Built-in punctuation and casing.',
    detail: '541 MB · 1.58% WER · English · live · RTF 7.5×',
    bytes: 540_795_264,
    streaming: true,
    defaultLanguage: 'en',
    streamFamily: { kind: 'parakeet_buffered' },
    fileName: 'parakeet-unified-en-0.6b-Q5_K_M.gguf',
    url: 'https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/7e948f21b7bdbac698d3318db9d350f1096f3b6c/parakeet-unified-en-0.6b-Q5_K_M.gguf',
    sha256: 'f9def6f9b4e83ab7d006df3e1b676dfa1f973a3b6da232a9c99fcaa66bcd2836',
  },
  {
    id: 'cohere-transcribe-nano',
    tier: 'balanced',
    name: 'Multilingual Nano',
    model: 'Cohere Transcribe 2 Nano',
    description: 'Fast multilingual batch transcription in 14 languages with automatic language detection.',
    detail: '386 MB · 1.59% WER · 14 languages · auto-detect',
    bytes: 385_788_960,
    streaming: false,
    fileName: 'cohere-transcribe-2.0-nano-Q5_K_M.gguf',
    url: 'https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q5_K_M.gguf',
    sha256: 'b4777c482d026ef4f9b9df26692e41abf0a214cf4324ebbee86756e97c16286f',
  },
  {
    id: 'parakeet-tdt-v3',
    tier: 'balanced',
    name: 'Multilingual',
    model: 'Parakeet TDT 0.6B v3',
    description: 'Very accurate batch transcription across 25 European languages with automatic language detection.',
    detail: '549 MB · 1.92% WER · 25 European languages · auto-detect · RTF 7.5×',
    bytes: 548_946_272,
    streaming: false,
    fileName: 'parakeet-tdt-0.6b-v3-Q5_K_M.gguf',
    url: 'https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q5_K_M.gguf',
    sha256: 'cc722e76adc1a629fc0b2535de879d99b8160d07ad4c0215e2ca7d7ea0ae4b8f',
  },
  {
    id: 'cohere-transcribe-2',
    tier: 'max',
    name: 'Max Accuracy',
    model: 'Cohere Transcribe 2',
    description: 'High-accuracy batch transcription in 14 languages with automatic language detection.',
    detail: '1.40 GB · 1.38% WER · 14 languages · auto-detect',
    bytes: 1_404_711_296,
    streaming: false,
    fileName: 'cohere-transcribe-2.0-Q4_K_M.gguf',
    url: 'https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q4_K_M.gguf',
    sha256: '27ce7f9d9a69bf00353e8d69a17a4a79f070fad993a3e836ab76514589da8890',
  },
  {
    id: 'whisper-turbo',
    tier: 'max',
    name: 'Max Languages',
    model: 'Whisper large-v3-turbo',
    description: 'Broadest language coverage (99 languages) with automatic detection. Needs a GPU for comfortable speed; CPU-only machines should choose Max Accuracy instead.',
    detail: '620 MB · 2.00% WER · 99 languages · auto-detect · needs GPU',
    bytes: 619_628_128,
    streaming: false,
    fileName: 'whisper-large-v3-turbo-Q5_K_M.gguf',
    url: 'https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/5eaf945c7978e564bae5b28a5b1639dd93c2bfb1/whisper-large-v3-turbo-Q5_K_M.gguf',
    sha256: '977b5db4e004349dffd1ab9caa10ba5aaba3fc3edd3ba72cadb84328a3203e36',
  },
] as const;

export function speechModel(modelId: SpeechModelId): SpeechModelDefinition {
  const model = speechModels.find((candidate) => candidate.id === modelId);
  if (!model) throw new Error(`Unknown speech model: ${modelId}`);
  return model;
}

function fileIdentity(stat: BigIntStats, definition: SpeechModelDefinition): string | null {
  if (!stat.isFile() || stat.size !== BigInt(definition.bytes)) return null;
  return [definition.sha256, stat.dev, stat.ino, stat.size, stat.birthtimeNs, stat.mtimeNs, stat.ctimeNs].join(':');
}

export async function speechModelFileIdentity(file: string, definition: SpeechModelDefinition): Promise<string | null> {
  try {
    return fileIdentity(await lstat(file, { bigint: true }), definition);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function verifySpeechModelFile(file: string, definition: SpeechModelDefinition, identity: string, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const handle = await open(file, 'r');
  try {
    if (fileIdentity(await handle.stat({ bigint: true }), definition) !== identity) return false;
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(Math.min(definition.bytes, 256 * 1024));
    let position = 0;
    while (position < definition.bytes) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, definition.bytes - position), position);
      if (!bytesRead) return false;
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    signal?.throwIfAborted();
    return hash.digest('hex') === definition.sha256 && await speechModelFileIdentity(file, definition) === identity;
  } finally {
    await handle.close();
  }
}

export function resolveModelLanguage(definition: SpeechModelDefinition, language: string | undefined): string | undefined {
  if (!language || language === 'auto') {
    return definition.defaultLanguage;
  }
  validateSpeechModelLanguage(definition.id, language);
  return definition.languageMap?.[language] ?? language;
}
