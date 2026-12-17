import { ipcRenderer } from 'electron';
import { ipcChannels, type PiDesktopApi } from '../shared/contracts/ipc';
import { browserApi } from './browserApi';
import { computerUseApi } from './computerUseApi';
import { connectionApi } from './connectionApi';
import { learningApi } from './learningApi';
import { liveControlApi } from './liveControlApi';
import { mediaApi } from './mediaApi';
import { preferencesApi } from './preferencesApi';
import { runtimeApi } from './runtimeApi';
import { workspaceApi } from './workspaceApi';

export const piDesktopApi: PiDesktopApi = Object.freeze({
  reportRendererReady: () => ipcRenderer.send(ipcChannels.rendererReady),
  ...browserApi,
  ...computerUseApi,
  ...connectionApi,
  ...learningApi,
  liveControl: liveControlApi,
  ...mediaApi,
  ...preferencesApi,
  ...runtimeApi,
  ...workspaceApi,
});
