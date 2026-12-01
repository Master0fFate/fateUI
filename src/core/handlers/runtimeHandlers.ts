import type { PiRuntimeService } from '../../main/pi/PiRuntimeService';
import type { LocalChatIntent } from '../../main/agents/AgentRunTool';
import { WorkspaceAdmissionError, type AdmissionAuthority, type SessionAdmission } from '../workspaces/WorkspaceAdmissionQueue';
import type { WorkspaceHandle } from '../workspaces/WorkspaceHandle';
import {
  abortResultSchema, emptyInputSchema, promptAcceptanceSchema, promptInputSchema,
  queueMutationInputSchema, queueMutationResultSchema, runtimeStateSchema,
  setModelInputSchema, setThinkingInputSchema, setHyp3rc0d3InputSchema, sessionDirectMessageInputSchema, sessionMessagingCommand,
} from '../../shared/contracts/ipc';

/** Existing Pi admission/queue and permission rules stay in this captured runtime. */
export function createRuntimeHandlers(runtime: PiRuntimeService, resolveReferencePath?: (path: string) => Promise<string>,
  localDesktop = false, localGoogleIntent?: () => boolean, localChatWatch?: LocalChatIntent) {
  return {
    async prompt(input: unknown, expectedSessionId = runtime.getState(false).sessionId, reauthorize?: () => void) {
      const parsed = promptInputSchema.parse(input);
      const sessionReferences = parsed.sessionReferences
        ? await Promise.all(parsed.sessionReferences.map(async (reference) => {
          if (!resolveReferencePath) throw new Error('Session references require host-side path validation.');
          return { ...reference, projectPath: await resolveReferencePath(reference.projectPath) };
        })) : undefined;
      if (runtime.getState(false).sessionId !== expectedSessionId) throw new WorkspaceAdmissionError('STALE_SESSION');
      reauthorize?.();
      const prompt = { ...parsed, ...(sessionReferences ? { sessionReferences } : {}) };
      const messaging = localDesktop ? sessionMessagingCommand(prompt.text) : undefined;
      if (messaging) return promptAcceptanceSchema.parse(await runtime.configureSessionMessaging(messaging, prompt, expectedSessionId, reauthorize));
      return promptAcceptanceSchema.parse(await (/^\/reload$/iu.test(parsed.text)
        ? runtime.prompt(prompt, false, false, undefined, reauthorize)
        : runtime.prompt(prompt, false, false, undefined, undefined, localGoogleIntent, localChatWatch)));
    },
    async sendDirectMessage(input: unknown, reauthorize?: () => void) {
      if (!localDesktop) throw new Error('Direct saved-session messaging requires the local desktop.');
      const { sessionId, text, behavior } = sessionDirectMessageInputSchema.parse(input);
      return runtimeStateSchema.parse(await runtime.sendSessionMessage(sessionId, text, behavior, reauthorize));
    },
    async abort(input: unknown) {
      emptyInputSchema.parse(input);
      return abortResultSchema.parse(await runtime.abort());
    },
    async setModel(input: unknown) {
      const { provider, id } = setModelInputSchema.parse(input);
      return runtimeStateSchema.parse(await runtime.setModel(provider, id));
    },
    setThinking(input: unknown) {
      const { level } = setThinkingInputSchema.parse(input);
      return runtimeStateSchema.parse(runtime.setThinkingLevel(level));
    },
    async setHyp3rc0d3(input: unknown) {
      const { enabled } = setHyp3rc0d3InputSchema.parse(input);
      return runtimeStateSchema.parse(await runtime.setHyp3rc0d3(enabled));
    },
    async mutateQueue(input: unknown) {
      return queueMutationResultSchema.parse(await runtime.mutateQueuedMessage(queueMutationInputSchema.parse(input)));
    },
  };
}

/** The host must first resolve this handle through registry membership and generation checks. */
export function createScopedRuntimeHandlers(handle: WorkspaceHandle, authorize: () => AdmissionAuthority,
  resolveReferencePath?: (path: string) => Promise<string>, localDesktop = false, localGoogleIntent?: () => boolean, localChatWatch?: LocalChatIntent) {
  const handlers = createRuntimeHandlers(handle.runtime, resolveReferencePath, localDesktop, localGoogleIntent, localChatWatch);
  const admission = handle.admission;
  return {
    prompt(command: SessionAdmission, input: unknown) {
      return admission.run(command, authorize, ({ sessionId }) => handlers.prompt(input, sessionId,
        () => { admission.assertCurrent(command, authorize); }));
    },
    sendDirectMessage(command: SessionAdmission, input: unknown) {
      const reauthorize = () => { admission.assertCurrent(command, authorize); };
      reauthorize();
      return handlers.sendDirectMessage(input, reauthorize);
    },
    abort(command: SessionAdmission, input: unknown) { return admission.run(command, authorize, () => handlers.abort(input), false, true); },
    setModel(command: SessionAdmission, input: unknown) { return admission.run(command, authorize, () => handlers.setModel(input), false, true); },
    setThinking(command: SessionAdmission, input: unknown) { return admission.run(command, authorize, () => handlers.setThinking(input), false, true); },
    setHyp3rc0d3(command: SessionAdmission, input: unknown) { return admission.run(command, authorize, () => handlers.setHyp3rc0d3(input), false, true); },
    mutateQueue(command: SessionAdmission, input: unknown) { return admission.run(command, authorize, () => handlers.mutateQueue(input)); },
  };
}
