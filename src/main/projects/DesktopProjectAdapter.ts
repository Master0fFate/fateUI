import { dialog, shell, type BrowserWindow, type OpenDialogOptions } from 'electron';
import type { ProjectTrustPort } from '../../core/ports';
import { PiDesktopError } from '../pi/errors';

/** Native UI stays here; the portable trust store never receives a BrowserWindow. */
export class DesktopProjectAdapter {
  async selectProject(defaultPath?: string, owner?: BrowserWindow): Promise<string | null> {
    const options: OpenDialogOptions = {
      properties: ['openDirectory'],
      title: 'Open project in Fate UI',
      ...(defaultPath ? { defaultPath } : {}),
    };
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  }

  trustDecision(owner?: BrowserWindow): ProjectTrustPort {
    return {
      decide: async ({ name }) => {
        const prompt = {
          type: 'warning' as const,
          title: 'Trust this project?',
          message: `Do you trust “${name}”?`,
          detail: `With healthy permission storage, ordinary local Pi sessions without a saved grant start with Full access unless a lower limit applies. Pi can run shell commands and access files outside the project with your account's permissions. Choose Read only or Edit files in the composer to restrict the session; saved permissions restore within the host limit. Trusted project settings, skills, prompts, and configured packages may be loaded. Fate UI blocks project-local Pi extensions, but enabled language servers can run project code. The manual terminal is separate and is not sandboxed.`,
          buttons: ['Trust and open', 'Open without Pi', 'Cancel'],
          defaultId: 2,
          cancelId: 2,
          noLink: true,
        };
        const confirmation = owner ? await dialog.showMessageBox(owner, prompt) : await dialog.showMessageBox(prompt);
        return confirmation.response === 2 ? 'cancel' : confirmation.response === 0 ? 'trust' : 'open-without-pi';
      },
    };
  }

  async selectFile(projectPath: string, owner?: BrowserWindow): Promise<string | null> {
    const options: OpenDialogOptions = { properties: ['openFile'], title: 'Reference a project file', defaultPath: projectPath };
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  }

  async revealProject(projectPath: string, openPath: (projectPath: string) => Promise<string> = shell.openPath): Promise<{ opened: true }> {
    const failure = await openPath(projectPath);
    if (failure) {
      throw new PiDesktopError({
        code: 'INVALID_PROJECT',
        message: `The file browser could not open the project: ${failure}`,
        actionable: 'Check that the project is still accessible, then retry.',
        retryable: true,
      });
    }
    return { opened: true };
  }
}
