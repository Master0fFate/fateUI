import type { UpdateAction, UpdateState } from '../../../shared/contracts/ipc';

export const updateActions = {
  'open-installer': {
    label: 'Open installer',
    reopenLabel: null,
    ready: 'Windows may ask for administrator permission. Fate UI will quit when Setup opens.',
    handedOff: 'Windows accepted Setup. Fate UI is closing to finish the upgrade.',
  },
  'open-pkg': {
    label: 'Open macOS Installer',
    reopenLabel: null,
    ready: 'Install in Applications. macOS may ask for administrator permission. Fate UI will close when Installer opens.',
    handedOff: 'Follow the prompts in macOS Installer to finish the upgrade.',
  },
  'install-deb': {
    label: 'Install Debian package',
    reopenLabel: null,
    ready: 'Linux may ask for administrator permission. Fate UI will close after the package is installed.',
    handedOff: 'The Debian package is installed. Reopen Fate UI after it closes.',
  },
  'install-appimage': {
    label: 'Update AppImage',
    reopenLabel: null,
    ready: 'Linux may ask for administrator permission. The old AppImage will be kept as a backup.',
    handedOff: 'The AppImage is updated. Reopen Fate UI after it closes.',
  },
  'open-dmg': {
    label: 'Open disk image',
    reopenLabel: 'Open disk image again',
    ready: 'Open the disk image, then quit Fate UI before copying the app in Finder. macOS may ask for permission.',
    handedOff: 'Quit Fate UI and copy the app in Finder. Choose Keep Both or another folder to keep this version.',
  },
  'restart-appimage': {
    label: 'Restart to update',
    reopenLabel: null,
    ready: 'Fate UI will close so the update helper can replace the AppImage and try to reopen the app.',
    handedOff: 'The update helper is ready. Fate UI will close so it can apply the update and try to reopen the app.',
  },
  'show-appimage': {
    label: 'Show downloaded AppImage',
    reopenLabel: 'Show AppImage again',
    ready: 'Reveal the AppImage and move it to a folder you own without overwriting the old version. Quit Fate UI before launching the new one.',
    handedOff: 'The AppImage was revealed. Move it to a folder you own without overwriting the old version, then quit Fate UI before launching it.',
  },
} satisfies Record<UpdateAction, { label: string; reopenLabel: string | null; ready: string; handedOff: string }>;

export function readyUpdateTitle(version?: string) {
  return version ? `Fate UI ${version} download is ready` : 'Fate UI update download is ready';
}

export function presentUpdateState(state: UpdateState | null) {
  if (!state) return null;
  const action = state.action && updateActions[state.action];
  const version = state.version ? `Fate UI ${state.version}` : 'the Fate UI update';
  switch (state.status) {
    case 'idle': return { title: state.message };
    case 'checking': return { title: 'Checking for updates…', detail: state.message };
    case 'downloading': return { title: `Downloading ${version}…`, detail: state.message };
    case 'ready': return { title: state.message ? 'Could not open the update' : readyUpdateTitle(state.version), detail: state.message ?? action?.ready };
    case 'installing': return { title: 'Preparing to hand off the update…', detail: state.message };
    case 'handed-off': return { title: 'Update handed off', detail: state.message ?? action?.handedOff ?? 'Follow any prompts to finish updating.' };
    case 'error': return { title: 'Update could not continue', detail: state.message ?? 'Check for updates again or visit GitHub Releases.' };
    case 'cancelled': return { title: state.message ?? 'Update cancelled.' };
    case 'unavailable': return { title: state.message ?? 'Background updates are unavailable. You can update from GitHub Releases.' };
  }
}
