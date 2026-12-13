import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

// Only Chromium is isolated per checkout. A shared Fate data directory must
// use the same profile lock as the installed app, including any explicit override.
export function developmentDesktopEnvironment(profile, env = process.env) {
  return {
    ...env,
    VITE_DEV_SERVER_URL: env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173',
    FATE_GUI_DATA_DIR: profile.fateGuiData,
  };
}

export function resolveDevelopmentProfile(projectRoot, env = process.env) {
  const normalizedRoot = path.resolve(projectRoot);
  const projectKey = createHash('sha256').update(normalizedRoot).digest('hex').slice(0, 12);
  const configuredRoot = env.PI_DESKTOP_DEV_PROFILE?.trim();
  const profileRoot = configuredRoot
    ? path.resolve(configuredRoot)
    : path.join(tmpdir(), 'fate-ui-dev', projectKey);
  const configuredDataRoot = env.FATE_GUI_DATA_DIR?.trim();

  return {
    profileRoot,
    electronUserData: path.join(profileRoot, 'electron'),
    fateGuiData: configuredDataRoot ? path.resolve(configuredDataRoot) : path.join(homedir(), '.pi', 'fateGUI'),
  };
}
