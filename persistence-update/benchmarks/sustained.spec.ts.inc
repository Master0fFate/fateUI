import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeOrExplain } from './closeOrExplain';

test.use({ trace: 'off', screenshot: 'off' });

const READY = { timeout: 45_000 };
const PROVIDER = 'fate-e2e-synthetic';
const BACKEND = process.env.FATE_BENCH_BACKEND === 'legacy-json' ? 'legacy-json' : 'native-durable';
const TURNS = Number(process.env.FATE_BENCH_TURNS ?? 108);
const DELAY_MS = Number(process.env.FATE_BENCH_DELAY_MS ?? 0);
if (!Number.isSafeInteger(DELAY_MS) || DELAY_MS < 0 || DELAY_MS > 10_000) throw new Error('Expected 0–10000 ms');
if (!Number.isSafeInteger(TURNS) || TURNS < 1 || TURNS > 360) throw new Error('Expected 1–360 turns');

type RequestRecord = { model: string; reasoning: string | undefined; hyp3rc0d3: boolean; child: boolean; reply: string; tool: string | undefined;
  tag?: string; args?: Record<string, unknown>; tools?: string[]; results?: { tool: string; error: boolean; text: string; details?: unknown }[] };

async function projectFixture(prefix: string) {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const data = path.join(root, 'data');
  const agent = path.join(root, 'agent');
  await Promise.all([mkdir(data, { mode: 0o700 }), mkdir(agent), mkdir(path.join(root, 'project'))]);
  const project = await realpath(path.join(root, 'project'));
  execFileSync('git', ['init', '-q', project]);
  await writeFile(path.join(data, 'trusted-projects.json'), JSON.stringify({ version: 1, paths: [project] }));
  return { root, data, agent, project };
}

async function launchProduction(fixture: Awaited<ReturnType<typeof projectFixture>>, backend: 'legacy-json' | 'native-durable' | 'auto') {
  const application = await electron.launch({
    args: [`--user-data-dir=${path.join(fixture.root, 'chromium')}`, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', path.resolve('.'), '--new-instance'],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', FATE_GUI_DATA_DIR: fixture.data,
      PI_CODING_AGENT_DIR: fixture.agent, PI_OFFLINE: '1', ...(backend === 'auto' ? {} : { FATE_STATE_PERSISTENCE: backend }), PI_OAUTH_CALLBACK_HOST: '127.0.0.1' },
  });
  try {
    await application.evaluate(({ shell, session }) => {
      shell.openExternal = async () => { throw new Error('External links are disabled during measurement.'); };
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

async function installSyntheticProvider(agent: string, recordsPath: string): Promise<void> {
  await mkdir(path.join(agent, 'extensions'));
  await writeFile(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider: PROVIDER, defaultModel: 'plain',
    defaultThinkingLevel: 'off', enabledModels: [`${PROVIDER}/*`], compaction: { enabled: false } }));
  await writeFile(path.join(agent, 'extensions', 'synthetic-provider.ts'), `
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';

const text = (message) => typeof message.content === 'string' ? message.content : message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\\n');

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
          if (!title && ${DELAY_MS} > 0) await new Promise(resolve => setTimeout(resolve, ${DELAY_MS}));
          const user = text(context.messages.filter((item) => item.role === 'user').at(-1) ?? { content: '' });
          const toolResults = context.messages.filter((item) => item.role === 'toolResult');
          let tool;
          let args;
          let tag;
          const tools = getCurrentTools(context.messages).map((item) => item.name);
          const lastUserIndex = context.messages.findLastIndex((item) => item.role === 'user');
          const turnResults = context.messages.slice(lastUserIndex + 1).filter((item) => item.role === 'toolResult');
          let reply = title ? 'E2E session' : 'reply:' + user;
          if (!child && !title && context.messages.some((item) => item.role === 'user' && text(item).includes('Read hours.md before answering.'))) {
            const checked = toolResults.find((item) => item.toolName === 'read');
            const status = toolResults.find((item) => item.toolName === 'persistence_status');
            const done = toolResults.find((item) => item.toolName === 'persistence_complete');
            const reads = toolResults.filter(r => r.toolName === 'read');
            const replies = context.messages.filter(r => r.role === 'assistant' && text(r).startsWith('Verified Friday hours')).length;
            if (reads.length > ${TURNS} + 1 || replies > ${TURNS} + 1) throw new Error('Unexpected extra turn');
            if (reads.length > replies && replies < ${TURNS}) {
              const check = text(reads.at(-1));
              if (!check.includes('Friday 09:00–18:30') || !check.includes('Location ' + reads.length + '.')) throw new Error('Unverified: '+check);
              tag = 'shop:evidence:' + reads.length;
              reply = 'Verified Friday hours at location ' + reads.length + '. The shop closes at 18:30 according to the posted schedule, with no holiday exceptions recorded.';
            } else if (reads.length < ${TURNS}) {
              tag = 'shop:read:' + (reads.length + 1); tool = 'read'; args = { path: 'hours-' + (reads.length + 1) + '.md' };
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
          }
          await options?.onPayload?.({ model: model.id, synthetic: true }, model);
          await options?.onResponse?.({ status: 200, headers: {} }, model);
          if (!title) appendFileSync(${JSON.stringify(recordsPath)}, JSON.stringify({ model: model.id, reasoning: options?.reasoning, elapsedAt: Date.now(),
            hyp3rc0d3: system.includes('Hyp3rc0d3 mode is on for this session.'), child, reply, tool, tag, args, tools,
            results: turnResults.slice(-1).map((item) => ({ tool: item.toolName, error: Boolean(item.isError), text: text(item), details: item.details })) }) + '\\n');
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

async function requestRecords(recordsPath: string): Promise<RequestRecord[]> {
  const contents = await readFile(recordsPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return contents.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function closeSynthetic(application: ElectronApplication | undefined, root: string): Promise<void> {
  try { await closeOrExplain(application); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function readySynthetic(page: Page, model = 'plain'): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState().then((state) => state.status)), READY).toBe('ready');
  await page.evaluate(async ({ provider, id }) => {
    await window.piDesktop.setModel(provider, id);
    await window.piDesktop.setHyp3rc0d3(true);
  }, { provider: PROVIDER, id: model });
}

async function openActivityClock(page: Page) {
  const timer = page.getByRole('timer', { name: 'Active session time' });
  if (!await timer.isVisible()) {
    const tab = page.getByRole('tab', { name: 'Activity', exact: true });
    if (!await tab.isVisible()) await page.getByRole('button', { name: 'Run', exact: true }).click();
    await tab.click();
  }
  await expect(timer).toBeVisible(READY);
  return timer;
}

async function openResourceEditor(page: Page, resource: 'skill' | 'agent' | 'team') {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'AI settings' }).click();
  await settings.getByRole('button', { name: resource === 'agent' ? 'New agent profile' : 'New ' + resource, exact: true }).click();
  return page.getByRole('form', { name: 'New ' + resource });
}

test('production long-run audit resumes a custom skill under Hypercode, verifies the result and reopens without replay', async ({}, info) => {
  // strace on shared runners can take several seconds per continuation.
  // Keep a hard ceiling, including the three cold starts and CLI handoff.
  const budget = Math.max(120_000, TURNS * 10_000) + 2 * (TURNS * 2 + 3) * DELAY_MS;
  test.setTimeout(budget + 240_000);
  const fixture = await projectFixture('fate-persistence-skill-');
  const records = path.join(fixture.root, 'requests.jsonl');
  let application: ElectronApplication | undefined;
  try {
    await installSyntheticProvider(fixture.agent, records);
    const skill = path.join(fixture.agent, 'skills', 'shop-hours');
    await writeFile(path.join(fixture.project, 'hours.md'), 'Friday 09:00–18:30\n');
    for (let i = 1; i <= TURNS; i++) {
      await writeFile(path.join(fixture.project, 'hours-' + i + '.md'),
        'Location ' + i + '. Friday 09:00–18:30. No holiday exceptions.');
    }
    const launched = await launchProduction(fixture, BACKEND);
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
    await expect(modelSettings).toContainText('Persistence');
    const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
    const request = '/skill:shop-hours Check Friday hours at all ' + TURNS + ' shop locations. Confirm the closing times after checking every schedule.';
    const pid = await application.evaluate(() => process.pid);
    let samples = 0;
    const memorySample = (count: number) => application!.evaluate(({ app }, count) => {
      const heapWas = process.memoryUsage().heapUsed;
      const gc = count % 4 === 0;
      const snapshot = () => {
        const { heapUsed, heapTotal, external, arrayBuffers } = process.memoryUsage();
        const renderer = app.getAppMetrics().filter((entry) => entry.type === 'Tab').map((entry) => entry.memory.workingSetSize);
        return { heapWas, gc, heapUsed, heapTotal, external, arrayBuffers, renderer };
      };
      if (!gc) return snapshot();
      const { Session } = process.getBuiltinModule('node:inspector');
      const inspector = new Session();
      inspector.connect();
      return new Promise<void>((resolve, reject) =>
        inspector.post('HeapProfiler.collectGarbage', (error) => error ? reject(error) : resolve())
      ).then(snapshot).finally(() => inspector.disconnect());
    }, count);
    const stats = async () => {
      const count = samples++;
      // Playwright can lose its promise when V8 collects the remote handle.
      // Repeat only this measurement, once, keeping the same sampling cadence.
      const memory = await memorySample(count).catch((error: unknown) => {
        if (!(error instanceof Error) || !error.message.includes('Resulting promise was garbage collected.')) throw error;
        console.log('MEMORY_SAMPLE_RETRY', count);
        return memorySample(count);
      });
      const proc = await readFile('/proc/' + pid + '/io', 'utf8');
      const status = await readFile('/proc/' + pid + '/status', 'utf8');
      return {
        ...memory, ...Object.fromEntries(proc.trim().split('\n').map((line) => line.split(': ')).map(([key, value]) => [key, Number(value)])),
        rssKiB: Number(status.match(/VmRSS:\s+(\d+)/)?.[1] ?? 0), at: Date.now(),
      };
    };
    const feed = process.env.FATE_BENCH_OBSERVER === 'events' ? await page.evaluateHandle(() => {
      let latest: Awaited<ReturnType<typeof window.piDesktop.getPersistence>> = null;
      let events = 0;
      let snapshots = 0;
      let bytes = 0;
      const utf8 = new TextEncoder();
      const close = window.piDesktop.onPersistenceEvents((batch) => {
        events += batch.length;
        bytes += utf8.encode(JSON.stringify(batch)).length;
        for (const event of batch) {
          if ('removed' in event) continue;
          latest = event;
          snapshots++;
        }
      });
      return {
        sample: () => latest,
        finish: () => { close(); return { events, snapshots, bytes }; },
      };
    }) : null;
    const before = await stats();
    let mark = -1;
    await composer.fill(request);
    await expect(composer).toHaveValue(request);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const clock = DELAY_MS > 0 ? await openActivityClock(page) : null;
    // Observe progress through the test provider. The app exposes only run status.
    let cursor = 0;
    let attempt = 0;
    await expect.poll(async () => {
      const state = feed ? await feed.evaluate((pipe) => pipe.sample()) : await page.evaluate(() => window.piDesktop.getPersistence());
      if (state && ['blocked', 'cancelled', 'failed', 'budget-limited', 'usage-limited'].includes(state.status)) {
        throw new Error(JSON.stringify({ status: state.status, reason: state.issue, attempt }));
      }
      const log = await open(records, 'r').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (log) {
        try {
          const bytes = Buffer.alloc(65536);
          const { bytesRead } = await log.read(bytes, 0, bytes.length, cursor);
          const next = bytes.subarray(0, bytesRead).lastIndexOf(10) + 1;
          if (next) {
            const rows = bytes.subarray(0, next).toString().trim().split('\n').map((row) => JSON.parse(row) as RequestRecord);
            attempt += rows.filter(row => row.tag?.startsWith('shop:evidence:')).length;
            cursor += next;
          } else if (bytesRead === bytes.length) throw new Error('Unexpectedly large provider record');
        } finally { await log.close(); }
      }
      if (state && attempt >= mark + 5) {
        console.log('LONG_SAMPLE', JSON.stringify({
          ...(clock ? { active: await clock.getAttribute('datetime') } : {}),
          attempt, revision: state.revision, stateBytes: Buffer.byteLength(JSON.stringify(state)), ...(await stats()),
        }));
        mark = attempt;
      }
      return state && { status: state.status };
    }, { timeout: budget, intervals: DELAY_MS >= 5_000 ? [550, 1000, 1800] : [100, 150, 350] }).toMatchObject({ status: 'completed' });
    await expect(page.getByText('Friday closes at 18:30.', { exact: true })).toBeVisible(READY);
    const finished = await page.evaluate(() => window.piDesktop.getPersistence());
    expect(finished).toMatchObject({ status: 'completed', sessionId: saved.sessionId });
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).sessionTiming?.startedAt), READY).toBeNull();
    const settled = await page.evaluate(() => window.piDesktop.getRuntimeState());
    expect(settled).toMatchObject({ permissionLevel: 'read-only' });
    expect(settled.sessionTiming?.elapsedMs).toBeGreaterThan(0);
    const duration = 'PT' + Math.floor(settled.sessionTiming!.elapsedMs / 1000) + 'S';
    if (clock) {
      await expect(clock).not.toHaveAttribute('data-running', 'true', READY);
      await expect(clock).toHaveAttribute('datetime', duration, READY);
    }
    const calls = await requestRecords(records);
    expect(calls.map((call) => call.tag)).toEqual([
      ...Array.from({ length: TURNS }, (_, i) => ['shop:read:' + (i + 1), 'shop:evidence:' + (i + 1)]).flat(),
      'shop:status', 'shop:verify', 'shop:done',
    ]);
    const after = await stats();
    if (feed) {
      const transport = await feed.evaluate(pipe => pipe.finish());
      await feed.dispose();
      expect(transport.snapshots).toBeGreaterThan(0);
      console.log('LONG_TRANSPORT', JSON.stringify(transport));
    }
    const usage = (folder: string) => Number(execFileSync('du', ['--apparent-size', '--bytes', '-s', folder],
      { encoding: 'utf8' }).split('\t')[0]);
    console.log('LONG_DATA', JSON.stringify({
      backend: BACKEND, attempts: TURNS, stateBytes: Buffer.byteLength(JSON.stringify(finished)), revision: finished!.revision,
      providerRequests: calls.length, agentBytes: usage(fixture.agent), dataBytes: usage(fixture.data), before, after,
    }));
    const count = (view: Page) => view.locator('.session-row--current .session-metadata');
    // One prompt, one progress message per read and the verified answer.
    const label = (TURNS + 2) + ' messages';
    await expect(count(page)).toContainText(label, READY);
    await page.screenshot({ path: info.outputPath('long-audit.png') });
    if (BACKEND === 'legacy-json') {
      // Exercise migration of a nonempty list after closing the measurement window.
      const edited = await page.evaluate(async () => {
        await window.piDesktop.createTask({ title: 'Send the holiday schedule', status: 'todo' });
        return window.piDesktop.createTask({ title: 'Check weekend exception', status: 'in-progress' });
      });
      expect(edited.tasks.slice(-2).map((task) => task.status)).toEqual(['todo', 'in-progress']);
    }
    expect(calls.every((item) => item.hyp3rc0d3 && item.model === 'plain' && !item.child)).toBe(true);
    const transcript = await readFile(saved.sessionFile!, 'utf8');
    const lines = transcript.trim().split('\n').map((line) => JSON.parse(line));
    const receipts = lines.filter((entry) => entry.message?.toolName?.startsWith('persistence_')).map((entry) => entry.message.details);
    expect(receipts).toHaveLength(2);
    expect(receipts.every((details) => JSON.stringify(details).length < 200)).toBe(true);
    await closeOrExplain(application);
    application = undefined;
    const again = await launchProduction(fixture, BACKEND);
    application = again.application;
    await again.page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!);
    const reopened = await again.page.evaluate(() => window.piDesktop.getPersistence());
    expect(reopened).toMatchObject({ id: finished!.id, revision: finished!.revision, status: 'completed' });
    const restoredTiming = await again.page.evaluate(async () => (await window.piDesktop.getRuntimeState()).sessionTiming);
    expect(restoredTiming).toEqual(settled.sessionTiming);
    expect(await readFile(saved.sessionFile!, 'utf8')).toEqual(transcript);
    await expect(count(again.page)).toContainText(label, READY);
    if (clock) {
      const restored = await openActivityClock(again.page);
      await expect(restored).not.toHaveAttribute('data-running', 'true', READY);
      await expect(restored).toHaveAttribute('datetime', duration, READY);
      console.log('LONG_CLOCK', JSON.stringify({
        replyDelayMs: DELAY_MS, atRestMs: settled.sessionTiming!.elapsedMs,
        afterRestartMs: restoredTiming!.elapsedMs, displayed: duration,
      }));
    }
    await again.page.screenshot({ path: info.outputPath('reopened.png') });
    expect(await requestRecords(records)).toEqual(calls);
    if (BACKEND === 'legacy-json') {
      // Only operate on the throwaway profile just created above, after the
      // Electron owner has closed. Never accept paths or plans from arguments.
      const oldTasks = await again.page.evaluate(() => window.piDesktop.getTaskList());
      expect(oldTasks?.tasks.slice(-2).map((task) => task.status)).toEqual(['todo', 'in-progress']);
      await closeOrExplain(application);
      application = undefined;
      const backup = path.join(fixture.root, 'backup');
      const plans = path.join(fixture.root, 'plans');
      await mkdir(backup, { mode: 0o700 });
      await mkdir(plans, { mode: 0o700 });
      const plan = path.join(plans, 'plan.json');
      const { version } = JSON.parse(await readFile('package.json', 'utf8'));
      const migrate = (verb: string, ...args: string[]) => JSON.parse(execFileSync(process.execPath, [
        'dist/cli/main.js', 'migrate', verb, '--desktop', '--source-version', version, '--backup-root', backup, ...args,
      ], {
        encoding: 'utf8', timeout: 90_000,
        env: { ...process.env, FATE_GUI_DATA_DIR: fixture.data, PI_CODING_AGENT_DIR: fixture.agent, PI_OFFLINE: '1' },
      }));
      const preview = migrate('dry-run');
      expect(preview).toMatchObject({ eligible: true, sessions: 1 });
      const prepared = migrate('prepare', '--out-file', plan);
      expect(prepared.sourceDigest).toBe(preview.sourceDigest);
      expect(prepared.planDigest).toMatch(/^[a-f0-9]{64}$/u);
      const result = migrate('apply', '--plan-file', plan, '--plan-digest', prepared.planDigest, '--confirm-apply');
      expect(result).toMatchObject({ status: 'activated', importedSessions: 1, workResumed: false });
      const activated = await launchProduction(fixture, 'auto');
      application = activated.application;
      await activated.page.evaluate((id) => window.piDesktop.switchSession(id), saved.sessionId!);
      const imported = await activated.page.evaluate(() => window.piDesktop.getPersistence());
      expect(imported).toMatchObject({ id: finished!.id, status: 'paused', sessionId: saved.sessionId });
      expect(await activated.page.evaluate(() => window.piDesktop.getRuntimeState())).toMatchObject({ activeSessionRunning: false });
      const tasks = await activated.page.evaluate(() => window.piDesktop.getTaskList());
      expect(tasks?.tasks.map((task) => task.id)).toEqual(oldTasks!.tasks.map((task) => task.id));
      expect(tasks?.tasks.slice(-2)).toMatchObject([
        { title: 'Send the holiday schedule', status: 'todo', verified: false },
        { title: 'Check weekend exception', status: 'blocked', verified: false },
      ]);
      expect(await readFile(saved.sessionFile!, 'utf8')).toEqual(transcript);
      expect(await requestRecords(records)).toEqual(calls);
      await expect(count(activated.page)).toContainText(label, READY);
      await activated.page.screenshot({ path: info.outputPath('imported.png') });
      console.log('LONG_MIGRATION', JSON.stringify({
        version, sourceFiles: preview.sourceFiles, imported: result.importedSessions, resumed: result.workResumed,
        status: imported?.status, taskCount: tasks?.tasks.length, transcriptUnchanged: true,
      }));
    }
  } catch (error) {
    console.error('Persistence requests', (await requestRecords(records)).map(({ tag, tool, reply, results }) => ({ tag, tool, reply: reply.slice(0, 100), last: results?.at(-1)?.text.slice(0, 800) })).slice(-8));
    throw error;
  } finally { await closeSynthetic(application, fixture.root); }
});
