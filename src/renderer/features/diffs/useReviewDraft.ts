import { getDesktopConnectionState } from '../../platform/api';
import { useDesktopHomeStore } from '../../platform/desktopHome';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

/** Rejection can finish after a project switch. Keep the initiating draft's identity. */
export function useReviewDraft() {
  const projectPath = useWorkspaceStore((state) => state.projectPath);
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const connectionGeneration = getDesktopConnectionState()?.generation ?? null;
  const home = useDesktopHomeStore();
  const navigation = home?.getState().navigation;
  return (text: string, undoId?: string) => {
    const ui = useUiStore.getState();
    const { runtime, source, pendingSessionSwitch } = useRuntimeStore.getState();
    if (!projectPath || projectPath !== runtime.project?.path || source !== 'desktop' || pendingSessionSwitch
      || runtime.sessionId !== sessionId || home?.getState().navigation !== navigation || home?.getState().view === 'home'
      || (getDesktopConnectionState()?.generation ?? null) !== connectionGeneration) {
      ui.showToast({ kind: 'warning', title: 'Session changed', message: 'Review skipped. The draft is unchanged.' });
      return;
    }
    if (ui.wideLayout?.mode === 'single' && !ui.inspectorCollapsed) {
      home?.getState().openSession(navigation);
      ui.toggleInspector();
    }
    const origin = { kind: 'review' as const, source, connectionGeneration, projectPath, sessionId, undoId };
    ui.requestComposerFollowUp(origin, text);
    return () => ui.requestComposerFollowUp({ ...origin, retract: true }, text);
  };
}
