import { createHash } from 'node:crypto';
import { MAX_PRELOADED_SKILL_BYTES, readSkill } from './SkillFiles';
import { parseFrontmatter } from '@earendil-works/pi-coding-agent';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { SubagentSkillMode } from '../../shared/contracts/ipc';
import { childToolNames, type ChildToolName } from './SubagentProtocol';

interface PiSkill {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation: boolean;
  sourceInfo?: { source?: string; scope?: string; origin?: string };
}

export interface SubagentSkillInfo {
  name: string;
  description: string;
  source: string;
  scope: string;
  disableModelInvocation: boolean;
  compatibility?: string;
  allowedTools: string[];
  requiredTools: string[];
}

export interface SelectedSubagentSkill extends SubagentSkillInfo {
  filePath: string;
  baseDir: string;
  content?: string;
  digest: string;
}

function stringList(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,]+/u)
      : [];
  return [...new Set(values.flatMap((item) => typeof item === 'string' && item.trim() ? [item.trim()] : []))].slice(0, 64);
}

function skillMetadata(skill: PiSkill, content: string): SubagentSkillInfo {
  const { frontmatter } = parseFrontmatter<Record<string, unknown>>(content);
  const requiredTools = stringList(frontmatter['required-tools']);
  const compatibility = typeof frontmatter.compatibility === 'string' && frontmatter.compatibility.trim()
    ? frontmatter.compatibility.trim().slice(0, 500)
    : undefined;
  return {
    name: skill.name,
    description: skill.description.slice(0, 2_000),
    source: skill.sourceInfo?.source ?? 'unknown',
    scope: skill.sourceInfo?.scope ?? 'unknown',
    disableModelInvocation: skill.disableModelInvocation || frontmatter['disable-model-invocation'] === true,
    ...(compatibility ? { compatibility } : {}),
    allowedTools: stringList(frontmatter['allowed-tools']),
    requiredTools,
  };
}

export function discoveredSkills(session: AgentSession): PiSkill[] {
  const loader = session.resourceLoader;
  if (!loader) return [];
  return [...loader.getSkills().skills] as PiSkill[];
}

export async function catalogSubagentSkills(session: AgentSession): Promise<SubagentSkillInfo[]> {
  const skills = discoveredSkills(session);
  const result: SubagentSkillInfo[] = [];
  // Bound concurrent file handles even for large user skill libraries.
  for (let index = 0; index < skills.length; index += 8) {
    const batch = await Promise.all(skills.slice(index, index + 8).map(async (skill) => {
      try { return skillMetadata(skill, await readSkill(skill)); }
      catch { return undefined; }
    }));
    for (const info of batch) if (info) result.push(info);
  }
  return result;
}

export async function selectSubagentSkills(
  session: AgentSession, names: readonly string[], mode: SubagentSkillMode, preload: boolean,
): Promise<SelectedSubagentSkill[]> {
  return resolveChildSkills(discoveredSkills(session), names, mode, preload);
}

export async function resolveChildSkills(
  available: readonly PiSkill[],
  names: readonly string[],
  mode: SubagentSkillMode,
  preload: boolean,
): Promise<SelectedSubagentSkill[]> {
  if (mode === 'none') return [];
  const byName = new Map(available.map((skill) => [skill.name, skill]));
  const selected: SelectedSubagentSkill[] = [];
  let preloadedBytes = 0;
  for (const name of names) {
    const skill = byName.get(name);
    if (!skill) throw new Error(`Pi skill ${name} is not available to this parent session. Call subagent_catalog with section skills for exact names.`);
    const content = await readSkill(skill);
    const metadata = skillMetadata(skill, content);
    if (metadata.disableModelInvocation) throw new Error(`Pi skill ${name} requires an explicit user invocation.`);
    if (preload) {
      preloadedBytes += Buffer.byteLength(content, 'utf8');
      if (preloadedBytes > MAX_PRELOADED_SKILL_BYTES) throw new Error(`Pi skill ${name} exceeds the bounded preload budget.`);
    }
    const digest = createHash('sha256').update(skill.filePath).update('\0').update(content).digest('hex');
    selected.push({ ...metadata, filePath: skill.filePath, baseDir: skill.baseDir, digest, ...(preload ? { content } : {}) });
  }
  return selected;
}

export function assertSkillTools(skills: readonly SelectedSubagentSkill[], enabledTools: readonly ChildToolName[]): void {
  const enabled = new Set(enabledTools);
  for (const skill of skills) {
    const unsupported = skill.requiredTools.filter((tool) => !(childToolNames as readonly string[]).includes(tool));
    if (unsupported.length) throw new Error(`Pi skill ${skill.name} requires tools unavailable to isolated Fate children: ${unsupported.join(', ')}.`);
    const missing = skill.requiredTools.filter((tool) => !enabled.has(tool as ChildToolName));
    if (missing.length) throw new Error(`Pi skill ${skill.name} requires child tools that are not enabled: ${missing.join(', ')}.`);
  }
}

export function filterSkillsForChild<T extends { name: string }>(
  skills: readonly T[],
  mode: SubagentSkillMode,
  selectedNames: readonly string[],
): T[] {
  if (mode === 'none') return [];
  if (mode === 'all') return [...skills];
  const selected = new Set(selectedNames);
  return skills.filter((skill) => selected.has(skill.name));
}
