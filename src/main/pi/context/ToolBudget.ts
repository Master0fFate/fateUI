import { createToolSearchExtension, type ExtensionFactory, type SettingsManager } from '@earendil-works/pi-coding-agent';
import { COMPACT_UI_PROMPT, INTELLIGENT_UI_PROMPT } from '../../../shared/intelligentUiPrompt';

const OPTIONAL = new Set([
  'browser_navigate', 'browser_snapshot', 'browser_click', 'browser_drag', 'browser_type',
  'browser_press', 'browser_scroll', 'browser_tabs', 'watch_ci', 'computer',
  'pdf_read', 'pdf_create', 'pdf_fill', 'ask_user_question',
]);
const SMALL_WINDOW = new Set(['grep', 'find', 'ls', 'web_fetch', 'persistence_report']);
const SEARCH_HINT = 'Find missing tools with tool_search by exact name (limit 1). For browser actions try browser_navigate or browser_snapshot. If delegation is allowed, look for spawn_agent, agent_workflow or wait_agent.';

export function needsToolBudget(contextWindow?: number): boolean {
  return contextWindow !== undefined && contextWindow > 0 && contextWindow <= 32_768;
}

// Pi's default reserve (16K) and recent history (20K) can each exceed a
// local model's entire window. Fit only unset defaults, in memory, per model.
export function fitCompactionDefaults(settings: SettingsManager, model: { provider: string; id: string; contextWindow: number }): void {
  if (!needsToolBudget(model.contextWindow) || !settings.getCompactionEnabled()) return;
  const configured = settings.getSettings().compaction;
  const key = `${model.provider}/${model.id}`;
  const override = configured?.modelOverrides?.[key];
  // Pi AI keeps 4096 tokens for estimation errors before allowing a reply.
  // Leave an extra eighth for estimation drift and new tool results. On the
  // smallest windows cap the reserve at 60% to avoid summarizing every read.
  // Leave 2K of the history allowance for the prompt, schemas and summary.
  const quarter = Math.floor(model.contextWindow / 4);
  const margin = 4096 + Math.floor(model.contextWindow / 8);
  const reserve = Math.min(Math.floor(model.contextWindow * 0.6), Math.max(quarter, margin));
  const recent = Math.min(quarter, Math.max(256, quarter - 2048));
  const defaults = {
    ...(override?.reserveTokens === undefined && configured?.reserveTokens === undefined ? { reserveTokens: reserve } : {}),
    ...(override?.keepRecentTokens === undefined && configured?.keepRecentTokens === undefined
      ? { keepRecentTokens: recent } : {}),
  };
  if (Object.keys(defaults).length) settings.applyOverrides({ compaction: { modelOverrides: { [key]: defaults } } });
}

// Keep Pi's native tool search and execution. Project only declarations, so
// permission changes, retained tool handles and the SDK's own token cap still
// apply. Each session gets its own projection, reset for a new user request.
export function createBudgetedToolSearch(settings: SettingsManager, orchestration: ReadonlySet<string>): ExtensionFactory {
  return (pi) => {
    let budget = 0;
    let hidden = new Set<string>();
    const revealed = new Set<string>();
    const project = (names: readonly string[]) => {
      // A workflow's node schema alone costs about 2,400 estimated tokens.
      const tight = budget < 10_240 || (budget < 16_384 && revealed.has('agent_workflow'));
      // In 8K Persistence keep direct file tools. Load the shell on demand
      // only where it was already authorized, leaving normal prompts alone.
      const deferShell = budget < 10_240 && names.includes('persistence_status');
      return new Set(names.filter((name) => budget && !revealed.has(name) && (orchestration.has(name)
        || (budget <= 16_384 && OPTIONAL.has(name)) || (tight && SMALL_WINDOW.has(name))
        || (deferShell && name === 'bash'))));
    };

    pi.on('before_agent_start', (event, ctx) => {
      if (ctx.model) fitCompactionDefaults(settings, ctx.model);
      const options = event.systemPromptOptions;
      const window = ctx.model?.contextWindow;
      const next = window && needsToolBudget(window) && options.selectedTools.includes('tool_search') ? window : 0;
      if (event.messageType === 'user' || budget !== next) revealed.clear();
      budget = next;
      // Model identity and skill extensions can render a forced prompt before
      // Pi applies the loadout. Keep their tool snippets in sync with it.
      const others = options.hiddenTools.filter((name) => !hidden.has(name));
      hidden = project(options.selectedTools);
      options.hiddenTools = [...others, ...hidden];
      if (!budget) return;
      if (budget < 16_384) {
        options.appendSystemPrompt = options.appendSystemPrompt.replace(INTELLIGENT_UI_PROMPT, () => COMPACT_UI_PROMPT);
      }
      options.promptGuidelines.push(hidden.has('bash') ? SEARCH_HINT + ' For shell commands try bash.' : SEARCH_HINT);
    });

    return createToolSearchExtension()({
      ...pi,
      registerTool(tool) {
        pi.registerTool({
          ...tool,
          execute(id, args, signal, update, ctx) {
            // Eight implicit matches can consume a small model's whole reply
            // budget. Keep explicit limits and Pi's input validation intact.
            const compact = budget && args && typeof args === 'object' && !('limit' in args);
            return tool.execute(id, compact ? { ...args, limit: 1 } : args, signal, update, ctx);
          },
          prepareLoadout(loadout) {
            const base = tool.prepareLoadout?.(loadout);
            hidden = project(loadout.declared.map(({ name }) => name));
            return hidden.size ? { ...base, hiddenDeclarations: [...(base?.hiddenDeclarations ?? []), ...hidden] } : base;
          },
        });
      },
      // Search normally skips active tools. Only present a direct tool as
      // deferred while it is both authorized and hidden from this request.
      getActiveTools: () => pi.getActiveTools().filter((name) => !hidden.has(name)),
      getAllTools() {
        const active = new Set(pi.getActiveTools());
        return pi.getAllTools().map((tool) => hidden.has(tool.name) && active.has(tool.name) && tool.exposure === 'direct'
          ? { ...tool, exposure: 'deferred' as const } : tool);
      },
      setActiveTools(names) {
        const active = new Set(pi.getActiveTools());
        for (const name of names) {
          if (!hidden.has(name)) active.add(name);
          if (active.has(name) && (hidden.has(name) || orchestration.has(name))) revealed.add(name);
        }
        pi.setActiveTools([...active]);
      },
    });
  };
}
