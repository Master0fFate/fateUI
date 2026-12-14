import { describe, expect, it } from 'vitest';
import { supportsLiveSpeech } from '../../shared/speech';
import { speechSettingsSchema } from '../../shared/contracts/ipc';
import { resolveModelLanguage, speechModels } from './speechModels';

describe('speech model catalog', () => {
  it('advertises live recording from the catalog before any hardware probe', () => {
    for (const model of speechModels) expect(supportsLiveSpeech(model.id)).toBe(model.streaming);
  });

  it('covers all three tiers with unique ids and files', () => {
    const ids = new Set(speechModels.map((model) => model.id));
    const files = new Set(speechModels.map((model) => model.fileName));
    expect(ids.size).toBe(speechModels.length);
    expect(files.size).toBe(speechModels.length);
    const tiers = new Set(speechModels.map((model) => model.tier));
    expect([...tiers].sort()).toEqual(['balanced', 'max', 'mini']);
  });

  it('pins every download to an immutable commit with a checksum', () => {
    for (const model of speechModels) {
      expect(model.url).toMatch(/^https:\/\/huggingface\.co\/handy-computer\/.+\/resolve\/[0-9a-f]{40}\//);
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(model.bytes).toBeGreaterThan(0);
    }
  });

  it('keeps existing models on their files and selects the updated Cohere files', () => {
    const unified = speechModels.find((model) => model.id === 'parakeet-unified');
    expect(unified?.fileName).toBe('parakeet-unified-en-0.6b-Q5_K_M.gguf');
    const canary = speechModels.find((model) => model.id === 'canary-flash');
    expect(canary?.fileName).toBe('canary-180m-flash-Q5_K_M.gguf');
    const cohere = speechModels.find((model) => model.id === 'cohere-transcribe-2');
    expect(cohere?.fileName).toBe('cohere-transcribe-2.0-Q4_K_M.gguf');
    const nano = speechModels.find((model) => model.id === 'cohere-transcribe-nano');
    expect(nano?.fileName).toBe('cohere-transcribe-2.0-nano-Q5_K_M.gguf');
  });

  it('exposes at least one streaming model in the balanced tier', () => {
    const streaming = speechModels.filter((model) => model.tier === 'balanced' && model.streaming);
    expect(streaming.length).toBeGreaterThanOrEqual(1);
    for (const model of streaming) {
      // Parakeet-class streamers need their buffered menu; others use the default slot.
      if (model.id === 'parakeet-unified') expect(model.streamFamily).toEqual({ kind: 'parakeet_buffered' });
    }
  });
});

describe('resolveModelLanguage', () => {
  it('passes short language codes to Cohere models', () => {
    const nano = speechModels.find((model) => model.id === 'cohere-transcribe-nano')!;
    expect(resolveModelLanguage(nano, 'en')).toBe('en');
    expect(resolveModelLanguage(nano, 'pt')).toBe('pt');
  });

  it('passes auto through only for detecting models and falls back to en otherwise', () => {
    const nano = speechModels.find((model) => model.id === 'cohere-transcribe-nano')!;
    const cohere = speechModels.find((model) => model.id === 'cohere-transcribe-2')!;
    const canary = speechModels.find((model) => model.id === 'canary-flash')!;
    expect(resolveModelLanguage(nano, 'auto')).toBeUndefined();
    expect(resolveModelLanguage(nano, undefined)).toBeUndefined();
    expect(resolveModelLanguage(cohere, 'auto')).toBeUndefined();
    expect(resolveModelLanguage(canary, 'auto')).toBe('en');
    expect(resolveModelLanguage(canary, 'en')).toBe('en');
    expect(resolveModelLanguage(canary, undefined)).toBe('en');
  });
});

describe('speech settings migration', () => {
  it('maps legacy tier ids to their model ids', () => {
    expect(speechSettingsSchema.parse({ modelId: 'mini' }).modelId).toBe('canary-flash');
    expect(speechSettingsSchema.parse({ modelId: 'balanced' }).modelId).toBe('parakeet-unified');
    expect(speechSettingsSchema.parse({ modelId: 'max' }).modelId).toBe('cohere-transcribe-2');
    expect(speechSettingsSchema.parse({ modelId: 'nemotron-stream' }).modelId).toBe('cohere-transcribe-nano');
    expect(speechSettingsSchema.parse({ modelId: 'cohere-transcribe' }).modelId).toBe('cohere-transcribe-2');
  });

  it('accepts new model ids and defaults the accuracy pass to off', () => {
    const parsed = speechSettingsSchema.parse({ modelId: 'cohere-transcribe-nano' });
    expect(parsed.modelId).toBe('cohere-transcribe-nano');
    expect(parsed.finalAccuracyPass).toBe(false);
  });
});
