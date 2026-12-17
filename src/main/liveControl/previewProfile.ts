import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

type MediaSwitches = Pick<Electron.CommandLine, 'hasSwitch' | 'getSwitchValue' | 'removeSwitch' | 'appendSwitch'>;
const deviceSwitch = 'use-fake-device-for-media-stream';
const fileSwitch = 'use-file-for-fake-audio-capture';
const audioError = 'Use the explicit fake device and a synthetic WAV file inside the isolated profile.';
const maxWavBytes = 180n * 16_000n * 2n + 65_536n;

function directoryIdentity(directory: string): () => boolean {
  const initial = lstatSync(directory, { bigint: true });
  if (!initial.isDirectory() || path.relative(directory, realpathSync.native(directory))) {
    throw new Error('Live Control requires an ordinary local fixture directory.');
  }
  return () => {
    const current = lstatSync(directory, { bigint: true });
    return current.isDirectory() && current.dev === initial.dev && current.ino === initial.ino && current.birthtimeNs === initial.birthtimeNs;
  };
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return path.isAbsolute(candidate) && path.resolve(candidate) === candidate && relative !== '' && relative !== '..'
    && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    && (process.platform !== 'win32' || !relative.includes(':'));
}

function prepareAudio(root: string, mic: string | undefined, switches: MediaSwitches, argv: readonly string[]) {
  const args = argv.filter((arg) => /^(?:--?|\/)(?:use-fake-device-for-media-stream|use-file-for-fake-audio-capture)(?:=|$)/i.test(arg));
  const file = switches.getSwitchValue(fileSwitch);
  if (['use-fake-ui-for-media-stream', 'auto-accept-camera-and-microphone-capture', 'use-file-for-fake-video-capture']
    .some((key) => switches.hasSwitch(key))) throw new Error(audioError);
  if (mic === undefined && !args.length && !switches.hasSwitch(deviceSwitch) && !switches.hasSwitch(fileSwitch)) return null;
  if (mic !== '1' || !switches.hasSwitch(deviceSwitch) || switches.getSwitchValue(deviceSwitch) !== '' || !switches.hasSwitch(fileSwitch)
    || args.length !== 2 || !args.includes(`--${deviceSwitch}`) || !args.includes(`--${fileSwitch}=${file}`)) throw new Error(audioError);
  const wav = file.replace(/%noloop$/, '');
  if (!inside(root, wav) || wav.includes('%') || wav.trim() !== wav || path.extname(wav).toLowerCase() !== '.wav') throw new Error(audioError);
  const parentCurrent = directoryIdentity(path.dirname(wav));
  const initial = lstatSync(wav, { bigint: true });
  if (!initial.isFile() || initial.nlink !== 1n || initial.size < 44n || initial.size > maxWavBytes
    || path.relative(wav, realpathSync.native(wav))) throw new Error(audioError);
  const fd = openSync(wav, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    const header = Buffer.alloc(12);
    if (opened.dev !== initial.dev || opened.ino !== initial.ino || opened.nlink !== 1n || readSync(fd, header) !== header.length
      || header.toString('latin1', 0, 4) !== 'RIFF' || header.toString('latin1', 8) !== 'WAVE'
      || BigInt(header.readUInt32LE(4) + 8) !== initial.size) throw new Error(audioError);
  } finally { closeSync(fd); }
  const approved = `${wav}%noloop`;
  if (file !== approved) {
    switches.removeSwitch(fileSwitch);
    switches.appendSwitch(fileSwitch, approved);
  }
  const current = () => {
    try {
      if (!switches.hasSwitch(deviceSwitch) || switches.getSwitchValue(deviceSwitch) !== ''
        || switches.getSwitchValue(fileSwitch) !== approved || !parentCurrent()) return false;
      const stat = lstatSync(wav, { bigint: true });
      return stat.isFile() && stat.nlink === 1n && stat.dev === initial.dev && stat.ino === initial.ino
        && stat.size === initial.size && stat.ctimeNs === initial.ctimeNs && stat.mtimeNs === initial.mtimeNs
        && !path.relative(wav, realpathSync.native(wav));
    } catch { return false; }
  };
  if (!current()) throw new Error(audioError);
  return current;
}

export function prepareLiveControlProfile(
  profile: string | undefined, normalUserData: string, env: NodeJS.ProcessEnv, switches: MediaSwitches, argv: readonly string[],
) {
  if (!profile || !path.isAbsolute(profile) || env.PI_OFFLINE === undefined || env.VITE_DEV_SERVER_URL
    || env.FATE_DESKTOP_CONNECTION_PROFILES || switches.hasSwitch('user-data-dir')
    || env.TRANSCRIBE_LIBRARY !== undefined || env.TRANSCRIBE_CUDA_RUNTIME_DIR !== undefined
    || env.GGML_BACKEND_PATH !== undefined || env.TRANSCRIBE_DUMP_DIR !== undefined) {
    throw new Error('Live Control requires an offline development build and a dedicated local profile without overrides.');
  }
  const root = path.resolve(profile);
  if (path.dirname(root) === root || process.platform === 'win32' && root.startsWith('\\\\')) throw new Error('Live Control requires a local fixture profile.');
  if (!path.isAbsolute(normalUserData) || !path.relative(normalUserData, root)) {
    throw new Error('Choose a separate Live Control fixture, not the normal application profile.');
  }
  const rootCurrent = directoryIdentity(root);
  const marker = lstatSync(path.join(root, '.fate-live-control-fixture'), { throwIfNoEntry: false });
  if (!marker?.isFile() || marker.nlink !== 1 || marker.size !== 0) {
    throw new Error('Create an empty .fate-live-control-fixture file in a dedicated test profile.');
  }
  const agentDir = path.join(root, 'pi-agent');
  const directories = {
    FATE_GUI_DATA_DIR: path.join(root, 'fateGUI'),
    FATE_LOCK_DIR: path.join(root, 'fate-locks'),
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: path.join(agentDir, 'sessions'),
  };
  for (const [key, directory] of Object.entries(directories)) {
    const configured = env[key];
    if (configured !== undefined && (!path.isAbsolute(configured) || path.relative(configured, directory))) {
      throw new Error('Live Control cannot use directories outside its isolated profile.');
    }
    if (lstatSync(directory, { throwIfNoEntry: false })) directoryIdentity(directory);
  }
  const audioCurrent = prepareAudio(root, env.FATE_LIVE_CONTROL_PREVIEW_MIC, switches, argv);
  const workspace = path.join(root, 'workspace');
  const pinProject = (project: string) => {
    if (!inside(workspace, project)) return null;
    try {
      if (!rootCurrent()) return null;
      const workspaceCurrent = directoryIdentity(workspace);
      const projectCurrent = directoryIdentity(project);
      return () => {
        try { return rootCurrent() && workspaceCurrent() && projectCurrent() && !path.relative(project, realpathSync.native(project)); }
        catch { return false; }
      };
    } catch { return null; }
  };
  Object.assign(env, directories);
  return Object.freeze({ dataRoot: directories.FATE_GUI_DATA_DIR, pinProject, audioCurrent });
}

export type LiveControlProfile = ReturnType<typeof prepareLiveControlProfile>;
