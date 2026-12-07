export interface LaunchDispatcherDeps<WindowHandle> {
  /** True when the handle is still usable (not destroyed). */
  isLive: (handle: WindowHandle) => boolean;
  /** Report a failure to open a project (for example an invalid forwarded path). */
  reportLaunchError: (error: unknown) => void;
  /** Invoked when the last open window closes. */
  onLastWindowClosed: () => void;
}

export class LaunchDispatcher<WindowHandle = unknown> {
  private readonly openHandles = new Set<WindowHandle>();
  private focusedHandle: WindowHandle | null = null;
  private rendererReady = false;
  private pendingProjectPath: string | null = null;
  private projectPathOpener: ((projectPath: string, owner: WindowHandle) => Promise<unknown>) | null = null;

  constructor(private readonly deps: LaunchDispatcherDeps<WindowHandle>) {}

  /** Track a newly created window; the first becomes focused by default. */
  register(handle: WindowHandle): void {
    this.openHandles.add(handle);
    if (this.focusedHandle === null) this.focusedHandle = handle;
  }

  setFocused(handle: WindowHandle): void {
    this.focusedHandle = handle;
  }

  /** Register the IPC-backed opener. Until this is set, paths stay pending. */
  setOpener(opener: (projectPath: string, owner: WindowHandle) => Promise<unknown>): void {
    this.projectPathOpener = opener;
  }

  markRendererReady(): void {
    this.rendererReady = true;
  }

  isRendererReady(): boolean {
    return this.rendererReady;
  }

  setPendingProjectPath(projectPath: string | null): void {
    this.pendingProjectPath = projectPath;
  }

  getPendingProjectPath(): string | null {
    return this.pendingProjectPath;
  }

  /** The focused window when it is still live, otherwise the first live window. */
  activeHandle(): WindowHandle | null {
    const focused = this.focusedHandle;
    if (focused && this.openHandles.has(focused) && this.deps.isLive(focused)) return focused;
    for (const handle of this.openHandles) if (this.deps.isLive(handle)) return handle;
    return null;
  }

  /**
   * Open the project path immediately when the renderer, opener, and an owner
   * are ready; otherwise keep it pending. Returns true when dispatched now.
   */
  dispatch(projectPath: string): boolean {
    const owner = this.activeHandle();
    if (!this.projectPathOpener || !this.rendererReady || !owner) {
      this.pendingProjectPath = projectPath;
      return false;
    }
    this.pendingProjectPath = null;
    void this.projectPathOpener(projectPath, owner).catch(this.deps.reportLaunchError);
    return true;
  }

  runInitialLaunch(consumeLaunchError: () => unknown | null): void {
    this.rendererReady = true;
    const launchError = consumeLaunchError();
    if (launchError !== null && launchError !== undefined) this.deps.reportLaunchError(launchError);
    if (this.pendingProjectPath) this.dispatch(this.pendingProjectPath);
  }

  /** Bookkeeping for a closing window. Returns true when it was the last one. */
  close(handle: WindowHandle): boolean {
    this.openHandles.delete(handle);
    if (this.focusedHandle === handle) this.focusedHandle = null;
    if (this.openHandles.size === 0) {
      this.rendererReady = false;
      this.deps.onLastWindowClosed();
      return true;
    }
    return false;
  }

  openWindowCount(): number {
    return this.openHandles.size;
  }
}
