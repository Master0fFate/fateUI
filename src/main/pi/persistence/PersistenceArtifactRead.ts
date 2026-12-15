import { AsyncLocalStorage } from 'node:async_hooks';
import type { createReadToolDefinition } from '@earendil-works/pi-coding-agent';
import { PERSISTENCE_MAX_READBACK_RANGES, type PersistenceArtifactReadback } from '../../../shared/contracts/persistence';

export type ArtifactRead = PersistenceArtifactReadback & { path: string };
const attestations = new WeakMap<object, ArtifactRead>();
const markdownRead = new AsyncLocalStorage<{ path?: string; bytes?: Buffer }>();

export function attestArtifactRead<T extends object>(result: T, path: string, total: number, ranges: PersistenceArtifactReadback['ranges'], hasContent: boolean, pdfAudit?: PersistenceArtifactReadback['pdfAudit']): T {
  if (ranges.length > 0 || pdfAudit === 'render-required') attestations.set(result, { path, total, ranges, hasContent, ...(pdfAudit ? { pdfAudit } : {}) });
  return result;
}

export function artifactReadAttestation(result: unknown): ArtifactRead | undefined {
  return result && typeof result === 'object' ? attestations.get(result) : undefined;
}

export function captureMarkdownRead(path: string, bytes: Buffer): void {
  const capture = markdownRead.getStore();
  if (capture) Object.assign(capture, { path, bytes });
}

export function withMarkdownReadback(tool: ReturnType<typeof createReadToolDefinition>) {
  const { execute } = tool;
  tool.execute = (...args) => {
    if (!/\.(?:md|markdown)$/iu.test(args[1].path)) return execute(...args);
    const capture: { path?: string; bytes?: Buffer } = {};
    return markdownRead.run(capture, async () => {
      const result = await execute(...args);
      const { offset = 1, limit } = args[1];
      if (!capture.bytes || !capture.path || !Number.isSafeInteger(offset) || offset < 1 || (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))) return result;
      const { content, details } = result;
      const text = content.length === 1 && content[0]?.type === 'text' ? content[0].text : undefined;
      const truncation = details?.truncation;
      if (text === undefined || truncation?.firstLineExceedsLimit) return result;
      const source = capture.bytes.toString('utf8');
      if (/[\x00\uFFFD]/u.test(source)) return result;
      const lines = source.split('\n');
      const selected = Math.min(limit ?? lines.length, lines.length - offset + 1);
      const count = truncation?.truncated ? truncation.outputLines : selected;
      if (count < 1 || count > selected) return result;
      const expected = lines.slice(offset - 1, offset + count - 1).join('\n');
      const hasFooter = Boolean(truncation?.truncated) || count < lines.length - offset + 1;
      if (hasFooter ? !text.startsWith(`${expected}\n\n[`) : text !== expected) return result;
      return attestArtifactRead(result, capture.path, lines.length, [[offset, offset + count - 1]], Boolean(expected.trim()));
    });
  };
  return tool;
}

export function fullyReadArtifact(file: string, readback: PersistenceArtifactReadback | undefined): boolean {
  return !!readback?.hasContent && readback.ranges.length === 1 && readback.ranges[0]?.[0] === 1
    && readback.ranges[0]?.[1] === readback.total
    && (/\.pdf$/iu.test(file) ? readback.pdfAudit === 'text-only' : readback.pdfAudit === undefined);
}

export function mergeArtifactReadback(previous: PersistenceArtifactReadback | undefined, read: PersistenceArtifactReadback): PersistenceArtifactReadback {
  const ranges: PersistenceArtifactReadback['ranges'] = [];
  const earlier = previous?.total === read.total && (previous.pdfAudit !== undefined) === (read.pdfAudit !== undefined) ? previous : undefined;
  const pdfAudit = earlier?.pdfAudit === 'render-required' ? earlier.pdfAudit : read.pdfAudit;
  const ordered = [...(earlier?.ranges ?? []), ...read.ranges].sort(([left], [right]) => left - right);
  for (const [start, end] of ordered) {
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return { total: read.total, ranges: ranges.slice(0, PERSISTENCE_MAX_READBACK_RANGES), hasContent: read.hasContent || (earlier?.hasContent ?? false), ...(pdfAudit ? { pdfAudit } : {}) };
}
