import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { captureWindow, test, type Home } from './homeFixture';

const initialRequest = 'Which hours are listed for Friday?';
const reply = 'Offline reply from Orchard.';
const modelConfig = {
  providers: {
    orchard: {
      baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'offline-qa-example',
      models: [
        { id: 'spring', name: 'Orchard Spring', reasoning: true, contextWindow: 128000, maxTokens: 4000 },
        { id: 'small', name: 'Orchard Small', reasoning: false, contextWindow: 64000, maxTokens: 1000,
          cost: { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 } },
      ],
    },
  },
};

const button = (home: Home, name: string) => home.page.getByRole('button', { name, exact: true });
const modelPath = (home: Home) => path.join(home.root, 'data', 'models.json');
const editor = (home: Home) => home.page.getByRole('textbox', { name: 'Message to Pi', exact: true });

test.describe('startup catalog', () => {
  test.use({ startupCatalog: true });

  test('refreshes an open Home picker without losing the draft, model, or search', async ({ home }, info) => {
    const { app, page } = home;
    const draft = 'Keep this draft while the catalog arrives';
    await editor(home).fill(draft);
    const model = page.getByRole('button', { name: /^Model: / }).first();
    await expect(model).toBeEnabled();
    await model.click();
    const search = page.getByLabel('Filter models by name or provider');
    await search.fill('gpt-6.3-astra');
    await search.press('Enter');
    await expect(button(home, 'Model: GPT-6.3 Astra')).toBeVisible();
    await button(home, 'Model: GPT-6.3 Astra').click();
    await search.fill('Orchard Preview');
    const picker = page.getByRole('dialog', { name: 'Model for the next chat' });
    await expect(picker).toContainText('No matching models');
    await captureWindow(home, info.outputPath('model-discovery-before.png'));
    const calls = await app.evaluateHandle(() => {
      const fixture = (globalThis as typeof globalThis & { testCatalog: { release(): void; calls: string[] } }).testCatalog;
      fixture.release();
      return fixture.calls;
    });
    const cache = path.join(home.root, 'data', 'models-store.json');
    await expect.poll(async () => (await calls.jsonValue()).sort(), { timeout: 5000 }).toEqual(['Pi', 'models.dev', 'public']);
    await expect.poll(async () => readFile(cache, 'utf8').catch(() => '')).toContain('gpt-orchard-preview');
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).modelCatalogRevision)).toBeGreaterThan(0);
    await expect(picker).toContainText('Orchard Preview', { timeout: 5_000 });
    await expect(search).toHaveValue('Orchard Preview');
    await captureWindow(home, info.outputPath('model-discovery-after.png'));
    const index = path.join(home.root, 'data', 'modelsdev-catalog-v1.cache');
    await expect.poll(async () => (await stat(index).catch(() => undefined))?.size ?? 0).toBeGreaterThan(0);
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button(home, 'Model: GPT-6.3 Astra')).toBeVisible();
    await expect(editor(home)).toHaveValue(draft);
    await button(home, 'Model: GPT-6.3 Astra').click();
    await search.fill('Orchard Preview');
    await search.press('Enter');
    await expect(button(home, 'Model: Orchard Preview')).toBeVisible();
  });
});

async function configure(home: Home) {
  await writeFile(modelPath(home), JSON.stringify(modelConfig));
  await home.page.reload();
  await expect(button(home, 'Model: Orchard Spring')).toBeEnabled({ timeout: 20_000 });
}

// The SDK and project activation are real. Replace only the provider's response
// with an in-memory stream. No network destination is reachable from this fixture.
async function installReply(home: Home, responses = [reply], missingReads = 0) {
  return home.app.evaluateHandle((_, { responses, missingReads }) => {
    const calls: string[] = [];
    globalThis.fetch = async (input, request) => {
      const url = typeof input === 'string' ? input : 'url' in input ? input.url : String(input);
      if (url !== 'http://127.0.0.1:1/v1/chat/completions') throw new Error('Offline Home workflow');
      const data = JSON.parse(String(request?.body)) as { model: string };
      const answer = responses[calls.length % responses.length]!;
      calls.push(data.model);
      const chunk = (delta: Record<string, unknown>, reason: string | null = null) =>
        'data: ' + JSON.stringify({
          id: 'chatcmpl-demo', object: 'chat.completion.chunk', created: 1, model: data.model,
          choices: [{ index: 0, delta, finish_reason: reason }],
        }) + '\n\n';
      const stream = calls.length <= missingReads
        ? chunk({ role: 'assistant', tool_calls: [{
          index: 0, id: 'call_' + calls.length, type: 'function',
          function: { name: 'read', arguments: JSON.stringify({ path: 'missing.txt' }) },
        }] }) + chunk({}, 'tool_calls')
        : chunk({ role: 'assistant', content: answer }) + chunk({}, 'stop');
      return new Response(stream + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    return calls;
  }, { responses, missingReads });
}

async function holdReply(home: Home) {
  const gate = await home.app.evaluateHandle(() => {
    const fetch = globalThis.fetch;
    const pending = Promise.withResolvers<void>();
    globalThis.fetch = async (...args) => { await pending.promise; return fetch(...args); };
    return pending;
  });
  return () => gate.evaluate((hold) => hold.resolve());
}

async function checkControlIcons({ page }: Home, labels: string[]) {
  const { fills, offsets } = await page.evaluate(() => {
    const visible = (el: Element) => el.getBoundingClientRect().width && getComputedStyle(el).visibility === 'visible';
    const fills = Array.from(document.querySelectorAll('svg.lucide, svg.subagent-running-dots'))
      .filter(el => visible(el) && [...el.children].some(shape => getComputedStyle(shape).fill !== 'none'))
      .map(el => el.getAttribute('class'));
    const offsets: Record<string, number> = {};
    for (const control of document.querySelectorAll(
      '.sidebar-primary-trigger, .inspector-primary-trigger, .inspector-secondary-trigger, .settings-nav button, .settings-effects label, ' +
      '.execution-folder, .execution-branch, .execution-access, .folder-open, button:has(> .composer-permission-label)',
    )) {
      const icon = control.querySelector('svg');
      if (!icon || !visible(icon)) continue;
      const text = document.createRange();
      text.selectNodeContents(control.querySelector('strong, span') ?? control.lastChild!);
      const label = text.getBoundingClientRect();
      if (!label.width) continue;
      const box = icon.getBoundingClientRect();
      offsets[text.toString()] = (box.top + box.bottom - label.top - label.bottom) / 2;
    }
    return { fills, offsets };
  });
  expect.soft(fills).toEqual([]);
  expect.soft(Object.keys(offsets)).toEqual(expect.arrayContaining(labels));
  expect.soft(Object.entries(offsets).filter(([, delta]) => Math.abs(delta) > 1)).toEqual([]);
}

test('default workspace distinguishes speakers and current choices without colored rules', async ({ home }, info) => {
  const { page, project, app } = home;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, env: home.env });
  git('init', '-q', '-b', 'main');
  const hours = '# Opening hours\n\nMon–Thu  10:00–18:00\nFriday   10:00–17:00\nSaturday 10:00–15:00\n';
  await writeFile(path.join(project, 'hours.md'), hours);
  git('add', 'hours.md');
  git('-c', 'user.name=Store', '-c', 'user.email=store@example.invalid', 'commit', '-qm', 'Add opening hours');
  await writeFile(path.join(project, 'hours.md'), hours.replace('17:00', '18:00'));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 900));
  await configure(home);
  const calls = await installReply(home, [
    'Friday now closes at **18:00** in `hours.md`, one hour later than before. The Saturday hours are unchanged.',
    'The shop is open **10:00–18:00, Monday through Friday**.\n\n1. Combine those days into a single row.\n2. Keep Saturday separate.\n\n- Saturday closes at 15:00.\n- [ ] Review the booking page.',
  ]);
  await expect.soft(page.locator('html')).toHaveAttribute('data-theme', 'graphite', { timeout: 1_000 });
  await expect(page.locator('.execution-home-heading')).toHaveText('Start a new chat');
  await captureWindow(home, info.outputPath('home-workspace.png'));
  await checkControlIcons(home, ['Choose folder', 'Full access']);
  await expect.soft(page.locator('html')).toHaveCSS('--theme-canvas', '#0d0e10', { timeout: 500 });
  await button(home, 'Choose folder').click();
  await expect(button(home, 'Shop Site')).toBeVisible();
  await button(home, 'Access: Full access').click();
  await button(home, 'Read-only').click();
  await editor(home).fill('Review the new Friday hours');
  await captureWindow(home, info.outputPath('home-ready.png'));
  await checkControlIcons(home, ['Shop Site', 'main', 'Read-only']);
  await button(home, 'Send message').click();
  const timeline = page.getByLabel('Conversation timeline');
  await expect(timeline).toContainText('one hour later', { timeout: 30_000 });
  const target = page.locator('.change-row').filter({ hasText: 'hours.md' });
  await target.click();
  await expect(page.locator('.file-preview .modified .monaco-editor')).toBeVisible();
  await page.getByRole('textbox', { name: 'Message Pi', exact: true }).fill('What does that mean for the weekday schedule?\nKeep it short.');
  await button(home, 'Send message').click();
  await expect(timeline).toContainText('single row');
  await expect(timeline.locator('.message-source')).toHaveText(['You', 'Orchard Spring', 'You', 'Orchard Spring']);
  await expect(page.locator('.session-row--current')).toHaveCount(1);
  const checkSessionActivity = async () => {
    const currentRow = page.locator('.session-row--current .session-open');
    await expect(currentRow).toHaveAccessibleName(/main.*4 messages.*updated/u);
    const metadata = currentRow.locator('small');
    await expect(metadata.locator('svg')).toHaveCSS('fill', 'none');
    await expect(metadata.locator('time')).toHaveText(/now|ago/u);
    const position = await metadata.evaluate((element) => {
      const row = element.getBoundingClientRect();
      const icon = element.querySelector('svg')!.getBoundingClientRect();
      const time = element.querySelector('time')!.getBoundingClientRect();
      return {
        centered: Math.abs(icon.y + icon.height / 2 - time.y - time.height / 2) <= 1,
        fits: icon.left >= row.left - 1 && icon.right < time.left && time.right <= row.right + 1,
      };
    });
    expect(position).toEqual({ centered: true, fits: true });
  };
  await checkSessionActivity();
  await page.mouse.move(900, 20);
  await captureWindow(home, info.outputPath('workbench.png'));
  await expect.soft(timeline).not.toContainText('ƒ', { timeout: 500 });
  const schedule = timeline.locator('.chat-message--assistant').last();
  await expect(schedule.locator('ol > li').first()).toHaveCSS('list-style-type', 'decimal');
  await expect(schedule.locator('ul > li').first()).toHaveCSS('list-style-type', 'disc');
  await expect(schedule.locator('li.task-list-item')).toHaveCSS('list-style-type', 'none');
  await expect(schedule.getByRole('checkbox')).not.toBeChecked();
  // A single gradient covers the message, including soft wraps and
  // paragraph gaps. The footer, inline text and individual lines stay clear.
  const checkFades = async () => {
    const messages = await timeline.locator('.chat-message-row > .chat-message').evaluateAll((cards) => cards.map((card) => {
      const fade = getComputedStyle(card, '::before');
      const bounds = card.getBoundingClientRect();
      const body = card.querySelector('.message-plain, .markdown-content')!;
      const hasInnerBackground = [body, ...body.querySelectorAll('span, p, strong')].some(
        (element) => getComputedStyle(element).backgroundImage !== 'none',
      );
      return {
        direction: fade.backgroundImage.split(',')[0],
        accent: fade.getPropertyValue('--message-tint').includes(fade.getPropertyValue('--theme-accent').trim()),
        passive: fade.pointerEvents === 'none',
        fitted: Math.abs(parseFloat(fade.width) - bounds.width - 16) < 1 && Math.abs(parseFloat(fade.height) - bounds.height) < 1,
        multiline: body.getBoundingClientRect().height > parseFloat(getComputedStyle(body).lineHeight) * 1.5,
        hasInnerBackground,
      };
    }));
    expect(messages).toHaveLength(4);
    for (const [index, message] of messages.entries()) {
      expect(message).toMatchObject({
        direction: index % 2 ? 'linear-gradient(to right' : 'linear-gradient(to left',
        accent: true, passive: true, fitted: true, hasInnerBackground: false,
      });
    }
    expect(messages[2]!.multiline).toBe(true);
    expect(messages[3]!.multiline).toBe(true);
  };
  await checkFades();
  const chatInput = page.getByLabel('Message Pi', { exact: true });
  await chatInput.fill('Review this');
  const settledColors = async (node: Element) => {
    // Typing enables Improve and Send. Wait for the color transition on
    // both samples so enabling a button cannot be mistaken for hover.
    const transitions = node.getAnimations().filter((effect) => effect instanceof CSSTransition);
    await Promise.allSettled(transitions.map((effect) => effect.finished));
    const style = getComputedStyle(node);
    return [style.color, style.backgroundColor, style.boxShadow];
  };
  for (const selector of ['.voice-button[data-state]', '.prompt-optimize-button', '.send-button']) {
    const control = page.locator(`.composer ${selector}`);
    await expect(control).toBeEnabled();
    await page.mouse.move(900, 20);
    const normal = await control.evaluate(settledColors);
    await control.hover();
    expect(await control.evaluate(settledColors), selector).toEqual(normal);
  }
  await chatInput.fill('');
  await page.mouse.move(900, 20);
  await checkControlIcons(home, ['Sessions', 'Work', 'Changes', 'Read-only']);
  await expect.soft(timeline.locator('.chat-message--user').first()).toHaveCSS('border-inline-end-width', '0px', { timeout: 500 });
  for (const selector of ['.session-row--current', '.change-row.selected']) {
    await expect.soft(page.locator(selector)).toHaveCSS('box-shadow', 'none', { timeout: 500 });
  }
  await expect.soft(page.locator('.session-row--current .session-current-label svg')).toBeVisible({ timeout: 500 });
  const current = page.locator('.inspector-primary-trigger[aria-current="page"]');
  await expect.soft(current.locator('svg')).toBeVisible({ timeout: 500 });
  await expect(page.locator('.inspector-secondary-trigger[data-state="active"]')).toHaveAccessibleName('Changes');
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settings.getByRole('radio', { name: 'Full' })).toBeVisible();
  await expect(settings).toHaveCSS('opacity', '1');
  await captureWindow(home, info.outputPath('workspace-preferences.png'));
  await checkControlIcons(home, ['General', 'Full', 'Minimal']);
  await expect.soft(settings.locator('.settings-effects label:has(input:checked) .lucide-circle-check')).toBeVisible({ timeout: 500 });
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(2240, 1440);
    window.webContents.setZoomFactor(2);
  });
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(2);
  await expect(current).toBeVisible();
  await checkControlIcons(home, ['Sessions', 'Work', 'Changes']);
  await captureWindow(home, info.outputPath('workbench-zoom.png'));
  await checkFades();
  const separator = page.getByRole('separator', { name: 'Resize sidebar' });
  for (let step = 0; step < 5; step += 1) await separator.press('ArrowLeft');
  await expect(separator).toHaveAttribute('aria-valuenow', '220');
  await checkSessionActivity();
  await page.keyboard.press('ControlOrMeta+,');
  await expect(settings.getByRole('radio', { name: 'Full' })).toBeVisible();
  await expect(settings).toHaveCSS('opacity', '1');
  await checkControlIcons(home, ['General', 'Full', 'Minimal']);
  expect(await calls.jsonValue()).toEqual(['spring', 'spring']);
  await settings.getByRole('checkbox', { name: /^Compact sessions/u }).check();
  await expect(page.locator('html')).toHaveAttribute('data-compact-sessions', 'true');
  await button(home, 'Save changes').click();
  await expect(page.getByText('Settings saved', { exact: true })).toBeVisible();
  await button(home, 'Close settings').click();
  await expect(settings).toBeHidden();
  const active = page.locator('.session-row--current.session-row--preview');
  await expect(active).toBeVisible();
  expect(await active.evaluate((row) => {
    const mark = row.querySelector('.session-current-label svg')!.getBoundingClientRect();
    const text = row.querySelector('.session-preview-title')!.getBoundingClientRect();
    return { width: mark.width, height: mark.height, centered: Math.abs(mark.y + mark.height / 2 - text.y - text.height / 2) <= .5 };
  })).toEqual({ width: 12, height: 12, centered: true });
});

test('returning to a saved session restores an interrupted run and the draft without a provider turn', async ({ home }) => {
  await configure(home);
  const calls = await installReply(home);
  const { page } = home;
  await button(home, 'Choose folder').click();
  await expect(button(home, 'Shop Site')).toBeVisible();
  await editor(home).fill(initialRequest);
  await button(home, 'Send message').click();
  const replyRow = page.locator('.chat-message--assistant');
  await expect(replyRow).toHaveText(reply, { timeout: 30_000 });
  const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await button(home, 'Model and reasoning settings').click();
  const slider = page.getByRole('slider', { name: 'Reasoning level' });
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await page.keyboard.press('Escape');
  const meter = page.locator('.model-pill-effort');
  const release = await holdReply(home);
  try {
    await composer.fill('Review shop hours');
    await composer.press('Enter');
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).streaming)).toBe(true);
    const run = await page.evaluate(() => window.piDesktop.getPersistence());
    await page.evaluate(runId => window.piDesktop.controlPersistence({ action: 'pause', runId }), run!.id);
  } finally { await release(); }
  await expect(meter).toHaveText('Paused');
  await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).activeSessionRunning)).toBe(false);
  await composer.fill('Still drafting this');
  const original = await page.evaluate(() => window.piDesktop.getPersistence());
  await page.keyboard.press('ControlOrMeta+n');
  await editor(home).fill('Where do we list Saturday?');
  await button(home, 'Send message').click();
  await expect(replyRow).toHaveText(reply, { timeout: 30_000 });
  await expect(meter).not.toHaveText('Paused');
  await expect(composer).toHaveValue('');
  const before = await calls.jsonValue();
  await page.locator('.session-open:not([aria-current])').click();
  await expect(composer).toHaveValue('Still drafting this');
  await expect(meter).toHaveText('Paused');
  await expect(page.getByRole('region', { name: 'Task list strip' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Resume|Stop) Persistence$/u })).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({
    id: original!.id, sessionId: original!.sessionId, status: 'paused',
  });
  expect(await calls.jsonValue()).toEqual(before);
});

test('Persistence stays on the effort slider and recovery fits at 200 percent zoom', async ({ home }, info) => {
  await configure(home);
  const { page } = home;
  const calls = await installReply(home);
  await button(home, 'Choose folder').click();
  await editor(home).fill(initialRequest);
  await button(home, 'Model: Orchard Spring').click();
  const slider = page.getByRole('slider', { name: 'Reasoning level' });
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await captureWindow(home, info.outputPath('persistence-effort.png'));
  await page.keyboard.press('Escape');
  await expect(editor(home)).toHaveValue(initialRequest);
  await button(home, 'Send message').click();
  const meter = page.locator('.model-pill-effort');
  await expect(meter).toHaveText('No progress', { timeout: 25_000 });
  await expect(page.locator('.chat-message--assistant')).toHaveText([reply]);
  await expect(page.locator('.interrupted-run')).toHaveCount(0);
  await expect(page.locator('.chat-message--user')).toHaveText([initialRequest]);
  await button(home, 'Model and reasoning settings').click();
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await expect(slider).not.toHaveAttribute('aria-disabled', 'true');
  await expect(slider).toHaveAttribute('aria-description', 'No progress');
  await expect(slider.locator('.effort-pulse')).toHaveCount(0);
  await captureWindow(home, info.outputPath('persistence-interrupted.png'));
  await page.keyboard.press('Escape');
  await expect(button(home, 'Model and reasoning settings')).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await home.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(640, 760);
    window.webContents.setZoomFactor(2);
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(320);
  await expect(page.getByRole('group', { name: 'Persistence', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  const model = button(home, 'Model and reasoning settings');
  await expect(model).toBeInViewport({ ratio: 0.99 });
  await expect(model).toHaveAccessibleDescription(/No progress/u);
  await captureWindow(home, info.outputPath('persistence-zoom.png'));
  await model.press('Enter');
  await expect(slider).toBeInViewport({ ratio: 0.99 });
  await slider.press('ArrowLeft');
  await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ status: 'cancelled' });
  await expect(meter).not.toHaveText('No progress');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await calls.jsonValue()).toHaveLength(4);
});

test('searching for the active session on Home opens it without sending or losing either draft', async ({ home }) => {
  await configure(home);
  const calls = await installReply(home);
  const { page } = home;
  await button(home, 'Choose folder').click();
  await expect(button(home, 'Shop Site')).toBeVisible();
  await editor(home).fill(initialRequest);
  await button(home, 'Send message').click();
  await expect(page.locator('.chat-message--assistant')).toHaveText(reply, { timeout: 30_000 });
  const sessionEditor = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await sessionEditor.fill('Saved work');
  await page.keyboard.press('ControlOrMeta+n');
  await editor(home).fill('Another idea');
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('textbox', { name: 'Search commands and resources' });
  await search.fill('Which hours');
  await expect(page.getByRole('option', { name: /Which hours/u })).toHaveAttribute('aria-selected', 'true');
  await search.press('Enter');
  await expect(search).toBeHidden();
  await expect(sessionEditor).toHaveValue('Saved work');
  await expect(sessionEditor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+n');
  await expect(editor(home)).toHaveValue('Another idea');
  expect(await calls.jsonValue()).toHaveLength(1);
});

test('Home promotes the first request and streamed reply exactly once and keeps them through the next turn', async ({ home }) => {
  await configure(home);
  const calls = await installReply(home);
  const { page } = home;
  await button(home, 'Choose folder').click();
  await expect(button(home, 'Shop Site')).toBeVisible();
  await button(home, 'Access: Full access').click();
  await button(home, 'Read-only').click();
  const pricing = button(home, 'Model pricing');
  await pricing.click();
  const rates = page.getByRole('dialog', { name: 'Model pricing' });
  await expect(rates).toContainText('Charges depend on your provider plan');
  await expect(rates).not.toContainText('$0');
  await page.keyboard.press('Escape');
  await button(home, 'Model: Orchard Spring').click();
  const search = page.getByLabel('Filter models by name or provider');
  await search.fill('small');
  await search.press('Enter');
  await expect(button(home, 'Model: Orchard Small')).toBeVisible();
  await pricing.click();
  await expect(rates).toContainText('List price per million tokens');
  await expect(rates.locator('dd')).toHaveText(['$0.15', '$0.6']);
  await page.keyboard.press('Escape');
  await editor(home).fill(initialRequest);
  // Escape returns keyboard focus to the picker. Its price hint must leave Send clickable.
  await button(home, 'Model: Orchard Small').click();
  await search.press('Escape');
  await expect(button(home, 'Model: Orchard Small')).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  // A visible hint used to consume Escape and leave the picker over the draft.
  await button(home, 'Model: Orchard Small').click();
  await button(home, 'Manage models').hover();
  await expect(page.getByRole('tooltip')).toHaveText('Manage models');
  await page.keyboard.press('Escape');
  await expect(button(home, 'Model: Orchard Small')).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(editor(home)).toHaveValue(initialRequest);
  await button(home, 'Send message').click();
  const timeline = page.getByLabel('Conversation timeline');
  const users = timeline.locator('.chat-message--user');
  const replies = timeline.locator('.chat-message--assistant');
  await expect(replies).toHaveText([reply], { timeout: 30_000 });
  await expect.soft(users).toHaveText([initialRequest]);
  await expect(timeline.locator('.chat-message')).toHaveText([initialRequest, reply]);
  const state = await page.evaluate(() => window.piDesktop.getRuntimeState());
  expect(state.permissionLevel).toBe('read-only');
  expect(state.model?.id).toBe('small');
  expect(state.project?.path).toBe(home.project);
  expect(await calls.jsonValue()).toEqual(['small']);
  expect(await home.prompts.jsonValue()).toMatchObject({ trust: 1, directories: [true] });
  const next = 'What about Saturday?';
  await page.getByRole('textbox', { name: 'Message Pi', exact: true }).fill(next);
  await button(home, 'Send message').click();
  await expect(timeline.locator('.chat-message')).toHaveText([initialRequest, reply, next, reply]);
  expect(await calls.jsonValue()).toEqual(['small', 'small']);
  await expect(page.locator('.session-row .session-open[aria-current="true"], .session-row .session-preview-open[aria-current="true"]')).toHaveCount(1);
  const timestamps = timeline.locator('time.message-time');
  await expect(timestamps).toHaveCount(4);
  await expect(timestamps.first()).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/u);
  expect(await timestamps.first().ariaSnapshot()).toMatch(/\d{4}/u);
  await expect(page.getByText(/System prompt .*tool schemas/u)).toHaveCount(0);
  await expect(page.getByRole('status', { name: 'Pi extension status' })).toHaveCount(0);
  const context = button(home, 'Context breakdown');
  await context.click();
  await expect(page.getByRole('dialog', { name: 'Context breakdown' })).toContainText('tool schemas');
  await page.keyboard.press('Escape');
  await expect(context).toBeFocused();
});

test('hidden models can be enabled in Settings before opening any project', async ({ home }) => {
  await configure(home);
  const { page } = home;
  await editor(home).fill(initialRequest);
  await button(home, 'Settings').click();
  await page.getByRole('tab', { name: 'AI settings' }).click();
  const orchard = page.getByRole('button', { name: /Show or hide Orchard models/iu });
  await orchard.click({ timeout: 6_000 });
  await button(home, 'Disable all').click();
  await page.keyboard.press('Escape');
  await expect(orchard).toBeFocused();
  await expect(page.getByText('All models hidden')).toBeVisible();
  const save = async () => {
    await button(home, 'Save changes').click();
    await expect(page.getByText('Settings saved', { exact: true })).toBeVisible();
    await button(home, 'Close settings').click();
  };
  await save();
  await button(home, 'Enable models').click();
  await expect(page.getByRole('tab', { name: 'AI settings' })).toHaveAttribute('aria-selected', 'true');
  await orchard.click();
  const enable = page.getByRole('checkbox', { name: 'Show Orchard Small in the model picker' });
  await expect(enable).not.toBeChecked();
  await enable.click();
  await page.keyboard.press('Escape');
  await expect(orchard).toBeFocused();
  await save();
  await expect(button(home, 'Model: Orchard Small')).toBeVisible();
  await expect(editor(home)).toHaveValue(initialRequest);
  await button(home, 'Model: Orchard Small').click();
  await expect(page.getByRole('dialog', { name: 'Model for the next chat' })).not.toContainText('Orchard Spring');
  expect(await home.prompts.jsonValue()).toMatchObject({ trust: 0, directories: [] });
});

test('a failed local catalog load offers a retry and keeps the unsent draft', async ({ home }) => {
  await writeFile(modelPath(home), '{');
  await home.page.reload();
  const retry = button(home, 'Retry models');
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await editor(home).fill(initialRequest);
  await expect(home.page.getByRole('alert')).toHaveText('Couldn’t load models.');
  await writeFile(modelPath(home), JSON.stringify(modelConfig));
  await retry.click();
  await expect(button(home, 'Model: Orchard Spring')).toBeVisible();
  await expect(editor(home)).toHaveValue(initialRequest);
  await expect(home.page.getByRole('alert')).toHaveCount(0);
});

test('a checkout changed before Send clears the stale target and keeps a recoverable draft', async ({ home }) => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: home.project, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=Local QA', '-c', 'user.email=qa@localhost', 'commit', '-qm', 'Fixture', '--allow-empty');
  await configure(home);
  const calls = await installReply(home);
  await button(home, 'Choose folder').click();
  await expect(button(home, 'Branch: main')).toBeVisible();
  await editor(home).fill(initialRequest);
  git('switch', '-qc', 'holiday');
  await editor(home).press('Enter');
  await expect(home.page.getByRole('alert')).toContainText(/checkout changed/iu);
  await expect(button(home, 'Choose folder')).toBeEnabled();
  await expect(button(home, 'Send message')).toHaveCount(0);
  await expect(editor(home)).toHaveValue(initialRequest);
  expect(await calls.jsonValue()).toEqual([]);
  expect(await home.prompts.jsonValue()).toMatchObject({ trust: 0 });
  await button(home, 'Choose folder').click();
  await expect(button(home, 'Branch: holiday')).toBeVisible();
  await expect(button(home, 'Send message')).toBeEnabled();
  expect(git('branch', '--show-current')).toBe('holiday');
  expect(await calls.jsonValue()).toEqual([]);
});

test('cancelling native trust keeps the chosen permission, folder and draft without calling the provider', async ({ home }) => {
  await configure(home);
  const calls = await installReply(home);
  const confirmations = await home.app.evaluateHandle(({ dialog }) => {
    const requests: Electron.MessageBoxOptions[] = [];
    dialog.showMessageBox = async (_owner: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
      if (options) requests.push(options);
      return { response: options?.cancelId ?? 1, checkboxChecked: false };
    };
    return requests;
  });
  await button(home, 'Choose folder').click();
  await expect(button(home, 'Shop Site')).toBeVisible();
  await button(home, 'Access: Full access').click();
  await button(home, 'Edit files').click();
  await editor(home).fill(initialRequest);
  await editor(home).press('Enter');
  await expect(home.page.getByRole('alert')).toContainText('trusted');
  await expect(editor(home)).toHaveValue(initialRequest);
  await expect(button(home, 'Access: Edit files')).toBeEnabled();
  await expect(button(home, 'Shop Site')).toBeEnabled();
  expect(await calls.jsonValue()).toEqual([]);
  const prompts = await confirmations.jsonValue();
  expect(prompts).toEqual([expect.objectContaining({ buttons: ['Trust and start chat', 'Cancel'], defaultId: 1, cancelId: 1 })]);
  expect(prompts[0]?.detail).toContain(home.project);
  expect(prompts[0]?.detail).toContain('Edit files');
  expect((await home.page.evaluate(() => window.piDesktop.getRuntimeState())).project).toBeNull();
});

test('find in chat reaches a saved message across 5000 entries without touching the draft or sending', async ({ home }, info) => {
  const { page, project, root } = home;
  await configure(home);
  const calls = await installReply(home);
  const id = randomUUID();
  const folder = path.join(root, 'agent', 'sessions', '--' + project.replace(/^[/\\]/u, '').replace(/[/\\:]/gu, '-') + '--');
  await mkdir(folder, { recursive: true });
  const start = Date.now() - 50_000_000;
  const stamp = new Date(start).toISOString();
  const rows = [JSON.stringify({ type: 'session', version: 3, id, cwd: project, timestamp: stamp })];
  for (let index = 0; index < 5_000; index++) {
    const time = start + index * 9_000;
    const text = index === 0 ? 'Winter shop hours archive' : index === 435 ? 'Rosemary crosscheck for Friday'
      : index === 3468 ? 'Rosemary crosscheck for Sunday' : index === 2580
        ? Array.from({ length: 170 }, (_, i) => i === 149 ? 'Lakeview annex' : 'Hours for store ' + (i + 1)).join('\n')
        : 'Shop report #' + (index + 1);
    const key = (n: number) => (0x14570000 + n).toString(16);
    const content = [{ type: 'text', text }];
    const message = index % 2 ? { role: 'assistant', timestamp: time, content, api: 'openai-completions', provider: 'orchard',
      model: 'spring', stopReason: 'stop', usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } : { role: 'user', timestamp: time, content };
    rows.push(JSON.stringify({ type: 'message', id: key(index), parentId: index ? key(index - 1) : null,
      timestamp: new Date(time).toISOString(), message }));
  }
  await writeFile(path.join(folder, stamp.replace(/[:.]/gu, '-') + '_' + id + '.jsonl'), rows.join('\n') + '\n');
  await button(home, 'Open project').click();
  await page.locator('.session-open').filter({ hasText: 'Winter shop' }).click();
  await expect(page.getByText('Shop report #5000', { exact: true })).toBeInViewport();
  await expect(page.locator('.conversation')).toHaveAttribute('data-entry-count', '5000');
  const draft = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await draft.fill('Keep this pending question');
  const overlap = () => page.evaluate(() => {
    const composer = document.querySelector('.welcome--conversation .composer-wrap')!.getBoundingClientRect();
    const thread = document.querySelector('.conversation-virtuoso')!.getBoundingClientRect();
    return Math.round(thread.bottom - composer.top);
  });
  await expect.poll(overlap).toBeGreaterThan(50);
  await expect.poll(() => page.getByText('Shop report #5000', { exact: true }).evaluate(row =>
    row.getBoundingClientRect().bottom <= document.querySelector('.welcome--conversation .composer-wrap')!.getBoundingClientRect().top)).toBe(true);
  const wheel = page.getByRole('scrollbar', { name: 'Conversation scroll position' });
  await expect(wheel).toHaveAttribute('aria-roledescription', 'Prompt wheel');
  await expect(wheel).toHaveAttribute('aria-valuetext', /Shop report #4999/u);
  const position = async () => Number(await wheel.getAttribute('aria-valuenow'));
  const last = await position();
  expect(last).toBeGreaterThan(15);
  expect(await wheel.locator('.prompt-wheel-mark').count()).toBeLessThanOrEqual(17);
  await wheel.press('PageUp');
  await expect.poll(position).toBe(last - 5);
  await expect(wheel.locator('.prompt-wheel-preview')).toContainText('Shop report #4989');
  await expect(page.getByText('Shop report #4989', { exact: true })).toBeInViewport();
  await wheel.press('ArrowUp');
  await expect.poll(position).toBe(last - 6);
  await wheel.press('End');
  await wheel.press('PageUp');
  await wheel.press('ArrowUp');
  await expect.poll(position).toBe(last - 6);
  await expect(page.getByText('Shop report #4987', { exact: true })).toBeInViewport();
  await wheel.press('Escape');
  await expect(wheel.locator('.prompt-wheel-preview')).toHaveCount(0);
  const center = async () => {
    const rect = (await wheel.boundingBox())!;
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  };
  const at = await center();
  const previous = wheel.locator('.prompt-wheel-mark:has(+ [data-active])');
  const tick = (await previous.boundingBox())!;
  await page.mouse.move(at.x, tick.y + tick.height / 2);
  await expect(wheel.locator('.prompt-wheel-preview')).toContainText('Shop report #4985');
  await captureWindow(home, info.outputPath('prompt-wheel.png'));
  await page.mouse.click(at.x, tick.y + tick.height / 2);
  await expect.poll(position).toBe(last - 7);
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, -100);
  await expect.poll(position).toBeLessThan(last - 7);
  const beforeDrag = await position();
  await page.mouse.down();
  await page.mouse.move(at.x, at.y - 52, { steps: 6 });
  await page.mouse.up();
  await expect.poll(position).toBeGreaterThan(beforeDrag);
  await page.mouse.move(at.x + 100, at.y);
  await expect(wheel.locator('.prompt-wheel-preview')).toHaveCount(0);
  await wheel.press('End');
  await expect(page.getByText('Shop report #5000', { exact: true })).toBeInViewport();
  await expect.poll(position).toBe(last);
  const top = () => page.locator('.conversation-virtuoso').evaluate(element => element.scrollTop);
  const bottom = await top();
  await wheel.press('ArrowUp');
  await expect.poll(position).toBe(last - 1);
  await expect(wheel.locator('.prompt-wheel-preview')).toContainText('Shop report #4997');
  await expect(page.getByText('Shop report #4997', { exact: true })).toBeInViewport();
  await expect.poll(top).toBeLessThan(bottom - 4);
  await wheel.press('End');
  await expect.poll(position).toBe(last);
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, process.platform === 'darwin' ? -45 : -100);
  await expect.poll(position).toBe(last - 1);
  await expect.poll(top).toBeLessThan(bottom - 4);
  await wheel.press('End');
  await expect.poll(position).toBe(last);
  expect(await page.locator('.timeline-row').count()).toBeLessThan(150);
  await expect(draft).toHaveValue('Keep this pending question');
  await draft.press('ControlOrMeta+f');
  const find = page.getByRole('searchbox', { name: 'Find in chat' });
  await expect(find).toBeFocused({ timeout: 1_800 });
  await find.fill('rosemary');
  const match = page.locator('.timeline-row[data-find-match]');
  await expect(match).toContainText('Rosemary crosscheck for Friday');
  await expect(match).toBeInViewport({ ratio: 0.9 });
  await expect(page.locator('.chat-find')).toContainText('1/2');
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('fate-chat-match')?.size)).toBe(1);
  await find.press('Enter');
  await expect(match).toContainText('Rosemary crosscheck for Sunday');
  await expect(match).toBeInViewport({ ratio: 0.9 });
  await page.screenshot({ path: info.outputPath('find-chat.png') });
  await find.press('Shift+Enter');
  await expect(match).toContainText('Rosemary crosscheck for Friday');
  await find.press('Escape');
  await expect(find).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Keep this pending question');
  await draft.press('ControlOrMeta+k');
  await page.getByLabel('Search commands and resources').fill('Find in chat');
  await page.getByRole('option', { name: 'Find in chat' }).click();
  await expect(find).toBeFocused();
  await find.fill('winter shop hours');
  await expect(match).toHaveCount(0);
  await page.getByRole('button', { name: /Search earlier messages/ }).click();
  await expect(match).toContainText('Winter shop hours archive');
  await expect(match).toBeInViewport({ ratio: 0.9 });
  await expect(page.getByRole('button', { name: /Search earlier messages/ })).toHaveCount(0);
  expect(await page.locator('.timeline-row').count()).toBeLessThan(150);
  const scale = (factor: number) => home.app.evaluate(({ BrowserWindow }, zoom) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setSize(zoom === 1 ? 1280 : 640, zoom === 1 ? 760 : 684);
    win.webContents.setZoomFactor(zoom);
  }, factor);
  await scale(2);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(320);
  // A jump using an estimated height used to evict the match. Some platforms
  // recovered a few frames later, so checking only the final position missed it.
  const retained = await page.evaluateHandle(() => {
    const thread = document.querySelector('.conversation-virtuoso')!;
    const selector = '.timeline-row[data-find-match]';
    let first: Element | null = null;
    const observer = new MutationObserver(() => {
      const row = thread.querySelector(selector);
      if (row?.textContent?.includes('Lakeview annex')) {
        first = row;
        observer.disconnect();
      }
    });
    observer.observe(thread, { childList: true, subtree: true, attributeFilter: ['data-find-match'] });
    return () => first !== null && first === thread.querySelector(selector);
  });
  await find.fill('lakeview');
  await expect(match).toContainText('Lakeview annex');
  const visible = () => page.evaluate(() => {
    const start = CSS.highlights.get('fate-chat-match')?.values().next().value;
    const target = start instanceof Range && start.getBoundingClientRect();
    const thread = document.querySelector('.conversation-virtuoso')!.getBoundingClientRect();
    const composer = document.querySelector('.welcome--conversation .composer-wrap')!.getBoundingClientRect();
    return !!target && target.top >= thread.top && target.bottom <= Math.min(composer.top, thread.bottom)
      && target.left >= thread.left && target.right <= thread.right;
  });
  await expect.poll(visible, { timeout: 2_500 }).toBe(true);
  await expect.poll(overlap).toBeGreaterThan(50);
  await expect(button(home, 'Close find')).toBeInViewport({ ratio: 0.99 });
  await captureWindow(home, info.outputPath('find-chat-zoom.png'));
  expect(await retained.evaluate(check => check())).toBe(true);
  await retained.dispose();
  await find.focus();
  await find.press('ControlOrMeta+b');
  const nav = page.getByRole('dialog', { name: 'Navigation' });
  await expect(nav).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(nav.getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(nav).not.toBeVisible();
  await expect(find).toBeFocused({ timeout: 1_500 });
  await expect(find).toHaveValue('lakeview');
  await find.press('Escape');
  await expect(draft).toBeFocused();
  await draft.press('ControlOrMeta+f');
  await expect(find).toBeFocused();
  await scale(1);
  await find.fill('No such message');
  await expect(match).toHaveCount(0);
  await expect(page.locator('.chat-find')).toContainText('No matches');
  await find.press('ControlOrMeta+n');
  await expect(find).toHaveCount(0);
  await expect(editor(home)).toBeFocused();
  await page.locator('.session-open').filter({ hasText: 'Winter shop' }).click();
  await expect(find).toHaveCount(0);
  await expect(draft).toHaveValue('Keep this pending question');
  expect(await calls.jsonValue()).toEqual([]);
});

test('preferences and palette respect the same available reasoning levels as the model picker', async ({ home }) => {
  await configure(home);
  const { page } = home;
  const calls = await installReply(home);
  const combo = (name: string) => page.getByRole('combobox', { name, exact: true });
  const option = (name: string) => page.getByRole('option', { name, exact: true });
  const level = combo('Default thinking level');
  for (const stage of ['Home', 'Session']) {
    if (stage === 'Session') {
      await button(home, 'Choose folder').click();
      await editor(home).fill(initialRequest);
      await button(home, 'Send message').click();
      await expect(page.locator('.chat-message--assistant')).toHaveText(reply, { timeout: 30_000 });
      await button(home, 'Open command palette').click();
      await page.getByLabel('Search commands and resources').fill('Thinking level');
      await expect(option('Thinking level: high')).toBeEnabled();
      await expect.soft(option('Thinking level: max')).toHaveCount(0, { timeout: 800 });
      await page.keyboard.press('Escape');
    }
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('tab', { name: 'AI settings' }).click();
    await combo('Default provider').click();
    await page.getByRole('option', { name: /orchard/i }).first().click();
    const model = combo('Default model');
    await model.click();
    await expect(option('Orchard Spring')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(model).toBeFocused();
    await expect(level).toBeVisible();
    await model.click();
    await option('Orchard Spring').click();
    await level.click();
    await expect(option('High')).toBeVisible();
    await expect.soft(option('Max')).toHaveCount(0, { timeout: 800 });
    await option('High').click();
    await model.click();
    await option('Orchard Small').click();
    await expect.soft(level).toBeDisabled({ timeout: 800 });
    await expect.soft(level).toContainText('Off', { timeout: 800 });
    await model.click();
    await option('Orchard Spring').click();
    await expect(level).toContainText('High');
    await page.keyboard.press('Escape');
    await expect(level).toHaveCount(0);
  }
  expect(await calls.jsonValue()).toEqual(['spring']);
});

test('Persistence has no extra setup or per-run form in AI settings', async ({ home }) => {
  await configure(home);
  const { page } = home;
  await editor(home).fill(initialRequest);
  await button(home, 'Settings').click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'AI settings' }).click();
  await expect(settings.getByRole('combobox', { name: /^Persistence/ })).toHaveCount(0);
  await button(home, 'Close settings').click();
  await expect(editor(home)).toHaveValue(initialRequest);
});

for (const persistent of [true, false]) {
  const scenario = persistent ? 'Persistence stops three identical tool failures' : 'ordinary chats can recover from tool failures';
  test(scenario + ' on the first Home turn', async ({ home }) => {
    const { page } = home;
    await configure(home);
    // The provider asks Pi to read a nonexistent file up to five times,
    // with a new call ID each time, then finishes even if the guard fails.
    const calls = await installReply(home, ['No such file.'], 5);
    if (persistent) {
      await button(home, 'Model: Orchard Spring').click();
      await page.getByRole('slider', { name: 'Reasoning level' }).press('End');
      await page.keyboard.press('Escape');
    }
    await button(home, 'Choose folder').click();
    await editor(home).fill('Check missing.txt. Do not retry endlessly.');
    await button(home, 'Send message').click();
    if (persistent) {
      await expect(page.locator('.model-pill-effort')).toHaveText('Tool failed', { timeout: 25_000 });
      await expect(page.locator('.interrupted-run')).toHaveCount(0);
      expect(await page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ status: 'blocked' });
    } else {
      await expect(page.locator('.chat-message--assistant').last()).toContainText('No such file.', { timeout: 25_000 });
      await expect(page.locator('.interrupted-run')).toHaveCount(0);
    }
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).activeSessionRunning)).toBe(false);
    expect(await calls.jsonValue()).toHaveLength(persistent ? 3 : 6);
    await expect(page.locator('.chat-message--user')).toHaveCount(1);
  });
}

test('Persistence starts from Home, stops stalled work and accepts a fresh max-effort brief in chat', async ({ home }, info) => {
  const { page } = home;
  expect((await stat(path.join(home.root, 'data', 'durable', 'v1', 'state.sqlite'))).size).toBeGreaterThan(0);
  const extended = structuredClone(modelConfig);
  Object.assign(extended.providers.orchard.models[0]!, { thinkingLevelMap: { off: null, xhigh: 'xhigh', max: 'max' } });
  await writeFile(modelPath(home), JSON.stringify(extended));
  await page.reload();
  await expect(button(home, 'Model: Orchard Spring')).toBeEnabled({ timeout: 20_000 });
  const calls = await installReply(home);
  const slider = page.getByRole('slider', { name: 'Reasoning level' });
  await button(home, 'Model: Orchard Spring').click();
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await slider.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Max');
  await slider.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', 'X High');
  await slider.press('End');
  await page.getByRole('button', { name: /Orchard Small orchard/ }).click();
  await expect(button(home, 'Model: Orchard Small')).toContainText('Persistence');
  await button(home, 'Choose folder').click();
  await editor(home).fill(initialRequest);
  await button(home, 'Send message').click();
  await expect(page.locator('.model-pill-effort')).toHaveText('No progress', { timeout: 20_000 });
  await expect(page.locator('.interrupted-run')).toHaveCount(0);
  expect(await calls.jsonValue()).toEqual(['small', 'small', 'small', 'small']);
  await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState())).toMatchObject({
    activeSessionRunning: false, thinkingLevel: 'off', model: { id: 'small' },
  });
  const first = await page.evaluate(() => window.piDesktop.getPersistence());
  expect(first).toMatchObject({ status: 'blocked' });
  await expect(page.locator('.chat-message--user')).toHaveText([initialRequest]);
  await button(home, 'Model and reasoning settings').click();
  await slider.press('Home');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ status: 'cancelled' });
  const release = await holdReply(home);
  await page.evaluate(() => window.piDesktop.setModel('orchard', 'spring'));
  await button(home, 'Model and reasoning settings').click();
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await page.keyboard.press('Escape');
  const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  const task = 'Verify the posted hours again.';
  await composer.fill(task);
  await composer.press('Enter');
  await expect(button(home, 'Stop Persistence')).toBeVisible();
  await expect(page.locator('.chat-message--user')).toHaveText([initialRequest, task]);
  await button(home, 'Run').click();
  await page.getByRole('tab', { name: 'Activity', exact: true }).click();
  const clock = page.getByRole('timer', { name: 'Active session time' });
  await expect(clock).toHaveAttribute('data-running', 'true');
  const elapsed = await clock.textContent();
  await expect(clock).not.toHaveText(elapsed!);
  await expect(page.getByText('Live events stay in memory.', { exact: false })).not.toBeVisible();
  await captureWindow(home, info.outputPath('activity-running.png'));
  await page.getByRole('button', { name: 'Activity sources' }).click();
  await expect(page.getByText('Live events stay in memory.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Activity sources' }).click();
  try { await button(home, 'Stop Persistence').click(); }
  finally { await release(); }
  await expect.poll(() => page.evaluate(() => window.piDesktop.getPersistence())).toMatchObject({ status: 'cancelled' });
  await expect(clock).not.toHaveAttribute('data-running', 'true');
  await expect.poll(() => page.evaluate(() => window.piDesktop.getRuntimeState())).toMatchObject({
    activeSessionRunning: false, thinkingLevel: 'max', model: { id: 'spring' },
  });
  const second = await page.evaluate(() => window.piDesktop.getPersistence());
  expect(second).toMatchObject({ status: 'cancelled' });
  expect(second?.id).not.toBe(first?.id);
  expect(await calls.jsonValue()).toEqual(['small', 'small', 'small', 'small', 'spring']);
  await expect(page.locator('.chat-message--user')).toHaveText([initialRequest, task]);
});

test('the reasoning slider supports consecutive keys and retains a choice across models without reasoning', async ({ home }) => {
  await configure(home);
  const { page } = home;
  const calls = await installReply(home);
  const spring = button(home, 'Model: Orchard Spring');
  const small = button(home, 'Model: Orchard Small');
  const slider = page.getByRole('slider', { name: 'Reasoning level' });
  const search = page.getByLabel('Filter models by name or provider');
  await editor(home).fill('Keep this draft');
  await spring.click();
  await slider.focus();
  await expect(slider).toHaveAttribute('aria-valuemax', '5');
  // This fixture exposes High followed by the application-level Persistence mode.
  const rail = slider.locator('.effort-slider-rail');
  const box = (await rail.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, y, { steps: 5 });
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await page.mouse.up();
  await expect(slider).not.toHaveAttribute('data-dragging', 'true');
  await expect(spring).toContainText('Persistence');
  await page.keyboard.press('Home');
  await expect(slider).toBeFocused({ timeout: 1800 });
  await expect(slider).toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Low');
  await page.keyboard.press('Escape');
  await expect(spring).toBeFocused();
  await expect(spring).toContainText('Low');
  await spring.click();
  await search.fill('small');
  await search.press('Enter');
  await small.click();
  await expect(slider).toHaveAttribute('aria-valuetext', 'Off');
  await expect(slider).toHaveAttribute('aria-valuemax', '1');
  await search.fill('spring');
  await search.press('Enter');
  await expect(spring).toContainText('Low');
  await expect(editor(home)).toHaveValue('Keep this draft');
  expect(await calls.jsonValue()).toEqual([]);
  await button(home, 'Choose folder').click();
  await button(home, 'Send message').click();
  await expect(page.locator('.chat-message--assistant')).toHaveText(reply, { timeout: 30_000 });
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).thinkingLevel).toBe('low');
  await button(home, 'Model and reasoning settings').click();
  await expect(slider).toHaveAttribute('aria-valuemax', '5');
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await slider.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', 'High');
  await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).pendingThinkingLevel)).toBe('high');
  const modelList = page.getByRole('combobox', { name: 'Model', exact: true });
  await modelList.click();
  await search.fill('small');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await search.press('Escape');
  await expect(modelList).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button(home, 'Model and reasoning settings')).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});
