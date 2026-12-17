import { app } from 'electron';

type DesktopPrivilege = 'standard' | 'elevated' | 'unknown';

let windowsPrivilege: DesktopPrivilege | undefined;

export function desktopPrivilege(): DesktopPrivilege {
  if (process.platform !== 'win32') {
    const uid = process.getuid?.();
    const effective = process.geteuid?.();
    if (uid === 0 || effective === 0) return 'elevated';
    return uid !== undefined && uid === effective ? 'standard' : 'unknown';
  }
  if (windowsPrivilege) return windowsPrivilege;
  try {
    const level = app.getAppMetrics().find((metric) => metric.pid === process.pid)?.integrityLevel;
    if (level === 'medium') windowsPrivilege = 'standard';
    if (level === 'high') windowsPrivilege = 'elevated';
    return windowsPrivilege ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
