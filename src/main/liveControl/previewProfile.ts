import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

type MediaSwitches = Pick<Electron.CommandLine, 'hasSwitch' | 'getSwitchValue' | 'removeSwitch' | 'appendSwitch'>;
const deviceSwitch = 'use-fake-device-for-media-stream';
const fileSwitch = 'use-file-for-fake-audio-capture';
const audioError = 'Use the explicit fake device and a synthetic WAV file inside the isolated profile.';
const wavSampleRate = 16_000;
const wavFrameBytes = 2;
const maxPcmBytes = 180 * wavSampleRate * wavFrameBytes;
const maxWavOverhead = 65_536;
const maxWavBytes = BigInt(maxPcmBytes + maxWavOverhead);
const maxWavChunks = 64;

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

function validateWav(fd: number, size: number): void {
  const header = Buffer.alloc(18);
  const read = (offset: number, length: number) => {
    if (readSync(fd, header, 0, length, offset) !== length) throw new Error(audioError);
  };
  read(0, 12);
  if (header.toString('latin1', 0, 4) !== 'RIFF' || header.readUInt32LE(4) + 8 !== size
    || header.toString('latin1', 8, 12) !== 'WAVE') throw new Error(audioError);

  let chunks = 0;
  const chunkAt = (offset: number, limit: number) => {
    if (++chunks > maxWavChunks || offset + 8 > limit) throw new Error(audioError);
    read(offset, 8);
    const id = header.toString('latin1', 0, 4);
    const length = header.readUInt32LE(4);
    const start = offset + 8;
    const next = start + length + length % 2;
    if (next > limit) throw new Error(audioError);
    if (length % 2) {
      read(next - 1, 1);
      if (header[0] !== 0) throw new Error(audioError);
    }
    return { id, start, length, next };
  };

  let hasFormat = false;
  let hasInfo = false;
  let declaredFrames: number | undefined;
  let dataBytes = 0;
  for (let offset = 12; offset < size;) {
    const { id, start, length, next } = chunkAt(offset, size);
    if (id === 'fmt ') {
      if (hasFormat || (length !== 16 && length !== 18)) throw new Error(audioError);
      read(start, length);
      if (header.readUInt16LE(0) !== 1 || header.readUInt16LE(2) !== 1 || header.readUInt32LE(4) !== wavSampleRate
        || header.readUInt32LE(8) !== wavSampleRate * wavFrameBytes || header.readUInt16LE(12) !== wavFrameBytes
        || header.readUInt16LE(14) !== 16 || (length === 18 && header.readUInt16LE(16) !== 0)) throw new Error(audioError);
      hasFormat = true;
    } else if (id === 'data') {
      if (!hasFormat || dataBytes || !length || length > maxPcmBytes || length % wavFrameBytes) throw new Error(audioError);
      dataBytes = length;
    } else if (id === 'fact') {
      if (!hasFormat || declaredFrames !== undefined || length !== 4) throw new Error(audioError);
      read(start, 4);
      declaredFrames = header.readUInt32LE(0);
    } else if (id === 'LIST') {
      if (hasInfo || length < 4) throw new Error(audioError);
      read(start, 4);
      if (header.toString('latin1', 0, 4) !== 'INFO') throw new Error(audioError);
      hasInfo = true;
      for (let pos = start + 4; pos < start + length;) {
        const field = chunkAt(pos, start + length);
        if (!/^I[A-Z0-9 ]{3}$/.test(field.id)) throw new Error(audioError);
        pos = field.next;
      }
    } else if (id !== 'JUNK' && id !== 'PAD ') throw new Error(audioError);
    offset = next;
  }
  if (!dataBytes || size - dataBytes > maxWavOverhead
    || (declaredFrames !== undefined && declaredFrames * wavFrameBytes !== dataBytes)) throw new Error(audioError);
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
  const sameFile = (stat: typeof initial) => stat.isFile() && stat.nlink === 1n && stat.dev === initial.dev && stat.ino === initial.ino
    && stat.size === initial.size && stat.ctimeNs === initial.ctimeNs && stat.mtimeNs === initial.mtimeNs;
  const fd = openSync(wav, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!sameFile(fstatSync(fd, { bigint: true }))) throw new Error(audioError);
    validateWav(fd, Number(initial.size));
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
      return sameFile(lstatSync(wav, { bigint: true })) && !path.relative(wav, realpathSync.native(wav));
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
