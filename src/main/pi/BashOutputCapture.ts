import { createBashToolDefinition, type BashOperations, type BashToolDetails } from '@earendil-works/pi-coding-agent';

/** Applies to Pi's automatic combined stdout/stderr capture, never command redirections. */
export const MAX_BASH_CAPTURE_BYTES = 16 * 1024 * 1024;
const TAIL_BYTES = 64 * 1024;
const MARKER_BYTES = 128;
const HEAD_BYTES = MAX_BASH_CAPTURE_BYTES - TAIL_BYTES;

/**
 * Stream the prefix to Pi. Only allocate the circular tail for unusually loud
 * commands. Continue draining both pipes after the limit, including on failure.
 */
export class BashOutputCapture {
  private total = 0;
  private tail?: Buffer;
  private cursor = 0;
  private closed = false;

  constructor(private readonly forward: (data: Buffer) => void) {}

  get omitted(): number {
    return this.total > MAX_BASH_CAPTURE_BYTES ? this.total - MAX_BASH_CAPTURE_BYTES + MARKER_BYTES : 0;
  }

  get buffering(): boolean {
    return !!this.tail && !this.closed;
  }

  append(data: Buffer): void {
    if (this.closed || !data.length) return;
    const prefix = Math.min(data.length, Math.max(0, HEAD_BYTES - this.total));
    this.total += data.length;
    if (prefix) this.forward(prefix === data.length ? data : data.subarray(0, prefix));
    if (prefix === data.length) return;
    this.tail ??= Buffer.alloc(TAIL_BYTES);
    const rest = data.subarray(prefix);
    if (rest.length >= TAIL_BYTES) {
      rest.copy(this.tail, 0, rest.length - TAIL_BYTES);
      this.cursor = 0;
      return;
    }
    const copied = rest.copy(this.tail, this.cursor);
    if (copied < rest.length) rest.copy(this.tail, 0, copied);
    this.cursor = (this.cursor + rest.length) % TAIL_BYTES;
  }

  private recent(): Buffer {
    if (!this.tail) return Buffer.alloc(0);
    if (this.total <= MAX_BASH_CAPTURE_BYTES) return this.tail.subarray(0, this.total - HEAD_BYTES);
    return Buffer.concat([this.tail.subarray(this.cursor), this.tail.subarray(0, this.cursor)]);
  }

  preview(): string {
    return this.recent().subarray(-4096).toString('utf8');
  }

  finish(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.tail) return;
    const recent = this.recent();
    if (this.omitted) this.forward(Buffer.from(`\n[... ${this.omitted} bytes omitted by Fate UI ...]\n`));
    this.forward(this.omitted ? recent.subarray(MARKER_BYTES) : recent);
  }
}

function partialDetails(details: BashToolDetails | undefined, note: string): BashToolDetails {
  const { fullOutputPath, fullOutputError, ...other } = details ?? {};
  const reason = fullOutputPath ? `Partial log: ${fullOutputPath}` : fullOutputError;
  return { ...other, fullOutputError: reason ? `${note} ${reason}` : note };
}

/** Keep Pi's normal shell behavior and label a partial file accurately on all result paths. */
export function createCapturedBashTool(cwd: string, operations: BashOperations): ReturnType<typeof createBashToolDefinition> {
  const tool = createBashToolDefinition(cwd, { operations });
  tool.description = tool.description.replace('If truncated, full output is saved to a temp file.',
    'Automatic logs keep up to 16 MiB per command, preserving the beginning and end. Redirect output to a file if you need more.');
  tool.execute = async (id, params, signal, onUpdate, ctx) => {
    // Operations do not receive a call ID. Use a private adapter per invocation
    // so concurrent commands can never share bytes or truncation state.
    let active: BashOutputCapture | undefined;
    let omitted = 0;
    const note = () => `Fate UI omitted ${omitted} bytes from the automatic log (16 MiB limit).`;
    const bounded: BashOperations = {
      async exec(command, directory, options) {
        const output = new BashOutputCapture(options.onData);
        active = output;
        let lastPreview = 0;
        let finished = false;
        try {
          return await operations.exec(command, directory, {
            ...options,
            onData(data) {
              if (finished) return;
              output.append(data);
              omitted = output.omitted;
              // The last 64 KiB must stay live even before the first byte is lost.
              if (output.buffering && onUpdate && Date.now() - lastPreview >= 1000) {
                lastPreview = Date.now();
                onUpdate({
                  content: [{ type: 'text', text: output.preview() }],
                  details: omitted ? { fullOutputError: note() } : undefined,
                });
              }
            },
          });
        } finally {
          finished = true;
          output.finish();
        }
      },
    };
    const scoped = createBashToolDefinition(cwd, { operations: bounded });
    const describe = (text: string) => {
      // Only relabel Pi's own footer, never lookalike text from the command.
      const footer = text.lastIndexOf('\n\n[Showing ');
      const partial = footer < 0 ? text : text.slice(0, footer) + text.slice(footer).replace('Full output: ', 'Partial log: ');
      return `[${note()}]\n${partial}`;
    };
    try {
      const result = await scoped.execute(id, params, signal, onUpdate && ((update) => {
        // A scheduled update of the prefix must not replace the newer tail.
        if (active?.buffering) return;
        onUpdate(omitted ? { ...update, details: partialDetails(update.details, note()) } : update);
      }), ctx);
      if (!omitted) return result;
      result.details = partialDetails(result.details, note());
      for (const part of result.content) if (part.type === 'text') part.text = describe(part.text);
      const value = result.structuredContent;
      if (value && typeof value === 'object' && 'output' in value) {
        const { full_output_path: _partial, ...fields } = value;
        result.structuredContent = { ...fields, full_output_error: result.details.fullOutputError ?? note(), truncated: true };
      }
      return result;
    } catch (error) {
      if (omitted && error instanceof Error) error.message = describe(error.message);
      throw error;
    }
  };
  return tool;
}
