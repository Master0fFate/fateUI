// Static worker bundled with the app. Only the response bytes cross into it.
// A single JSON header precedes the provider slices. Only the selected
// provider's models need to become live objects in the main process.
// An ES module literal works in the plain Node host and in the packaged
// Electron build without a bundler-specific asset loader or a runtime file.
export const catalogWorker = String.raw`
import { parentPort, workerData } from 'node:worker_threads';
import { Buffer } from 'node:buffer';

const source = JSON.parse(Buffer.concat(workerData).toString('utf8').replace(/^\uFEFF/u, ''));
const providers = [];
const chunks = [];
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const valid = (value, limit) => typeof value === 'string' && value.length <= limit && value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
if (!record(source)) throw new Error('Invalid catalog');
for (const [id, provider] of Object.entries(source)) {
  if (!valid(id, 200) || !record(provider) || !valid(provider.api, 2000) || !record(provider.models)) continue;
  const models = [];
  for (const model of Object.values(provider.models)) {
    if (!record(model) || !valid(model.id, 500)) continue;
    const { reasoning, reasoning_options, tool_call, structured_output, attachment, modalities, limit, cost } = model;
    models.push({
      id: model.id, name: valid(model.name, 500) ? model.name : undefined,
      reasoning, reasoning_options, tool_call, structured_output, attachment,
      modalities: modalities && { input: modalities.input },
      limit: limit && { context: limit.context, output: limit.output },
      cost: cost && { input: cost.input, output: cost.output, cache_read: cost.cache_read, cache_write: cost.cache_write },
    });
  }
  if (!models.length || models.length > 100_000) continue;
  const data = Buffer.from(JSON.stringify(models));
  const { api, doc, name, env, npm } = provider;
  chunks.push(data);
  providers.push([id, { api, doc, name, env, npm }, models.length, data.byteLength]);
  if (providers.length > 1000) throw new Error('Too many providers');
}
if (!providers.length) throw new Error('Empty catalog');
const header = Buffer.from(JSON.stringify(providers) + '\n');
if (header.byteLength > 1024 * 1024) throw new Error('Oversized index');
const index = new Uint8Array(Buffer.concat([header, ...chunks]));
parentPort.postMessage(index, [index.buffer]);
`;
