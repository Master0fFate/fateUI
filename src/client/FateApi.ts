import type { PiDesktopApi } from '../shared/contracts/ipc';

// T02 shared-core inventory, plus the scoped Monitor read added after that
// inventory. This is a compile-time list of named operations, not an IPC
// channel map or a promise that a future server implements native features.
export const sharedFateMethods = [
  'abort', 'clearTasks', 'cloneSession', 'closeProjectRuntime', 'compact',
  'controlAgentTeam', 'controlPersistence', 'controlSubagent', 'createTask',
  'createWorktreeSession', 'deleteProjectSessions', 'deleteSession', 'deleteSessionBranch',
  'deleteTask', 'forkSession', 'getGitCombinedDiff',
  'getGitCommitDetails', 'getGitDiff', 'getGitHistory', 'getGitStatus', 'getPersistence',
  'getMonitorDashboard', 'getRuntimeState', 'getTaskList', 'listFiles', 'listGitWorktrees',
  'listProjectSessions', 'listSessions', 'mutateQueuedMessage', 'navigateSessionBranch',
  'newSession', 'onEvents', 'onPersistenceEvents', 'onTaskEvents', 'optimizePrompt', 'prompt',
  'queryAttestations', 'readFile', 'renameSession', 'reorderTasks',
  'revertGitPath', 'runGitOperation', 'searchFiles', 'sendSessionMessage', 'setModel',
  'setPermissionLevel', 'setThinkingLevel', 'switchGitWorktree', 'switchSession',
  'updateTask',
] as const satisfies readonly (keyof PiDesktopApi)[];

export type FateApi = Pick<PiDesktopApi, typeof sharedFateMethods[number]>;

/** Project named operations only. Never copy extra bridge or injected keys. */
export function selectFateMethods(api: FateApi): FateApi {
  return {
    abort: api.abort,
    clearTasks: api.clearTasks,
    cloneSession: api.cloneSession,
    closeProjectRuntime: api.closeProjectRuntime,
    compact: api.compact,
    controlAgentTeam: api.controlAgentTeam,
    controlPersistence: api.controlPersistence,
    controlSubagent: api.controlSubagent,
    createTask: api.createTask,
    createWorktreeSession: api.createWorktreeSession,
    deleteProjectSessions: api.deleteProjectSessions,
    deleteSession: api.deleteSession,
    deleteSessionBranch: api.deleteSessionBranch,
    deleteTask: api.deleteTask,
    forkSession: api.forkSession,
    getGitCombinedDiff: api.getGitCombinedDiff,
    getGitCommitDetails: api.getGitCommitDetails,
    getGitDiff: api.getGitDiff,
    getGitHistory: api.getGitHistory,
    getGitStatus: api.getGitStatus,
    getPersistence: api.getPersistence,
    getMonitorDashboard: api.getMonitorDashboard,
    getRuntimeState: api.getRuntimeState,
    getTaskList: api.getTaskList,
    listFiles: api.listFiles,
    listGitWorktrees: api.listGitWorktrees,
    listProjectSessions: api.listProjectSessions,
    listSessions: api.listSessions,
    mutateQueuedMessage: api.mutateQueuedMessage,
    navigateSessionBranch: api.navigateSessionBranch,
    newSession: api.newSession,
    onEvents: api.onEvents,
    onPersistenceEvents: api.onPersistenceEvents,
    onTaskEvents: api.onTaskEvents,
    optimizePrompt: api.optimizePrompt,
    prompt: api.prompt,
    queryAttestations: api.queryAttestations,
    readFile: api.readFile,
    renameSession: api.renameSession,
    reorderTasks: api.reorderTasks,
    revertGitPath: api.revertGitPath,
    runGitOperation: api.runGitOperation,
    searchFiles: api.searchFiles,
    sendSessionMessage: api.sendSessionMessage,
    setModel: api.setModel,
    setPermissionLevel: api.setPermissionLevel,
    setThinkingLevel: api.setThinkingLevel,
    switchGitWorktree: api.switchGitWorktree,
    switchSession: api.switchSession,
    updateTask: api.updateTask,
  };
}
