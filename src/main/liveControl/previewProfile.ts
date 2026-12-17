import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

export function prepareLiveControlProfile(profile: string | undefined, env: NodeJS.ProcessEnv): void {
  if (!profile || !path.isAbsolute(profile) || env.PI_OFFLINE === undefined || env.VITE_DEV_SERVER_URL
    || env.FATE_DESKTOP_CONNECTION_PROFILES) {
    throw new Error('Live Control requires an unpackaged offline build and a dedicated, existing absolute profile folder.');
  }
  const root = path.resolve(profile);
  if (process.platform === 'win32' && root.startsWith('\\\\')) throw new Error('Live Control requires a local fixture profile.');
  const compare = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (!lstatSync(root).isDirectory() || compare(realpathSync(root)) !== compare(root)) {
    throw new Error('The Live Control profile must be a real, private fixture folder.');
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
    if (configured !== undefined && compare(path.resolve(configured)) !== compare(directory)
      || existsSync(directory) && (!lstatSync(directory).isDirectory() || compare(realpathSync(directory)) !== compare(directory))) {
      throw new Error('Live Control cannot use directories outside its isolated profile.');
    }
  }
  Object.assign(env, directories);
}

export function assertLiveControlAudioFixture(profile: string | undefined, audioPath: string): void {
  if (!profile || !path.isAbsolute(audioPath) || path.extname(audioPath).toLowerCase() !== '.wav') {
    throw new Error('Fake Live Control audio must be an absolute WAV path inside its isolated profile.');
  }
  const contained = (parent: string, file: string) => {
    const relative = path.relative(parent, file);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  if (!contained(profile, audioPath) || !lstatSync(audioPath).isFile() || !contained(realpathSync(profile), realpathSync(audioPath))) {
    throw new Error('Fake Live Control audio must be an ordinary file within its isolated profile.');
  }
}
