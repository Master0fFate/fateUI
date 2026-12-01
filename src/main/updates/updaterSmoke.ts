export interface UpdaterSmokeDeps {
  error: (line: string) => void;
  exit: (code: number) => void;
}

export async function runUpdaterSmoke(deps: UpdaterSmokeDeps): Promise<void> {
  deps.error('PI_DESKTOP_UPDATER_SMOKE_FAILED Installer smoke is disabled because its DMG is not authenticated.');
  deps.exit(1);
}
