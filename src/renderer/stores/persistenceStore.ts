import { create } from 'zustand';
import type { PersistenceView, PersistenceUpdate } from '../../shared/contracts/persistence';

interface PersistenceStore {
  projectPath: string | null;
  sessionId: string | null;
  run: PersistenceView | null;
  removedRunId: string | null;
  loading: boolean;
  readFailed: boolean;
  selectionGeneration: number;
  selectSession: (projectPath: string | null, sessionId: string | null) => number;
  hydrate: (generation: number, run: PersistenceView | null) => boolean;
  applyEvents: (events: readonly PersistenceUpdate[]) => void;
}

function matches(state: PersistenceStore, run: PersistenceUpdate) {
  return run.projectPath === state.projectPath && run.sessionId === state.sessionId;
}

export const usePersistenceStore = create<PersistenceStore>((set, get) => ({
  projectPath: null, sessionId: null, run: null, removedRunId: null, loading: false, readFailed: false, selectionGeneration: 0,
  selectSession: (projectPath, sessionId) => {
    const selectionGeneration = get().selectionGeneration + 1;
    set({ projectPath, sessionId, run: null, removedRunId: null, loading: Boolean(projectPath && sessionId), readFailed: false, selectionGeneration });
    return selectionGeneration;
  },
  hydrate: (generation, run) => {
    const state = get();
    if (generation !== state.selectionGeneration || (run && !matches(state, run))) return false;
    // Live events win over a late read, even if a new run has revision 1.
    if (run && run.id === state.removedRunId) return false;
    if (state.run && (run?.id !== state.run.id || run.revision < state.run.revision)) return true;
    set({ run, loading: false, readFailed: false });
    return true;
  },
  applyEvents: (events) => set((state) => {
    let run = state.run;
    let removedRunId = state.removedRunId;
    let received = false;
    for (const update of events) {
      if (!matches(state, update)) continue;
      if ('removed' in update) {
        if (run && run.id !== update.id) continue;
        removedRunId = update.id;
        run = null;
      } else {
        if (update.id === removedRunId) continue;
        if (run?.id === update.id && run.revision > update.revision) continue;
        run = update;
      }
      received = true;
    }
    return received ? { run, removedRunId, loading: false, readFailed: false } : state;
  }),
}));

// Capture the original selection before awaiting an asynchronous control.
export function captureRunUpdate() {
  const { selectionGeneration, run } = usePersistenceStore.getState();
  return (next: PersistenceView) => {
    const current = usePersistenceStore.getState();
    return current.run?.id === run?.id && next.id === run?.id && current.hydrate(selectionGeneration, next);
  };
}
