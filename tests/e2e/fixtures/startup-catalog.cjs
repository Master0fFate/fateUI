// Test entry point. Install the transport before importing the production build.
// Only the two public catalogs have responses. No request leaves this process.
if (process.type === 'browser') {
  const calls = [];
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  globalThis.testCatalog = { calls, release };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : 'url' in input ? input.url : input);
    const headers = new Headers(init.headers);
    if (headers.has('authorization') || headers.has('cookie')) throw new Error('Public metadata must not receive credentials');
    if (url.href === 'https://models.dev/api.json') {
      calls.push('models.dev');
      return Response.json({ orchard: { id: 'orchard', name: 'Orchard', api: 'https://orchard.invalid/v1',
        npm: '@ai-sdk/openai-compatible', models: { spring: { id: 'spring', name: 'Orchard Spring' } } } });
    }
    if (url.origin !== 'https://pi.dev' || url.pathname !== '/api/models/providers/openai-codex') {
      throw new Error('Unexpected request in the catalog fixture');
    }
    if (headers.get('user-agent') === 'Fate-UI') {
      calls.push('public');
      return new Response(null, { status: 304 });
    }
    calls.push('Pi');
    await waiting;
    return Response.json([{
      id: 'gpt-orchard-preview', name: 'Orchard Preview', provider: 'openai-codex',
      type: 'chat', api: 'openai-codex-responses', baseUrl: 'https://chatgpt.com/backend-api',
      reasoning: true, input: ['text'], contextWindow: 128000, maxTokens: 4000,
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    }], { headers: { etag: '"orchard"', 'last-modified': new Date(Date.now() + 86400000).toUTCString() } });
  };
  require('electron').app.setAppPath(require('node:path').resolve(__dirname, '../../..'));
  import('../../../dist/main/index.js');
}
