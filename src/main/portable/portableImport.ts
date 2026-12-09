import { promises as fs } from 'node:fs';
import path from 'node:path';
import { mcpServerListSchema, mcpServerSchema, type McpServerDefinition } from '../../shared/contracts/ipc';

const MAX_PROVIDER_FILE_BYTES = 4 * 1024 * 1024;
const MAX_MCP_FILE_BYTES = 256_000;
const supportedPiMcpKeys = new Set(['command', 'args', 'url', 'disabled', 'protocolVersion']);

export interface PortableImportSummary {
  auth: boolean;
  models: boolean;
  mcpServers: number;
}

async function readRegularFile(filePath: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const metadata = await fs.lstat(filePath);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > maxBytes) return null;
    return await fs.readFile(filePath);
  } catch {
    return null;
  }
}

function parseJsonObject(bytes: Buffer): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function writeInto(dataRoot: string, name: string, contents: Buffer | string): Promise<boolean> {
  try {
    await fs.mkdir(dataRoot, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(dataRoot, name), contents, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

async function importProviderFile(folder: string, dataRoot: string, name: string): Promise<boolean> {
  const bytes = await readRegularFile(path.join(folder, name), MAX_PROVIDER_FILE_BYTES);
  if (!bytes || !parseJsonObject(bytes)) return false;
  return writeInto(dataRoot, name, bytes);
}

function convertPiMcpServers(config: Record<string, unknown>): McpServerDefinition[] {
  const table = config.mcpServers;
  if (table === null || typeof table !== 'object' || Array.isArray(table)) return [];
  const servers: McpServerDefinition[] = [];
  for (const [name, entry] of Object.entries(table)) {
    if (servers.length >= 32) break;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (Object.keys(record).some((key) => !supportedPiMcpKeys.has(key))) continue;
    if (record.protocolVersion && record.protocolVersion !== 'legacy') continue;
    const candidate = typeof record.command === 'string' && !record.url
      ? { name, enabled: false, transport: 'stdio', command: record.command, args: record.args ?? [] }
      : typeof record.url === 'string' && !record.command
        ? { name, enabled: record.disabled !== true, transport: 'http', url: record.url }
        : null;
    const parsed = mcpServerSchema.safeParse(candidate);
    if (parsed.success) servers.push(parsed.data);
  }
  return servers;
}

async function importMcp(folder: string, dataRoot: string): Promise<number> {
  const fateBytes = await readRegularFile(path.join(folder, 'mcp-servers.json'), MAX_MCP_FILE_BYTES);
  if (fateBytes) {
    try {
      const parsed = mcpServerListSchema.parse(JSON.parse(fateBytes.toString('utf8')));
      const servers = parsed.map((server) => server.transport === 'stdio' ? { ...server, enabled: false } : server);
      if (await writeInto(dataRoot, 'mcp-servers.json', `${JSON.stringify(servers, null, 2)}\n`)) return servers.length;
    } catch { }
  }
  const piBytes = await readRegularFile(path.join(folder, 'mcp.json'), MAX_MCP_FILE_BYTES);
  if (piBytes) {
    const config = parseJsonObject(piBytes);
    if (config) {
      const servers = convertPiMcpServers(config);
      if (servers.length > 0 && await writeInto(dataRoot, 'mcp-servers.json', `${JSON.stringify(servers, null, 2)}\n`)) return servers.length;
    }
  }
  return 0;
}

export async function importPortableFolder(folder: string, dataRoot: string): Promise<PortableImportSummary> {
  const [auth, models, mcpServers] = await Promise.all([
    importProviderFile(folder, dataRoot, 'auth.json'),
    importProviderFile(folder, dataRoot, 'models.json'),
    importMcp(folder, dataRoot),
  ]);
  return { auth, models, mcpServers };
}
