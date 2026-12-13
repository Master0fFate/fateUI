import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR_NAME, getAgentDir, parseFrontmatter } from '@earendil-works/pi-coding-agent';
import { childToolNames, permissions, thinkingLevels } from './SubagentProtocol';

const MAX_PROFILE_FILES = 200;
const MAX_PROFILE_BYTES = 64 * 1024;
const MAX_PROFILE_NAME = 80;
const MAX_PROFILE_DESCRIPTION = 500;
const MAX_PROFILE_MODEL = 500;
const MAX_PROFILE_TOOLS = childToolNames.length;

export type SubagentAgentSource = 'direct' | 'user' | 'project';

export interface SubagentProfile {
  selector: string;
  name: string;
  description: string;
  source: SubagentAgentSource;
  systemPrompt: string;
  tools?: string[];
  skills?: string[];
  permission?: typeof permissions[number];
  thinkingLevel?: typeof thinkingLevels[number];
  modelReference?: string;
  filePath?: string;
}

export const directSubagentProfile: SubagentProfile = {
  selector: 'direct',
  name: 'direct',
  description: 'An unopinionated child session configured entirely by the launch specification.',
  source: 'direct',
  systemPrompt: '',
};

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function cleanString(value: unknown, maximum: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim();
  return cleaned && cleaned.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(cleaned) ? cleaned : undefined;
}

// A missing allowlist inherits the parent's scope. An empty list grants
// nothing. Never broaden access by silently dropping a malformed constraint.
function profileList(value: unknown, maximum: number, length: number): string[] | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(raw) || raw.length > maximum) throw new Error('Invalid agent allowlist.');
  const result = raw.map((item) => {
    const name = cleanString(item, length);
    if (!name) throw new Error('Invalid agent allowlist entry.');
    return name;
  });
  return [...new Set(result)];
}

function isProfileFile(entry: Dirent): boolean {
  return entry.name.toLowerCase().endsWith('.md') && (entry.isFile() || entry.isSymbolicLink());
}

/** Avoid silently creating a profile hidden behind the discovery limit or
 * shadowing one whose filename differs from its declared selector. */
export async function assertNewProfileAvailable(directory: string, name: string) {
  const entries = (await fs.readdir(directory, { withFileTypes: true })).filter(isProfileFile);
  if (entries.length >= MAX_PROFILE_FILES) throw new Error(`The agents folder already contains ${MAX_PROFILE_FILES} profiles.`);
  if (entries.some((entry) => entry.name === name + '.md')
    || (await loadProfiles(directory, 'user', undefined, entries)).some((profile) => profile.name === name)) {
    throw new Error(`The name "${name}" is already taken.`);
  }
}

async function loadProfiles(directory: string, source: 'user' | 'project', projectRoot?: string, files?: Dirent[]): Promise<SubagentProfile[]> {
  let entries;
  try {
    entries = files ?? (await fs.readdir(directory, { withFileTypes: true })).filter(isProfileFile);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
    throw error;
  }

  let canonicalProjectRoot: string | undefined;
  if (projectRoot) {
    try { canonicalProjectRoot = await fs.realpath(projectRoot); } catch { return []; }
  }
  const profiles: SubagentProfile[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name)).slice(0, MAX_PROFILE_FILES)) {
    const filePath = path.join(directory, entry.name);
    try {
      const canonical = await fs.realpath(filePath);
      if (canonicalProjectRoot && !isContained(canonicalProjectRoot, canonical)) continue;
      const stat = await fs.stat(canonical);
      if (!stat.isFile() || stat.size > MAX_PROFILE_BYTES) continue;
      const content = await fs.readFile(canonical, 'utf8');
      const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(content);
      const name = cleanString(frontmatter.name, MAX_PROFILE_NAME);
      const description = cleanString(frontmatter.description, MAX_PROFILE_DESCRIPTION);
      if (!name || !description || /[\\/]/u.test(name)) continue;
      const modelReference = cleanString(frontmatter.model, MAX_PROFILE_MODEL);
      const tools = profileList(frontmatter.tools, MAX_PROFILE_TOOLS, 80);
      const skills = profileList(frontmatter.skills, 64, 64);
      const permission = permissions.find((level) => level === frontmatter.permission);
      const thinkingLevel = thinkingLevels.find((level) => level === frontmatter.thinkingLevel);
      if ((frontmatter.permission !== undefined && !permission)
        || (frontmatter.thinkingLevel !== undefined && !thinkingLevel)
        || (frontmatter.model !== undefined && !modelReference)) continue;
      profiles.push({
        selector: `${source}/${name}`,
        name,
        description,
        source,
        systemPrompt: body.trim().slice(0, MAX_PROFILE_BYTES),
        ...(tools ? { tools } : {}),
        ...(skills ? { skills } : {}),
        ...(permission ? { permission } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
        ...(modelReference ? { modelReference } : {}),
        filePath: canonical,
      });
    } catch {
      // A malformed or concurrently removed profile is omitted from discovery.
    }
  }
  return profiles;
}

export async function userProfileSelectors(agentDir: string): Promise<string[]> {
  const available = await loadProfiles(path.join(agentDir, 'agents'), 'user');
  const unique = new Set(available.map((profile) => profile.selector));
  return [...unique].filter((selector) => available.filter((entry) => entry.selector === selector).length === 1);
}

export async function discoverSubagentProfiles(projectPath: string, agentDir = getAgentDir()): Promise<SubagentProfile[]> {
  const [user, project] = await Promise.all([
    loadProfiles(path.join(agentDir, 'agents'), 'user'),
    loadProfiles(path.join(projectPath, CONFIG_DIR_NAME, 'agents'), 'project', projectPath),
  ]);
  return [directSubagentProfile, ...user, ...project];
}

export function resolveSubagentProfile(
  profiles: readonly SubagentProfile[],
  selector: string | undefined,
): SubagentProfile | undefined {
  if (!selector) return profiles.find((profile) => profile.source === 'direct') ?? directSubagentProfile;
  const normalized = selector.trim();
  if (normalized.includes('/')) return profiles.find((profile) => profile.selector === normalized);
  for (let index = profiles.length - 1; index >= 0; index -= 1) {
    if (profiles[index]?.name === normalized) return profiles[index];
  }
  return undefined;
}
