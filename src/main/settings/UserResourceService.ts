import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { assertNewProfileAvailable, userProfileSelectors } from '../pi/SubagentProfiles';
import { readSkill } from '../pi/SkillFiles';
import { editableResource, markdown } from './UserResourceMarkdown';
import { newResourceSchema, resourceName, teamMemberSchema, type NewUserResource, type ResourceKind, type UserResourceDocument } from '../../shared/contracts/userResources';

async function realDirectory(root: string) {
  const stat = await fs.lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Select a regular Pi resource folder.');
  return fs.realpath(root);
}

/** Fixed user locations only. A renderer never chooses a path or updates unrecognized Markdown. */
export class UserResourceService {
  private writes: Promise<void> = Promise.resolve();
  constructor(private readonly agentDir: string) {}

  async profiles() {
    return (await userProfileSelectors(this.agentDir)).filter((selector) => teamMemberSchema.safeParse(selector).success);
  }

  async folder(kind: 'agent' | 'skill', create = true): Promise<string> {
    if (create) await fs.mkdir(this.agentDir, { recursive: true, mode: 0o700 });
    const root = await realDirectory(this.agentDir);
    const folder = path.join(root, kind === 'skill' ? 'skills' : 'agents');
    if (create) {
      try { await fs.mkdir(folder, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    const canonical = await realDirectory(folder);
    if (path.dirname(canonical) !== root) throw new Error('The Pi resource folder changed.');
    return canonical;
  }

  private async document(folder: string, kind: ResourceKind, name: string) {
    const parent = kind === 'agent' ? folder : path.join(folder, resourceName.parse(name));
    const file = path.join(parent, kind === 'agent' ? resourceName.parse(name) + '.md' : 'SKILL.md');
    if (await realDirectory(parent) !== parent || await realDirectory(folder) !== folder) throw new Error('The Pi resource folder changed.');
    const before = await fs.lstat(file, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size > 64n * 1024n) return;
    const text = await readSkill({ name, filePath: file });
    const after = await fs.lstat(file, { bigint: true });
    if (!after.isFile() || after.nlink !== 1n || before.dev !== after.dev || before.ino !== after.ino
      || before.ctimeNs !== after.ctimeNs || before.mtimeNs !== after.mtimeNs || before.size !== after.size
      || await realDirectory(parent) !== parent || await realDirectory(folder) !== folder) return;
    const resource = editableResource(text, kind === 'agent');
    if (!resource || resource.name !== name || resource.kind !== kind) return;
    const revision = createHash('sha256').update(text).digest('hex');
    return { file, resource, revision };
  }

  // No scan at startup. The expanded category receives only names. The
  // instruction body is read into the renderer on an explicit edit or copy.
  async list(kind: ResourceKind) {
    const names: string[] = [];
    let folder: string;
    try { folder = await this.folder(kind === 'agent' ? 'agent' : 'skill', false); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { names, limited: false };
      throw error;
    }
    const candidates: string[] = [];
    let limited = false, scanned = 0;
    for await (const entry of await fs.opendir(folder)) {
      if (++scanned > 1024 || candidates.length >= 256) { limited = true; break; }
      if (kind === 'agent' ? !entry.isFile() || !entry.name.endsWith('.md') : !entry.isDirectory()) continue;
      const name = kind === 'agent' ? entry.name.slice(0, -3) : entry.name;
      if (resourceName.safeParse(name).success) candidates.push(name);
    }
    for (let i = 0; i < candidates.length; i += 6) {
      const group = await Promise.all(candidates.slice(i, i + 6).map((name) =>
        this.document(folder, kind, name).then((entry) => entry?.resource.name, () => undefined)));
      for (const name of group) if (name) names.push(name);
    }
    return { names: names.sort(), limited };
  }

  async read(kind: ResourceKind, name: string): Promise<UserResourceDocument> {
    const folder = await this.folder(kind === 'agent' ? 'agent' : 'skill', false);
    const entry = await this.document(folder, kind, name);
    if (!entry) throw new Error('This file cannot be edited here. Open its folder to check it.');
    return { resource: entry.resource, revision: entry.revision };
  }

  async create(input: NewUserResource): Promise<string> {
    return this.save(newResourceSchema.parse(input));
  }

  async update(input: NewUserResource, revision: string): Promise<string> {
    if (!/^[0-9a-f]{64}$/u.test(revision)) throw new Error('Reopen the saved file before editing.');
    return this.save(newResourceSchema.parse(input), revision);
  }

  private save(resource: NewUserResource, revision?: string): Promise<string> {
    const operation = this.writes.then(async () => {
      if (resource.kind === 'team') {
        const current = new Set(await this.profiles());
        if (resource.team.members.some((item) => !current.has(item))) {
          throw new Error('An agent profile changed. Choose available members and try again.');
        }
      }
      return revision === undefined ? this.write(resource) : this.replace(resource, revision);
    });
    this.writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async replace(resource: NewUserResource, revision: string): Promise<string> {
    const { kind, name } = resource;
    const folder = await this.folder(kind === 'agent' ? 'agent' : 'skill', false);
    const current = async () => {
      const entry = await this.document(folder, kind, name).catch(() => undefined);
      if (entry?.revision !== revision) throw new Error('This file changed. Reopen it or save a copy.');
      return entry.file;
    };
    const file = await current();
    const text = markdown(resource);
    if (createHash('sha256').update(text).digest('hex') === revision) return file;
    const temporary = path.join(path.dirname(file), '.fate-' + randomUUID() + '.tmp');
    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      try { await handle.writeFile(text); await handle.sync(); }
      finally { await handle.close(); }
      // Re-read after the async write so an editor that saved while we were
      // staging keeps its changes. Never truncate the active Markdown file.
      await current();
      await fs.rename(temporary, file);
      return file;
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async write(resource: NewUserResource): Promise<string> {
    const text = markdown(resource);
    const isSkill = resource.kind !== 'agent';
    const directory = await this.folder(isSkill ? 'skill' : 'agent');
    if (!isSkill) await assertNewProfileAvailable(directory, resource.name);
    const parent = isSkill ? path.join(directory, resource.name) : directory;
    const target = path.join(parent, isSkill ? 'SKILL.md' : resource.name + '.md');
    let createdFolder = false;
    try {
      if (isSkill) {
        await fs.mkdir(parent, { mode: 0o700 });
        createdFolder = true;
      }
      if (await realDirectory(parent) !== parent || await realDirectory(directory) !== directory) throw new Error('The Pi resource folder changed.');
      const file = await fs.open(target, 'wx', 0o600);
      try { await file.writeFile(text); }
      finally { await file.close(); }
      return target;
    } catch (error) {
      // Remove only an empty folder that this attempt created.
      if (createdFolder) await fs.rmdir(parent).catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`The name "${resource.name}" is already taken.`);
      throw error;
    }
  }
}
