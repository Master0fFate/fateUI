import type { TaskList } from '../../src/shared/contracts/tasks';
import { actualTaskRow, expect, inspector, test } from './fixture';

test('a long host task list stays readable and exposes editing on demand to a controller', async ({ host }, info) => {
  const tasks = await host.rpc<TaskList>({ type: 'seedTasks', count: 27 });
  const { page } = await host.login();
  await inspector(page, 'Run', 'Agents / Tasks');
  const title = tasks.tasks[0]!.title;
  const panel = page.getByRole('region', { name: 'Host agents and tasks' });
  await actualTaskRow(page, title, 'in-progress');
  const rows = panel.getByRole('list', { name: 'Task status' });
  await page.screenshot({ path: info.outputPath('observer-tasks.png') });
  await expect(panel.getByRole('group', { name: /^Edit task / })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /^Edit task / })).toHaveCount(0);
  await expect.poll(() => rows.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const last = rows.getByText(tasks.tasks[26]!.title, { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await host.claim(page);
  await actualTaskRow(page, title, 'in-progress');
  await panel.getByRole('button', { name: `Edit task ${title}`, exact: true }).click();
  const task = panel.getByRole('group', { name: `Edit task ${title}`, exact: true });
  await expect(task.getByLabel('Title')).toBeFocused();
  await expect(panel.getByRole('group', { name: /^Edit task / })).toHaveCount(1);
  await expect(task.getByRole('button', { name: 'Move task up' })).toBeDisabled();
  await expect(task.getByRole('button', { name: 'Move task down' })).toBeEnabled();
  await task.getByLabel('Title').fill('Review shop hours');
  await panel.getByRole('button', { name: `Edit task ${tasks.tasks[1]!.title}`, exact: true }).click();
  await panel.getByRole('button', { name: `Edit task ${title}`, exact: true }).click();
  await expect(task.getByLabel('Title')).toHaveValue('Review shop hours');
  expect(host.proxy.commands.some((request) => request.method === 'task.update')).toBe(false);
  await page.screenshot({ path: info.outputPath('editing-task.png') });
  await task.getByRole('button', { name: 'Save task' }).click();
  await expect.poll(async () => host.proxy.commands.filter((request) => request.method === 'task.update' && request.response?.ok).length).toBe(1);
  await actualTaskRow(page, 'Review shop hours', 'in-progress');
  await expect(panel.getByRole('button', { name: 'Edit task Review shop hours', exact: true })).toBeFocused();
  await page.setViewportSize({ width: 320, height: 380 });
  await page.getByRole('button', { name: 'Open inspector' }).click();
  await actualTaskRow(page, 'Review shop hours', 'in-progress');
  await panel.getByRole('button', { name: 'Edit task Review shop hours', exact: true }).click();
  const updated = panel.getByRole('group', { name: 'Edit task Review shop hours', exact: true });
  await expect(updated.getByLabel('Title')).toHaveValue('Review shop hours');
  await expect.poll(() => rows.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.screenshot({ path: info.outputPath('narrow-task.png') });
  await updated.getByRole('button', { name: 'Save task' }).scrollIntoViewIfNeeded();
  await expect(updated.getByRole('button', { name: 'Save task' })).toBeInViewport();
  await updated.getByLabel('Title').focus();
  await page.keyboard.press('Escape');
  await expect(panel.getByRole('button', { name: 'Edit task Review shop hours' })).toBeFocused();
  await panel.getByRole('button', { name: `Edit task ${tasks.tasks[26]!.title}`, exact: true }).click();
  const end = panel.getByRole('group', { name: /^Edit task / });
  await end.getByLabel('Title').fill('Revisit Saturday');
  // A committed edit must survive a lost refresh without reviving an old draft.
  host.proxy.dropNextResponse('workspace.snapshot');
  await end.getByRole('button', { name: 'Save task' }).click();
  const finalRow = panel.getByRole('button', { name: 'Edit task Revisit Saturday', exact: true });
  await expect(finalRow).toBeFocused();
  await expect(finalRow).toBeInViewport();
  await expect(finalRow).not.toHaveAttribute('data-draft', 'true');
  await finalRow.click();
  await expect(end.getByLabel('Title')).toHaveValue('Revisit Saturday');
  await expect(end.getByText('Task changed on host. Your draft is unsaved.')).toHaveCount(0);
  expect(host.proxy.commands.some((request) => request.method === 'workspace.snapshot' && request.dropped)).toBe(true);
  expect(host.proxy.commands.filter((request) => request.method === 'task.update')).toHaveLength(2);
});

test('a task can be created, reordered, and kept when clearing the list is cancelled', async ({ host }) => {
  const { page } = await host.login();
  await host.claim(page);
  await inspector(page, 'Run', 'Agents / Tasks');
  const panel = page.getByRole('region', { name: 'Host agents and tasks' });
  const input = panel.getByRole('textbox', { name: 'Task title' });
  const order = panel.getByRole('list', { name: 'Task status' }).getByRole('listitem');
  await expect(panel.getByText('No tasks')).toBeVisible();
  await input.fill('Check Saturday');
  await input.press('Enter');
  await actualTaskRow(page, 'Check Saturday', 'todo');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await input.fill('Check Friday');
  await panel.getByRole('button', { name: 'Create task' }).click();
  await actualTaskRow(page, 'Check Friday', 'todo');
  await expect(order.nth(1)).toContainText('Check Friday');
  await panel.getByRole('button', { name: 'Edit task Check Friday' }).click();
  await panel.getByRole('button', { name: 'Move task up' }).click();
  await expect(order.nth(0)).toContainText('Check Friday');
  await expect(order.nth(1)).toContainText('Check Saturday');
  await expect(panel.getByRole('button', { name: 'Edit task Check Friday' })).toBeFocused();
  await panel.getByRole('button', { name: 'Clear tasks' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Clear 2 tasks?' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(order).toHaveCount(2);
  expect(host.proxy.commands.filter((request) => request.method === 'task.create')).toHaveLength(2);
  expect(host.proxy.commands.filter((request) => request.method === 'task.reorder')).toHaveLength(1);
  expect(host.proxy.commands.some((request) => request.method === 'task.clear')).toBe(false);
});

test('a single browser prompt starts Persistence with no setup and a stale host read cannot repeat Stop', async ({ host }, info) => {
  const { page } = await host.login();
  const slider = page.getByRole('slider', { name: 'Reasoning level' });
  const editor = page.getByLabel('Message to selected host session');
  await expect(slider).toHaveAttribute('aria-disabled', 'true');
  await host.claim(page);
  await expect(slider).not.toHaveAttribute('aria-disabled', 'true');
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  await editor.fill('Review Friday hours');
  await page.screenshot({ path: info.outputPath('host-persistence.png') });
  expect(host.proxy.commands.some(request => request.method === 'runtime.prompt')).toBe(false);
  await host.rpc({ type: 'barrier', operation: 'hold', name: 'emit' });
  try {
    // A changed snapshot can arrive before the HTTP receipt settles.
    const receipt = host.proxy.holdNextResponse('runtime.prompt');
    await editor.press('Enter');
    try {
      expect((await receipt).response?.ok).toBe(true);
      await expect(page.getByRole('button', { name: 'Stop Persistence' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Review original command' })).toHaveCount(0);
    } finally { host.proxy.releaseResponse(); }
    await expect(editor).toHaveValue('');
    const prompts = host.proxy.commands.filter(request => request.method === 'runtime.prompt');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.request.input).toMatchObject({ text: 'Review Friday hours', persistence: true });
    const saved = await host.inspect();
    expect(saved.persistence).toMatchObject({ objective: 'Review Friday hours', persistence: true, status: 'active' });
    await expect(slider).toHaveAttribute('aria-disabled', 'true');
    // A lost refresh must not strand the user in Persistence.
    host.proxy.dropNextResponse('workspace.snapshot');
    await host.rpc({ type: 'persistence', operation: 'pause' });
  } finally { await host.rpc({ type: 'barrier', operation: 'release', name: 'emit' }); }
  const lostSnapshots = () => host.proxy.commands.filter(request => request.method === 'workspace.snapshot' && request.dropped);
  await expect.poll(() => lostSnapshots().length).toBe(1);
  await expect(slider).toHaveAttribute('aria-description', 'Paused');
  await expect(slider).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('.interrupted-run')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('host-interrupted.png') });
  host.proxy.dropNextResponse('workspace.snapshot');
  await slider.press('ArrowLeft');
  await expect.poll(async () => (await host.inspect()).persistence?.status).toBe('cancelled');
  await expect(slider).not.toHaveAttribute('aria-valuetext', 'Persistence');
  await expect.poll(() => lostSnapshots().length).toBe(2);
  await expect(editor).toBeEnabled();
  expect(host.proxy.commands.filter(request => request.method === 'persistence.control')).toHaveLength(1);
  expect(host.proxy.commands.filter(request => request.method === 'runtime.prompt')).toHaveLength(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('keyboard users can write the next message after admission without clicking back into the composer', async ({ host }, info) => {
  const { page } = await host.login();
  await host.claim(page);
  const editor = page.getByLabel('Message to selected host session');
  await editor.fill('Read the Friday hours.');
  await editor.press('Enter');
  await expect.poll(async () => (await host.inspect()).invocations.filter((item) => item.kind === 'prompt').length).toBe(1);
  await expect(editor).toHaveValue('');
  await expect(editor).toBeEnabled();
  await page.screenshot({ path: info.outputPath('admitted.png') });
  await expect(editor).toBeFocused();
  await page.keyboard.type('And Saturday?');
  await expect(editor).toHaveValue('And Saturday?');
  expect((await host.inspect()).invocations.filter((item) => item.kind === 'prompt')).toHaveLength(1);
});

test('the browser wheel can reach each short prompt on the last screen without sending the draft', async ({ host }) => {
  await host.rpc({ type: 'retainTranscript' });
  const { page } = await host.login();
  await host.claim(page);
  const editor = page.getByLabel('Message to selected host session');
  const send = page.getByRole('button', { name: 'Send prompt', exact: true });
  const timeline = page.locator('.conversation');
  for (let i = 1; i <= 10; i++) {
    await editor.fill('Review store ' + i);
    await expect(send).toBeEnabled();
    await editor.press('Enter');
    await expect(editor).toHaveValue('');
    await expect(timeline).toHaveAttribute('data-entry-count', String(i * 2));
  }
  await editor.fill('Check Sunday too');
  const wheel = page.getByRole('scrollbar', { name: 'Conversation scroll position' });
  await expect(wheel).toHaveAttribute('aria-valuemax', '10');
  await wheel.press('End');
  await expect(wheel).toHaveAttribute('aria-valuenow', '10');
  for (const index of [9, 8, 7]) {
    await wheel.press('ArrowUp');
    await expect(wheel).toHaveAttribute('aria-valuenow', String(index));
    await expect(page.getByText('Review store ' + index, { exact: true })).toBeInViewport();
  }
  await wheel.press('End');
  await wheel.press('PageUp');
  await wheel.press('ArrowUp');
  await expect(wheel).toHaveAttribute('aria-valuenow', '4');
  await expect(page.getByText('Review store 4', { exact: true })).toBeInViewport();
  await wheel.press('Home');
  await expect(page.getByText('Review store 1', { exact: true })).toBeInViewport();
  await expect.poll(() => timeline.locator('.conversation-virtuoso').evaluate(element => element.scrollTop)).toBeLessThan(1);
  await expect(editor).toHaveValue('Check Sunday too');
  expect(host.proxy.commands.filter(command => command.method === 'runtime.prompt')).toHaveLength(10);
});

test('session, control and draft remain reachable at narrow widths and after restoring the desktop', async ({ host }, info) => {
  const { page } = await host.login();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const editor = page.getByLabel('Message to selected host session');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => document.fonts.ready);
  const draft = 'Check the opening hours before I publish.';
  await editor.fill(draft);
  await expect(page.getByRole('combobox', { name: 'Selected session' })).not.toHaveText('No session selected');
  await expect(page.getByRole('region', { name: 'Host queue' })).toHaveCount(0);
  const commit = page.getByRole('button', { name: /^Inspect commit / }).first();
  await commit.click();
  await expect(page.getByRole('region', { name: 'Host commit details' })).toBeVisible();
  await commit.click();
  await expect(page.getByRole('region', { name: 'Host commit details' })).toHaveCount(0);
  for (const width of [1440, 980, 840, 720, 600, 580, 320, 1280]) {
    await page.setViewportSize({ width, height: width <= 640 ? 568 : 760 });
    await expect(button(width < 600 ? 'Open inspector' : 'Collapse inspector')).toBeInViewport();
    await expect(editor).toHaveValue(draft);
    await expect(button('Claim control')).toBeInViewport();
    await expect(button('Send prompt')).toBeDisabled();
    await expect(button('Send prompt')).toBeInViewport();
    await expect.poll(() => page.locator('.app-shell, .network-workspace, .composer-wrap--network')
      .evaluateAll((nodes) => nodes.map((node) => node.scrollWidth - node.clientWidth))).toEqual([0, 0, 0]);
    if (width >= 600) await expect(page.getByRole('region', { name: 'Host Git details' }).getByText('Clean', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`workspace-${width}.png`) });
    if (width !== 320) continue;
    await button('Open inspector').click();
    await expect(page.getByRole('dialog', { name: 'Inspector' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(button('Open inspector')).toBeFocused();
    await button('Review controls').click();
    await expect(page.getByRole('heading', { name: 'Workspace controls' })).toBeFocused();
    await button('Close controls').click();
    await expect(button('Review controls')).toBeFocused();
  }
  await host.claim(page);
  await expect(button('Send prompt')).toBeEnabled();
  await expect(editor).toHaveValue(draft);
  expect((await host.inspect()).invocations.filter((entry) => entry.kind === 'prompt')).toHaveLength(0);
});

test('a read-only host file expands by name and restores the unsent draft and inspector width', async ({ host }, info) => {
  const { page } = await host.login();
  const draft = page.getByLabel('Message to selected host session');
  await draft.fill('Check the closing time');
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await page.getByRole('button', { name: 'sentinel.txt', exact: true }).click();
  const preview = page.locator('.files-panel .file-preview');
  await expect(preview).toContainText('repository A only');
  await expect(preview.locator('.preview-heading')).toHaveText('sentinel.txt');
  const original = (await preview.boundingBox())!.width;
  await page.getByRole('button', { name: 'Expand preview' }).click();
  await expect(page.getByRole('button', { name: 'Restore preview' })).toBeFocused();
  expect((await preview.boundingBox())!.width).toBeGreaterThan(original * 2);
  await page.screenshot({ path: info.outputPath('expanded-file.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Expand preview' })).toBeFocused();
  expect((await preview.boundingBox())!.width).toBeCloseTo(original, 0);
  await expect(draft).toHaveValue('Check the closing time');
  await expect(page.getByRole('button', { name: 'Claim control' })).toBeEnabled();
  expect((await host.inspect()).invocations.filter((item) => item.kind === 'prompt')).toHaveLength(0);
});
