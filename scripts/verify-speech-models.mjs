import { createWriteStream } from 'node:fs';
import { registerHooks } from 'node:module';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertSpokenTranscript, readSpokenFixture } from '../src/main/bootstrap/spokenSmokeFixture.ts';

const catalog = new URL('../src/main/speech/speechModels.ts', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === catalog.href && specifier === '../../shared/speech') return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});
const { resolveModelLanguage, speechModel, speechModels, speechModelFileIdentity, verifySpeechModelFile } = await import(catalog.href);
hooks.deregister();

async function download(definition, target) {
  const { bytes, url } = definition;
  let size = await stat(target).then((s) => s.size, () => 0);
  for (let attempt = 1; size < bytes && attempt <= 6; attempt++) {
    try {
      const response = await fetch(url, size ? { headers: { Range: `bytes=${size}-` } } : {});
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for ${url}`);
      const append = response.status === 206;
      if (append && !response.headers.get('content-range')?.startsWith(`bytes ${size}-`)) throw new Error('Invalid download range');
      await pipeline(Readable.fromWeb(response.body), createWriteStream(target, { flags: append ? 'a' : 'w' }));
    } catch (error) {
      if (attempt === 6) throw error;
      console.warn(`[${definition.id}] download interrupted: ${error.message}; retrying`);
    }
    size = await stat(target).then((s) => s.size, () => 0);
  }
}

async function verify(definition, file, pcm, identity) {
  const { TranscribeModel, getAvailableBackends } = await import('transcribe-cpp');
  console.log('Backends:', getAvailableBackends().map((b) => `${b.kind}(${b.deviceType})`).join(', '));
  const { id } = definition;
  if (await speechModelFileIdentity(file, definition) !== identity) throw new Error(`Model changed: ${definition.fileName}`);
  const model = await TranscribeModel.load(file, { backend: 'cpu' });
  try {
    if (await speechModelFileIdentity(file, definition) !== identity) throw new Error(`Model changed while loading: ${definition.fileName}`);
    const auto = resolveModelLanguage(definition, 'auto');
    const english = resolveModelLanguage(definition, 'en');
    const batchSession = model.createSession({ nThreads: 4 });
    try {
      const batch = await batchSession.run(pcm, { timestamps: 'none', ...(auto ? { language: auto } : {}) });
      assertSpokenTranscript(batch.text, `${id} batch`);
      console.log(`[${id}] batch: ${batch.text.trim()}`);
    } finally {
      batchSession.dispose();
    }
    if (!definition.streaming) return;
    for (const language of new Set([auto, english])) {
      const session = model.createSession({ nThreads: 4 });
      try {
        const stream = await session.stream({
          timestamps: 'none', commitPolicy: 'stable_prefix',
          ...(language ? { language } : {}),
          ...(definition.streamFamily ? { family: definition.streamFamily } : {}),
        });
        for (let i = 0; i < pcm.length; i += 2_560) await stream.feed(pcm.subarray(i, i + 2_560));
        await stream.finalize();
        assertSpokenTranscript(stream.text.committed, `${id} stream (${language ?? 'auto'})`);
        console.log(`[${id}] stream (${language ?? 'auto'}): ${stream.text.committed.trim()}`);
      } finally {
        session.dispose();
      }
    }
  } finally {
    model.dispose();
  }
}

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const offline = args[0] === '--offline';
if (offline && (!args[1]?.trim() || args[1].startsWith('-'))) {
  throw new Error('Usage: node scripts/verify-speech-models.mjs --offline <model-directory> [model-id ...]');
}
if (offline) {
  for (const name of ['TRANSCRIBE_LIBRARY', 'TRANSCRIBE_CUDA_RUNTIME_DIR', 'GGML_BACKEND_PATH', 'TRANSCRIBE_DUMP_DIR']) {
    if (process.env[name]) throw new Error(`Unset ${name} before offline verification.`);
  }
}
const cache = offline ? path.resolve(args[1]) : path.join(root, 'node_modules', '.cache', 'speech-spike');
const ids = offline ? args.slice(2) : args;
const targets = ids.length ? ids.map(speechModel) : speechModels;
const pcm = await readSpokenFixture(root);
if (!offline) await mkdir(cache, { recursive: true });
for (const definition of targets) {
  const file = path.join(cache, definition.fileName);
  console.log(`[${definition.id}] verifying ${definition.fileName}`);
  if (!offline) await download(definition, file);
  const identity = await speechModelFileIdentity(file, definition);
  if (!identity || !await verifySpeechModelFile(file, definition, identity)) {
    if (!offline) await rm(file, { force: true });
    throw new Error(`Missing file, size or SHA-256 mismatch for ${definition.fileName}`);
  }
  await verify(definition, file, pcm, identity);
}
