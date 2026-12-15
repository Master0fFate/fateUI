import { SkinGlyph } from '../skins/SkinProvider';
import { CheckCircle2, CircleAlert, Info, MessageSquarePlus, TriangleAlert, Undo2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AppTooltip } from './AppTooltip';
import { useUiStore } from '../stores/uiStore';
import { getDesktopApiOptional } from '../platform/api';

export function AppToast() {
  const [addedReview, setAddedReview] = useState<number>();
  const toast = useUiStore((state) => state.toast);
  const dismissToast = useUiStore((state) => state.dismissToast);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(dismissToast, toast.updateKey || toast.undo ? 12_000 : toast.kind === 'error' ? 7_000 : 4_500);
    return () => window.clearTimeout(timeout);
  }, [dismissToast, toast]);

  if (!toast) return null;
  const Icon = toast.kind === 'success'
    ? CheckCircle2
    : toast.kind === 'warning'
      ? TriangleAlert
      : toast.kind === 'error'
        ? CircleAlert
        : Info;

  return (
    <div className={`app-toast app-toast--${toast.kind}`} role={toast.kind === 'error' || toast.kind === 'warning' ? 'alert' : 'status'} aria-atomic="true">
      <Icon size={17} aria-hidden="true" />
      <div>
        <strong>{toast.title}</strong><span>{toast.message}</span>
        {toast.updateKey && <button className="update-notice-action" type="button" onClick={() => {
          dismissToast();
          const showFailure = (message = 'Check for updates again in Settings.') => useUiStore.getState()
            .showToast({ kind: 'error', title: 'Could not open the update', message });
          const desktop = getDesktopApiOptional();
          if (!desktop?.installUpdate) { showFailure(); return; }
          void desktop.installUpdate().then((state) => {
            if (state.status === 'error' || state.status === 'unavailable') showFailure(state.message);
            if (state.status === 'handed-off' && state.message && (state.action === 'show-appimage' || state.action === 'open-dmg')) {
              useUiStore.getState().showToast({ kind: 'info', title: 'Finish updating Fate UI', message: state.message });
            }
          }, () => showFailure());
        }}>{toast.kind === 'warning' ? 'Retry' : 'Install update…'}</button>}
      </div>
      <div className="app-toast-actions">
        {toast.undo && <AppTooltip content="Undo"><button type="button" aria-label="Undo" onClick={() => {
          if (useUiStore.getState().toast?.id !== toast.id) return;
          dismissToast();
          void toast.undo?.().catch((error: unknown) => {
            useUiStore.getState().showToast({ kind: 'error', title: 'Undo unavailable',
              message: error instanceof Error ? error.message : 'The original change could not be restored.' });
          });
        }}><SkinGlyph text="rev"><Undo2 size={15} aria-hidden="true" /></SkinGlyph></button></AppTooltip>}
        {toast.addReviewToChat && addedReview !== toast.id && (
          <AppTooltip content="Add rejected hunk to chat"><button type="button" aria-label="Add rejected hunk to chat" onClick={() => {
            if (useUiStore.getState().toast?.id !== toast.id) return;
            setAddedReview(toast.id);
            toast.addReviewToChat?.();
          }}><SkinGlyph text="add"><MessageSquarePlus size={15} aria-hidden="true" /></SkinGlyph></button></AppTooltip>
        )}
        <button type="button" aria-label="Dismiss notification" onClick={dismissToast}><SkinGlyph text="x"><X size={13} aria-hidden="true" /></SkinGlyph></button>
      </div>
    </div>
  );
}
