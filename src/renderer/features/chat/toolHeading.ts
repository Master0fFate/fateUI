import { isPersistenceCompletion } from '../../../shared/persistenceTasks';
import { previewHotPathText } from './hotPathBudgets';

type Fields = Record<string, unknown>;

function fields(input: string): Fields {
  // A clipped write may contain a large body. Its payload belongs in Details.
  if (input.length > 64_000 || !input.startsWith('{') || !input.endsWith('}')) return {};
  try { return JSON.parse(input) as Fields; }
  catch { return {}; }
}

function snippet(value: unknown): string {
  if (typeof value !== 'string') return '';
  return previewHotPathText(value, 240).text.trim().replace(/\r\n?|\n/gu, ' ↵ ');
}

function readLocation(input: Fields): string {
  const path = snippet(input.path);
  if (!path) return '';
  const offset = input.offset ?? 1;
  const count = input.limit;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 1) return path;
  const end = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? offset + count - 1 : null;
  if (end !== null && Number.isSafeInteger(end)) return path + ' · L' + offset + (end === offset ? '' : '–' + end);
  return offset > 1 ? path + ' · L' + offset : path;
}

function recipients(value: unknown): string {
  if (!Array.isArray(value)) return '';
  const visible = value.slice(0, 3).map(snippet).filter(Boolean);
  return snippet(visible.join(', ') + (value.length > 3 ? ' +' + (value.length - 3) : ''));
}

// Pick the identifying fields only. In particular, keep messages, assignments,
// code and workflow graphs out of the collapsed row.
const actions = new Map<string, [string, (data: Fields) => string]>([
  ['create_team', ['Create team', (data) => snippet(data.name)]],
  ['spawn_agent', ['Spawn agent', (data) => snippet(data.name) || snippet(data.agent)]],
  ['agent_workflow', ['Workflow', (data) => join(data.action, data.workflowId)]],
  ['agent_workspace', ['Workspace', (data) => join(data.operation, data.target)]],
  ['wait_agent', ['Wait for agents', (data) => recipients(data.targets)]],
  ['followup_task', ['Follow up', (data) => snippet(data.target)]],
  ['subagent_start', ['Start agent', (data) => snippet(data.agent) || snippet(data.name)]],
  ['subagent_manage', ['Agent', (data) => join(data.action, recipients(data.runIds ?? data.runs))]],
  ['get_agent_workspace_policy', ['Workspace policy', () => '']],
]);

function join(...items: unknown[]): string {
  return items.map(snippet).filter(Boolean).join(' · ');
}

/** Presentation only. The raw identifiers and arguments stay on the receipt. */
export function toolHeading(name: string, input: string) {
  if (isPersistenceCompletion(name)) return { title: 'Check completion', summary: '' };
  const action = actions.get(name);
  if (action) return { title: action[0], summary: action[1](fields(input)) };
  const original = input === '{}' ? '' : snippet(input);
  switch (name) {
    case 'goalmax_status': // Pre-3.0 transcript
    case 'persistence_status': return { title: 'Check progress', summary: '' };
    case 'goalmax_report': // Pre-3.0 transcript
    case 'persistence_report': return { title: 'Update progress', summary: snippet(fields(input).summary) };
    case 'read': return { title: 'Read', summary: readLocation(fields(input)) || original };
    case 'write': return { title: 'Write', summary: snippet(fields(input).path) };
    case 'edit': return { title: 'Edit', summary: snippet(fields(input).path) };
    case 'bash': return { title: 'Bash', summary: snippet(fields(input).command) || original };
    case 'ls': return { title: 'List', summary: snippet(fields(input).path) || original };
    case 'find':
    case 'grep': {
      const data = fields(input);
      const summary = [snippet(data.pattern), snippet(data.path)].filter(Boolean).join(' · ');
      return { title: name === 'find' ? 'Find' : 'Grep', summary: summary || original };
    }
    case 'list_tasks':
    case 'create_task':
    case 'update_task':
    case 'delete_task':
    case 'list_agents':
    case 'inspect_agent':
    case 'interrupt_agent':
    case 'standby_agent':
    case 'close_agent':
    case 'release_agent':
    case 'send_message':
    case 'list_teams':
    case 'inspect_team':
    case 'select_team':
    case 'pause_team':
    case 'resume_team':
    case 'close_team':
    case 'reset_team': {
      const data = fields(input);
      const title = name.charAt(0).toUpperCase() + name.slice(1).replaceAll('_', ' ');
      const summary = snippet(data.target) || snippet(data.title) || snippet(data.id) || snippet(data.teamId);
      return { title, summary };
    }
    default: return { title: name, summary: original };
  }
}
