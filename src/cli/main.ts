import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { CliUsageError, parseCliArgs } from './args';
import { SetupOperatorError } from './setupErrors';
import { ProviderLoginOperatorError } from './providerLogin';
import { MigrationOperatorError } from './migrationErrors';
import { WorkflowReviewOperatorError } from './workflowReviewErrors';
class NodePrerequisiteError extends Error {
  constructor() { super('Install Node 22.19 or later for the separate fate-server companion.'); }
}
const usage = [
  'fate-server init --profile NAME --workspace PATH --trust-workspace [--port PORT] [--state-persistence legacy-json|native-durable] [--max-permission read-only|edit|full-access] [--manual-terminal --accept-unsandboxed-shell]',
  'fate-server serve --profile NAME [--default-session-permission read-only|edit] [--tailscale-serve-origin HTTPS_ORIGIN --tailscale-serve-port PORT]',
  'fate-server tls provision --profile NAME --port PORT',
  'fate-server tls rotate --profile NAME',
  'fate-server web --workspace PATH --trust-workspace [--profile NAME] [--port PORT] [--tailscale-serve-origin HTTPS_ORIGIN --tailscale-serve-port PORT]',
  'fate-server provider login|status|cancel --profile NAME',
  'fate-server auth-code --profile NAME [--out-file PRIVATE_FILE]',
  'fate-server access-key create --profile NAME --workspace PATH --out-file PRIVATE_FILE',
  'fate-server access-key revoke --profile NAME --client-id ID',
  'fate-server doctor --profile NAME',
  'fate-server migrate [dry-run] (--desktop | --profile NAME) --backup-root ABS --source-version VERSION',
  'fate-server migrate prepare (--desktop | --profile NAME) --backup-root ABS --source-version VERSION --out-file PRIVATE_PLAN',
  'fate-server migrate apply (--desktop | --profile NAME) --backup-root ABS --source-version VERSION --plan-file PRIVATE_PLAN --plan-digest SHA256 --confirm-apply',
  'fate-server migrate rollback (--desktop | --profile NAME) --backup-root ABS --source-version VERSION --plan-file PRIVATE_PLAN --plan-digest SHA256 --confirm-rollback',
  'fate-server workflow-review [inspect] (--desktop | --profile NAME)',
  'fate-server workflow-review prepare (--desktop | --profile NAME) --out-file PRIVATE_PLAN',
  'fate-server workflow-review acknowledge (--desktop | --profile NAME) --plan-file PRIVATE_PLAN --plan-digest SHA256 --acknowledge-unknown',
];
export const cliHelp = usage.join('\n');

/** Plain Node entry. Never invokes Electron, downloads a runtime or resolves a desktop launcher. */
export async function runCli(argv: readonly string[]): Promise<void> {
  if (argv.length === 1 && ['help', '--help', '-h'].includes(argv[0]!)) {
    process.stdout.write(`${cliHelp}\n`); return;
  }
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) {
    const mode = argv[0] === '--web' ? 'web' : argv[0];
    const matching = usage.filter((line) => line.split(' ')[1] === mode);
    if (matching.length) { process.stdout.write(`${matching.join('\n')}\n`); return; }
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!major || major < 22 || major === 22 && (minor ?? 0) < 19) throw new NodePrerequisiteError();
  // Fixed launcher discovery only: no profile/credential IO, runtime startup,
  // or user argument evaluation. Installed npm/pnpm shims know this entry.
  if (argv.length === 1 && argv[0] === '--launcher-entry') {
    // Windows PowerShell 5 decodes native stdout using the console code page.
    // An ASCII JSON protocol preserves Unicode installed paths without changing
    // the caller's console configuration or evaluating any caller expression.
    const metadata = JSON.stringify({ version: 1, entry: fileURLToPath(import.meta.url) });
    process.stdout.write(`${metadata.replace(/[^\x00-\x7f]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`);
    return;
  }
  const command = parseCliArgs(argv, 'server');
  if (command.mode === 'desktop' || command.mode === 'connect') throw new Error('Use the desktop launcher for this mode.');
  if (command.mode === 'doctor') {
    const { doctor } = await import('./doctor'); process.stdout.write(`${JSON.stringify(await doctor(command.profile))}\n`); return;
  }
  if (command.mode === 'migrate') {
    const { runMigrationCommand } = await import('./migration'); await runMigrationCommand(command); return;
  }
  if (command.mode === 'workflow-review') {
    const { runWorkflowReviewCommand } = await import('./workflowReview'); await runWorkflowReviewCommand(command); return;
  }
  const { runHostCommand } = await import('./hostCommands');
  await runHostCommand(command);
}
function isMainEntry(): boolean {
  try { return Boolean(process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)); }
  catch { return false; }
}
if (isMainEntry()) {
  try { await runCli(process.argv.slice(2)); }
  catch (error) {
    process.stderr.write(error instanceof SetupOperatorError || error instanceof ProviderLoginOperatorError
      || error instanceof MigrationOperatorError || error instanceof WorkflowReviewOperatorError ? `${error.operatorMessage}\n`
      : error instanceof CliUsageError || error instanceof NodePrerequisiteError ? `${error.message}\n`
      : 'Fate server command failed. Check the mode, host profile, running server and private file permissions.\n');
    process.exitCode = 1;
  }
}
