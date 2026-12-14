import { getFateApiOptional } from '../platform/api';
import { usePersistenceStore } from './persistenceStore';
import { useTaskStore } from './taskStore';

type ReadFlags = { loading: boolean; readFailed: boolean };
type SessionRecord<T> = {
  getState(): ReadFlags & {
    projectPath: string | null;
    sessionId: string | null;
    selectionGeneration: number;
    hydrate: (generation: number, value: T | null) => boolean;
  };
  setState(flags: ReadFlags): void;
};

/** A missing record and an unreadable record have different actions. Never
 * replace a newer live snapshot with a late read, even in the same session. */
function load<T>(store: SessionRecord<T>, read: (() => Promise<T | null>) | null) {
  const { projectPath, sessionId, selectionGeneration, hydrate } = store.getState();
  if (!projectPath || !sessionId || !read) {
    hydrate(selectionGeneration, null);
    return;
  }
  let active = true;
  store.setState({ loading: true, readFailed: false });
  const pending = () => active && store.getState().selectionGeneration === selectionGeneration && store.getState().loading;
  const fail = () => { if (pending()) store.setState({ loading: false, readFailed: true }); };
  void read().then((value) => {
    if (pending() && !hydrate(selectionGeneration, value)) fail();
  }).catch(fail);
  return () => { active = false; };
}

export function loadDesktopPersistence() {
  const api = getFateApiOptional();
  return load(usePersistenceStore, typeof api?.getPersistence === 'function' ? () => api.getPersistence() : null);
}

export function loadDesktopTasks() {
  const api = getFateApiOptional();
  return load(useTaskStore, typeof api?.getTaskList === 'function' ? () => api.getTaskList() : null);
}
