import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeOrExplain } from './closeOrExplain';

test.use({ trace: 'off', screenshot: 'off' });

const READY = { timeout: 45_000 };
const PROVIDER = 'fate-e2e-synthetic';
const UUID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type BrowserAttempt = { hostname: string; hostId: string | null; callbackPort: number };
type GuardedGlobal = typeof globalThis & { fateE2eBrowserAttempts: BrowserAttempt[] };
type RequestRecord = { teamPolicy?: boolean; model: string; reasoning: string | undefined; hyp3rc0d3: boolean; child: boolean; reply: string; tool: string | undefined;
  tag?: string; args?: Record<string, unknown>; tools?: string[]; results?: { tool: string; error: boolean; text: string; details?: unknown }[] };
type SyntheticGlobal = typeof globalThis & { fateE2eSynthetic?: { held: Map<string, () => void>; released: Set<string>; releasedAll: boolean } };

async function projectFixture(prefix: string, initializeGit = true) {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const data = path.join(root, 'data');
  const agent = path.join(root, 'agent');
  await Promise.all([mkdir(data, { mode: 0o700 }), mkdir(agent), mkdir(path.join(root, 'project'))]);
  const project = await realpath(path.join(root, 'project'));
  if (initializeGit) execFileSync('git', ['init', '-q', project]);
  await writeFile(path.join(data, 'trusted-projects.json'), JSON.stringify({ version: 1, paths: [project] }));
  return { root, data, agent, project };
}

async function launchProduction(fixture: Awaited<ReturnType<typeof projectFixture>>, backend: 'legacy-json' | 'native-durable' = 'legacy-json') {
  const application = await electron.launch({
    args: [`--user-data-dir=${path.join(fixture.root, 'chromium')}`, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', path.resolve('.'), '--new-instance'],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', FATE_GUI_DATA_DIR: fixture.data,
      PI_CODING_AGENT_DIR: fixture.agent, PI_OFFLINE: '1', FATE_STATE_PERSISTENCE: backend, PI_OAUTH_CALLBACK_HOST: '127.0.0.1' },
  });
  try {
    await application.evaluate(({ shell, session }) => {
      const state = globalThis as GuardedGlobal;
      state.fateE2eBrowserAttempts = [];
      shell.openExternal = async (value) => {
        const url = new URL(value);
        const redirect = url.searchParams.get('redirect_uri');
        state.fateE2eBrowserAttempts.push({ hostname: url.hostname, hostId: url.searchParams.get('ext_agent_host_id'),
          callbackPort: redirect ? Number(new URL(redirect).port) : 0 });
      };
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (url.protocol === 'http:' || url.protocol === 'https:') return Promise.reject(new Error('External network is disabled in this production E2E.'));
        return originalFetch(input, init);
      };
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
    });
    const page = await application.firstWindow();
    await page.route(/^https?:\/\//u, (route) => route.abort('blockedbyclient'));
    await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible(READY);
    await page.evaluate((project) => window.piDesktop.openProject(project), fixture.project);
    await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.project?.path)), READY).toBe(fixture.project);
    await page.locator('.folder-open[aria-current="true"]').click();
    return { application, page };
  } catch (error) {
    await closeOrExplain(application);
    throw error;
  }
}

async function browserAttempts(application: ElectronApplication): Promise<BrowserAttempt[]> {
  return application.evaluate(() => (globalThis as GuardedGlobal).fateE2eBrowserAttempts);
}

async function callbackPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function startOpenAiLogin(page: Page) {
  const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await expect(composer).toBeEnabled(READY);
  await composer.fill('/login');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const dialog = page.locator('.provider-dialog-content');
  await expect(dialog).toBeVisible(READY);
  await dialog.getByRole('textbox', { name: 'Search providers', exact: true }).fill('openai');
  const providerName = await page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.providerLogin?.providers.find((provider) => provider.id === 'openai')?.name));
  expect(providerName).toBeTruthy();
  await dialog.getByRole('option').filter({ has: page.getByText(providerName!, { exact: true }) }).click();
  await expect(dialog.locator('.provider-dialog-detail-head small')).toHaveText(/^openai ·/u);
  await dialog.getByRole('button', { name: /Sign in in browser/u }).click();
  return dialog;
}

test('production OpenAI OAuth opens the browser safely and keeps its installation ID through cancellation and restart', async () => {
  test.setTimeout(180_000);
  const fixture = await projectFixture('fate-provider-oauth-e2e-');
  let application: ElectronApplication | undefined;
  try {
    let launched = await launchProduction(fixture);
    application = launched.application;
    let expectedHostId: string | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const dialog = await startOpenAiLogin(launched.page);
      const expectedAttempts = attempt === 2 ? 1 : attempt + 1;
      await expect.poll(async () => (await browserAttempts(application!)).length, READY).toBe(expectedAttempts);
      const browser = (await browserAttempts(application)).at(-1)!;
      expect(browser.hostname).toBe('auth.openai.com');
      expect(browser.hostId).toMatch(UUID);
      expect(browser.callbackPort).toBe(1455);
      expectedHostId ??= browser.hostId;
      expect(browser.hostId).toBe(expectedHostId);
      await expect(dialog.getByText('Paste sign-in code', { exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
      await expect.poll(() => launched.page.evaluate(async () => {
        const login = (await window.piDesktop.getRuntimeState()).providerLogin;
        return { providerId: login?.providerId, status: login?.status, prompt: login?.prompt?.type };
      }), READY).toEqual({ providerId: 'openai', status: 'working', prompt: 'manual_code' });
      await dialog.getByText('Paste sign-in code', { exact: true }).click();
      await expect(dialog.getByRole('textbox', { name: 'Code or URL', exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Submit code', exact: true })).toBeDisabled();
      await expect(dialog.locator('.provider-dialog-working')).toBeVisible();
      const cancel = dialog.getByRole('button', { name: attempt === 0 ? 'Cancel' : 'Close', exact: true });
      await expect(cancel).toBeInViewport({ ratio: 1 });
      await cancel.click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => launched.page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.providerLogin?.status)), READY).toBe('idle');
      await expect.poll(() => callbackPortAvailable(browser.callbackPort), READY).toBe(true);
      if (attempt === 1) {
        await closeOrExplain(application);
        application = undefined;
        launched = await launchProduction(fixture);
        application = launched.application;
      }
    }
  } finally {
    try { await closeOrExplain(application); }
    finally { await rm(fixture.root, { recursive: true, force: true }); }
  }
});

test('production Persistence leaves reply space on a 12K model and only discovers permitted tools', async () => {
  const turns = await smallModelProbe(12_288, 'read-only', ['browser_snapshot', 'spawn_agent', 'pdf_read', 'bash']
    .map((query) => ({ name: 'tool_search', args: { query, limit: 1 } })));
  const first = turns[0]!;
  expect(first.room).toBeGreaterThan(2000);
  expect(first.names).toEqual(expect.arrayContaining(['tool_search', 'read', 'persistence_complete', 'persistence_status']));
  for (const name of ['browser_snapshot', 'spawn_agent', 'pdf_read', 'agent_workflow']) expect(first.names).not.toContain(name);
  for (const [index, name] of ['browser_snapshot', 'spawn_agent', 'pdf_read'].entries()) {
    expect(turns[index + 1]!.names).toContain(name);
    expect(turns[index + 1]!.last).toContain(name);
  }
  for (const turn of turns) {
    expect(turn.room).toBeGreaterThan(700);
    for (const name of ['write', 'edit', 'bash', 'computer', 'pdf_fill']) expect(turn.names).not.toContain(name);
  }
  expect(turns.at(-1)!.last).toContain('No matching tools');
});

test('8K Persistence keeps reply space through twelve reads without provider usage counts', async () => {
  const reads = Array.from({ length: 12 }, (_, index) => ({ name: 'read', args: { path: 'schedule-' + (index + 1) + '.md' } }));
  const turns = await smallModelProbe(8192, 'read-only', [...reads, { name: 'persistence_status', args: {} }]);
  for (const turn of turns) {
    expect(turn.room).toBeGreaterThan(100);
    expect(turn.names).not.toContain('bash');
  }
  const last = turns.at(-1)!;
  expect(last.summaries).toBeGreaterThan(0);
  expect(last.summaries).toBeLessThanOrEqual(6);
  expect(last.last).toContain('PERSISTENCE OBJECTIVE');
  expect(last.last).toContain('current=yes');
  expect(last.last).not.toContain('Get fresh IDs');
  for (const [index] of reads.entries()) expect(turns[index + 1]!.last).toContain('Location ' + (index + 1) + '\n');
});

test('8K Persistence discovers the authorized shell and keeps file tools direct', async () => {
  const turns = await smallModelProbe(8192, 'full-access', [{ name: 'tool_search', args: { query: 'bash', limit: 1 } }]);
  expect(turns[0]!.names).toEqual(expect.arrayContaining(['read', 'edit', 'write', 'tool_search']));
  expect(turns[0]!.names).not.toContain('bash');
  expect(turns[1]!.names).toContain('bash');
  expect(turns[1]!.last).toContain('bash');
  for (const turn of turns) expect(turn.room).toBeGreaterThan(100);
});

test('Persistence closes an early answer once and keeps it after restarting', async () => {
  const turns = await smallModelProbe(16_384, 'read-only', [{ name: 'read', args: { path: 'schedule-1.md' } }],
    'Tamarack closes later, at 19:15 on Friday.');
  expect(turns).toHaveLength(3);
  const next = JSON.stringify(turns[2]!.last);
  expect(next).toContain('persistence_complete');
  expect(next).not.toContain('Compare the Friday opening hours');
  expect(Buffer.byteLength(next)).toBeLessThan(1_200);
});

test('Persistence recovers after a truncated tool batch and redirects unchanged polling without saving the hints', async () => {
  const turns = await smallModelProbe(16_384, 'read-only', [
    { name: 'read', args: { path: 'schedule-1.md' } },
    { name: 'persistence_complete', args: { summary: 'Partial response' }, truncated: 3 },
    { name: 'persistence_status', args: {} },
    { name: 'persistence_status', args: {} },
  ], 'Tamarack closes later, at 19:15 on Friday.', true);
  expect(turns).toHaveLength(7);
  expect(turns[2]!.last).toContain('exactly one short tool call');
  expect(turns[2]!.last).not.toContain('Partial response');
  expect(turns[3]!.last).not.toContain('Stop polling');
  expect(turns[4]!.last).toContain('Stop polling');
  expect(turns.every((turn) => !turn.priorReview)).toBe(true);
});

test('Persistence verifies an edited document before answering and never saves the temporary review', async () => {
  const file = 'schedule-1.md';
  const turns = await smallModelProbe(8_192, 'edit', [
    { name: 'edit', args: { path: file, edits: [{ oldText: '18:40', newText: '20:05' }] } },
    { name: 'read', args: { path: file } },
  ], 'Linden closes 50 minutes later on Friday.');
  expect(turns).toHaveLength(4);
  expect(turns[0]!.names).not.toContain('bash');
  expect(turns[1]!.last).not.toContain('persistence_complete');
  expect(turns[2]!.last).toContain('Persistence check before replying.');
  expect(turns[2]!.last).toContain('persistence_complete');
  expect(turns[2]!.last).toMatch(/criterion-[a-f0-9-]{36}/u);
  expect(turns[2]!.last?.match(/evidence-[a-f0-9-]{36}/gu)).toHaveLength(2);
  expect(turns[3]!.last).toContain('Automatic follow-up');
  expect(turns[3]!.last).not.toContain('Update the Friday hours');
  expect(turns.every((turn) => turn.room > 100 && !turn.priorReview)).toBe(true);
});

// Reproduce the user's 21-file non-Git project. Each acceptance case launches
// the whole Python program in a separate process and checks its actual stdout.
// No import of the implementation or direct call into the Persistence engine.
const paymentProgram = [
  'import json, sys',
  'subtotal, fee = map(int, sys.argv[1:])',
  'print(json.dumps({"total": subtotal - fee}))',
  '',
].join('\n');

async function installCheckout(project: string, bufferedHelp: boolean, includeFreeOrders: boolean) {
  await writeFile(path.join(project, 'checkout.py'), paymentProgram);
  await mkdir(path.join(project, 'tests'));
  const cases = Array.from({ length: 42 }, (_, i) => {
    // A fee-free subset can pass even while the rest of the program is broken.
    const fee = includeFreeOrders && i % 20 === 0 ? 0 : 2;
    return [
      '    def test_receipt_' + i + '(self):',
      '        result = subprocess.run([sys.executable, "-B", "checkout.py", "' + i + '", "' + fee + '"], capture_output=True, check=True)',
      '        self.assertEqual(json.loads(result.stdout), {"total": ' + (i + fee) + '})',
      ...(bufferedHelp && i === 0 ? ['        print("Usage: checkout [subtotal] [fee]")'] : []),
    ].join('\n');
  });
  await Promise.all(Array.from({ length: 20 }, (_, suite) =>
    writeFile(path.join(project, 'tests', 'test_receipts_' + suite + '.py'),
      'import json, subprocess, sys, unittest\nclass CheckoutCLI(unittest.TestCase):\n' +
      cases.filter((_, index) => index % 20 === suite).join('\n') + '\n')));
}

const paymentJourneys = {
  bash: ['edit', 'check', 'status', 'finish', 'answer'],
  codemode: ['edit', 'batch', 'answer'],
  'new edit after verification': ['edit', 'check', 'status', 'revise', 'finish', 'check', 'status', 'finish', 'answer'],
  'empty discovery': ['edit', 'empty', 'status', 'finish', 'check', 'status', 'finish', 'answer'],
  'failed full check and partial rerun': ['check', 'partial', 'status', 'finish', 'edit', 'check', 'status', 'finish', 'answer'],
  'repeated non-test': ['edit', 'batch', 'batch', 'batch', 'batch'],
} as const;

for (const [mode, steps] of Object.entries(paymentJourneys)) {
  const nested = steps.some(step => step === 'batch');
  const loop = mode === 'repeated non-test';
  const title = loop ? 'Persistence bounds repeated non-test completions inside Code Mode' : 'Persistence verifies 42 CLI journeys via ' + mode;
  test(title, async () => {
    test.setTimeout(180_000);
    const fixture = await projectFixture('fate-receipts-', false);
    let application: ElectronApplication | undefined;
    try {
      await installCheckout(fixture.project, nested, mode === 'failed full check and partial rerun');
      const file = path.join(fixture.project, 'checkout.py');
      const endpoint = await installLocalModel(fixture, 128_000, nested);
      const launched = await launchProduction(fixture, 'native-durable');
      application = launched.application;
      const { page } = launched;
      await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.status)), READY).toBe('ready');
      const python = process.platform === 'darwin' ? 'python3' : 'python';
      const command = loop ? python + ' -c "print(42)"' : 'PYTHONDONTWRITEBYTECODE=1 ' + python + ' -m unittest discover -s tests';
      const code = [
        'const result = await tools.bash({command: ' + JSON.stringify(command) + '});',
        'text(result);',
        'const status = await tools.persistence_status({});',
        'const criterionId = status.match(/criterion-[a-f0-9-]{36}/)?.[0];',
        'const evidenceId = status.match(/(evidence-[a-f0-9-]{36}) · (?:test|command) · current=yes · exit=0/)?.[1];',
        'text(await tools.persistence_complete({summary: "42 tests passed", criterionEvidence: [{criterionId, evidenceIds: [evidenceId]}]}));',
      ].join('\n');
      const trace = await application.evaluateHandle((_, { endpoint, command, steps, code, loop }) => {
        const history: { tool?: string; text: string }[] = [];
        const original = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!url.startsWith(endpoint + '/') || typeof init?.body !== 'string') return original(input, init);
          const body = JSON.parse(init.body);
          const main = Boolean(body.tools?.length);
          let action: { name: string; args: Record<string, unknown> } | undefined;
          if (main) {
            const last = body.messages.at(-1).content;
            const text = typeof last === 'string' ? last : last.map((part: { text?: string }) => part.text ?? '').join('\n');
            const step = steps[history.length];
            const stepAt = (name: string) => history.findLastIndex(item => item.tool === name);
            if (step === 'edit' || step === 'revise') {
              action = { name: 'edit', args: { path: 'checkout.py', edits: [step === 'edit'
                ? { oldText: 'subtotal - fee', newText: 'subtotal + fee' }
                : { oldText: 'subtotal + fee', newText: 'fee + subtotal' }] } };
            } else if (step === 'check' || step === 'empty' || step === 'partial') {
              const selector = step === 'empty' ? ' -p absent.py' : step === 'partial' ? ' -p test_receipts_0.py' : '';
              action = { name: 'bash', args: { command: command + selector } };
            } else if (step === 'batch' || (loop && history.length < 8)) {
              action = { name: 'codemode', args: { code } };
            } else if (step === 'status') {
              action = { name: 'persistence_status', args: {} };
            } else if (step === 'finish') {
              // Intentionally cite the identifier that was fresh before the
              // second edit, then use a brand new one after re-verification.
              const ledger = history[stepAt('persistence_status') + 1]?.text ?? text;
              const criterionId = ledger.match(/criterion-[a-f0-9-]{36}/u)?.[0];
              // Cite the newest command even if it discovered zero tests.
              const evidenceId = ledger.match(/(evidence-[a-f0-9-]{36}) · (?:test|command) · current=yes · exit=\d+/u)?.[1];
              action = { name: 'persistence_complete', args: { summary: '42 tests passed', criterionEvidence: [{ criterionId, evidenceIds: [evidenceId] }] } };
            }
            history.push({ ...(action && { tool: action.name }), text });
          }
          const delta = action ? { role: 'assistant', tool_calls: [{ index: 0, id: 'check_' + history.length, type: 'function',
            function: { name: action.name, arguments: JSON.stringify(action.args) } }] } : { role: 'assistant', content: main ? '42 tests passed.' : 'Fix receipt totals' };
          const chunk = { id: 'chatcmpl-' + history.length, created: 1780772403, object: 'chat.completion.chunk', model: body.model,
            choices: [{ index: 0, delta, finish_reason: action ? 'tool_calls' : 'stop' }] };
          return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
        };
        return history;
      }, { endpoint, command, steps, code, loop });
      await page.evaluate(async () => {
        await window.piDesktop.setModel('local', 'compact');
        await window.piDesktop.setPermissionLevel('full-access');
        await window.piDesktop.prompt({ text: 'Fix checkout.py to include the fee and verify it through the CLI.', behavior: 'prompt', persistence: true });
      });
      if (loop) {
        // Four rejected attempts must end the batch even though Pi received
        // four successful Code Mode tool results with different evidence IDs.
        await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence()), READY).toMatchObject({ status: 'blocked', issue: 'check' });
        await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.activeSessionRunning)), READY).toBe(false);
        const history = await trace.jsonValue();
        expect(history.map((call) => call.tool)).toEqual(['edit', 'codemode', 'codemode', 'codemode', 'codemode']);
        expect(history[2]?.text).toContain('ordinary command');
        expect(history[3]?.text).toContain('Change approach');
        await expect(page.locator('.chat-message--assistant')).toHaveCount(0);
        return;
      }
      await expect.poll(() => trace.evaluate((history) => history.length), READY).toBeGreaterThanOrEqual(steps.length);
      const calls = await trace.jsonValue();
      const last = calls.at(-1)!.text;
      const lastResult = nested ? last : calls.at(-3)!.text;
      expect(lastResult).toContain('Ran 42 tests');
      if (nested) expect(last).toContain('Usage: checkout [subtotal] [fee]');
      if (mode === 'new edit after verification') {
        const rejected = calls[5]!.text;
        expect(rejected).toMatch(/recordedAt=\d+/u);
        expect(rejected).toMatch(/(?:invalidatedAt|lastChangeAt)=\d+ source=(?:root-write|workspace)/u);
        expect(rejected).not.toContain('Persistence completed');
      }
      if (mode === 'failed full check and partial rerun') {
        expect(calls[1]!.text).toContain('FAILED');
        expect(calls[2]!.text).toContain('Ran 3 tests');
        expect(calls[4]!.text).toContain('Resolve the current failed evidence');
        expect(calls[4]!.text).not.toContain('Persistence completed');
      }
      if (mode === 'empty discovery') {
        expect(calls[2]!.text).toContain('Ran 0 tests');
        expect(calls[3]!.text).toMatch(/command · current=yes · exit=(?:0|5) · .*check=no/u);
        expect(calls[4]!.text).toContain('did not confirm an executed check');
        expect(calls[4]!.text).not.toContain('Stale check');
      }
      expect(last).toContain('Persistence completed');
      await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence()), READY).toMatchObject({ status: 'completed' });
      await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.activeSessionRunning)), READY).toBe(false);
      const expression = mode === 'new edit after verification' ? 'fee + subtotal' : 'subtotal + fee';
      expect(await readFile(file, 'utf8')).toBe(paymentProgram.replace('subtotal - fee', expression));
      expect(await trace.evaluate((history) => history.length)).toBe(steps.length);
      await expect(page.locator('.chat-message--assistant')).toHaveText(['42 tests passed.']);
      if (mode === 'new edit after verification') {
        const done = await page.evaluate(() => window.piDesktop.getPersistence());
        const transcript = await page.evaluate(() => window.piDesktop.getRuntimeState().then(state => state.sessionFile));
        const earlier = await readFile(transcript!, 'utf8');
        await closeOrExplain(application);
        application = undefined;
        const restored = await launchProduction(fixture, 'native-durable');
        application = restored.application;
        await restored.page.evaluate(id => window.piDesktop.switchSession(id), done!.sessionId);
        expect(await restored.page.evaluate(() => window.piDesktop.getPersistence())).toEqual(done);
        await expect(restored.page.locator('.chat-message--assistant')).toHaveText(['42 tests passed.']);
        expect(await readFile(transcript!, 'utf8')).toBe(earlier);
      }
    } finally {
      try { if (application) await closeOrExplain(application); }
      finally { await rm(fixture.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 125 }); }
    }
  });
}

test('Activity counts automatic summaries after the last reply and survives a process restart', async () => {
  const fixture = await projectFixture('fate-summary-time-');
  let application: ElectronApplication | undefined;
  try {
    const baseUrl = await installLocalModel(fixture, 128_000);
    await writeFile(path.join(fixture.agent, 'settings.json'), JSON.stringify({
      compaction: { enabled: true, reserveTokens: 8192, keepRecentTokens: 60 },
    }));
    const launched = await launchProduction(fixture, 'native-durable');
    application = launched.application;
    const { page } = launched;
    await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.status)), READY).toBe('ready');
    const requests = await application.evaluateHandle((_, endpoint) => {
      const stats = { turns: 0, summaryMs: 0 };
      const offline = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.startsWith(endpoint + '/') || typeof init?.body !== 'string') return offline(input, init);
        const body = JSON.parse(init.body);
        const main = Boolean(body.tools?.length);
        if (main) stats.turns++;
        else if (stats.turns === 2 && (body.max_tokens ?? body.max_completion_tokens) > 512) {
          const start = Date.now();
          await new Promise((resolve) => setTimeout(resolve, 500));
          stats.summaryMs += Date.now() - start;
        }
        const content = main ? 'The hours apply on weekdays. '.repeat(70) : 'Friday opening hours';
        const chunk = { id: 'chatcmpl-summary', object: 'chat.completion.chunk', model: body.model, created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }],
          // Force the second answer over Pi's threshold without generating a long transcript.
          ...(main && stats.turns === 2 ? { usage: { prompt_tokens: 125000, completion_tokens: 100, total_tokens: 125100 } } : {}),
        };
        return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      };
      return stats;
    }, baseUrl);
    const read = () => page.evaluate(() => window.piDesktop.getRuntimeState());
    const ask = async (turn: number) => {
      await page.evaluate((n) => window.piDesktop.prompt({ text: 'Confirm the hours for location ' + n, behavior: 'prompt' }), turn);
      await expect.poll(() => requests.evaluate((stats) => stats.turns), READY).toBe(turn);
      await expect.poll(read, READY).toMatchObject({ activeSessionRunning: false, sessionTiming: { startedAt: null } });
      return read();
    };
    await page.evaluate(() => window.piDesktop.setModel('local', 'compact'));
    const first = await ask(1);
    const second = await ask(2);
    const { summaryMs } = await requests.jsonValue();
    expect(summaryMs).toBeGreaterThan(0);
    expect(second.sessionTiming!.elapsedMs - first.sessionTiming!.elapsedMs).toBeGreaterThanOrEqual(summaryMs);
    await closeOrExplain(application);
    application = undefined;
    const again = await launchProduction(fixture, 'native-durable');
    application = again.application;
    await again.page.evaluate((id) => window.piDesktop.switchSession(id), second.sessionId!);
    await expect.poll(() => again.page.evaluate(() => window.piDesktop.getRuntimeState().then((s) => s.sessionTiming)), READY)
      .toEqual(second.sessionTiming);
  } finally {
    try { await closeOrExplain(application); }
    finally { await rm(fixture.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 125 }); }
  }
});

async function installLocalModel(fixture: Awaited<ReturnType<typeof projectFixture>>, contextWindow: number, piCodemode = false) {
  const baseUrl = 'http://127.0.0.1:1/v1';
  await writeFile(path.join(fixture.data, 'models.json'), JSON.stringify({ providers: { local: {
    baseUrl, api: 'openai-completions', apiKey: 'synthetic-offline-only',
    models: [{ id: 'compact', name: 'Small model', reasoning: false, contextWindow, maxTokens: 4000 }],
  } } }));
  await writeFile(path.join(fixture.data, 'settings.json'), JSON.stringify({ themeId: 'graphite', appearance: 'dark', thinkingLevel: 'medium', terminalShell: null,
    skinId: 'default', defaultModel: 'local/compact', webSearchEnabled: false, reduceMotion: false, confirmRiskyCommands: true, piCodemode }));
  return baseUrl;
}

async function smallModelProbe(contextWindow: number, permission: 'read-only' | 'edit' | 'full-access',
  calls: Array<{ name: string; args: Record<string, unknown>; truncated?: number }>, earlyAnswer?: string, repeatOnCompletion = false) {
  const fixture = await projectFixture('fate-context-budget-');
  let application: ElectronApplication | undefined;
  try {
    for (const { name, args } of calls) {
      if (name !== 'read') continue;
      const location = String(args.path).match(/\d+/u)![0];
      const schedule = 'Location ' + location + '\nTamarack closes at 19:15 on Friday. Linden closes at 18:40.\n';
      await writeFile(path.join(fixture.project, String(args.path)), schedule + 'These hours apply year round.\n'.repeat(26));
    }
    const baseUrl = await installLocalModel(fixture, contextWindow);
    const launched = await launchProduction(fixture, 'native-durable');
    application = launched.application;
    const { page } = launched;
    await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.status)), READY).toBe('ready');

    // Inspect Pi's final wire payload, including its provider-side output cap.
    // No real provider, shell or worker is invoked. Omit usage to exercise Pi's estimator.
    const requests = await application.evaluateHandle((_, { endpoint, actions, answer, repeat }) => {
      const seen: Array<{ room: number; names: string[]; last?: string; summaries: number; priorReview: boolean }> = [];
      let summaries = 0;
      const offline = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.startsWith(endpoint + '/') || typeof init?.body !== 'string') return offline(input, init);
        const body = JSON.parse(init.body);
        const main = Boolean(body.tools?.length);
        if (!main && seen.length) summaries++;
        if (main) seen.push({
          summaries,
          priorReview: /Persistence check before replying\.|exactly one short tool call|Stop polling or reporting progress/u.test(JSON.stringify(body.messages.slice(0, -1))),
          room: body.max_tokens ?? body.max_completion_tokens,
          names: body.tools.map((tool: { function: { name: string } }) => tool.function.name),
          last: typeof body.messages.at(-1).content === 'string' ? body.messages.at(-1).content
            : body.messages.at(-1).content.map((item: { text?: string }) => item.text ?? '').join('\n'),
        });
        let action = main ? actions[seen.length - 1] : undefined;
        // Some providers confirm with a different summary and then echo the
        // earlier answer verbatim. Keep the receipt and only one visible reply.
        const replying = main && answer && (seen.length === actions.length + 1 || (repeat && seen.length === actions.length + 3));
        if (main && answer && seen.length === actions.length + 2) {
          // Use only the IDs actually sent on the automatic follow-up.
          const last = JSON.stringify(body.messages.at(-1).content);
          const criterionId = last.match(/criterion-[a-f0-9-]{36}/u)?.[0];
          const evidenceId = last.match(/evidence-[a-f0-9-]{36}/u)?.[0];
          const summary = repeat ? 'Verified the schedule.' : answer;
          action = { name: 'persistence_complete', args: { summary, criterionEvidence: [{ criterionId, evidenceIds: [evidenceId] }] } };
        }
        if (main && !action && !replying) {
          return new Promise<Response>((_, reject) => {
            const abort = () => reject(new DOMException('Stopped by test', 'AbortError'));
            if (init.signal?.aborted) abort();
            else init.signal?.addEventListener('abort', abort, { once: true });
          });
        }
        const delta = action ? { role: 'assistant', tool_calls: Array.from({ length: action.truncated ?? 1 }, (_, index) => ({
          index, id: 'lookup_' + seen.length + '_' + index, type: 'function',
          function: { name: action.name, arguments: JSON.stringify(action.args) },
        })) } : { role: 'assistant', content: replying ? answer : 'Check the opening hours' };
        const chunk = { id: 'chatcmpl-' + seen.length, created: 1780772403, object: 'chat.completion.chunk', model: body.model,
          choices: [{ index: 0, delta, finish_reason: action?.truncated ? 'length' : action ? 'tool_calls' : 'stop' }] };
        return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      };
      return seen;
    }, { endpoint: baseUrl, actions: calls, answer: earlyAnswer, repeat: repeatOnCompletion });
    await page.evaluate(async (level) => {
      await window.piDesktop.setModel('local', 'compact');
      await window.piDesktop.setPermissionLevel(level);
      const text = level === 'edit' ? 'Update the Friday hours in schedule-1.md so Linden closes at 20:05. Check the result and compare closing times.'
        : 'Compare the Friday opening hours in hours.md.';
      await window.piDesktop.prompt({ text, behavior: 'prompt', persistence: true });
    }, permission);
    if (earlyAnswer) {
      const checkActivity = async (view: Page) => {
        await view.bringToFront();
        if (permission === 'edit') {
          await expect(view.locator('.timeline-notice')).toHaveText(['Context compacted'], READY);
          await expect(view.locator('.chat-message--system')).toHaveCount(0);
        }
        const tab = view.getByRole('tab', { name: 'Activity', exact: true });
        if (!await tab.isVisible()) await view.getByRole('button', { name: 'Run', exact: true }).click();
        await tab.click();
        await expect(view.locator('.activity-row[data-source="root"][data-kind="message"] strong'))
          .toHaveText(['User message', 'Assistant message']);
        // On restart the timeline can render before the edit and its rewind
        // action are joined with the saved ledger. Verify that join as well.
        await expect(view.getByRole('button', { name: 'Refresh the direct-write ledger' })).toBeEnabled();
        if (permission === 'edit') {
          await expect(view.getByRole('button', { name: 'Rewind to before edit schedule-1.md' })).toBeVisible();
        }
        for (const [tool, title] of [['read', 'Read'], ['persistence_complete', 'Check passed']] as const) {
          await view.getByRole('button', { name: 'Open Root tool: ' + tool, exact: true }).last().click();
          // Windows may leave the relaunched Electron window in the background.
          // Check which card actually owns keyboard focus in this document.
          await expect.poll(() => view.evaluate(() => {
            const active = document.activeElement;
            return active?.matches('.tool-card')
              ? active.querySelector('.tool-heading strong')?.textContent
              : active?.getAttribute('aria-label') ?? active?.tagName;
          })).toBe(title);
          await expect(view.locator('.tool-card .tool-heading').getByText(title, { exact: true }).last()).toBeInViewport();
        }
      };
      await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence()), READY).toMatchObject({ status: 'completed' });
      await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.activeSessionRunning)), READY).toBe(false);
      await expect(page.locator('.chat-message--assistant')).toHaveText([earlyAnswer], READY);
      await checkActivity(page);
      if (permission === 'edit') {
        const saved = await readFile(path.join(fixture.project, 'schedule-1.md'), 'utf8');
        expect(saved).toBe('Location 1\nTamarack closes at 19:15 on Friday. Linden closes at 20:05.\n' + 'These hours apply year round.\n'.repeat(26));
      }
      const turns = await requests.jsonValue();
      const id = await page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.sessionId));
      await closeOrExplain(application);
      application = undefined;
      const again = await launchProduction(fixture, 'native-durable');
      application = again.application;
      await again.page.evaluate((sessionId) => window.piDesktop.switchSession(sessionId), id!);
      await expect(again.page.locator('.chat-message--assistant')).toHaveText([earlyAnswer], READY);
      await checkActivity(again.page);
      expect(await again.page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ status: 'completed' });
      return turns;
    }
    await expect.poll(() => requests.evaluate((items) => items.length), READY).toBe(calls.length + 1);
    const turns = await requests.jsonValue();
    await page.evaluate(async () => {
      const run = await window.piDesktop.getPersistence();
      await window.piDesktop.controlPersistence({ runId: run!.id, action: 'cancel' });
    });
    await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ status: 'cancelled' });
    return turns;
  } finally {
    try { await closeOrExplain(application); }
    finally { await rm(fixture.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 125 }); }
  }
}

async function installSyntheticProvider(agent: string, recordsPath: string): Promise<void> {
  await mkdir(path.join(agent, 'extensions'));
  await writeFile(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider: PROVIDER, defaultModel: 'plain',
    defaultThinkingLevel: 'off', enabledModels: [`${PROVIDER}/*`], compaction: { enabled: false } }));
  await writeFile(path.join(agent, 'extensions', 'synthetic-provider.ts'), `
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';

const text = (message) => typeof message.content === 'string' ? message.content : message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\\n');
const control = globalThis.fateE2eSynthetic ??= { held: new Map(), released: new Set(), releasedAll: false };

export default function (pi) {
  pi.registerProvider(${JSON.stringify(PROVIDER)}, {
    name: 'Isolated E2E', baseUrl: 'http://127.0.0.1:1', apiKey: 'synthetic-e2e-not-a-secret', api: 'fate-e2e-stream',
    models: ['reasoning', 'plain'].map((id) => ({ id, name: id === 'reasoning' ? 'Orchard Spring' : 'Field Notes', reasoning: id === 'reasoning', input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 32768 })),
    streamSimple(model, context, options) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(async () => {
        const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
          content: [], stopReason: 'pending', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
        try {
          const system = getCurrentSystemPrompt(context.messages);
          const child = system.includes('This is an isolated Fate UI child Pi session');
          const title = system.includes('Create a concise sidebar title') || context.systemPrompt?.includes('Create a concise sidebar title');
          const user = text(context.messages.filter((item) => item.role === 'user').at(-1) ?? { content: '' });
          const toolResults = context.messages.filter((item) => item.role === 'toolResult');
          let tool;
          let args;
          let tag;
          let hold;
          let failure;
          const tools = getCurrentTools(context.messages).map((item) => item.name);
          const lastUserIndex = context.messages.findLastIndex((item) => item.role === 'user');
          const turnResults = context.messages.slice(lastUserIndex + 1).filter((item) => item.role === 'toolResult');
          const teamRequest = !child && context.messages.filter((item) => item.role === 'user').map(text)
            .find((value) => value.includes('Check the upcoming release.') && value.includes('in the listed order:'));
          const task = child ? context.messages.filter((item) => item.role === 'user').map(text).find((value) => value.includes('e2e:child:')) : undefined;
          const childCommand = task?.match(/e2e:child:([a-z-]+):([a-z0-9-]+)/);
          const startCommand = !child && user.match(/^e2e:start:([a-z0-9-]+)\\n([\\s\\S]+)$/);
          const resultsCommand = !child && user.match(/^e2e:results:([a-z0-9-]+)\\n([\\s\\S]+)$/);
          let reply = title ? 'E2E session' : child ? 'child-complete-sentinel' : 'reply:' + user;
          if (!title && !child && context.messages.some((item) => item.role === 'user' && text(item).includes('Record the team meeting in meeting.md'))) {
            if (!toolResults.some((item) => item.toolName === 'write')) {
              tag = 'meeting:write'; tool = 'write'; args = { path: 'meeting.md', content: 'Tuesday at 10:00.' };
            } else {
              tag = 'meeting:ack'; hold = 'after-meeting'; reply = 'Meeting saved.';
            }
          } else if (!title && child && user.includes('independent read-only Persistence verifier')) {
            tag = 'independent:verify'; hold = 'independent-verify';
            reply = 'VERDICT: pass\\nFINDINGS:\\n- note — hours — Friday closes at 18:30.\\nUNCERTAINTY: none';
          } else if (!title && !child && context.messages.some((item) => item.role === 'user' && text(item).includes('Check Friday closing in hours.md.'))) {
            const checked = toolResults.find((item) => item.toolName === 'read');
            const status = toolResults.find((item) => item.toolName === 'persistence_status');
            const done = toolResults.find((item) => item.toolName === 'persistence_report');
            if (!checked) {
              tag = 'independent:read'; tool = 'read'; args = { path: 'hours.md' };
            } else if (!status) {
              tag = 'independent:status'; tool = 'persistence_status'; args = {};
            } else if (!done) {
              const criterion = text(status).match(/(criterion-[a-f0-9-]+): Deliver the requested outcome/)?.[1];
              const evidence = text(status).match(/(evidence-[a-f0-9-]+) · runtime · current=yes/)?.[1];
              if (!criterion || !evidence || !text(checked).includes('18:30')) throw new Error('Missing posted hours or current evidence');
              tag = 'independent:request'; tool = 'persistence_report';
              args = { outcome: 'completion-candidate', summary: 'Check the Friday closing time in hours.md.',
                criterionUpdates: [...new Set(text(status).match(/criterion-[a-f0-9-]+/g))].map(criterionId => ({ criterionId, status: 'satisfied', evidenceIds: [evidence] })) };
            } else {
              tag = 'independent:done'; reply = 'Friday closes at 18:30.';
            }
          } else if (!title && !child && user === 'Check the release notes') {
            reply = system.includes('Review the changelog for missing entries.') && !system.includes('This should stay manual.')
              && !system.includes('Never overwrite the original.') ? 'skills-discovered' : 'skill-discovery-failed';
          } else if (!title && !child && (user === 'Plot the daily test results' || user === '/openui Estimate the review cost')) {
            // Reply with only what this provider actually received through the SDK.
            const fence = String.fromCharCode(96).repeat(3);
            const kind = user.startsWith('/openui') ? 'Slider(' : 'Chart(';
            const blocks = system.split(fence + 'openui\\n').slice(1).map((part) => part.split(fence)[0]);
            const program = blocks.find((block) => block.includes(kind));
            if (!program) throw new Error('Missing OpenUI recipe');
            reply = fence + 'openui\\n' + program + fence;
          } else if (!child && !title && teamRequest) {
            const members = teamRequest.match(/in the listed order: (user\\/[a-z-]+), (user\\/[a-z-]+)\\./);
            const started = toolResults.find((item) => item.toolName === 'agent_workflow');
            tag = 'team:root';
            if (!members || !teamRequest.includes('dependsOn and includeDependencyResults')) throw new Error('Missing ordered team prompt');
            if (started) {
              if (started.isError) throw new Error('Could not launch team: ' + text(started));
              hold = 'team-report';
              reply = 'Release check completed.';
            } else if (!tools.includes('agent_workflow')) {
              if (turnResults.some((item) => item.toolName === 'tool_search')) throw new Error('Workflow discovery failed');
              tool = 'tool_search'; args = { query: 'agent_workflow', limit: 1 };
            } else {
              tool = 'agent_workflow';
              args = { action: 'start', notifyParent: 'never', nodes: [
                { id: 'check', agent: members[1], task: 'e2e:child:team:check', notifyParent: 'never' },
                { id: 'signoff', agent: members[2], task: 'e2e:child:team:signoff', notifyParent: 'never',
                  dependsOn: ['check'], includeDependencyResults: true },
              ] };
            }
          } else if (!child && !title && context.messages.some((item) => item.role === 'user' && text(item).includes('Read hours.md before answering.'))) {
            const checked = toolResults.find((item) => item.toolName === 'read');
            const status = toolResults.find((item) => item.toolName === 'persistence_status');
            const done = toolResults.find((item) => item.toolName === 'persistence_complete');
            if (!context.messages.some((item) => item.role === 'assistant')) {
              // Deliberately end the first turn before working. Only Fate's
              // persisted continuation may wake this provider again.
              tag = 'shop:first'; reply = 'I will check the posted hours.';
            } else if (!checked) {
              tag = 'shop:read'; tool = 'read'; args = { path: 'hours.md' };
            } else if (!status) {
              tag = 'shop:status'; tool = 'persistence_status'; args = {};
            } else if (!done) {
              tag = 'shop:verify';
              const criterion = text(status).match(/(criterion-[a-f0-9-]+): Deliver the requested outcome/)?.[1];
              const evidence = text(status).match(/(evidence-[a-f0-9-]+) · runtime · current=yes/)?.[1];
              if (!criterion || !evidence || !text(checked).includes('18:30')) throw new Error('Missing posted hours or current evidence');
              tool = 'persistence_complete';
              args = { summary: 'Confirmed Friday closing time in hours.md', criterionEvidence: [{ criterionId: criterion, evidenceIds: [evidence] }] };
            } else {
              tag = 'shop:done';
              reply = 'Friday closes at 18:30.';
            }
          } else if (!title && childCommand) {
            const [, action, name] = childCommand;
            tag = action + ':' + name;
            if (action === 'hold') { hold = name; reply = 'held-complete:' + name; }
            if (action === 'team') {
              const evidence = context.messages.map(text).join(' ');
              const readOnly = !tools.includes('write') && !tools.includes('edit') && !tools.includes('bash');
              if (!readOnly) throw new Error('A read-only team can write');
              reply = name === 'check' && system.includes('Review the release draft.') ? 'release-notes-checked'
                : name === 'signoff' && system.includes('Check the review evidence.') && evidence.includes('release-notes-checked')
                ? 'signoff-confirmed' : 'task-or-dependency-missing';
            }
            if (action === 'profile') {
              const hasPrompt = system.includes('Review the posted hours before publication.');
              const hasScope = system.includes('Compare the opening time with the website.') && !system.includes('List outstanding invoices');
              const bounded = tools.includes('read') && !tools.some((name) => ['write', 'edit', 'bash'].includes(name));
              reply = hasPrompt && hasScope && bounded ? 'profile-ok' : JSON.stringify({ hasPrompt, hasScope, bounded, tools });
            }
            if (action === 'large') { hold = name; reply = 'L'.repeat(70000) + ':large-result-tail'; }
            if (action === 'error') { hold = name; failure = 'E'.repeat(7000) + ':large-error-tail'; }
            if (action === 'empty') { hold = name; reply = ''; }
            if (action === 'write') {
              if (!toolResults.some((item) => item.toolName === 'write')) {
                tool = 'write'; args = { path: 'inherited-permission.txt', content: 'inherited-write-sentinel' };
              } else {
                if (toolResults.find((item) => item.toolName === 'write').isError) throw new Error('Inherited write failed');
                reply = 'write-complete-sentinel';
              }
            }
            if (action === 'delegate') {
              const delegationTool = name === 'parent' ? 'spawn_agent' : 'agent_workflow';
              const spawned = toolResults.find((item) => item.toolName === delegationTool);
              const scopeCheck = toolResults.find((item) => item.toolName === 'wait_agent');
              if (!scopeCheck) {
                tool = 'wait_agent'; args = { targets: ['/root'], timeoutSeconds: 0 };
              } else if (!scopeCheck.isError) throw new Error('A descendant was allowed to wait on the root');
              else if (!spawned) {
                tool = delegationTool;
                const target = { task: name === 'parent' ? 'e2e:child:delegate:middle' : 'e2e:child:hold:leaf',
                  permission: 'read-only', tools: [], skillMode: 'none',
                  workspace: { mode: 'shared' }, model: { provider: model.provider, id: model.id } };
                args = name === 'parent' ? { ...target, name: 'middle' } : { action: 'start', nodes: [{ ...target, id: 'leaf', notifyParent: 'never' }], notifyParent: 'never' };
              } else {
                if (spawned.isError) throw new Error('Descendant spawn failed: ' + text(spawned));
                const evidence = context.messages.filter((item) => item.role === 'user' || item.role === 'toolResult').map(text).join('\\n');
                reply = evidence.includes('held-complete:leaf') ? name + '-synthesis:held-complete:leaf' : 'awaiting-descendants:' + name;
              }
            }
          } else if (!title && (startCommand || resultsCommand)) {
            const command = startCommand ?? resultsCommand;
            tag = command[1];
            const completed = turnResults.find((item) => item.toolName === 'agent_workflow');
            if (completed) reply = (startCommand ? 'e2e-started:' : 'e2e-results:') + tag;
            else if (!tools.includes('agent_workflow')) {
              if (turnResults.some((item) => item.toolName === 'tool_search')) throw new Error('Workflow discovery failed');
              tool = 'tool_search'; args = { query: 'agent_workflow', limit: 1 };
            } else { tool = 'agent_workflow'; args = JSON.parse(command[2]); }
          } else if (!title && !child && !user.includes('child-complete-sentinel') && /Subagent workflow (\\S+) settled as/.test(user)) {
            tag = 'notification';
            reply = 'e2e-notified:' + user.match(/Subagent workflow (\\S+) settled as/)[1];
          } else if (!title && !child && user === 'run bounded workflow') {
            if (!toolResults.some((item) => item.toolName === 'agent_workflow')) {
              if (!getCurrentTools(context.messages).some((item) => item.name === 'agent_workflow')) {
                if (toolResults.some((item) => item.toolName === 'tool_search')) throw new Error('Workflow discovery did not expose agent_workflow');
                tool = 'tool_search'; args = { query: 'agent_workflow', limit: 1 };
              } else {
                tool = 'agent_workflow';
                args = { action: 'start', maxConcurrency: 1, nodes: [{ id: 'check', task: 'Return child-complete-sentinel without using tools.',
                  permission: 'read-only', tools: [], skillMode: 'none', notifyParent: 'never', workspace: { mode: 'shared' }, model: { provider: model.provider, id: model.id } }] };
              }
            } else reply = 'workflow-started-sentinel';
          } else if (!title && !child && user.includes('child-complete-sentinel')) reply = 'workflow-notification-received-sentinel';
          await options?.onPayload?.({ model: model.id, synthetic: true }, model);
          await options?.onResponse?.({ status: 200, headers: {} }, model);
          if (!title) appendFileSync(${JSON.stringify(recordsPath)}, JSON.stringify({ model: model.id, reasoning: options?.reasoning,
            teamPolicy: tag === 'team:root' ? context.messages.some((item) => JSON.stringify(item.content).includes('agents optional read-only delegation · verification strict')) : undefined,
            hyp3rc0d3: system.includes('Hyp3rc0d3 mode is on for this session.'), child, reply, tool, tag, args, tools,
            results: turnResults.map((item) => ({ tool: item.toolName, error: Boolean(item.isError), text: text(item), details: item.details })) }) + '\\n');
          if (hold && !control.releasedAll && !control.released.has(hold)) await new Promise((resolve, reject) => {
            const abort = () => { control.held.delete(hold); reject(new Error('Held synthetic request aborted')); };
            if (options?.signal?.aborted) { abort(); return; }
            options?.signal?.addEventListener('abort', abort, { once: true });
            control.held.set(hold, () => { options?.signal?.removeEventListener('abort', abort); control.held.delete(hold); resolve(); });
          });
          if (failure) throw new Error(failure);
          if (options?.signal?.aborted) throw new Error('Synthetic request aborted');
          await options?.onProviderStreamEvent?.({ type: 'synthetic' }, model);
          stream.push({ type: 'start', partial: message });
          if (tool) {
            const block = { type: 'toolCall', id: randomUUID(), name: tool, arguments: {} };
            message.content.push(block);
            stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
            block.arguments = args;
            stream.push({ type: 'toolcall_delta', contentIndex: 0, delta: JSON.stringify(args), partial: message });
            stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: block, partial: message });
          } else {
            const block = { type: 'text', text: '' };
            message.content.push(block);
            stream.push({ type: 'text_start', contentIndex: 0, partial: message });
            block.text = reply;
            stream.push({ type: 'text_delta', contentIndex: 0, delta: reply, partial: message });
            stream.push({ type: 'text_end', contentIndex: 0, content: reply, partial: message });
          }
          message.stopReason = tool ? 'toolUse' : 'stop';
          stream.push({ type: 'done', reason: message.stopReason, message });
        } catch (error) {
          message.stopReason = options?.signal?.aborted ? 'aborted' : 'error';
          message.errorMessage = String(error);
          stream.push({ type: 'error', reason: message.stopReason, error: message });
        } finally { stream.end(); }
      });
      return stream;
    },
  });
}
`);
}

async function sendMessage(page: Page, value: string, reply: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await composer.click();
  await composer.fill(value);
  try {
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(composer).toHaveValue('');
  } catch (error) {
    const state = await page.evaluate(async () => {
      const runtime = await window.piDesktop.getRuntimeState();
      const button = document.querySelector<HTMLButtonElement>('.send-button');
      return { status: runtime.status, error: runtime.error, streaming: runtime.streaming, activeSessionRunning: runtime.activeSessionRunning,
        model: runtime.model, messages: runtime.messages.slice(-2).map((message) => ({ role: message.role, text: message.text.slice(0, 500) })),
        composerError: document.querySelector('.composer-error')?.textContent?.slice(0, 500),
        sendButton: button ? { disabled: button.disabled, label: button.getAttribute('aria-label'), mode: button.dataset.mode } : null };
    });
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nComposer send state: ${JSON.stringify(state)}`, { cause: error });
  }
  await expect.poll(() => page.evaluate(async (expected) => {
    const state = await window.piDesktop.getRuntimeState();
    return state.messages.some((message) => message.role === 'assistant' && message.text === expected);
  }, reply), READY).toBe(true);
  await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.activeSessionRunning ?? state.streaming)), READY).toBe(false);
  const scrollbar = page.getByRole('scrollbar', { name: 'Conversation scroll position' });
  if (await scrollbar.isVisible()) await scrollbar.press('End');
  await expect(page.getByText(reply, { exact: true }).first()).toBeVisible();
}

async function toggleHyp3rc0d3(page: Page, enabled: boolean): Promise<void> {
  await page.getByRole('button', { name: 'Model and reasoning settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Model settings', exact: true });
  await settings.getByRole('button', { name: `Hyp3rc0d3 ${enabled ? 'off' : 'on'}`, exact: true }).click();
  await expect(settings.getByRole('button', { name: `Hyp3rc0d3 ${enabled ? 'on' : 'off'}`, exact: true })).toHaveAttribute('aria-pressed', String(enabled));
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
}

async function requestRecords(recordsPath: string): Promise<RequestRecord[]> {
  const contents = await readFile(recordsPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return contents.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function releaseStreams(application: ElectronApplication | undefined, names?: string[]): Promise<void> {
  if (!application) return;
  await application.evaluate((_electron, selected) => {
    const control = (globalThis as SyntheticGlobal).fateE2eSynthetic;
    if (!control) return;
    if (!selected) control.releasedAll = true;
    for (const name of selected ?? [...control.held.keys()]) {
      control.released.add(name);
      control.held.get(name)?.();
    }
  }, names);
}

async function closeSynthetic(application: ElectronApplication | undefined, root: string): Promise<void> {
  try { await releaseStreams(application); }
  finally {
    try { await closeOrExplain(application); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 125 }); }
  }
}

async function readySynthetic(page: Page, model = 'plain'): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.status)), READY).toBe('ready');
  await page.evaluate(async ({ provider, id }) => {
    await window.piDesktop.setModel(provider, id);
    await window.piDesktop.setHyp3rc0d3(true);
  }, { provider: PROVIDER, id: model });
}

async function approveFixtureEdits(application: ElectronApplication, page: Page, project: string): Promise<void> {
  const state = await page.evaluate(() => window.piDesktop.getRuntimeState());
  expect(state).toMatchObject({ project: { path: project, trusted: true }, permissionLevel: 'read-only' });
  expect(state.sessionId).toBeTruthy();
  const detail = `Edit files can change files in the project.\n\nProject: ${project}\nSession: ${state.sessionId}\nCurrent: read-only\nRequested: edit`;
  const approval = await application.evaluateHandle(({ dialog }, expectedDetail) => {
    const original = dialog.showMessageBox;
    let approved = false;
    dialog.showMessageBox = async (_owner: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
      dialog.showMessageBox = original;
      if (options?.title !== 'Increase session permissions' || options.message !== 'Allow Edit files for this session?'
        || options.detail !== expectedDetail || options.type !== 'warning' || options.defaultId !== 0 || options.cancelId !== 0
        || options.noLink !== true || JSON.stringify(options.buttons) !== '["Cancel","Allow"]') {
        throw new Error('Unexpected native dialog while approving edits for the fixture session');
      }
      approved = true;
      return { response: 1, checkboxChecked: false };
    };
    return () => {
      dialog.showMessageBox = original;
      return approved;
    };
  }, detail);
  let approved: boolean;
  try {
    const updated = await page.evaluate(() => window.piDesktop.setPermissionLevel('edit'));
    expect(updated).toMatchObject({ sessionId: state.sessionId, permissionLevel: 'edit' });
  } finally {
    try { approved = await approval.evaluate((restore) => restore()); }
    finally { await approval.dispose(); }
  }
  expect(approved, 'Expected native confirmation for fixture edits').toBe(true);
}

function workflowNode(id: string, task: string, permission: 'read-only' | 'inherit' = 'read-only', tools: string[] = []) {
  return { id, task, ...(permission === 'inherit' ? {} : { permission }), tools, skillMode: 'none', notifyParent: 'never',
    workspace: { mode: 'shared' }, model: { provider: PROVIDER, id: 'plain' } };
}

async function startWorkflow(page: Page, tag: string, nodes: (Omit<ReturnType<typeof workflowNode>, 'model'> & { model?: { provider: string; id: string } | undefined })[], maxConcurrency: number) {
  await sendMessage(page, `e2e:start:${tag}\n${JSON.stringify({ action: 'start', nodes, maxConcurrency })}`, `e2e-started:${tag}`);
  const workflow = (await page.evaluate(() => window.piDesktop.getRuntimeState())).subagentWorkflows?.findLast((candidate) =>
    candidate.nodes.length === nodes.length && candidate.nodes.every((node, index) => node.id === nodes[index]?.id));
  expect(workflow).toBeDefined();
  expect(workflow!.nodes.map((node) => node.id)).toEqual(nodes.map((node) => node.id));
  return workflow!;
}

type RetainedResults = { workflowId: string; status: string; notificationDeliveryErrors: unknown[]; nodes: {
  id: string; status: string; runId: string | null; result: string | null; error: string | null; resultLength: number | null; errorLength: number | null;
  resultRange: { offset: number; length: number; nextOffset: number | null } | null;
  errorRange: { offset: number; length: number; nextOffset: number | null } | null;
}[] };

async function retrieveResults(page: Page, recordsPath: string, tag: string, input: Record<string, unknown>) {
  await sendMessage(page, `e2e:results:${tag}\n${JSON.stringify(input)}`, `e2e-results:${tag}`);
  const record = (await requestRecords(recordsPath)).filter((item) => item.tag === tag && !item.tool).at(-1);
  const result = record?.results?.find((item) => item.tool === 'agent_workflow');
  expect(result).toBeDefined();
  return result!;
}

async function completedWorkflow(page: Page, workflowId: string, status = 'completed'): Promise<void> {
  await expect.poll(() => page.evaluate(async (id) => (await window.piDesktop.getRuntimeState()).subagentWorkflows?.find((item) => item.id === id)?.status, workflowId), READY).toBe(status);
  await expect.poll(() => page.evaluate(async (reply) => (await window.piDesktop.getRuntimeState()).messages.filter((item) => item.role === 'assistant' && item.text === reply).length, `e2e-notified:${workflowId}`), READY).toBe(1);
  await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.activeSessionRunning ?? state.streaming)), READY).toBe(false);
}

async function openResourceEditor(page: Page, resource: 'skill' | 'agent' | 'team') {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'AI settings' }).click();
  await settings.getByRole('button', { name: resource === 'agent' ? 'New agent profile' : 'New ' + resource, exact: true }).click();
  return page.getByRole('form', { name: 'New ' + resource });
}

for (const permission of ['read-only', 'edit'] as const) test('production independent Persistence verification respects strict worktrees under ' + permission, async () => {
  test.setTimeout(120_000);
  const fixture = await projectFixture('fate-independent-verify-');
  const records = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, records);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.project, encoding: 'utf8' });
    await writeFile(path.join(fixture.project, 'hours.md'), 'Friday 09:00–18:30\n');
    git('add', 'hours.md');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Posted hours');
    const launched = await launchProduction(fixture, 'native-durable');
    application = launched.application;
    const { page } = launched;
    await readySynthetic(page);
    await page.evaluate(async () => window.piDesktop.setSettings({ ...await window.piDesktop.getSettings(),
      agentWorkspace: { preferredMode: 'worktree', strict: true } }));
    expect(await page.evaluate(() => window.piDesktop.getSettings())).toMatchObject({ agentWorkspace: { preferredMode: 'worktree', strict: true } });
    await page.evaluate((level) => window.piDesktop.setPermissionLevel(level), permission);
    await page.evaluate(() => window.piDesktop.prompt({ text: 'Check Friday closing in hours.md.', behavior: 'prompt', persistence: true }));
    if (permission === 'edit') {
      await expect.poll(() => application!.evaluate(() => (globalThis as SyntheticGlobal).fateE2eSynthetic?.held.has('independent-verify')), READY).toBe(true);
      expect(git('worktree', 'list', '--porcelain').match(/^worktree /gmu)).toHaveLength(2);
      expect(git('branch', '--list', 'fate/agent/*')).toContain('persistence-verifier');
      await releaseStreams(application, ['independent-verify']);
    }
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getPersistence())?.status), READY)
      .toBe(permission === 'edit' ? 'completed' : 'blocked');
    const children = () => page.evaluate(async () => (await window.piDesktop.getRuntimeState())
      .agentTeams?.flatMap(team => team.nodes).filter(node => node.depth > 0).map(node => [node.status, node.workspace?.state]) ?? []);
    await expect.poll(children, READY).toHaveLength(0);
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gmu)).toHaveLength(1);
    expect(git('branch', '--list', 'fate/agent/*')).toBe('');
    expect((await requestRecords(records)).map(item => item.tag)).toEqual([
      'independent:read', 'independent:status', 'independent:request', 'independent:done',
      ...(permission === 'edit' ? ['independent:verify'] : []),
    ]);
  } finally { await closeSynthetic(application, fixture.root); }
});

// Only used with disposable projects and synthetic, offline prompts. A submit
// failure must preserve the first attempt. Clicking again could duplicate work.
async function startPersistentSkill(page: Page, request: string, capture: string) {
  const model = page.getByRole('button', { name: 'Model and reasoning settings' });
  await expect(model).toContainText('Persistence');
  const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await composer.fill(request);
  await expect(composer).toHaveValue(request);
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  const events = await send.evaluateHandle((button) => {
    const log = { pressed: 0, clicked: 0, submitted: 0 };
    button.addEventListener('pointerdown', () => { log.pressed++; }, { once: true });
    button.addEventListener('click', () => { log.clicked++; }, { once: true });
    button.closest('form')?.addEventListener('submit', () => { log.submitted++; }, { once: true });
    return log;
  });
  try {
    await send.click();
    expect(await events.jsonValue()).toEqual({ pressed: 1, clicked: 1, submitted: 1 });
    await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence()), READY).not.toBeNull();
  } catch (error) {
    await page.screenshot({ path: capture, timeout: 4_000 }).catch(() => undefined);
    throw error;
  } finally {
    await events.dispose();
  }
}

test('a live session stays visible and selectable while switching between two projects', async ({}, info) => {
  const fixture = await projectFixture('fate-live-folders-');
  const records = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    const second = path.join(fixture.root, 'Client notes');
    await mkdir(second);
    const other = await realpath(second);
    await writeFile(path.join(fixture.data, 'trusted-projects.json'), JSON.stringify({ version: 1, paths: [fixture.project, other] }));
    await installSyntheticProvider(fixture.agent, records);
    const launched = await launchProduction(fixture, 'native-durable');
    application = launched.application;
    const { page } = launched;
    const project = page.locator('.folder-group').filter({ has: page.locator('.folder-open', { hasText: 'project' }) });
    const client = page.locator('.folder-open', { hasText: 'Client notes' });
    await page.evaluate(path => window.piDesktop.openProject(path), other);
    await expect(client).toHaveAttribute('aria-current', 'true', READY);
    await project.locator('.folder-open').click();
    await expect(project.locator('.folder-open')).toHaveAttribute('aria-current', 'true', READY);
    await readySynthetic(page);
    const saved = await page.evaluate(() => window.piDesktop.setPermissionLevel('edit'));
    await page.evaluate(() => window.piDesktop.prompt({ text: 'Record the team meeting in meeting.md', behavior: 'prompt' }));
    await expect.poll(() => application!.evaluate(() => (globalThis as SyntheticGlobal).fateE2eSynthetic?.held.has('after-meeting')), READY).toBe(true);
    await expect(project.locator('.session-row--current')).toBeVisible(READY);
    // A fast disk can hide one rendered loading frame from a polling locator.
    const transitions = await page.evaluateHandle(() => {
      let scans = 0;
      const observer = new MutationObserver(() => {
        const first = [...document.querySelectorAll('.folder-group')].find(group => group.querySelector('.folder-open')?.getAttribute('title')?.split(/[\\/]/u).at(-1) === 'project');
        if (first?.textContent?.includes('Scanning sessions')) scans++;
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      return () => { observer.disconnect(); return scans; };
    });
    for (let n = 0; n < 2; n++) {
      await client.click();
      await expect(client).toHaveAttribute('aria-current', 'true', READY);
      const preview = project.locator('.session-preview-open');
      await expect(preview).toHaveCount(1, READY);
      await expect(preview).toBeVisible();
      if (n === 0) await page.screenshot({ path: info.outputPath('background-session.png') });
      await preview.click();
      await expect(project.locator('.session-row--current')).toBeVisible(READY);
      await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState()), READY)
        .toMatchObject({ sessionId: saved.sessionId, activeSessionRunning: true });
    }
    expect(await transitions.evaluate(stop => stop())).toBe(0);
    await releaseStreams(application, ['after-meeting']);
    await expect(page.locator('.chat-message--assistant')).toHaveText(['Meeting saved.'], READY);
    expect((await requestRecords(records)).map(call => call.tag)).toEqual(['meeting:write', 'meeting:ack']);
    expect(await readFile(path.join(fixture.project, 'meeting.md'), 'utf8')).toBe('Tuesday at 10:00.');
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production Persistence resumes a custom skill under Hypercode, verifies the result and reopens without replay', async ({}, info) => {
  test.setTimeout(150_000);
  const fixture = await projectFixture('fate-persistence-skill-');
  const records = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, records);
    const skill = path.join(fixture.agent, 'skills', 'shop-hours');
    await writeFile(path.join(fixture.project, 'hours.md'), 'Friday 09:00–18:30\n');
    const launched = await launchProduction(fixture, 'native-durable');
    application = launched.application;
    const { page } = launched;
    await readySynthetic(page);
    const form = await openResourceEditor(page, 'skill');
    await form.getByLabel('Resource name').fill('Shop hours');
    await form.getByLabel('Description').fill('Check opening hours from this project.');
    await form.getByLabel('Instructions').fill('Read hours.md before answering. Report the local closing time and flag holiday exceptions.');
    await expect(form.locator('code')).toHaveText('/skill:shop-hours');
    const create = form.getByRole('button', { name: 'Create skill' });
    await create.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('skill-creator.png') });
    await create.click();
    await expect(form).toBeHidden();
    expect(await readFile(path.join(skill, 'SKILL.md'), 'utf8')).toContain('Read hours.md before answering.');
    await page.getByRole('button', { name: 'Close settings' }).click();
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).commands?.map((command) => command.name))).toContain('skill:shop-hours');
    const saved = await page.evaluate(() => window.piDesktop.setPermissionLevel('read-only'));
    expect(saved.permissionLevel).toBe('read-only');
    await expect(page.getByRole('button', { name: /Permission level: Read.only/iu })).toBeVisible();
    const modelSettings = page.getByRole('button', { name: 'Model and reasoning settings' });
    await modelSettings.click();
    const slider = page.getByRole('slider', { name: 'Reasoning level' });
    await slider.press('End');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
    await page.keyboard.press('Escape');
    await expect(slider).toBeHidden();
    const request = '/skill:shop-hours When does the shop close on Friday?';
    await startPersistentSkill(page, request, info.outputPath('skill-send.png'));
    await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence()), READY).toMatchObject({ status: 'completed' });
    await expect(page.getByText('Friday closes at 18:30.', { exact: true })).toBeVisible(READY);
    const finished = await page.evaluate(() => window.piDesktop.getPersistence());
    expect(Object.keys(finished!).sort()).toEqual(['id', 'projectPath', 'revision', 'sessionId', 'status']);
    expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).permissionLevel).toBe('read-only');
    const calls = await requestRecords(records);
    expect(calls.map((item) => item.tag)).toEqual(['shop:first', 'shop:read', 'shop:status', 'shop:verify', 'shop:done']);
    expect(calls.every((item) => item.hyp3rc0d3 && item.model === 'plain' && !item.child)).toBe(true);
    const transcript = await readFile(saved.sessionFile!, 'utf8');
    const lines = transcript.trim().split('\n').map((line) => JSON.parse(line));
    const receipts = lines.filter((entry) => entry.message?.toolName?.startsWith('persistence_')).map((entry) => entry.message.details);
    expect(receipts).toHaveLength(2);
    expect(receipts.every((details) => JSON.stringify(details).length < 200)).toBe(true);
    await closeOrExplain(application);
    application = undefined;
    const again = await launchProduction(fixture, 'native-durable');
    application = again.application;
    await again.page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!);
    expect(await again.page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ id: finished!.id, status: 'completed' });
    expect(await requestRecords(records)).toEqual(calls);
  } catch (error) {
    console.error('Persistence requests', (await requestRecords(records)).map(({ tag, tool, reply, results }) => ({ tag, tool, reply: reply.slice(0, 100), last: results?.at(-1)?.text.slice(0, 800) })).slice(-8));
    throw error;
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production skill creation keeps manual content out of discovery and preserves an existing file', async ({}, info) => {
  test.setTimeout(100_000);
  const fixture = await projectFixture('fate-skill-discovery-');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, path.join(fixture.root, 'requests.jsonl'));
    const launched = await launchProduction(fixture);
    application = launched.application;
    const { page } = launched;
    await readySynthetic(page);
    const form = await openResourceEditor(page, 'skill');
    const name = form.getByLabel('Resource name');
    const description = form.getByLabel('Description');
    const instructions = form.getByLabel('Instructions');
    const submit = form.getByRole('button', { name: 'Create skill' });
    await name.fill('Release check');
    await description.fill('Check release notes on request.');
    await instructions.fill('Compare the draft with the release notes.');
    await form.getByText('Manual invocation only', { exact: true }).click();
    await submit.click();
    await expect(form).toBeHidden();
    const library = page.getByRole('button', { name: 'Saved skills' });
    await library.click();
    const entry = page.getByRole('button', { name: 'Edit skill release-check' });
    await entry.click();
    const edit = page.getByRole('form', { name: 'Edit skill' });
    await expect(edit.getByLabel('Resource name')).toHaveCount(0);
    await expect(edit.getByRole('button', { name: 'Save skill' })).toBeDisabled();
    await edit.getByLabel('Description').fill('Review the changelog for missing entries.');
    await edit.getByText('Manual invocation only', { exact: true }).click();
    await edit.getByRole('button', { name: 'Save skill' }).click();
    await expect(edit).toBeHidden();
    await expect(entry).toBeFocused();
    await entry.click();
    // Opening the editor reads and validates the file over IPC. Change it
    // only after that revision is loaded, as a second editor would.
    await expect(edit.getByLabel('Description')).toHaveValue('Review the changelog for missing entries.');
    const originalPath = path.join(fixture.agent, 'skills', 'release-check', 'SKILL.md');
    const changed = (await readFile(originalPath, 'utf8')) + '\nUse the user’s notes.\n';
    await writeFile(originalPath, changed);
    await edit.getByLabel('Description').fill('Review dates.');
    await edit.getByRole('button', { name: 'Save skill' }).click();
    await expect(edit.getByRole('alert')).toHaveText('This file changed. Reopen it or save a copy.');
    await page.screenshot({ path: info.outputPath('skill-conflict.png') });
    await edit.getByRole('button', { name: 'Copy as new skill' }).click();
    await expect(description).toHaveValue('Review dates.');
    await expect(name).toHaveValue('');
    await expect(name).toBeFocused();
    await expect(instructions).toHaveValue('Compare the draft with the release notes.');
    await name.fill('release-check');
    await description.fill('Never overwrite the original.');
    await instructions.fill('Look up the original release date.');
    await submit.click();
    await expect(form.getByRole('alert')).toContainText('already taken');
    await expect(instructions).toHaveValue('Look up the original release date.');
    await name.fill('Release lookup');
    await description.fill('This should stay manual.');
    await form.getByText('Manual invocation only', { exact: true }).click();
    await submit.click();
    await expect(form).toBeHidden();
    await page.getByRole('button', { name: 'Close settings' }).click();
    await sendMessage(page, 'Check the release notes', 'skills-discovered');
    expect(await readFile(originalPath, 'utf8')).toBe(changed);
    const again = await openResourceEditor(page, 'agent');
    const bounds = await application.evaluate(({ BrowserWindow }) => {
      const current = BrowserWindow.getAllWindows().find((win) => win.isVisible())!;
      const previous = current.getBounds();
      current.setMinimumSize(360, 400);
      current.setSize(420, 510);
      return previous;
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(550);
    await again.getByLabel('Resource name').fill('Release reviewer');
    await again.getByLabel('Description').fill('Check release notes against completed work.');
    await again.getByLabel('Instructions').fill('List any missing or inaccurate entries.');
    await again.getByRole('button', { name: 'Skills: Inherit' }).click();
    await expect(page.getByRole('checkbox', { name: 'release-lookup' })).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'release-check' }).click();
    await page.keyboard.press('Escape');
    await expect(again.getByRole('button', { name: 'Skills: release-check' })).toBeVisible();
    const dialog = page.getByRole('dialog', { name: 'New agent profile' });
    expect(await dialog.evaluate((node) => [node, ...node.querySelectorAll('.user-resource-scroll')].every((item) =>
      item.scrollWidth <= item.clientWidth + 1 && item.getBoundingClientRect().right <= window.innerWidth))).toBe(true);
    await page.screenshot({ path: info.outputPath('agent-compact.png') });
    await again.getByRole('button', { name: 'Create agent' }).click();
    await expect(again).toBeHidden();
    await application.evaluate(({ BrowserWindow }, previous) => {
      BrowserWindow.getAllWindows().find((win) => win.isVisible())!.setBounds(previous);
    }, bounds);
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production workflow applies a custom agent profile with only its selected skills and tools', async ({}, info) => {
  test.setTimeout(120_000);
  const fixture = await projectFixture('fate-custom-agent-');
  const records = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, records);
    for (const [name, description, body] of [
      ['hours', 'Check store hours', 'Compare the opening time with the website.'],
      ['billing', 'List outstanding invoices', 'Check for overdue bills.'],
    ] as const) {
      const dir = path.join(fixture.agent, 'skills', name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'SKILL.md'), ['---', 'name: ' + name, 'description: ' + description,
        'required-tools: read', '---', body, ''].join('\n'));
    }
    const launched = await launchProduction(fixture, 'native-durable');
    application = launched.application;
    const { page } = launched;
    await readySynthetic(page);
    const form = await openResourceEditor(page, 'agent');
    await form.getByLabel('Resource name').fill('Reviewer');
    await form.getByLabel('Description').fill('Check the store schedule.');
    await form.getByLabel('Instructions').fill('Review the posted hours.');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(form.getByLabel('Resource name')).toHaveValue('Reviewer');
    const chooseModel = form.getByRole('combobox', { name: 'Agent model', exact: true });
    const chooseThinking = form.getByRole('combobox', { name: 'Agent reasoning', exact: true });
    await chooseModel.click();
    await page.getByRole('option', { name: /Field Notes/u }).click();
    await chooseThinking.click();
    await expect(page.getByRole('option', { name: 'High', exact: true })).toHaveCount(0);
    await page.getByRole('option', { name: 'Off', exact: true }).click();
    await chooseModel.click();
    await page.getByRole('option', { name: /Orchard Spring/u }).click();
    await chooseThinking.click();
    await page.getByRole('option', { name: 'High', exact: true }).click();
    await form.getByRole('button', { name: 'Skills: Inherit' }).click();
    await page.getByLabel('Filter skills').fill('hours');
    await page.getByRole('checkbox', { name: 'hours', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(form.getByRole('button', { name: 'Skills: hours' })).toBeVisible();
    await form.getByRole('button', { name: 'Tools: Inherit' }).click();
    await expect(page.getByRole('checkbox', { name: 'write', exact: true })).toHaveCount(0);
    await page.getByLabel('Filter tools').fill('read');
    await page.getByRole('checkbox', { name: 'read', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(form.getByRole('button', { name: 'Tools: read' })).toBeVisible();
    await expect(form.locator('code')).toHaveText('user/reviewer');
    const create = form.getByRole('button', { name: 'Create agent' });
    await create.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('agent-creator.png') });
    await create.click();
    await expect(form).toBeHidden();
    await page.getByRole('button', { name: 'Saved agent profiles' }).click();
    const entry = page.getByRole('button', { name: 'Edit agent reviewer' });
    await entry.click();
    const edit = page.getByRole('form', { name: 'Edit agent' });
    await expect(edit.getByRole('button', { name: 'Tools: read' })).toBeVisible();
    await expect(edit.getByRole('button', { name: 'Skills: hours' })).toBeVisible();
    await expect(edit.getByRole('combobox', { name: 'Agent reasoning' })).toContainText('High');
    await page.keyboard.press('Escape');
    await expect(edit).toBeHidden();
    await expect(entry).toBeFocused();
    await entry.click();
    await edit.getByLabel('Instructions').fill('Review the posted hours before publication.');
    await edit.getByRole('button', { name: 'Save agent' }).click();
    await expect(edit).toBeHidden();
    await page.getByRole('button', { name: 'Close settings' }).click();
    expect(await readFile(path.join(fixture.agent, 'agents', 'reviewer.md'), 'utf8')).toContain('permission: read-only');
    await page.evaluate(() => window.piDesktop.setPermissionLevel('read-only'));
    const node = { ...workflowNode('reviewer', 'e2e:child:profile:reviewer', 'inherit', ['read']), agent: 'user/reviewer',
      skillMode: 'all', model: undefined };
    const workflow = await startWorkflow(page, 'custom', [node], 1);
    await completedWorkflow(page, workflow.id);
    const result = await retrieveResults(page, records, 'profile', { action: 'results', workflowId: workflow.id });
    expect(result.error).toBe(false);
    expect((JSON.parse(result.text) as RetainedResults).nodes[0]?.result).toBe('profile-ok');
    expect((await requestRecords(records)).find((call) => call.tag === 'profile:reviewer')).toMatchObject({ model: 'reasoning', child: true });
  } catch (error) {
    console.error('Profile requests', (await requestRecords(records)).map(({ tag, tool, reply, results }) =>
      ({ tag, tool, reply: reply.slice(0, 200), last: results?.at(-1)?.text.slice(0, 350) })).slice(-8));
    throw error;
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production team skill orders two reviewers and carries tighter Persistence defaults across restart', async ({}, info) => {
  test.setTimeout(150_000);
  const fixture = await projectFixture('fate-team-skill-');
  const records = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, records);
    const agents = path.join(fixture.agent, 'agents');
    await mkdir(agents, { recursive: true });
    for (const [name, text] of [['reviewer', 'Review the release draft.'], ['auditor', 'Check the review evidence.']] as const) {
      await writeFile(path.join(agents, name + '.md'), ['---', 'name: ' + name, 'description: ' + text, '---', text].join('\n'));
    }
    const launched = await launchProduction(fixture, 'native-durable');
    application = launched.application;
    const { page } = launched;
    await readySynthetic(page);
    const form = await openResourceEditor(page, 'team');
    await form.getByLabel('Resource name').fill('Release review');
    await form.getByLabel('Description').fill('Check the draft and verify each finding.');
    await form.getByLabel('Instructions').fill('Compare the notes with changes since the last release. Flag missing evidence.');
    await form.getByRole('button', { name: 'Members: Choose' }).click();
    await page.getByRole('checkbox', { name: 'user/reviewer' }).click();
    await page.getByRole('checkbox', { name: 'user/auditor' }).click();
    await page.keyboard.press('Escape');
    for (const [label, option] of [['Team workflow', 'In order'], ['Team delegation', 'Read only'], ['Team verification', 'Strict']] as const) {
      await form.getByRole('combobox', { name: label }).click();
      await page.getByRole('option', { name: option, exact: true }).click();
    }
    await expect(form.locator('.team-order')).toHaveText('user/reviewer → user/auditor');
    await expect(form.getByText('/skill:release-review', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('team-creator.png') });
    await form.getByRole('combobox', { name: 'Team verification' }).click();
    await page.getByRole('option', { name: 'Inherit', exact: true }).click();
    await form.getByRole('button', { name: 'Create team' }).click();
    await expect(form).toBeHidden();
    const savedTeams = page.getByRole('button', { name: 'Saved teams' });
    await savedTeams.press('Enter');
    const entry = page.getByRole('button', { name: 'Edit team release-review' });
    await expect(entry).toBeVisible();
    await expect(savedTeams).toBeFocused();
    await entry.scrollIntoViewIfNeeded();
    await expect(page.getByText('Created /skill:release-review', { exact: true })).toBeHidden({ timeout: 12_000 });
    await page.screenshot({ path: info.outputPath('saved-teams.png') });
    await entry.click();
    const edit = page.getByRole('form', { name: 'Edit team' });
    await expect(edit.locator('.team-order')).toHaveText('user/reviewer → user/auditor');
    await edit.getByRole('button', { name: /Members:/u }).click();
    const choose = page.getByRole('dialog', { name: 'Choose members' });
    const up = choose.getByRole('button', { name: 'Move user/auditor up' });
    const down = choose.getByRole('button', { name: 'Move user/auditor down' });
    await up.click();
    await expect(choose.getByRole('checkbox').first()).toHaveAccessibleName('user/auditor');
    await expect(up).toBeDisabled();
    await down.press('Enter');
    await expect(choose.getByRole('checkbox').first()).toHaveAccessibleName('user/reviewer');
    await expect(down).toBeDisabled();
    await expect(down).toBeFocused();
    const rows = choose.locator('.resource-scope-items');
    expect(await rows.evaluate((list) => list.scrollWidth - list.clientWidth)).toBeLessThanOrEqual(1);
    for (const control of await rows.locator('button').all()) await expect(control).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: info.outputPath('team-order.png') });
    await page.keyboard.press('Escape');
    await expect(edit.locator('.team-order')).toHaveText('user/reviewer → user/auditor');
    await expect(edit.getByRole('combobox', { name: 'Team verification' })).toContainText('Inherit');
    await edit.getByRole('combobox', { name: 'Team verification' }).click();
    await page.getByRole('option', { name: 'Strict', exact: true }).click();
    await expect(page.getByRole('option', { name: 'Strict', exact: true })).toBeHidden();
    await expect(edit.getByRole('combobox', { name: 'Team verification' })).toContainText('Strict');
    await page.screenshot({ path: info.outputPath('edit-team.png') });
    await edit.getByRole('button', { name: 'Save team' }).click();
    await expect(edit).toBeHidden();
    await page.getByRole('button', { name: 'Close settings' }).click();
    const id = await page.evaluate(async () => (await window.piDesktop.getRuntimeState()).sessionId);
    await page.getByRole('button', { name: 'Model and reasoning settings' }).click();
    const slider = page.getByRole('slider', { name: 'Reasoning level' });
    await slider.press('End');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
    await page.keyboard.press('Escape');
    await expect(slider).toBeHidden();
    await startPersistentSkill(page, '/skill:release-review Check the upcoming release.', info.outputPath('team-send.png'));
    const run = await page.evaluate(() => window.piDesktop.getPersistence());
    expect(run).toMatchObject({ sessionId: id, status: 'active' });
    await expect.poll(async () => (await requestRecords(records)).filter((item) => item.child).map((item) => [item.tag, item.reply]), READY)
      .toEqual([['team:check', 'release-notes-checked'], ['team:signoff', 'signoff-confirmed']]);
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).subagentWorkflows?.[0]?.status), READY).toBe('completed');
    expect((await requestRecords(records)).find(item => item.tag === 'team:root')?.teamPolicy).toBe(true);
    await page.evaluate(runId => window.piDesktop.controlPersistence({ runId, action: 'pause' }), run!.id);
    await releaseStreams(application);
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getPersistence())?.status)).toBe('paused');
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).streaming), READY).toBe(false);
    const calls = await requestRecords(records);
    await closeOrExplain(application);
    application = undefined;
    const again = await launchProduction(fixture, 'native-durable');
    application = again.application;
    await again.page.evaluate((sessionId) => window.piDesktop.switchSession(sessionId), id!);
    expect(await again.page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ id: run!.id, status: 'paused' });
    expect(await requestRecords(records)).toEqual(calls);
  } catch (error) {
    console.error('Team requests', (await requestRecords(records)).map(({ tag, tool, reply, results }) =>
      ({ tag, tool, reply: reply.slice(0, 100), last: results?.at(-1)?.text.slice(0, 360) })).slice(-8));
    throw error;
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production OpenUI recipes reach the provider and render back through chat', async () => {
  test.setTimeout(120_000);
  const fixture = await projectFixture('fate-openui-provider-');
  const records = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, records);
    const launched = await launchProduction(fixture);
    application = launched.application;
    const { page } = launched;
    await readySynthetic(page);
    await page.evaluate(() => window.piDesktop.setHyp3rc0d3(false));
    const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
    const send = page.getByRole('button', { name: 'Send message', exact: true });
    await composer.fill('Plot the daily test results');
    await send.click();
    const chart = page.getByRole('figure', { name: 'Tests by day' });
    await expect(chart).toBeVisible(READY);
    await chart.getByRole('button', { name: 'Show data table' }).click();
    await expect(chart.getByRole('table')).toContainText('Tue');
    await composer.fill('/openu');
    await page.getByRole('option', { name: 'openui · builtin' }).click();
    await expect(composer).toHaveValue('/openui ');
    await composer.pressSequentially('Estimate the review cost');
    await send.click();
    const hours = page.getByRole('slider', { name: 'Hours' });
    await expect(hours).toBeEnabled(READY);
    await hours.press('Home');
    await expect(page.getByText('$60.00', { exact: true })).toBeVisible();
    await expect(page.locator('.iui-error, .chat-message--assistant .code-block-shell')).toHaveCount(0);
    expect(await requestRecords(records)).toHaveLength(2);
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production plain-model Hypercode persists cold session mode and accepts both keyword aliases without forcing effort', async () => {
  test.setTimeout(240_000);
  const fixture = await projectFixture('fate-hypercode-mode-e2e-');
  const recordsPath = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, recordsPath);
    let launched = await launchProduction(fixture);
    application = launched.application;
    let page = launched.page;
    await readySynthetic(page);
    const saved = await page.evaluate(() => window.piDesktop.getRuntimeState());
    expect(saved.sessionId).toBeTruthy();
    expect(saved.sessionFile).toBeTruthy();
    expect(saved.messages).toEqual([]);
    const initialJsonl = await readFile(saved.sessionFile!, 'utf8');
    const entries = initialJsonl.trim().split('\n').map((line) => JSON.parse(line));
    expect(entries.filter((entry) => entry.type === 'message')).toEqual([]);
    expect(entries.filter((entry) => entry.customType === 'fate-hyp3rc0d3').at(-1)).toMatchObject({ type: 'custom', data: { version: 1, enabled: true } });
    await page.evaluate(async () => { await window.piDesktop.getRuntimeState(); await window.piDesktop.listSessions(); await window.piDesktop.getRuntimeState(); });
    expect(await readFile(saved.sessionFile!, 'utf8')).toBe(initialJsonl);
    const independent = await page.evaluate(() => window.piDesktop.newSession());
    expect(independent.hyp3rc0d3).toBe(false);
    expect(independent.sessionId).not.toBe(saved.sessionId);
    expect(await readFile(saved.sessionFile!, 'utf8')).toBe(initialJsonl);
    const cold = await page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!);
    expect(cold.hyp3rc0d3).toBe(true);
    await closeOrExplain(application);
    application = undefined;
    launched = await launchProduction(fixture);
    application = launched.application;
    page = launched.page;
    expect((await page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!)).hyp3rc0d3).toBe(true);
    expect(await readFile(saved.sessionFile!, 'utf8')).toBe(initialJsonl);
    await toggleHyp3rc0d3(page, false);
    expect(await requestRecords(recordsPath)).toEqual([]);
    const offJsonl = await readFile(saved.sessionFile!, 'utf8');
    expect(JSON.parse(offJsonl.trim().split('\n').at(-1)!)).toMatchObject({ customType: 'fate-hyp3rc0d3', data: { enabled: false } });
    await closeOrExplain(application);
    application = undefined;
    launched = await launchProduction(fixture);
    application = launched.application;
    page = launched.page;
    expect((await page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!)).hyp3rc0d3).toBe(false);
    expect(await requestRecords(recordsPath)).toEqual([]);
    await page.evaluate((provider) => window.piDesktop.setModel(provider, 'plain'), PROVIDER);
    await toggleHyp3rc0d3(page, true);
    const effort = (await page.evaluate(() => window.piDesktop.getRuntimeState())).thinkingLevel;
    await sendMessage(page, 'plain model greeting', 'reply:plain model greeting');
    expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).thinkingLevel).toBe(effort);
    await toggleHyp3rc0d3(page, false);
    await sendMessage(page, 'hyp3rc0d3: first alias', 'reply:first alias');
    expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).hyp3rc0d3).toBe(true);
    await toggleHyp3rc0d3(page, false);
    await sendMessage(page, 'hypercode: second alias', 'reply:second alias');
    const current = await page.evaluate(() => window.piDesktop.getRuntimeState());
    expect(current.hyp3rc0d3).toBe(true);
    const forkPoint = current.forkPoints?.[0];
    expect(forkPoint).toBeDefined();
    const fork = await page.evaluate((entryId) => window.piDesktop.forkSession(entryId), forkPoint!.entryId);
    expect(fork.state.hyp3rc0d3).toBe(true);
    expect(fork.state.sessionId).not.toBe(saved.sessionId);
    await page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!);
    const clone = await page.evaluate(() => window.piDesktop.cloneSession());
    expect(clone.hyp3rc0d3).toBe(true);
    expect(clone.sessionId).not.toBe(saved.sessionId);
    await page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!);
    const records = await requestRecords(recordsPath);
    expect(records.filter((record) => !record.child).map((record) => ({ model: record.model, hyp3rc0d3: record.hyp3rc0d3, reasoning: record.reasoning })))
      .toEqual(Array.from({ length: 3 }, () => ({ model: 'plain', hyp3rc0d3: true, reasoning: undefined })));
    await closeOrExplain(application);
    application = undefined;
    launched = await launchProduction(fixture);
    application = launched.application;
    expect((await launched.page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!)).hyp3rc0d3).toBe(true);
    expect(await requestRecords(recordsPath)).toEqual(records);
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production Hypercode runs seventeen children concurrently and respects a lower explicit workflow limit', async () => {
  test.setTimeout(240_000);
  const fixture = await projectFixture('fate-hypercode-concurrency-e2e-');
  const recordsPath = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, recordsPath);
    const launched = await launchProduction(fixture);
    application = launched.application;
    const page = launched.page;
    await readySynthetic(page);
    const names = Array.from({ length: 17 }, (_, index) => `wide-${index}`);
    const workflow = await startWorkflow(page, 'wide', names.map((name) => workflowNode(name, `e2e:child:hold:${name}`)), 17);
    await expect.poll(() => application!.evaluate(() => [...((globalThis as SyntheticGlobal).fateE2eSynthetic?.held.keys() ?? [])].length), READY).toBe(17);
    await expect.poll(() => page.evaluate(async (id) => {
      const state = await window.piDesktop.getRuntimeState();
      return { running: state.subagentWorkflows?.find((item) => item.id === id)?.nodes.filter((node) => node.status === 'running').length,
        active: state.agentTeams?.flatMap((team) => team.nodes).filter((node) => node.depth === 1 && node.status === 'active').length };
    }, workflow.id), READY).toEqual({ running: 17, active: 17 });
    await expect(page.getByLabel('agent_workflow tool running', { exact: true })).toBeVisible();
    expect((await requestRecords(recordsPath)).filter((record) => record.child && record.tag?.startsWith('hold:wide-'))).toHaveLength(17);
    await releaseStreams(application, names);
    await completedWorkflow(page, workflow.id);
    await expect(page.getByLabel('agent_workflow tool completed', { exact: true })).toBeVisible();
    const full = await retrieveResults(page, recordsPath, 'wide-full', { action: 'results', workflowId: workflow.id });
    expect(full.error).toBe(false);
    expect((JSON.parse(full.text) as RetainedResults).nodes.map((node) => node.result)).toEqual(names.map((name) => `held-complete:${name}`));
    const limitedNames = ['limited-0', 'limited-1', 'limited-2'];
    const limited = await startWorkflow(page, 'limited', limitedNames.map((name) => workflowNode(name, `e2e:child:hold:${name}`)), 2);
    await expect.poll(() => application!.evaluate(() => [...((globalThis as SyntheticGlobal).fateE2eSynthetic?.held.keys() ?? [])]), READY).toEqual(limitedNames.slice(0, 2));
    const limitedState = (await page.evaluate(() => window.piDesktop.getRuntimeState())).subagentWorkflows?.find((item) => item.id === limited.id);
    expect(limitedState?.maxConcurrency).toBe(2);
    expect(limitedState?.nodes.map((node) => node.status)).toEqual(['running', 'running', 'pending']);
    await releaseStreams(application, [limitedNames[0]!]);
    await expect.poll(() => application!.evaluate(() => [...((globalThis as SyntheticGlobal).fateE2eSynthetic?.held.keys() ?? [])]), READY).toEqual(limitedNames.slice(1));
    await releaseStreams(application, limitedNames);
    await completedWorkflow(page, limited.id);
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production workflow descendants join for synthesis and omitted node permission inherits actual write authority', async () => {
  test.setTimeout(240_000);
  const fixture = await projectFixture('fate-hypercode-delegation-e2e-');
  const recordsPath = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, recordsPath);
    const launched = await launchProduction(fixture);
    application = launched.application;
    const page = launched.page;
    await readySynthetic(page);
    await page.evaluate(() => window.piDesktop.setPermissionLevel('read-only'));
    await approveFixtureEdits(application, page, fixture.project);
    const workflow = await startWorkflow(page, 'nested', [workflowNode('parent', 'e2e:child:delegate:parent'),
      workflowNode('writer', 'e2e:child:write:writer', 'inherit', ['write']), workflowNode('reader', 'e2e:child:hold:reader')], 3);
    await expect.poll(() => application!.evaluate(() => [...((globalThis as SyntheticGlobal).fateE2eSynthetic?.held.keys() ?? [])].sort()), READY).toEqual(['leaf', 'reader']);
    await expect.poll(() => readFile(path.join(fixture.project, 'inherited-permission.txt'), 'utf8'), READY).toBe('inherited-write-sentinel');
    const state = await page.evaluate(() => window.piDesktop.getRuntimeState());
    expect(state.subagentWorkflows?.find((item) => item.id === workflow.id)?.status).toBe('running');
    expect(state.messages.some((item) => item.text === `e2e-notified:${workflow.id}`)).toBe(false);
    const nodes = state.agentTeams?.flatMap((team) => team.nodes) ?? [];
    expect(nodes.find((node) => node.depth === 1 && node.enabledTools.includes('write'))?.permissionLevel).toBe('edit');
    expect(nodes.filter((node) => node.depth > 0 && !node.enabledTools.includes('write')).every((node) => node.permissionLevel === 'read-only')).toBe(true);
    expect(nodes.map((node) => node.depth)).toEqual(expect.arrayContaining([1, 2, 3]));
    const nestedRecords = (await requestRecords(recordsPath)).filter((record) => record.tag?.startsWith('delegate:'));
    expect(nestedRecords.some((record) => record.tag === 'delegate:parent' && record.tool === 'spawn_agent')).toBe(true);
    expect(nestedRecords.some((record) => record.tag === 'delegate:middle' && record.tool === 'agent_workflow')).toBe(true);
    for (const [tag, tool] of [['delegate:parent', 'spawn_agent'], ['delegate:middle', 'agent_workflow']]) {
      const scopeResult = nestedRecords.find((record) => record.tag === tag && record.tool === tool)?.results?.find((result) => result.tool === 'wait_agent');
      expect(scopeResult).toMatchObject({ error: true, text: expect.stringMatching(/direct children/u) });
    }
    for (const record of nestedRecords) {
      expect(record.tools).toEqual(expect.arrayContaining(['spawn_agent', 'agent_workflow', 'followup_task', 'wait_agent', 'send_message']));
      expect(record.tools).not.toEqual(expect.arrayContaining(['create_team']));
    }
    await releaseStreams(application, ['leaf', 'reader']);
    await completedWorkflow(page, workflow.id);
    // The parent has received and synthesized the reports. The workflow
    // results below must remain available without a live agent roster.
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState())
      .agentTeams?.flatMap(team => team.nodes).filter(node => node.depth > 0).length ?? 0), READY).toBe(0);
    await page.locator('.inspector-primary-nav').getByRole('button', { name: /^Run(?:,|$)/u }).click();
    await page.getByRole('tab', { name: /^Subagent sessions/u }).click();
    const roster = page.getByRole('region', { name: 'Agent sessions' });
    await expect(roster.getByText('No child sessions', { exact: true })).toBeVisible();
    await expect(roster.getByRole('list', { name: 'Subagents', exact: true })).toHaveCount(0);
    const response = await retrieveResults(page, recordsPath, 'nested-full', { action: 'results', workflowId: workflow.id });
    expect(response.error).toBe(false);
    expect((JSON.parse(response.text) as RetainedResults).nodes.find((node) => node.id === 'parent')).toMatchObject({ status: 'completed', result: 'parent-synthesis:held-complete:leaf' });
    expect((await requestRecords(recordsPath)).some((record) => record.tag === 'delegate:middle' && record.reply === 'middle-synthesis:held-complete:leaf')).toBe(true);
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production workflow results retain full large outcomes and errors across ranges and restart without reexecuting children', async () => {
  test.setTimeout(240_000);
  const fixture = await projectFixture('fate-hypercode-results-e2e-');
  const recordsPath = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, recordsPath);
    let launched = await launchProduction(fixture);
    application = launched.application;
    let page = launched.page;
    await readySynthetic(page);
    const workflow = await startWorkflow(page, 'large', [workflowNode('large', 'e2e:child:large:output'),
      workflowNode('failure', 'e2e:child:error:failure'), workflowNode('empty', 'e2e:child:empty:empty')], 3);
    await expect.poll(() => application!.evaluate(() => [...((globalThis as SyntheticGlobal).fateE2eSynthetic?.held.keys() ?? [])].sort()), READY).toEqual(['empty', 'failure', 'output']);
    await releaseStreams(application, ['output', 'failure', 'empty']);
    await completedWorkflow(page, workflow.id, 'error');
    const sessionId = (await page.evaluate(() => window.piDesktop.getRuntimeState())).sessionId!;
    const metadata = await retrieveResults(page, recordsPath, 'large-status', { action: 'status', workflowId: workflow.id });
    expect(metadata.error).toBe(false);
    expect(metadata.text).not.toContain(':large-result-tail');
    expect(metadata.text).not.toContain(':large-error-tail');
    const full = await retrieveResults(page, recordsPath, 'large-full', { action: 'results', workflowId: workflow.id });
    expect(full.error).toBe(false);
    const retained = JSON.parse(full.text) as RetainedResults;
    const output = retained.nodes.find((node) => node.id === 'large')!;
    const failure = retained.nodes.find((node) => node.id === 'failure')!;
    const empty = retained.nodes.find((node) => node.id === 'empty')!;
    expect(output.result).toBe('L'.repeat(70000) + ':large-result-tail');
    expect(output.resultLength).toBe(output.result!.length);
    expect(output.error).toBeNull();
    expect(output.errorRange).toBeNull();
    expect(failure.error!.length).toBeGreaterThan(4000);
    expect(failure.error).toContain(':large-error-tail');
    expect(empty.result).toBe('');
    expect(empty.resultLength).toBe(0);
    expect(empty.resultRange).toEqual({ offset: 0, length: 0, nextOffset: null });
    expect(empty.error).toBeNull();
    const parts: string[] = [];
    let offset = 0;
    for (let index = 0; index < 3; index += 1) {
      const response = await retrieveResults(page, recordsPath, `large-range-${index}`, { action: 'results', workflowId: workflow.id, nodeIds: ['large'], textOffset: offset, textLength: 30000 });
      expect(response.error).toBe(false);
      const selected = (JSON.parse(response.text) as RetainedResults).nodes;
      expect(selected).toHaveLength(1);
      expect(selected[0]!.resultRange?.offset).toBe(offset);
      parts.push(selected[0]!.result!);
      offset += selected[0]!.resultRange!.length;
      expect(selected[0]!.resultRange!.nextOffset).toBe(index === 2 ? null : offset);
    }
    expect(parts.join('')).toBe(output.result);
    const tail = await retrieveResults(page, recordsPath, 'error-tail', { action: 'results', workflowId: workflow.id, nodeIds: ['failure'], textOffset: 6500 });
    expect(tail.error).toBe(false);
    expect((JSON.parse(tail.text) as RetainedResults).nodes[0]!.error).toBe(failure.error!.slice(6500));
    const noNodes = await retrieveResults(page, recordsPath, 'empty-selection', { action: 'results', workflowId: workflow.id, nodeIds: [] });
    expect(noNodes.error).toBe(false);
    expect((JSON.parse(noNodes.text) as RetainedResults).nodes).toEqual([]);
    const unknown = await retrieveResults(page, recordsPath, 'unknown-node', { action: 'results', workflowId: workflow.id, nodeIds: ['missing'] });
    expect(unknown.error).toBe(true);
    expect(unknown.text).toContain('Unknown workflow node missing');
    const before = (await requestRecords(recordsPath)).filter((record) => record.child);
    expect(before.map((record) => record.tag).sort()).toEqual(['empty:empty', 'error:failure', 'large:output']);
    await closeOrExplain(application);
    application = undefined;
    launched = await launchProduction(fixture);
    application = launched.application;
    page = launched.page;
    await page.bringToFront();
    const sessions = await page.evaluate(() => window.piDesktop.listSessions());
    const saved = sessions.find((session) => session.id === sessionId);
    expect(saved).toBeDefined();
    expect(sessions.filter((session) => session.title === saved!.title)).toHaveLength(1);
    const row = page.locator('.session-row').filter({ has: page.getByText(saved!.title, { exact: true }) });
    await expect(row).toHaveCount(1);
    if (await row.getAttribute('aria-current') !== 'page') await row.locator('button.session-open, button.session-preview-open').click();
    await expect(row).toHaveAttribute('aria-current', 'page');
    await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.sessionId)), READY).toBe(sessionId);
    const scrollbar = page.getByRole('scrollbar', { name: 'Conversation scroll position' });
    if (await scrollbar.isVisible()) await scrollbar.press('End');
    await expect(page.getByText('e2e-results:unknown-node', { exact: true })).toBeVisible(READY);
    const afterRestart = await retrieveResults(page, recordsPath, 'restart-full', { action: 'results', workflowId: workflow.id });
    expect(afterRestart.error).toBe(false);
    expect(JSON.parse(afterRestart.text)).toEqual(retained);
    expect((await requestRecords(recordsPath)).filter((record) => record.child)).toEqual(before);
  } finally { await closeSynthetic(application, fixture.root); }
});

test('production Hyp3rc0d3 sends through the SDK, preserves effort and receives a real workflow completion', async () => {
  test.setTimeout(180_000);
  const fixture = await projectFixture('fate-hyp3rc0d3-e2e-');
  const recordsPath = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, recordsPath);
    const launched = await launchProduction(fixture);
    application = launched.application;
    const page = launched.page;
    await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.status)), READY).toBe('ready');
    await page.evaluate(async (provider) => {
      await window.piDesktop.setModel(provider, 'reasoning');
      await window.piDesktop.setThinkingLevel('medium');
    }, PROVIDER);
    await toggleHyp3rc0d3(page, true);
    await sendMessage(page, 'hello in graph mode', 'reply:hello in graph mode');
    await expect.poll(() => page.evaluate(async () => {
      const state = await window.piDesktop.getRuntimeState();
      return { hyp3rc0d3: state.hyp3rc0d3, thinking: state.thinkingLevel, error: state.error };
    }), READY).toEqual({ hyp3rc0d3: true, thinking: 'medium', error: null });
    await page.getByRole('textbox', { name: 'Message Pi', exact: true }).fill('run bounded workflow');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Message Pi', exact: true })).toHaveValue('');
    await expect.poll(() => page.evaluate(async () => {
      const state = await window.piDesktop.getRuntimeState();
      return state.subagentWorkflows?.map((workflow) => ({ status: workflow.status, notification: workflow.notification,
        nodes: workflow.nodes.map((node) => ({ status: node.status })) }));
    }), READY).toEqual([{ status: 'completed', notification: 'immediate', nodes: [{ status: 'completed' }] }]);
    await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.messages.some((message) => message.role === 'assistant' && message.text === 'workflow-notification-received-sentinel'))), READY).toBe(true);
    await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.activeSessionRunning ?? state.streaming)), READY).toBe(false);
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState())
      .agentTeams?.flatMap(team => team.nodes).filter(node => node.depth > 0).length ?? 0), READY).toBe(0);
    await toggleHyp3rc0d3(page, false);
    await sendMessage(page, 'hello after graph mode', 'reply:hello after graph mode');
    const records: RequestRecord[] = (await readFile(recordsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(records.filter((record) => !record.child).every((record) => record.reasoning === 'medium')).toBe(true);
    expect(records.find((record) => record.reply === 'reply:hello in graph mode')).toMatchObject({ hyp3rc0d3: true, model: 'reasoning' });
    expect(records.find((record) => record.child)).toMatchObject({ reply: 'child-complete-sentinel', model: 'reasoning' });
    expect(records.find((record) => record.reply === 'reply:hello after graph mode')).toMatchObject({ hyp3rc0d3: false, model: 'reasoning' });
    expect(records.some((record) => record.tool === 'agent_workflow')).toBe(true);
    expect(await page.evaluate(async () => {
      const state = await window.piDesktop.getRuntimeState();
      return { hyp3rc0d3: state.hyp3rc0d3, thinking: state.thinkingLevel, error: state.error };
    })).toEqual({ hyp3rc0d3: false, thinking: 'medium', error: null });
  } finally {
    try { await closeOrExplain(application); }
    finally { await rm(fixture.root, { recursive: true, force: true }); }
  }
});

for (const backend of ['native-durable', 'legacy-json'] as const) {
  test('production Persistence recovers a confirmed write after an unexpected exit on ' + backend, async ({}, info) => {
    test.setTimeout(120_000);
    const fixture = await projectFixture('fate-recovery-e2e-');
    const records = path.join(fixture.root, 'requests.jsonl');
    const note = path.join(fixture.project, 'meeting.md');
    const text = 'Record the team meeting in meeting.md and check your work.';
    let application: ElectronApplication | undefined;
    try {
      await installSyntheticProvider(fixture.agent, records);
      const launched = await launchProduction(fixture, backend);
      application = launched.application;
      const { page } = launched;
      await readySynthetic(page);
      const saved = await page.evaluate(() => window.piDesktop.setPermissionLevel('edit'));
      await page.evaluate((text) => window.piDesktop.prompt({ text, behavior: 'prompt', persistence: true }), text);
      await expect.poll(() => application!.evaluate(() => (globalThis as SyntheticGlobal).fateE2eSynthetic?.held.has('after-meeting')), READY).toBe(true);
      const checkpoint = await page.evaluate(() => window.piDesktop.getPersistence());
      expect(checkpoint).toMatchObject({ status: 'active' });
      const calls = await requestRecords(records);
      expect(calls.map((item) => item.tag)).toEqual(['meeting:write', 'meeting:ack']);
      expect(await readFile(note, 'utf8')).toBe('Tuesday at 10:00.');

      const list = await page.evaluate(() => window.piDesktop.createTask({ title: 'Bring notes for the team meeting' }));
      const reminder = list.tasks.find((task) => task.title === 'Bring notes for the team meeting');
      expect(reminder).toMatchObject({ status: 'todo', source: 'user' });

      // Playwright launches Electron through cmd.exe on Windows. Killing
      // that wrapper alone leaves the real profile owner and its files open.
      // Get the PID from this instance's main process while the reply is held.
      const launcher = application.process();
      const owner = await application.evaluate(() => process.pid);
      expect(owner).toBeGreaterThan(1);
      expect(owner).not.toBe(process.pid);
      if (process.platform !== 'win32') expect(owner).toBe(launcher.pid);
      const exited = new Promise<void>((resolve) => launcher.once('exit', () => resolve()));
      expect(process.kill(owner, 'SIGKILL')).toBe(true);
      await exited;
      application = undefined;
      // Preserve a second editor's change. An accidental replay would lose it.
      const edited = 'Tuesday at 10:00. Bring notes.';
      await writeFile(note, edited);
      const second = await launchProduction(fixture, backend);
      application = second.application;
      await second.page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!);
      expect(await second.page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({
        id: checkpoint!.id, status: 'blocked',
      });
      const recoveredTasks = await second.page.evaluate(() => window.piDesktop.getTaskList());
      expect(recoveredTasks?.tasks).toContainEqual(reminder);
      await expect(second.page.locator('.model-pill-effort')).toHaveText('Interrupted', READY);
      await expect(second.page.getByRole('button', { name: /^(Resume|Stop) Persistence$/u })).toHaveCount(0);
      await expect(second.page.getByRole('button', { name: 'Send message', exact: true })).toBeDisabled();
      const transcript = second.page.getByLabel('Conversation timeline');
      await expect(transcript).toContainText(text);
      const receipt = transcript.getByRole('article', { name: 'write tool succeeded' });
      await expect(receipt.getByRole('button')).toContainText('Write');
      await expect(receipt.getByRole('button')).toContainText('meeting.md');
      await expect(transcript.locator('.message-source').first()).toBeVisible();
      await second.page.getByRole('button', { name: 'Expand task list' }).click();
      const tasks = second.page.getByRole('region', { name: 'Task list strip' });
      await expect(tasks).toContainText('Bring notes for the team meeting');
      await second.page.screenshot({ path: info.outputPath('recovered.png') });
      expect(await requestRecords(records)).toEqual(calls);
      expect(await readFile(note, 'utf8')).toBe(edited);

      const composer = second.page.getByRole('textbox', { name: 'Message Pi', exact: true });
      await composer.fill('Continue checking the saved meeting.');
      await composer.press('Enter');
      await expect.poll(async () => (await requestRecords(records)).map((item) => item.tag), READY)
        .toEqual(['meeting:write', 'meeting:ack', 'meeting:ack']);
      expect(await readFile(note, 'utf8')).toBe(edited);
      await second.page.evaluate(runId => window.piDesktop.controlPersistence({ action: 'pause', runId }), checkpoint!.id);
    } finally { await closeSynthetic(application, fixture.root); }
  });
}
