import type { PiRuntimeService } from '../../main/pi/PiRuntimeService';
import { emptyInputSchema } from '../../shared/contracts/ipc';
import {
  persistenceView, persistenceControlInputSchema,
} from '../../shared/contracts/persistence';
import type { AdmissionAuthority, SessionAdmission } from '../workspaces/WorkspaceAdmissionQueue';
import type { WorkspaceHandle } from '../workspaces/WorkspaceHandle';
import { assertScopedRead } from './agentHandlers';

/** The slider starts Persistence as part of prompt admission. Only run controls are exposed here. */
export function createPersistenceHandlers(runtime: PiRuntimeService) {
  return {
    async get(input: unknown) {
      emptyInputSchema.parse(input);
      const run = await runtime.getPersistence('view');
      return run === null ? null : persistenceView(run);
    },
    async control(input: unknown) { return persistenceView(await runtime.controlPersistence(persistenceControlInputSchema.parse(input))); },
  };
}

export function createScopedPersistenceHandlers(handle: WorkspaceHandle, authorize: () => AdmissionAuthority) {
  const handlers = createPersistenceHandlers(handle.runtime);
  const mutate = <T>(command: SessionAdmission, perform: () => Promise<T>) => handle.admission.run(command, authorize, () => {
    assertScopedRead(handle, authorize);
    return perform();
  });
  return {
    async get(input: unknown) {
      assertScopedRead(handle, authorize);
      const sessionId = handle.admission.snapshot().selectedSessionId;
      const result = await handlers.get(input);
      assertScopedRead(handle, authorize);
      if (handle.admission.snapshot().selectedSessionId !== sessionId) throw new Error('The selected session changed during the Persistence read.');
      return result;
    },
    control: (command: SessionAdmission, input: unknown) => mutate(command, () => handlers.control(input)),
  };
}
