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

test('a controller can prepare a goal with limits while the observer only sees status', async ({ host }, info) => {
  const { page } = await host.login();
  await inspector(page, 'Run', 'Goal');
  const goal = page.getByRole('region', { name: 'Host goal details' });
  await expect(goal.getByText('No active goal')).toBeVisible();
  const objective = goal.getByRole('textbox', { name: 'Goal objective' });
  await expect(objective).toHaveCount(0);
  await host.claim(page);
  await objective.fill('Review Friday hours');
  await goal.getByRole('button', { name: 'Goal settings' }).click();
  await goal.getByLabel('Token limit').fill('2500');
  await goal.getByLabel('Time · minutes').fill('2.5');
  await goal.getByRole('combobox', { name: 'Goal agent strategy' }).click();
  await page.getByRole('option', { name: 'Off', exact: true }).click();
  await page.screenshot({ path: info.outputPath('host-start-goal.png') });
  expect(host.proxy.commands.some((request) => request.method === 'goal.create')).toBe(false);
  await host.rpc({ type: 'barrier', operation: 'hold', name: 'emit' });
  try {
    // Deliver the host's changed snapshot before its HTTP receipt. The
    // pending ID belongs to the live request until the response is settled.
    const receipt = host.proxy.holdNextResponse('goal.create');
    await goal.getByRole('button', { name: 'Start goal' }).click();
    expect((await receipt).response?.ok).toBe(true);
    try {
      await expect(goal.locator('.goalmax-objective')).toContainText('Review Friday hours');
      await expect(page.getByRole('button', { name: 'Review original command' })).toHaveCount(0);
    } finally { host.proxy.releaseResponse(); }
    await expect.poll(() => host.proxy.commands.filter((request) => request.method === 'goal.create').length).toBe(1);
    const saved = await host.inspect();
    expect(saved.goal).toMatchObject({ objective: 'Review Friday hours', agentStrategy: 'off', verificationLevel: 'normal',
      budget: { tokenLimit: 2500, timeLimitMs: 150_000 } });
    await host.rpc({ type: 'goal', operation: 'pause' });
  } finally { await host.rpc({ type: 'barrier', operation: 'release', name: 'emit' }); }
  await expect(goal.locator('.goalmax-deck-header')).toHaveAttribute('data-status', 'paused');
  const rail = page.getByRole('region', { name: 'Current goal' });
  const edit = rail.getByRole('button', { name: 'Edit goal' });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: 'Edit goal' });
  const tokens = dialog.getByRole('textbox', { name: 'Token limit', exact: true });
  const minutes = dialog.getByRole('textbox', { name: 'Time · minutes', exact: true });
  await expect(tokens).toHaveAttribute('placeholder', 'Unchanged');
  await dialog.getByRole('combobox', { name: 'Goal agent strategy' }).click();
  await page.getByRole('option', { name: 'Auto', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Goal agent strategy' }).click();
  await page.getByRole('option', { name: 'Unchanged', exact: true }).click();
  await tokens.fill('1250');
  await tokens.clear();
  await expect(tokens).toHaveAttribute('placeholder', 'Unchanged');
  await page.screenshot({ path: info.outputPath('host-edit-goal.png') });
  await dialog.getByRole('button', { name: 'Remove time limit' }).click();
  await expect(minutes).toHaveAttribute('placeholder', 'None');
  await dialog.getByRole('button', { name: 'Keep time limit' }).click();
  await expect(minutes).toHaveAttribute('placeholder', 'Unchanged');
  await dialog.getByRole('button', { name: 'Remove time limit' }).click();
  // Editing can outlast the real host lease. Reclaiming from inside the
  // modal must preserve the draft and still require a distinct Save action.
  const claim = dialog.getByRole('button', { name: 'Claim control', exact: true });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(claim).toBeEnabled({ timeout: 25_000 });
  await expect(save).toBeDisabled();
  expect(host.proxy.commands.filter((request) => request.method === 'control.claim')).toHaveLength(1);
  await claim.click();
  await expect(save).toBeEnabled();
  await expect(minutes).toHaveAttribute('placeholder', 'None');
  expect(host.proxy.commands.filter((request) => request.method === 'control.claim')).toHaveLength(2);
  expect(host.proxy.commands.some((request) => request.method === 'goal.update')).toBe(false);
  // Lose the first read after a committed edit. Focus must follow the
  // refreshed selection without resending the edit or restoring its draft.
  host.proxy.dropNextResponse('workspace.snapshot');
  await save.click();
  await expect.poll(() => host.proxy.commands.filter((request) => request.method === 'goal.update' && request.response?.ok).length).toBe(1);
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  expect(host.proxy.commands.some((request) => request.method === 'workspace.snapshot' && request.dropped)).toBe(true);
  expect(host.proxy.commands.filter((request) => request.method === 'goal.update')).toHaveLength(1);
  expect((await host.inspect()).goal).toMatchObject({ status: 'paused', agentStrategy: 'off', verificationLevel: 'normal',
    budget: { tokenLimit: 2500, timeLimitMs: null } });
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
