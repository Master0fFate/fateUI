import { describe, expect, it, vi } from 'vitest';
import { SettingsManager, type BeforeAgentStartEvent, type ExtensionAPI, type ExtensionContext, type ExtensionToolContext, type ToolDefinition, type ToolLoadout } from '@earendil-works/pi-coding-agent';
import { COMPACT_UI_PROMPT, INTELLIGENT_UI_PROMPT } from '../../../shared/intelligentUiPrompt';
import { createBudgetedToolSearch, fitCompactionDefaults, needsToolBudget } from './ToolBudget';

const local = { provider: 'local', id: 'small', contextWindow: 12_288 };

describe('small model context budgets', () => {
  it('fits Pi compaction defaults only for the selected model without saving profile changes', () => {
    const settings = SettingsManager.inMemory();
    const initial = settings.getCompactionSettings();
    const apply = vi.spyOn(settings, 'applyOverrides');
    fitCompactionDefaults(settings, local);
    fitCompactionDefaults(settings, local);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(settings.getCompactionSettings(local)).toMatchObject({ enabled: true, reserveTokens: 5632, keepRecentTokens: 1024 });
    expect(settings.getCompactionSettings({ ...local, id: 'other' })).toEqual(initial);
    expect(settings.getGlobalSettings()).toEqual({});
    expect(settings.getProjectSettings()).toEqual({});
  });

  it('keeps ordinary and model-specific overrides including zero, and respects disabled compaction', () => {
    const settings = SettingsManager.inMemory({ compaction: {
      reserveTokens: 2048,
      modelOverrides: { 'local/small': { keepRecentTokens: 0 }, 'local/other': { reserveTokens: 1024 } },
    } });
    fitCompactionDefaults(settings, local);
    fitCompactionDefaults(settings, { ...local, id: 'new' });
    expect(settings.getCompactionSettings(local)).toMatchObject({ reserveTokens: 2048, keepRecentTokens: 0 });
    expect(settings.getCompactionSettings({ ...local, id: 'new' })).toMatchObject({ reserveTokens: 2048, keepRecentTokens: 1024 });
    expect(settings.getCompactionSettings({ ...local, id: 'other' }).reserveTokens).toBe(1024);
    const disabled = SettingsManager.inMemory({ compaction: { enabled: false } });
    fitCompactionDefaults(disabled, local);
    expect(disabled.getSettings().compaction).toEqual({ enabled: false });
  });

  it.each([
    [2048, 1228, 256],
    [8192, 4915, 256],
    [16_384, 6144, 2048],
    [32_768, 8192, 6144],
  ])('fits reserve and recent history within a %i token window', (contextWindow, reserveTokens, keepRecentTokens) => {
    const settings = SettingsManager.inMemory();
    const model = { ...local, contextWindow };
    fitCompactionDefaults(settings, model);
    expect(settings.getCompactionSettings(model)).toMatchObject({ reserveTokens, keepRecentTokens });
    expect(reserveTokens + keepRecentTokens).toBeLessThan(contextWindow);
  });

  it('leaves unknown and large windows alone', () => {
    const settings = SettingsManager.inMemory();
    for (const contextWindow of [0, -1, NaN, Infinity, 32_769, 128_000]) {
      expect(needsToolBudget(contextWindow)).toBe(false);
      fitCompactionDefaults(settings, { ...local, contextWindow });
    }
    expect(needsToolBudget()).toBe(false);
    expect(needsToolBudget(32_768)).toBe(true);
    expect(settings.getSettings().compaction).toBeUndefined();
  });
});

// Run the installed Pi search implementation against a minimal session. The
// Electron test also checks the tool names and token limits on the wire.
function testSession() {
  const settings = SettingsManager.inMemory();
  const orchestration = new Set(['spawn_agent', 'agent_workflow']);
  const browser = ['browser_snapshot', 'browser_navigate', 'browser_click'];
  const registered = ['read', 'edit', 'write', 'bash', 'grep', 'tool_search', 'persistence_status', 'persistence_report', 'persistence_complete', 'pdf_fill',
    'computer', 'custom_tool', ...browser, ...orchestration];
  let active = registered.filter(name => !orchestration.has(name) && name !== 'computer');
  let search!: ToolDefinition;
  let start!: (event: BeforeAgentStartEvent, ctx: ExtensionContext) => void;
  const hidden = () => [...(search.prepareLoadout?.({
    declared: active.map(name => ({ name })),
  } as unknown as ToolLoadout)?.hiddenDeclarations ?? [])];
  const api = {
    on: (name: string, handler: typeof start) => { if (name === 'before_agent_start') start = handler; },
    registerTool: (tool: ToolDefinition) => { search = tool; },
    getActiveTools: () => active,
    getAllTools: () => registered.map(name => ({
      name, description: 'Tool ' + name, parameters: { type: 'object', properties: {} },
      exposure: orchestration.has(name) ? 'deferred' : 'direct',
    })),
    setActiveTools: (names: string[]) => { active = names; hidden(); },
  };
  createBudgetedToolSearch(settings, orchestration)(api as unknown as ExtensionAPI);
  return {
    begin(contextWindow: number, messageType = 'user') {
      const options = { selectedTools: active, hiddenTools: [...hidden(), 'unrelated'], promptGuidelines: [],
        appendSystemPrompt: INTELLIGENT_UI_PROMPT + '\n<my-instructions>Use $hours</my-instructions>' };
      start({ messageType, systemPromptOptions: options } as unknown as BeforeAgentStartEvent,
        { model: { ...local, contextWindow } } as unknown as ExtensionContext);
      return options;
    },
    revoke(name: string) { active = active.filter(item => item !== name); },
    visible() { const projected = hidden(); return active.filter(name => !projected.includes(name)); },
    async lookup(query: string, limit?: number) {
      const result = await search.execute('test', { query, ...(limit === undefined ? {} : { limit }) },
        undefined, undefined, {} as ExtensionToolContext);
      return (result.details as { loaded: string[] }).loaded;
    },
  };
}

describe('budgeted Pi tool search', () => {
  it('keeps compact examples local, lets the model request more matches, and restores the ordinary model surface', async () => {
    const session = testSession();
    const small = session.begin(12_288);
    expect(small.appendSystemPrompt).toBe(COMPACT_UI_PROMPT + '\n<my-instructions>Use $hours</my-instructions>');
    expect(small.hiddenTools).toContain('unrelated');
    expect(session.visible()).toContain('custom_tool');
    expect(await session.lookup('browser')).toHaveLength(1);
    expect(await session.lookup('browser', 2)).toHaveLength(2);
    expect(session.visible()).toContain('browser_snapshot');
    session.begin(12_288, 'custom');
    expect(session.visible()).toContain('browser_snapshot');
    session.begin(12_288);
    expect(session.visible()).not.toContain('browser_snapshot');
    const large = session.begin(128_000);
    expect(large.hiddenTools).toEqual(['unrelated']);
    expect(large.promptGuidelines).toEqual([]);
    expect(large.appendSystemPrompt).toContain(INTELLIGENT_UI_PROMPT);
    expect(session.visible()).toContain('browser_snapshot');
  });

  it('keeps file edits direct and defers only an authorized shell on small Persistence runs', async () => {
    const session = testSession();
    expect(session.begin(8192).promptGuidelines.join(' ')).toContain('try bash');
    expect(session.visible()).toEqual(expect.arrayContaining(['read', 'edit', 'write', 'persistence_status']));
    expect(session.visible()).not.toContain('bash');
    expect(await session.lookup('bash')).toEqual(['bash']);
    expect(session.visible()).toContain('bash');
    session.begin(12_288);
    expect(session.visible()).toContain('bash');
    session.revoke('persistence_status');
    session.begin(8192);
    expect(session.visible()).toContain('bash');
    const revoked = testSession();
    revoked.revoke('bash');
    expect(revoked.begin(8192).promptGuidelines.join(' ')).not.toContain('try bash');
    expect(await revoked.lookup('bash')).not.toContain('bash');
    expect(revoked.visible()).not.toContain('bash');
  });

  it('makes room for a workflow and never restores a revoked grant', async () => {
    const session = testSession();
    session.begin(12_288);
    expect(session.visible()).toContain('grep');
    expect(await session.lookup('agent_workflow')).toEqual(['agent_workflow']);
    expect(session.visible()).toContain('agent_workflow');
    expect(session.visible()).toContain('persistence_complete');
    expect(session.visible()).not.toContain('grep');
    expect(await session.lookup('grep')).toEqual(['grep']);
    expect(session.visible()).toContain('grep');
    session.revoke('pdf_fill');
    for (const name of ['pdf_fill', 'computer']) {
      expect(await session.lookup(name)).not.toContain(name);
      expect(session.visible()).not.toContain(name);
    }
    session.revoke('tool_search');
    expect(session.begin(8192).hiddenTools).toEqual(['unrelated']);
    expect(session.visible()).toContain('persistence_report');
    expect(session.visible()).not.toContain('pdf_fill');
  });
});
