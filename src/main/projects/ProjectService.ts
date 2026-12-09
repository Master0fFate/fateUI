import type { BrowserWindow } from 'electron';
import path from 'node:path';
import type { ProjectState } from '../../shared/contracts/ipc';
import { desktopFateDataRoot } from '../../core/FatePaths';
import { canonicalizeProjectPath, ProjectTrustService, type ProjectActivation } from '../../core/projects/ProjectTrustService';
import { PiDesktopError } from '../pi/errors';
import { DesktopProjectAdapter } from './DesktopProjectAdapter';

export { canonicalizeProjectPath, type ProjectActivation } from '../../core/projects/ProjectTrustService';

/** Desktop compatibility facade. It retains the existing callers and single trust writer. */
export class ProjectService extends ProjectTrustService {
  constructor(dataRoot = desktopFateDataRoot(), private readonly desktop = new DesktopProjectAdapter(), private readonly portable = false) {
    super(dataRoot);
  }

  override assertTrustedProject(projectPath: string): void {
    if (this.portable) {
      const current = this.getCurrent();
      const normalized = path.normalize(projectPath);
      const same = process.platform === 'win32'
        ? current !== null && current.path.toLowerCase() === normalized.toLowerCase()
        : current?.path === normalized;
      if (current?.trusted && same) return;
    }
    super.assertTrustedProject(projectPath);
  }

  async select(owner?: BrowserWindow): Promise<ProjectState | null> {
    const activation = await this.prepareSelect(owner);
    return activation ? this.commitActivation(activation) : null;
  }

  async prepareSelect(owner?: BrowserWindow): Promise<ProjectActivation | null> {
    const selected = await this.desktop.selectProject(await this.lastProjectPath(), owner);
    return selected ? this.prepareOpenPath(selected, owner, true) : null;
  }

  async pickHomeFolder(owner?: BrowserWindow): Promise<string | null> {
    const selected = await this.desktop.selectProject(await this.lastProjectPath(), owner);
    return selected ? canonicalizeProjectPath(selected) : null;
  }

  async openPath(projectPath: string, owner?: BrowserWindow): Promise<ProjectState | null> {
    const activation = await this.prepareOpenPath(projectPath, owner);
    return activation ? this.commitActivation(activation) : null;
  }

  async prepareOpenPath(projectPath: string, owner?: BrowserWindow, explicit = false): Promise<ProjectActivation | null> {
    if (this.portable) {
      const canonical = await canonicalizeProjectPath(projectPath);
      const current = this.getCurrent();
      if (explicit || (current?.trusted === true && current.path === canonical)) {
        return this.prepareRegisteredProject(projectPath, { isRegistered: (candidate) => candidate === canonical });
      }
    }
    return this.prepareProjectPath(projectPath, this.desktop.trustDecision(owner));
  }

  async prepareHomeOpenPath(projectPath: string, owner: BrowserWindow, assertCurrent: () => void): Promise<(ProjectActivation & { assertStartup(): void; freshTrust: boolean }) | null> {
    if (this.portable) {
      assertCurrent();
      const canonical = await canonicalizeProjectPath(projectPath);
      const activation = await this.prepareRegisteredProject(projectPath, { isRegistered: (candidate) => candidate === canonical });
      assertCurrent();
      if (activation.project.path !== projectPath) throw new PiDesktopError({ code: 'INVALID_PROJECT', message: 'The selected folder changed.', retryable: true });
      return { ...activation, assertStartup: () => assertCurrent(), freshTrust: true };
    }
    const native = this.desktop.trustDecision(owner);
    let receipt: string | null = null;
    const assertStartup = () => {
      assertCurrent();
      if (receipt !== projectPath) this.assertTrustedProject(projectPath);
    };
    const activation = await this.prepareProjectPath(projectPath, {
      decide: async (target) => {
        assertCurrent();
        if (target.path !== projectPath) throw new PiDesktopError({ code: 'INVALID_PROJECT', message: 'The selected folder changed.', retryable: true });
        const decision = await native.decide(target);
        assertCurrent();
        if (decision === 'trust') receipt = target.path;
        return decision;
      },
    }, assertStartup);
    if (!activation?.project.trusted) return null;
    if (activation.project.path !== projectPath) throw new PiDesktopError({ code: 'INVALID_PROJECT', message: 'The selected folder changed.', retryable: true });
    assertStartup();
    return { ...activation, assertStartup, freshTrust: receipt === projectPath };
  }

  async revealPath(projectPath: string): Promise<{ opened: true }> {
    return this.desktop.revealProject(await this.prepareSessionListPath(projectPath));
  }

  async selectFile(owner?: BrowserWindow): Promise<string | null> {
    const project = this.getCurrent();
    if (!project) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'Open a project before referencing a file.', retryable: true });
    const selected = await this.desktop.selectFile(project.path, owner);
    return selected ? this.validateSelectedFilePath(selected, project) : null;
  }

  async revealCurrent(openPath?: (projectPath: string) => Promise<string>): Promise<{ opened: true }> {
    return this.desktop.revealProject(await this.validateRevealCurrentPath(), openPath);
  }
}
