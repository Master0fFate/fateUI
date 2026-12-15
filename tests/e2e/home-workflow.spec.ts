import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type Home } from './homeFixture';

const draft = 'Change my opening hours';
const homeEditor = (page: Page) => page.getByRole('textbox', { name: 'Message to Pi', exact: true });
const providers = (page: Page) => page.getByRole('dialog', { name: 'Connect a provider' });

async function paletteLogin(page: Page) {
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('textbox', { name: 'Search commands and resources' });
  await search.fill('/login');
  await expect(page.getByRole('option', { name: /^\/login\b/u })).toHaveAttribute('aria-selected', 'true');
  await search.press('Enter');
  await expect(search).toBeHidden();
}

async function openProject({ page, project }: Home) {
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).project?.path)).toBe(project);
  const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await expect(composer).toBeEnabled();
  return composer;
}

async function expectNoSession({ page, prompts }: Home, directories: boolean[]) {
  expect(await prompts.jsonValue()).toMatchObject({ directories, trust: 0 });
  expect(await page.evaluate(() => window.piDesktop.getRuntimeState())).toMatchObject({
    project: null, sessionId: null, messages: [], streaming: false,
  });
}

for (const input of ['click', 'Enter']) {
  test(`Home setup via ${input} chooses a folder then requests a provider without starting a chat`, async ({ home }) => {
    const { page, prompts } = home;
    const editor = homeEditor(page);
    const advance = async (label: string) => {
      if (input === 'Enter') return editor.press('Enter');
      const action = page.getByRole('button', { name: label, exact: true });
      await expect(action).toBeEnabled();
      await action.click();
    };
    await expect(page.getByRole('button', { name: 'Connect provider', exact: true })).toBeVisible();
    await editor.fill(draft);
    // A folder from the native dialog must never paint alongside the old
    // disabled action. A fast second Enter would otherwise be lost.
    const firstStep = await page.evaluateHandle(() => {
      const state: { disabled?: boolean; action?: string | null } = {};
      const events = new MutationObserver(() => {
        if (!document.querySelector('.execution-folder[aria-label="Shop Site"]')) return;
        const action = document.querySelector<HTMLButtonElement>('.execution-send');
        if (!action) return;
        state.disabled = action.disabled;
        state.action = action.getAttribute('aria-label');
        events.disconnect();
      });
      events.observe(document.body, { childList: true, subtree: true, characterData: true });
      return state;
    });
    await advance('Choose folder to continue');
    await expect.poll(() => prompts.jsonValue()).toMatchObject({ directories: [true], trust: 0 });
    const selected = page.getByRole('button', { name: 'Shop Site', exact: true });
    await expect(selected).toBeVisible();
    await expect(editor).toHaveValue(draft);
    expect(await firstStep.jsonValue()).toEqual({ disabled: false, action: 'Connect provider to continue' });
    await advance('Connect provider to continue');
    await expect(providers(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(providers(page)).toBeHidden();
    await expect(editor).toHaveValue(draft);
    await expect(selected).toBeVisible();
    await expectNoSession(home, [true]);
  });
}

test('zoom to 320 CSS pixels preserves keyboard controls, drawers, draft and desktop layout', async ({ home }) => {
  const { page, app } = home;
  const zoom = (factor: number) => app.evaluate(({ BrowserWindow }, scale) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(640, 760);
    window.webContents.setZoomFactor(scale);
  }, factor);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const editor = homeEditor(page);
  await editor.fill(draft);
  await zoom(2);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(320);
  await button('Expand sidebar').click();
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button('Expand sidebar')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+n');
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeHidden();
  await expect(editor).toBeFocused();
  await page.keyboard.type('!');
  await expect(editor).toHaveValue(draft + '!');
  await editor.press('Backspace');
  await button('Settings').click();
  await page.getByRole('tab', { name: 'General' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('tab', { name: 'Skins' })).toBeFocused();
  await expect(button('Save changes')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveValue(draft);
  await button('Open project').click();
  await expect(page.getByRole('textbox', { name: 'Message Pi', exact: true })).toBeVisible();
  await button('Open inspector').click();
  await expect(page.getByRole('dialog', { name: 'Inspector' })).toBeVisible();
  await button('Close inspector').click();
  await expect(button('Open inspector')).toBeFocused();
  await expect.poll(() => page.locator('.app-shell').evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await zoom(1);
  await expect(button('Expand sidebar')).toBeInViewport();
  await expect(button('Collapse inspector')).toBeInViewport();
  await expect.poll(() => page.locator('.workspace').evaluate((node) => node.clientWidth)).toBeGreaterThanOrEqual(360);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 760));
  await expect(button('Collapse sidebar')).toBeInViewport();
  await expect(button('Collapse inspector')).toBeInViewport();
  await page.keyboard.press('ControlOrMeta+n');
  await expect(editor).toHaveValue(draft);
  await expect(editor).toBeFocused();
  await button('Collapse sidebar').focus();
  await page.keyboard.press('ControlOrMeta+n');
  await expect(editor).toBeFocused();
  await page.keyboard.type(' tomorrow');
  await expect(editor).toHaveValue(draft + ' tomorrow');
});

test('one Escape dismisses the navigation drawer with a keyboard tooltip open', async ({ home }) => {
  const { page, app } = home;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(640, 760));
  const trigger = page.getByRole('button', { name: 'Expand sidebar' });
  await expect(trigger).toBeVisible();
  await page.keyboard.press('ControlOrMeta+b');
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(drawer.getByRole('button', { name: 'Settings' })).toBeFocused();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('switching between a local session and Home preserves both drafts', async ({ home }) => {
  const { page } = home;
  const composer = await openProject(home);
  const sessionNote = 'Continue in the existing project';
  await composer.fill(sessionNote);
  await page.keyboard.press('ControlOrMeta+n');
  const editor = homeEditor(page);
  await expect(editor).toHaveValue('');
  await editor.fill(draft);
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('textbox', { name: 'Search commands and resources' });
  await search.fill('manual terminal');
  await search.press('Enter');
  await expect(composer).toHaveValue(sessionNote);
  await page.keyboard.press('ControlOrMeta+n');
  await expect(editor).toHaveValue(draft);
});

test('opening a project by shortcut takes the first keystroke into the composer', async ({ home }) => {
  const { page } = home;
  await page.keyboard.press('ControlOrMeta+o');
  const composer = page.getByRole('textbox', { name: 'Message Pi', exact: true });
  await expect(composer).toBeEnabled();
  await expect(composer).toBeFocused();
  await page.keyboard.type('Check my site');
  await expect(composer).toHaveValue('Check my site');
});

test('provider search takes keyboard focus inside Settings and one Escape returns it', async ({ home }) => {
  const { page } = home;
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('tab', { name: 'AI settings', exact: true }).click();
  const add = page.getByRole('button', { name: 'Add provider', exact: true });
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const search = page.getByRole('textbox', { name: 'Search providers' });
  // The empty search exercises Escape as soon as the portal has focus,
  // while the parent dialog can still own the previous keyboard listener.
  for (const query of ['Anthropic', 'OpenAI', '']) {
    if (query === 'OpenAI') await add.click();
    else await add.press('Enter');
    if (query) {
      await expect(search).toBeFocused();
      await page.keyboard.type(query);
      await expect(search).toHaveValue(query);
    } else {
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search providers');
    }
    await page.keyboard.press('Escape');
    await expect(providers(page)).toBeHidden();
    await expect(settings).toBeVisible();
    await expect(add).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
});

test('cancelling Open project on Home does not reveal the previously active project', async ({ home }) => {
  const { page, prompts } = home;
  await openProject(home);
  await page.keyboard.press('ControlOrMeta+n');
  await homeEditor(page).fill(draft);
  const open = page.getByRole('button', { name: 'Open project', exact: true });
  await prompts.evaluate((calls) => { calls.cancelNext = true; });
  await open.click();
  await expect.poll(() => prompts.jsonValue()).toMatchObject({ directories: [true, true], trust: 1 });
  await expect(open).toBeEnabled();
  await expect(homeEditor(page)).toHaveValue(draft);
  // Explicitly re-opening the same project is different from cancellation.
  await open.click();
  await expect(page.getByRole('textbox', { name: 'Message Pi', exact: true })).toBeVisible();
});

test('new chat keeps a staged folder and never targets hidden session commands', async ({ home }) => {
  const { page, root, app } = home;
  await openProject(home);
  const other = path.join(root, 'Other Site');
  await mkdir(other);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, other);
  await page.keyboard.press('ControlOrMeta+n');
  const editor = homeEditor(page);
  await editor.fill(draft);
  await page.getByRole('button', { name: 'Shop Site', exact: true }).click();
  await page.getByRole('button', { name: /Choose a folder/u }).click();
  const selected = page.getByRole('button', { name: 'Other Site', exact: true });
  await expect(selected).toBeVisible();
  await page.getByRole('button', { name: 'Access: Full access' }).click();
  await page.getByRole('button', { name: 'Read-only', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+n');
  await expect(selected).toBeVisible();
  await expect(page.getByRole('button', { name: 'Access: Read-only' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('textbox', { name: 'Search commands and resources' });
  for (const command of ['Git pull', 'Git push', 'Export session', 'Thinking level: high']) {
    await search.fill(command);
    await expect(page.getByRole('option', { name: command, exact: true })).toHaveCount(0);
  }
  await search.press('Escape');
  await expect(editor).toHaveValue(draft);
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).project?.path).toBe(home.project);
});

test('Home keyboard and palette actions reveal the intended input or workspace', async ({ home }) => {
  const { page } = home;
  const editor = homeEditor(page);
  await page.getByRole('button', { name: 'Choose folder', exact: true }).focus();
  await page.keyboard.press('ControlOrMeta+l');
  await expect(editor).toBeFocused();
  await openProject(home);
  await page.keyboard.press('ControlOrMeta+n');
  await editor.fill(draft);
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('textbox', { name: 'Search commands and resources' });
  await search.fill('manual terminal');
  await search.press('Enter');
  await expect(page.getByRole('region', { name: 'Manual integrated terminal' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+n');
  await expect(editor).toHaveValue(draft);
});

test('Enter in a trusted project without models opens setup and keeps the unsent draft', async ({ home }) => {
  const { page, project, prompts } = home;
  const composer = await openProject(home);
  const before = await page.evaluate(() => window.piDesktop.getRuntimeState());
  expect(before).toMatchObject({ status: 'auth-required', project: { path: project, trusted: true }, models: [], messages: [], streaming: false });
  await composer.fill(draft);
  await composer.press('Enter');
  await expect(providers(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(providers(page)).toBeHidden();
  await expect(composer).toHaveValue(draft);
  const after = await page.evaluate(() => window.piDesktop.getRuntimeState());
  expect(after).toMatchObject({ status: 'auth-required', sessionId: before.sessionId, messages: [], streaming: false });
  expect(after.queue).toEqual(before.queue);
  expect(await prompts.jsonValue()).toMatchObject({ directories: [true], trust: 1 });
});

test('typing /login on Home works before folder setup and leaves the next project empty', async ({ home }) => {
  const { page } = home;
  const editor = homeEditor(page);
  await editor.fill('/login');
  await editor.press('Enter');
  await expect(providers(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(providers(page)).toBeHidden();
  await expect(editor).toHaveValue('');
  await expectNoSession(home, []);
  const composer = await openProject(home);
  await expect(composer).toHaveValue('');
});

test('Home rejects chat commands before folder setup without forwarding them to a project', async ({ home }) => {
  const { page } = home;
  const editor = homeEditor(page);
  for (const command of ['/review', '/login extra']) {
    await editor.fill(command);
    await editor.press('Enter');
    await expect(page.getByRole('alert')).toContainText(/open a chat/iu);
    await expect(providers(page)).toBeHidden();
    await expect(editor).toHaveValue(command);
  }
  await expectNoSession(home, []);
  const composer = await openProject(home);
  await expect(composer).toHaveValue('');
});

test('Home /login opens providers, restores the caret and leaves the next project empty', async ({ home }) => {
  const { page } = home;
  const editor = homeEditor(page);
  await editor.fill(draft);
  await editor.evaluate((input: HTMLTextAreaElement) => {
    const caret = input.value.indexOf('opening');
    input.setSelectionRange(caret, caret);
  });
  await paletteLogin(page);
  // Keep checking for a leaked command in the next project even if the dialog was missing.
  await expect.soft(providers(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(providers(page)).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await page.keyboard.insertText('weekly ');
  await expect(editor).toHaveValue('Change my weekly opening hours');
  const composer = await openProject(home);
  await expect(composer).toHaveValue('');
  await composer.focus();
  await page.keyboard.insertText('New project note');
  await expect(composer).toHaveValue('New project note');
  await page.keyboard.press('ControlOrMeta+n');
  await expect(editor).toHaveValue('Change my weekly opening hours');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('shop ');
  await expect(editor).toHaveValue('Change my weekly shop opening hours');
});

test('palette handoff gives keyboard input to the provider search on cold and warm opens', async ({ home: { page } }) => {
  const editor = homeEditor(page);
  const search = providers(page).getByRole('textbox', { name: 'Search providers' });
  await editor.fill(draft);
  await editor.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(10, 17, 'backward'));
  for (let turn = 0; turn < 4; turn++) {
    await paletteLogin(page);
    await expect(search).toBeVisible();
    // Let both Radix focus scopes settle. A locator fill would focus the
    // destination for the user and hide keys landing in the Home draft.
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(search).toBeFocused();
    await page.keyboard.type('Anthropic');
    await expect(search).toHaveValue('Anthropic');
    await page.keyboard.press('Escape');
    await expect(providers(page)).toBeHidden();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(draft);
    expect(await editor.evaluate((input: HTMLTextAreaElement) =>
      [input.selectionStart, input.selectionEnd, input.selectionDirection])).toEqual([10, 17, 'backward']);
  }
});

test('a fresh Home without models offers provider setup before choosing a project', async ({ home: { page } }) => {
  const connect = page.getByRole('main').getByRole('button', { name: 'Connect provider', exact: true });
  await expect(connect).toBeVisible();
  await homeEditor(page).fill(draft);
  await connect.click();
  await expect(providers(page).getByRole('textbox', { name: 'Search providers' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(providers(page)).toBeHidden();
  await expect(homeEditor(page)).toHaveValue(draft);
});

test('in a project the same palette action inserts /login into the session draft', async ({ home }) => {
  const composer = await openProject(home);
  await composer.fill('Keep this ');
  await paletteLogin(home.page);
  await expect(composer).toHaveValue('Keep this /login ');
  await expect(providers(home.page)).toBeHidden();
});

test('Choose folder opens the native picker directly and cancellation keeps the Home draft', async ({ home: { page, prompts } }) => {
  await prompts.evaluate((calls) => { calls.cancelNext = true; });
  const main = page.getByRole('main');
  const choose = main.getByRole('button', { name: 'Choose folder', exact: true });
  await homeEditor(page).fill(draft);
  await choose.click();
  await expect.poll(() => prompts.jsonValue()).toMatchObject({ directories: [true], trust: 0, cancelNext: false });
  await expect(choose).toBeEnabled();
  await expect(page.getByRole('dialog', { name: 'Work in' })).toBeHidden();
  await expect(homeEditor(page)).toHaveValue(draft);
  await choose.click();
  await expect(main.getByRole('button', { name: /Shop Site/u })).toBeVisible();
  expect(await prompts.jsonValue()).toMatchObject({ directories: [true, true], trust: 0, cancelNext: false });
  await expect(homeEditor(page)).toHaveValue(draft);
});

async function hoursRepository({ project, env }: Home) {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid', ...args],
    { cwd: project, env, encoding: 'utf8' }).trimEnd();
  const hours = path.join(project, 'hours');
  git('init', '-b', 'main');
  await writeFile(hours, 'Monday');
  git('add', 'hours');
  git('commit', '-m', 'Initial hours');
  git('switch', '-q', '-c', 'schedule');
  await writeFile(hours, 'Friday');
  git('commit', '-am', 'Update hours');
  git('switch', '-q', 'main');
  return { git, hours };
}

test('session branches distinguish a switch, a new worktree and a new branch', async ({ home }, info) => {
  const { page } = home;
  const { git, hours } = await hoursRepository(home);
  const editor = await openProject(home);
  await editor.fill(draft);
  const branch = (name: string) => page.getByRole('button', { name: `Branch: ${name}`, exact: true });
  const picker = page.getByRole('dialog', { name: 'Branch', exact: true });
  const filter = picker.getByRole('textbox', { name: 'Filter branches' });
  await branch('main').click();
  await expect(filter).toBeFocused();
  const schedule = picker.getByRole('button', { name: /^schedule/u });
  await expect(schedule).toBeEnabled();
  await expect.soft(picker.getByText('Switch branch now')).toBeVisible({ timeout: 500 });
  await expect.soft(picker.getByRole('button', { name: 'Delete main' })).toHaveCount(0, { timeout: 500 });
  await filter.fill('next..week');
  await expect.soft(picker.getByRole('button', { name: /Create/ })).toBeDisabled({ timeout: 500 });
  await filter.fill('next-week');
  await expect.soft(picker.getByRole('button', { name: /Create.*next-week.*switch/i })).toBeEnabled({ timeout: 500 });
  await filter.fill('');
  await schedule.click();
  await expect(branch('schedule')).toBeEnabled();
  expect(git('branch', '--show-current')).toBe('schedule');
  await expect(editor).toHaveValue(draft);
  await writeFile(hours, 'Friday and Sunday');
  await page.getByRole('button', { name: 'Refresh Git status', exact: true }).click();
  await expect(page.locator('.changes-list')).toContainText('hours');
  await expect(page.getByRole('status').filter({ hasText: 'Git status refreshed' })).toHaveCount(1);
  expect(await page.locator('.app-toast').filter({ hasText: 'Git status refreshed' }).count()).toBe(0);
  await branch('schedule').click();
  await expect(picker.getByRole('button', { name: /^main/u })).toBeEnabled();
  await expect.soft(picker.getByText('Open in a new worktree')).toBeVisible({ timeout: 500 });
  await page.screenshot({ path: info.outputPath('session-branch.png') });
  await filter.press('Escape');
  await expect(picker).toHaveCount(0);
  expect(git('branch', '--show-current')).toBe('schedule');
  expect(await readFile(hours, 'utf8')).toBe('Friday and Sunday');
  await expect(editor).toHaveValue(draft);
  await branch('schedule').click();
  await picker.getByRole('button', { name: /^main/u }).click();
  await expect(branch('main')).toBeEnabled({ timeout: 15_000 });
  const linked = (await page.evaluate(() => window.piDesktop.getRuntimeState())).project!.path;
  expect(linked).not.toBe(home.project);
  expect(git('-C', linked, 'rev-parse', 'HEAD')).toBe(git('rev-parse', 'main'));
  expect(await readFile(path.join(linked, 'hours'), 'utf8')).toBe('Monday');
  await expect(editor).toHaveValue('');
  await branch('main').click();
  await picker.getByRole('button', { name: /^schedule/u }).click();
  await expect(branch('schedule')).toBeEnabled({ timeout: 15_000 });
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).project?.path).toBe(home.project);
  await expect(editor).toHaveValue(draft);
  expect(await readFile(hours, 'utf8')).toBe('Friday and Sunday');
});

test('branch removal restores focus, protects a linked draft and rechecks the reviewed branch', async ({ home }, info) => {
  const { page, root } = home;
  const { git } = await hoursRepository(home);
  const linked = path.join(root, 'Next week');
  git('worktree', 'add', '-q', linked, 'schedule');
  const editor = await openProject(home);
  await editor.fill(draft);
  const picker = page.getByRole('dialog', { name: 'Branch', exact: true });
  const filter = picker.getByRole('textbox', { name: 'Filter branches' });
  const trigger = page.getByRole('button', { name: 'Branch: main', exact: true });
  const remove = picker.getByRole('button', { name: 'Delete schedule', exact: true });
  const confirmation = page.getByRole('alertdialog', { name: 'Delete schedule?' });
  const confirm = confirmation.getByRole('button', { name: 'Delete branch' });
  await trigger.click();
  await remove.click();
  await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  await remove.press('Enter');
  await expect(confirm).toBeEnabled();
  await writeFile(path.join(linked, 'uncommitted.md'), 'Do not delete');
  await confirm.click();
  await expect(confirmation.getByRole('status')).toContainText('local changes');
  await page.screenshot({ path: info.outputPath('branch-kept.png') });
  await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  expect(await readFile(path.join(linked, 'uncommitted.md'), 'utf8')).toBe('Do not delete');
  git('-C', linked, 'add', 'uncommitted.md');
  git('-C', linked, 'commit', '-m', 'Weekend notes');
  await confirm.click();
  await expect(confirmation.getByRole('status')).toContainText('changed');
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(remove).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await trigger.click();
  await remove.click();
  await confirm.click();
  await expect(confirmation).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await expect(filter).toBeFocused({ timeout: 1_500 });
  expect(git('branch', '--list', 'schedule')).toBe('');
  await filter.press('Escape');
  await expect(editor).toHaveValue(draft);
});

test('Switch branch now changes the checkout and protects conflicting local edits', async ({ home }) => {
  const { page } = home;
  const { git, hours } = await hoursRepository(home);
  git('tag', 'schedule', 'main');
  await openProject(home);
  await page.keyboard.press('ControlOrMeta+n');
  await homeEditor(page).fill(draft);
  const branch = (name: string) => page.getByRole('button', { name: `Branch: ${name}`, exact: true });
  await branch('main').click();
  await expect.soft(page.getByText('Switch branch now', { exact: true })).toBeVisible();
  expect(git('branch', '--show-current')).toBe('main');
  expect(await readFile(hours, 'utf8')).toBe('Monday');
  await page.getByRole('button', { name: 'schedule', exact: true }).click();
  await expect(branch('schedule')).toBeEnabled();
  expect(git('branch', '--show-current')).toBe('schedule');
  expect(await readFile(hours, 'utf8')).toBe('Friday');
  expect(git('status', '--porcelain')).toBe('');
  await writeFile(hours, 'Saturday');
  await branch('schedule').click();
  await page.getByRole('button', { name: 'main', exact: true }).click();
  // A poor explanation and data loss should be visible as distinct failures.
  await expect.soft(page.getByRole('alert')).toContainText(/local changes/iu);
  await expect(page.getByRole('alert')).toContainText('hours');
  await expect(branch('schedule')).toBeEnabled();
  await expect(homeEditor(page)).toHaveValue(draft);
  expect(git('branch', '--show-current')).toBe('schedule');
  expect(await readFile(hours, 'utf8')).toBe('Saturday');
  expect(git('status', '--porcelain')).toBe(' M hours');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await expect(page.getByRole('tab', { name: 'Changes', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ControlOrMeta+n');
  await expect(branch('schedule')).toBeEnabled();
  await expect(homeEditor(page)).toHaveValue(draft);
});

test('an external branch switch at the same commit requires selecting the folder again', async ({ home }) => {
  const { page } = home;
  const { git, hours } = await hoursRepository(home);
  // Keep the commit, files and branch list identical. Only the checked-out branch changes.
  git('branch', 'holiday');
  const choose = page.getByRole('button', { name: 'Choose folder', exact: true });
  await homeEditor(page).fill(draft);
  await choose.click();
  await page.getByRole('button', { name: 'Branch: main', exact: true }).click();
  git('switch', '-q', 'holiday');
  await page.getByRole('button', { name: 'schedule', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(/checkout changed.*choose the folder again/iu);
  await expect(choose).toBeEnabled();
  await expect(page.getByRole('button', { name: /^Branch:/u })).toHaveCount(0);
  expect(git('branch', '--show-current')).toBe('holiday');
  expect(await readFile(hours, 'utf8')).toBe('Monday');
  await choose.click();
  await expect(page.getByRole('button', { name: 'Branch: holiday', exact: true })).toBeVisible();
  await expect(homeEditor(page)).toHaveValue(draft);
  await expectNoSession(home, [true, true]);
});

async function openReview(home: Home, staged: 'before' | 'after' | null = null) {
  const { page } = home;
  const { git, hours } = await hoursRepository(home);
  await writeFile(hours, 'Monday\nTuesday\nWednesday\n');
  git('commit', '-am', 'Weekdays');
  await writeFile(hours, 'Monday\nFriday\nWednesday\n');
  if (staged === 'before') git('add', '--', 'hours');
  const composer = await openProject(home);
  const changes = page.getByRole('tab', { name: 'Changes', exact: true });
  if (!await changes.isVisible()) await page.getByRole('button', { name: 'Open inspector' }).click();
  await changes.click();
  const row = page.locator('.change-row').filter({ hasText: 'hours' });
  await expect(row).toBeVisible();
  if (staged === 'after') git('add', '--', 'hours');
  await row.click();
  await expect(page.getByRole('button', { name: 'Keep hunk 1' })).toBeVisible();
  return { hours, composer, row, git };
}

test('hundreds of changed files keep keyboard focus and distinguish partial line totals', async ({ home }, info) => {
  const { page, project } = home;
  await hoursRepository(home);
  const names = Array.from({ length: 360 }, (_, index) => `store-${String(index + 1).padStart(3, '0')}.txt`);
  await Promise.all(names.map((name, index) => writeFile(path.join(project, name), `Opening hours for location ${index + 1}\n`)));
  const editor = await openProject(home);
  await editor.fill('Check Sunday too');
  const changes = page.getByRole('tab', { name: 'Changes', exact: true });
  if (!await changes.isVisible()) await page.getByRole('button', { name: 'Open inspector' }).click();
  await changes.click();
  const list = page.getByLabel('Changed files', { exact: true });
  const row = (index: number) => list.locator('.change-row').filter({ hasText: names[index]! });
  await row(0).click();
  await page.keyboard.press('End');
  await expect(row(359)).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('.working-tree-preview .preview-heading')).toContainText('store-360.txt');
  await page.screenshot({ path: info.outputPath('large-review.png') });
  await expect.soft(page.locator('.summary-metric--added')).toHaveText('+16…', { timeout: 1_000 });
  await expect.soft(page.locator('.summary-metric--added')).toHaveAccessibleName(/at least 16 lines added/i, { timeout: 1_000 });
  await expect.soft(page.locator('.summary-metric--removed')).toHaveText('−0');
  await expect(row(359)).toBeFocused({ timeout: 1_500 });
  await page.keyboard.press('k');
  await expect(row(358)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(row(0)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(1)).toBeFocused();
  await expect(row(1)).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Tab');
  await expect(row(2)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row(2)).toHaveAttribute('aria-current', 'true');
  await expect(editor).toHaveValue('Check Sunday too');
});

test('reviewing a short diff uses the available space and preserves the existing prompt', async ({ home }) => {
  const { page } = home;
  const { composer, row } = await openReview(home);
  const list = page.getByLabel('Changed files', { exact: true }).filter({ has: row });
  expect.soft((await list.boundingBox())!.height).toBeLessThanOrEqual((await row.boundingBox())!.height + 4);
  await expect.soft(page.getByRole('list', { name: 'Hunks' })).not.toContainText('+3 −3', { timeout: 500 });
  await composer.fill('Check for holidays first.');
  await page.getByRole('button', { name: 'Explain selected change' }).click();
  await expect(composer).toHaveValue(/^Check for holidays first\.\n\nExplain .*"hours"/u);
  await expect(composer).toBeFocused();
  await page.keyboard.type(' Then stop.');
  await expect(composer).toHaveValue(/^Check for holidays first\.[\s\S]+ Then stop\.$/u);
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).messages).toEqual([]);
});

test('one click reverts a file or hunk and Undo restores the file and original draft', async ({ home }, info) => {
  const { page } = home;
  const { hours, composer, row } = await openReview(home);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const existing = 'Keep my other notes.';
  await composer.fill(existing);
  await button('Revert selected change to HEAD').click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(await readFile(hours, 'utf8')).toBe('Monday\nTuesday\nWednesday\n');
  await button('Undo').click();
  await expect(row).toHaveCount(1);
  expect(await readFile(hours, 'utf8')).toBe('Monday\nFriday\nWednesday\n');
  await expect(composer).toHaveValue(existing);
  await button('Reject hunk 1').click();
  await expect.poll(() => readFile(hours, 'utf8')).toBe('Monday\nTuesday\nWednesday\n');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  const discuss = button('Add rejected hunk to chat');
  await expect(discuss).toBeVisible();
  await expect(composer).toHaveValue(existing);
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).messages).toEqual([]);
  await page.screenshot({ path: info.outputPath('revert-undo.png') });
  await discuss.click();
  await expect(discuss).toHaveCount(0);
  await expect(composer).toHaveValue(/^Keep my other notes\.\n\nI rejected this change in hours/u);
  await expect(composer).toBeFocused();
  await button('Undo').click();
  await expect.poll(() => readFile(hours, 'utf8')).toBe('Monday\nFriday\nWednesday\n');
  await expect(composer).toHaveValue(existing);
  await button('Reject hunk 1').click();
  await expect(discuss).toBeVisible();
  await expect(composer).toHaveValue(existing);
  await discuss.click();
  await expect(composer).toHaveValue(/I rejected this change/u);
  await composer.fill('A newer draft');
  await button('Undo').click();
  await expect(row).toHaveCount(1);
  await expect(composer).toHaveValue('A newer draft');
});

test('discard rejects newer work and restores only the newly reviewed version', async ({ home }) => {
  const { page } = home;
  const { hours, git, row } = await openReview(home);
  const revert = page.getByRole('button', { name: 'Revert selected change to HEAD' });
  await revert.click();
  await expect(row).toHaveCount(0);
  await writeFile(hours, 'Monday\nSaturday\nWednesday\n');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Undo unavailable', { exact: true })).toBeVisible();
  expect(await readFile(hours, 'utf8')).toBe('Monday\nSaturday\nWednesday\n');
  expect(git('diff', '--', 'hours')).toContain('+Saturday');
  await page.getByRole('button', { name: 'Refresh Git status', exact: true }).click();
  await row.click();
  await expect(page.locator('.hunk-header')).toHaveAttribute('title', /\+Saturday/u);
  await revert.click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message Pi', exact: true })).toHaveValue('');
  expect(await readFile(hours, 'utf8')).toBe('Monday\nTuesday\nWednesday\n');
  expect(git('status', '--porcelain', '--', 'hours')).toBe('');
});

for (const timing of ['before', 'after'] as const) test(`rejecting a hunk staged ${timing} Changes loads updates both file and index`, async ({ home }) => {
  const { page } = home;
  const { hours, git, row } = await openReview(home, timing);
  expect(git('diff', '--cached', '--', 'hours')).toContain('+Friday');
  await page.getByRole('button', { name: 'Reject hunk 1' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message Pi', exact: true })).toHaveValue('');
  expect(await readFile(hours, 'utf8')).toBe('Monday\nTuesday\nWednesday\n');
  expect(git('status', '--porcelain', '--', 'hours')).toBe('');
});

test('reviewing a line keeps notes local and shows pull request information only on demand', async ({ home }) => {
  const { page } = home;
  const { composer, git } = await openReview(home);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const pr = page.getByRole('group', { name: 'GitHub pull request status' });
  await expect(pr).toHaveCount(0);
  await button('Check pull request status').click();
  await expect(pr).toContainText('No GitHub remote');
  await button('Dismiss pull request status').click();
  await expect(button('Check pull request status')).toBeFocused();
  await expect(pr).toHaveCount(0);
  await expect(page.locator('.diff-local-note')).toHaveCount(0);
  await button('Add local note to hunk 1').click();
  await button('After · line 2').click();
  const field = page.getByRole('textbox', { name: 'Local note · After · line 2' });
  await expect(field).toBeFocused();
  await field.fill('Confirm the closing time with staff');
  await button('Save locally').click();
  await expect(button('Edit local note')).toBeFocused();
  await expect(page.locator('.diff-note-text')).toHaveText('Confirm the closing time with staff');
  await button('Show side-by-side diff').click();
  await expect(button('Show inline diff')).toHaveAttribute('aria-pressed', 'true');
  await button('Edit local note').click();
  await expect(field).toHaveValue('Confirm the closing time with staff');
  await field.fill('Unwanted edit');
  await field.press('Escape');
  await expect(button('Edit local note')).toBeFocused();
  await expect(page.locator('.diff-note-text')).toHaveText('Confirm the closing time with staff');
  await button('Delete note').click();
  await expect(page.locator('.diff-local-note')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await button('Undo').click();
  await expect(page.locator('.diff-note-text')).toHaveText('Confirm the closing time with staff');
  await button('Delete note').click();
  await expect(page.locator('.diff-local-note')).toHaveCount(0);
  await expect(button('Add local note')).toBeFocused();
  await expect(composer).toHaveValue('');
  expect(git('diff', '--name-only')).toBe('hours');
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).messages).toEqual([]);
});

for (const zoom of [1, 2]) test(`expanding a diff at ${zoom * 100}% keeps review edits, layout, and keyboard focus`, async ({ home }) => {
  const { page, app } = home;
  if (zoom === 2) await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(640, 760);
    window.webContents.setZoomFactor(2);
  });
  const { row } = await openReview(home);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const preview = page.locator('.working-tree-preview .file-preview');
  const original = (await preview.boundingBox())!;
  const refresh = (await button('Refresh Git status').boundingBox())!;
  expect.soft(refresh.y).toBeCloseTo((await button('Git fetch').boundingBox())!.y, 0);
  await button('Add local note to hunk 1').click();
  await button('After · line 2').click();
  const field = page.getByRole('textbox', { name: 'Local note · After · line 2' });
  await field.fill('Unsaved review');
  const originalField = await field.elementHandle();
  await button('Expand preview').click({ timeout: 2500 });
  await expect(button('Restore preview')).toBeFocused();
  await expect(row).toBeHidden();
  await expect(field).toHaveValue('Unsaved review');
  const viewport = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const expanded = (await preview.boundingBox())!;
  expect(expanded.width).toBeGreaterThan(viewport.w - 8);
  expect(expanded.height).toBeGreaterThan(viewport.h - 50);
  expect(await originalField!.evaluate((field) => field.isConnected)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(button('Expand preview')).toBeFocused();
  await expect(row).toBeVisible();
  expect((await preview.boundingBox())!.width).toBeCloseTo(original.width, 0);
  await expect(field).toHaveValue('Unsaved review');
  await field.press('Escape');
  await expect(button('Add local note')).toBeFocused();
  await button('Expand preview').click();
  await button('Add local note to hunk 1').click();
  await button('After · line 2').click();
  await field.fill('Temporary note');
  await field.press('Escape');
  await expect(button('Add local note')).toBeFocused();
  await expect(button('Restore preview')).toBeVisible();
  await expect(row).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(button('Expand preview')).toBeFocused();
  if (zoom === 2) {
    await page.keyboard.press('Escape');
    await expect(button('Open inspector')).toBeFocused();
  }
});

test('switching files keeps the local review draft with its original file', async ({ home }) => {
  const { page } = home;
  const { hours, row } = await openReview(home);
  await writeFile(path.join(path.dirname(hours), 'notes.md'), 'Staff meeting\n');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Refresh Git status').click();
  const other = page.locator('.change-row').filter({ hasText: 'notes.md' });
  await expect(other).toBeVisible();
  await row.click();
  await button('Add local note to hunk 1').click();
  await button('After · line 2').click();
  const field = page.getByRole('textbox', { name: 'Local note · After · line 2' });
  await field.fill('Check these hours');
  await other.click();
  await expect(row.getByRole('img', { name: 'Unsaved local note' })).toBeVisible();
  await expect(other.getByRole('img', { name: 'Unsaved local note' })).toHaveCount(0);
  await expect(field).toHaveCount(0);
  await expect(page.getByText('Check these hours')).toHaveCount(0);
  await row.click();
  await expect(field).toHaveValue('Check these hours', { timeout: 2500 });
  await button('Cancel').click();
  await expect(row.getByRole('img', { name: 'Unsaved local note' })).toHaveCount(0);
  await other.click();
  await row.click();
  await expect(button('Add local note')).toBeEnabled();
  await expect(field).toHaveCount(0);
});

for (const tab of ['Files', 'Changes']) test(`restoring ${tab} at 200% keeps the search match in view`, async ({ home }) => {
  const { page, app } = home;
  const { hours, git } = await hoursRepository(home);
  const lines = Array.from({ length: 155 }, (_, i) => `Store ${i + 1}`);
  await writeFile(hours, lines.join('\n'));
  git('commit', '-am', 'Stores');
  lines[102] = 'Friday late hours from 10 to 21';
  await writeFile(hours, lines.join('\n'));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(640, 760);
    window.webContents.setZoomFactor(2);
  });
  const composer = await openProject(home);
  await composer.fill('Keep this draft');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Open inspector').click();
  await page.getByRole('tab', { name: tab, exact: true }).click();
  await page.locator(tab === 'Files' ? '.file-row' : '.change-row').filter({ hasText: 'hours' }).first().click();
  await button('Expand preview').click();
  const scope = page.locator(tab === 'Files' ? '.file-preview .monaco-editor' : '.file-preview .modified .monaco-editor');
  await scope.locator('textarea.ime-text-area').focus({ timeout: 8000 });
  await page.keyboard.press('ControlOrMeta+f');
  await expect(scope.locator('.find-widget.visible')).toBeVisible({ timeout: 3000 });
  await page.keyboard.type('Friday');
  const matchVisible = () => scope.evaluate((editor) => {
    const viewport = editor.getBoundingClientRect();
    return [...editor.querySelectorAll('.view-line')].some((line) => {
      const row = line.getBoundingClientRect();
      return line.textContent?.includes('Friday') && row.top >= viewport.top && row.bottom <= viewport.bottom;
    });
  });
  await expect.poll(matchVisible, { timeout: 3000 }).toBe(true);
  await page.keyboard.press('Escape');
  await expect(scope.locator('.find-widget.visible')).toHaveCount(0);
  await expect(button('Restore preview')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button('Expand preview')).toBeFocused();
  await expect.poll(matchVisible, { timeout: 2500 }).toBe(true);
  await page.keyboard.press('Escape');
  await expect(button('Open inspector')).toBeFocused();
  await expect(composer).toHaveValue('Keep this draft');
});

test('a linked checkout changed during trust keeps the original chat and draft', async ({ home }, info) => {
  const { page, root, app, project } = home;
  const { git } = await hoursRepository(home);
  const linked = path.join(root, 'Shop Site Next week');
  git('worktree', 'add', '-q', linked, 'schedule');
  const editor = await openProject(home);
  await editor.fill(draft);
  // Pause only the next native trust decision, as if editing from another terminal.
  const gate = await app.evaluateHandle(({ dialog }) => {
    const original = dialog.showMessageBox;
    let done: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { done = resolve; });
    const handle = { waiting: false, release: done };
    dialog.showMessageBox = async (_owner: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
      if (options?.title !== 'Trust this project?' || !options.message.includes('Shop Site Next week')) throw new Error('Unexpected native prompt');
      handle.waiting = true;
      await pending;
      dialog.showMessageBox = original;
      return { response: 0, checkboxChecked: false };
    };
    return handle;
  });
  const branch = (name: string) => page.getByRole('button', { name: `Branch: ${name}`, exact: true });
  const picker = page.getByRole('dialog', { name: 'Branch', exact: true });
  await branch('main').click();
  await picker.getByRole('button', { name: /^schedule/u }).click();
  try {
    await expect.poll(() => gate.evaluate((control) => control.waiting), { timeout: 5_000 }).toBe(true);
    git('-C', linked, 'switch', '-q', '-c', 'weekend');
  } finally {
    await gate.evaluate((control) => control.release());
  }
  await expect(page.locator('.app-toast--error')).toContainText('changed', { timeout: 5_000 });
  await page.screenshot({ path: info.outputPath('linked-changed.png') });
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).project?.path).toBe(project);
  await expect(editor).toHaveValue(draft);
  await page.keyboard.press('Escape');
  await branch('main').click();
  await picker.getByRole('button', { name: /^weekend/u }).click();
  await expect(branch('weekend')).toBeEnabled({ timeout: 15_000 });
  expect((await page.evaluate(() => window.piDesktop.getRuntimeState())).project?.path).toBe(linked);
  await expect(editor).toHaveValue('');
  await branch('weekend').click();
  await picker.getByRole('button', { name: /^main/u }).click();
  await expect(branch('main')).toBeEnabled({ timeout: 15_000 });
  await expect(editor).toHaveValue(draft);
});

test('the session picker distinguishes remotes with identical branch names', async ({ home }, info) => {
  const { page, project } = home;
  const { git } = await hoursRepository(home);
  for (const [remote, tip] of [['fork', 'schedule'], ['origin', 'main']] as const) {
    git('remote', 'add', remote, project);
    git('update-ref', `refs/remotes/${remote}/topic`, tip);
  }
  git('config', 'checkout.defaultRemote', 'origin');
  const editor = await openProject(home);
  await editor.fill(draft);
  await page.getByRole('button', { name: 'Branch: main', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Branch', exact: true });
  const filter = picker.getByRole('textbox', { name: 'Filter branches' });
  await expect(picker.getByRole('button', { name: /^topic/u })).toHaveCount(2, { timeout: 2_500 });
  await page.screenshot({ path: info.outputPath('remote-choice.png') });
  await filter.fill('fork/topic');
  await expect(picker.getByRole('button', { name: /^topic/u })).toHaveCount(1);
  await expect(picker.getByRole('button', { name: 'Create local "fork/topic" and switch' })).toBeVisible();
  await filter.press('ArrowDown');
  await expect(picker.getByRole('button', { name: 'topic remote fork/topic', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Branch: topic', exact: true })).toBeEnabled();
  expect(git('rev-parse', 'HEAD')).toBe(git('rev-parse', 'schedule'));
  expect(git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('fork/topic');
  await expect(editor).toHaveValue(draft);
});
