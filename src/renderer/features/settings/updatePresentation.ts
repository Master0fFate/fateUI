import type { UpdateAction, UpdateState } from '../../../shared/contracts/ipc';

export const updateActions = {
  'open-installer': {
    label: 'Open installer',
    reopenLabel: 'Open installer again',
    ready: 'Open the Windows setup wizard and follow its prompts to install the new version separately.',
    handedOff: 'Windows was asked to open the setup wizard. Follow its prompts to install the new version.',
  },
  'open-dmg': {
    label: 'Open disk image',
    reopenLabel: 'Open disk image again',
    ready: 'Open the disk image, then copy Fate UI to another folder or choose Keep Both in Finder to keep this version.',
    handedOff: 'macOS was asked to open the disk image. In Finder, copy Fate UI to another folder or choose Keep Both, then quit this version before opening the new one.',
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
    case 'ready': return { title: readyUpdateTitle(state.version), detail: state.message ?? action?.ready };
    case 'installing': return { title: 'Preparing to hand off the update…', detail: state.message };
    case 'handed-off': return { title: 'Update handed off', detail: state.message ?? action?.handedOff ?? 'Follow any prompts to finish updating.' };
    case 'error': return { title: 'Update could not continue', detail: state.message ?? 'Check for updates again or visit GitHub Releases.' };
    case 'cancelled': return { title: state.message ?? 'Update cancelled.' };
    case 'unavailable': return { title: state.message ?? 'Background updates are unavailable. You can update from GitHub Releases.' };
  }
}
