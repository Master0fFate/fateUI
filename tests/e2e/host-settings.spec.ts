import { expect } from '@playwright/test';
import { ipcChannels } from '../../src/shared/contracts/ipc';
import { captureWindow, test, type Home } from './homeFixture';

async function loadHosts({ app, page }: Home) {
  const hostId = '51000000-0000-4000-8000-000000000033';
  const profiles = [
    { id: '00000000-0000-4000-8000-0000ce4f9b17', hostId, label: 'Build box' },
    { id: '00000000-0000-4000-8000-00006187d213', hostId, label: 'Build box' },
    { id: '00000000-0000-4000-8000-0000cce8b45a', hostId, label: 'Archive', transport: 'https' },
  ];
  // Only public profile summaries. Capture copy requests without modifying the
  // user's clipboard or connecting to a real remote.
  const calls = await app.evaluateHandle(({ ipcMain }, { list, copy, remove, profiles }) => {
    const writes: string[] = [];
    const removals: string[] = [];
    let failRefresh = false;
    ipcMain.removeHandler(list);
    ipcMain.handle(list, () => {
      if (failRefresh) { failRefresh = false; throw new Error('Temporary list failure'); }
      return profiles;
    });
    ipcMain.removeHandler(remove);
    ipcMain.handle(remove, (_event, input: { profileId: string }) => {
      removals.push(input.profileId);
      if (removals.length === 1) throw new Error('Profile in use');
      profiles = profiles.filter((profile) => profile.id !== input.profileId);
      failRefresh = removals.length === 2;
      return null;
    });
    ipcMain.removeHandler(copy);
    ipcMain.handle(copy, (_event, input: { text: string }) => {
      writes.push(input.text);
      if (writes.length === 1) throw new Error('Clipboard busy');
      return { written: true };
    });
    return { writes, removals };
  }, { list: ipcChannels.connectionProfiles, copy: ipcChannels.clipboardWriteText, remove: ipcChannels.connectionProfileDelete, profiles });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Start a new chat' })).toBeVisible();
  return { calls, profiles, hostId };
}

test('a saved host exposes its exact launch command without switching profiles', async ({ home }, info) => {
  const { app, page } = home;
  const { calls, profiles, hostId } = await loadHosts(home);
  const device = page.getByRole('button', { name: 'Device: This PC' });
  await device.click();
  const devices = page.getByRole('group', { name: 'Devices' });
  await expect(devices.getByRole('button', { name: /Build box.*6187d213/ })).toBeVisible();
  await expect(devices.getByRole('button', { name: /Build box.*ce4f9b17/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(device).toBeFocused();
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('tab', { name: 'Hosts' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Hosts' });
  const active = panel.getByRole('combobox', { name: 'Execution host' });
  await expect(active).toHaveText('This computer');
  await expect(panel.getByText('Archive', { exact: true })).toBeVisible();
  await captureWindow({ app, page }, info.outputPath('saved-hosts.png'));
  const trigger = panel.getByRole('button', { name: /Connection command for Build box.*6187d213/ });
  await expect(trigger).toBeVisible();
  await active.click();
  await expect(page.getByRole('option', { name: /Build box.*ce4f9b17/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /Build box.*6187d213/ })).toBeVisible();
  await page.keyboard.press('Escape');
  const command = `fate connect ${profiles[1]!.id}`;
  await expect(page.getByText(command, { exact: true })).toHaveCount(0);
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Connection command' });
  await expect(dialog.getByText(hostId, { exact: true })).toBeVisible();
  await expect(dialog.getByText(command, { exact: true })).toBeVisible();
  expect((await calls.jsonValue()).writes).toEqual([]);
  const copy = dialog.getByRole('button', { name: 'Copy connection command' });
  await copy.click();
  await expect(dialog.getByRole('alert')).toHaveText(/Copy failed/);
  await copy.click();
  await expect(dialog.getByRole('status')).toHaveText(/Copied/);
  expect((await calls.jsonValue()).writes).toEqual([command, command]);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(active).toHaveText('This computer');
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(640, 760);
    window.webContents.setZoomFactor(2);
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(320);
  const archive = panel.getByRole('button', { name: 'Connection command for Archive' });
  await archive.click();
  await expect(dialog.getByText(`fate connect ${profiles[2]!.id}`, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(copy).toBeInViewport({ ratio: 1 });
  await captureWindow({ app, page }, info.outputPath('host-command.png'));
  await page.keyboard.press('Escape');
  await expect(archive).toBeFocused();
  expect(await panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(active).toHaveText('This computer');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('saved host removal can be cancelled, retried and refreshed independently', async ({ home }, info) => {
  const { app, page } = home;
  const { calls, profiles } = await loadHosts(home);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(640, 760);
    window.webContents.setZoomFactor(2);
  });
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('tab', { name: 'Hosts' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Hosts' });
  const remove = panel.getByRole('button', { name: /Remove Build box.*6187d213/ });
  const confirm = page.getByRole('alertdialog');
  const cancel = confirm.getByRole('button', { name: 'Cancel' });
  const approve = confirm.getByRole('button', { name: 'Remove', exact: true });
  // Escape during the first focus event used to close both dialogs. Exercise
  // it before the ordinary keyboard path and retry flow below.
  const cancelled = await page.evaluateHandle(() => {
    const seen = { count: 0 };
    const firstFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches('[role="alertdialog"] button[aria-label="Cancel"]')) return;
      document.removeEventListener('focusin', firstFocus);
      seen.count++;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }));
    };
    document.addEventListener('focusin', firstFocus);
    return seen;
  });
  await remove.click();
  await expect.poll(() => cancelled.jsonValue()).toEqual({ count: 1 });
  await cancelled.dispose();
  await expect(confirm).toHaveCount(0);
  await expect(remove).toBeFocused();
  expect((await calls.jsonValue()).removals).toEqual([]);
  await remove.click();
  await expect(confirm).toContainText('6187d213');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  expect((await calls.jsonValue()).removals).toEqual([]);

  await remove.press('Enter');
  await approve.click();
  await expect(confirm.getByRole('status')).toContainText('Could not remove');
  await expect(cancel).toBeFocused();
  const id = profiles[1]!.id;
  expect((await calls.jsonValue()).removals).toEqual([id]);
  await approve.click();
  await expect(confirm).toHaveCount(0);
  await expect(panel.getByText(/6187d213/)).toHaveCount(0);
  const retry = panel.getByRole('button', { name: 'Retry saved hosts' });
  await expect(retry).toBeFocused();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await captureWindow({ app, page }, info.outputPath('hosts-refresh.png'));
  await retry.press('Enter');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect((await calls.jsonValue()).removals).toEqual([id, id]);

  const current = panel.getByRole('combobox', { name: 'Execution host' });
  await expect(current).toHaveText('This computer');
  await expect(current).toBeFocused();
  await current.click();
  await expect(page.getByRole('option', { name: /Build box/ })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Remove Build box' }).click();
  await approve.click();
  const adjacent = panel.getByRole('button', { name: 'Connection command for Archive' });
  await expect(adjacent).toBeFocused();
  await expect(adjacent).toBeInViewport({ ratio: 1 });
  expect((await calls.jsonValue()).removals).toEqual([id, id, profiles[0]!.id]);
  await expect(current).toHaveText('This computer');
});
