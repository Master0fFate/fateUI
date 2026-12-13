import { dialog, shell, type BrowserWindow, type OpenDialogOptions } from 'electron';
import type { ProjectTrustPort } from '../../core/ports';
import type { PermissionLevel } from '../../shared/contracts/ipc';
import { PiDesktopError } from '../pi/errors';

const accessSummary = {
  'read-only': 'Read-only disables agent edits and shell commands.',
  edit: 'Edit files allows agent edits in this folder without shell commands.',
  'full-access': 'Full access lets the agent run commands and access files outside this folder as you.',
} satisfies Record<PermissionLevel, string>;

const dialogText = (value: string) => value.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, '�');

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

  trustDecision(owner?: BrowserWindow, chatAccess?: PermissionLevel): ProjectTrustPort {
    return {
      decide: async ({ name, path }) => {
        const buttons = chatAccess ? ['Trust and start chat', 'Cancel'] : ['Trust and open', 'Open without Pi', 'Cancel'];
        const cancelId = buttons.length - 1;
        const prompt = {
          type: 'warning' as const,
          title: 'Trust this project?',
          message: `Trust “${dialogText(name || path)}”?`,
          detail: [
            dialogText(path),
            'Fate UI remembers trust for this folder. Project packages and language servers may run code.',
            chatAccess ? accessSummary[chatAccess] : `Check agent access in the composer. ${accessSummary['full-access']}`,
            'The manual terminal runs separately as you.',
          ].join('\n\n'),
          buttons,
          defaultId: cancelId,
          cancelId,
          noLink: true,
        };
        const confirmation = owner ? await dialog.showMessageBox(owner, prompt) : await dialog.showMessageBox(prompt);
        return confirmation.response === 0 ? 'trust' : !chatAccess && confirmation.response === 1 ? 'open-without-pi' : 'cancel';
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
