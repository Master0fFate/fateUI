export const COMPUTER_STOP_ACCELERATOR = 'Alt+Shift+Escape';
export const COMPUTER_STOP_LABEL = process.platform === 'darwin' ? '⌥⇧Esc' : 'Alt+Shift+Esc';

export function isComputerStopAccelerator(accelerator: string): boolean {
  const keys = new Set(accelerator.toUpperCase().split('+').map((token) => {
    const key = token.trim();
    if (key === 'OPTION' || key === 'ALTGR') return 'ALT';
    return key === 'ESC' ? 'ESCAPE' : key;
  }));
  return keys.size === 3 && keys.has('ALT') && keys.has('SHIFT') && keys.has('ESCAPE');
}
