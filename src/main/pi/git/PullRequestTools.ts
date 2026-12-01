import { execFile } from 'node:child_process';
import { Type } from 'typebox';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { PullRequestReviewStatus } from '../../../shared/contracts/pullRequestReview';
import { executeGitInWorktree, originPushUrl, pushBranchToOrigin, pushBranchToVerifiedUrl, readGitReviewHead } from '../../git/GitService';
import { gitHubCliInstallError, readCurrentPullRequestReview, resolveGitHubCli } from '../../git/PullRequestReview';

const GH_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_CHARS = 16_000;
const MAX_FAILED_LOG_CHARS = 6_000;
const MAX_FAILED_RUNS = 3;

function gh(executable: string, cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, { cwd, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' }, maxBuffer: 4 * 1024 * 1024, timeout: GH_TIMEOUT_MS, windowsHide: true, shell: false, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
      if (!error) { resolve(stdout.toString()); return; }
      if (['ENOENT', 'EACCES', 'ENOEXEC'].includes((error as NodeJS.ErrnoException).code ?? '')) { reject(new Error(gitHubCliInstallError)); return; }
      reject(new Error(`gh ${args[0]} ${args[1] ?? ''} failed: ${(stderr.toString() || error.message).trim().slice(0, 2_000)}`));
    });
  });
}

const repoSlug = /^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/iu;

function pushRepository(url: string): { host: string; slug: string } | null {
  const match = /^(?:https:\/\/|ssh:\/\/git@)([\w.-]+)\/([^\s]+?)\/?$/iu.exec(url) ?? /^git@([\w.-]+):([^\s]+?)$/iu.exec(url);
  const host = match?.[1]?.toLowerCase();
  const slug = match?.[2]?.replace(/\.git$/iu, '');
  return host && /^[a-z\d][a-z\d.-]*$/u.test(host) && slug && repoSlug.test(slug) ? { host, slug: slug.toLowerCase() } : null;
}

async function pullRequestTarget(executable: string, cwd: string, branch: string, requestedBase: string | undefined, selected: { host: string; slug: string } | undefined, admit: () => void, signal?: AbortSignal): Promise<{ host: string; slug: string; base: string }> {
  const selector = selected ? [`${selected.host}/${selected.slug}`] : [];
  const info = JSON.parse(await gh(executable, cwd, ['repo', 'view', ...selector, '--json', 'url,nameWithOwner,defaultBranchRef'], signal)) as {
    url?: string; nameWithOwner?: string; defaultBranchRef?: { name?: string } | null;
  };
  admit();
  const url = info.url ? new URL(info.url) : null;
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash
    || !/^[a-z\d][a-z\d.-]*$/iu.test(url.hostname) || !info.nameWithOwner || !repoSlug.test(info.nameWithOwner)
    || url.pathname.toLowerCase() !== `/${info.nameWithOwner.toLowerCase()}`) {
    throw new Error('Could not verify the GitHub CLI pull request target. Check the checkout remotes or use gh directly with Full access.');
  }
  const host = url.hostname;
  const slug = info.nameWithOwner.toLowerCase();
  if (selected && (host !== selected.host || slug !== selected.slug)) throw new Error('GitHub did not resolve the explicitly selected baseRepo. Nothing was pushed.');
  const configuredBase = requestedBase === undefined ? await executeGitInWorktree(cwd, ['config', '--get', `branch.${branch}.gh-merge-base`], 8_192).then((value) => value.toString('utf8').trim(), (error: { code?: number }) => {
    if (error.code === 1) return '';
    throw error;
  }) : '';
  admit();
  const base = requestedBase ?? (configuredBase || info.defaultBranchRef?.name);
  if (!base) throw new Error('Could not determine the pull request base. Specify the target branch explicitly.');
  if (base !== info.defaultBranchRef?.name) {
    const actual = (await gh(executable, cwd, ['api', '--hostname', host, `repos/${info.nameWithOwner}/branches/${encodeURIComponent(base)}`, '--jq', '.name'], signal)).trim();
    if (actual !== base) throw new Error('The pull request base does not exist on the target repository.');
  }
  return { host, slug, base };
}

async function forkNetwork(executable: string, cwd: string, host: string, slug: string, signal?: AbortSignal): Promise<string | null> {
  const repo = JSON.parse(await gh(executable, cwd, ['api', '--hostname', host, `repos/${slug}`], signal)) as {
    full_name?: string; fork?: boolean; source?: { full_name?: string };
  };
  if (repo.full_name?.toLowerCase() !== slug) return null;
  const source = repo.fork === true ? repo.source?.full_name : repo.fork === false ? slug : undefined;
  return source && repoSlug.test(source) ? source.toLowerCase() : null;
}

function text(content: string) {
  return { content: [{ type: 'text' as const, text: content.length > MAX_OUTPUT_CHARS ? `${content.slice(0, MAX_OUTPUT_CHARS)}\n[output truncated]` : content }], details: {} };
}

async function currentBranch(cwd: string): Promise<string> {
  const ref = (await executeGitInWorktree(cwd, ['symbolic-ref', '--quiet', 'HEAD'], 16_384).catch(() => Buffer.alloc(0))).toString('utf8').trim();
  const prefix = 'refs/heads/';
  if (!ref.startsWith(prefix) || ref.length === prefix.length) throw new Error('HEAD is detached. Check out a branch before pushing.');
  return ref.slice(prefix.length);
}

interface CheckRollup { name?: string; context?: string; conclusion?: string; state?: string; status?: string; detailsUrl?: string; workflowName?: string; __typename?: string }

function checkState(check: CheckRollup): string {
  return (check.conclusion || check.state || check.status || 'unknown').toLowerCase();
}

const unavailableReasons: Record<Extract<PullRequestReviewStatus, { kind: 'unavailable' }>['reason'], string> = {
  'no-pr': 'No matching pull request on origin for this commit.',
  'not-github': 'This checkout does not have a supported github.com origin and commit.',
  'not-published': 'Could not verify HEAD as the published tip of the current branch on origin.',
  ambiguous: 'A unique matching pull request could not be verified.',
  busy: 'Another pull request status lookup is in progress.',
  'gh-missing': gitHubCliInstallError,
  'head-changed': 'The checkout, published commit, or GitHub origin has changed.',
  'auth-or-network': 'GitHub lookup failed. Restricted status reads public GitHub by default. For a private origin, the host can set FATE_UI_PR_ORIGINS to a JSON object mapping absolute checkout paths to GitHub OWNER/REPO slugs and restart Fate UI.',
};

export function createPullRequestTools(cwd: string, fullAccess: () => boolean, assertAdmission: () => void, projectTrusted: boolean): ToolDefinition[] {
  const guard = (signal?: AbortSignal) => {
    assertAdmission();
    if (!fullAccess()) throw new Error('Pushing and creating pull requests require Full access.');
    signal?.throwIfAborted();
  };
  const guidelines = ['Push or create a pull request only when the user authorizes it.'];
  return [
    defineTool({
      name: 'git_push',
      label: 'Push branch',
      description: 'Push the current branch to origin and set its upstream.',
      promptSnippet: 'Push the current branch to origin (Full access)',
      promptGuidelines: guidelines,
      parameters: Type.Object({ force: Type.Optional(Type.Boolean({ description: 'Force push with lease. Default false.' })) }, { additionalProperties: false }),
      executionMode: 'sequential',
      async execute(_id, params, signal) {
        guard(signal);
        const branch = await currentBranch(cwd);
        guard(signal);
        const { stdout, stderr } = await pushBranchToOrigin(cwd, branch, params.force, () => guard(signal));
        return text([`Pushed ${branch} to origin.`, stdout.trim(), stderr.trim()].filter(Boolean).join('\n'));
      },
    }),
    defineTool({
      name: 'pr_create',
      label: 'Create pull request',
      description: 'Push the current branch to a verified GitHub destination and open a pull request. For a fork, select the user-authorized baseRepo and origin push destination headRepo.',
      promptSnippet: 'Create a GitHub pull request for the current branch (Full access)',
      promptGuidelines: [...guidelines, 'For an authorized fork PR, specify the base repository in baseRepo and the approved origin push destination in headRepo.'],
      parameters: Type.Object({
        title: Type.String({ minLength: 1, maxLength: 256 }),
        body: Type.String({ maxLength: 60_000 }),
        base: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Base branch. Defaults to the configured PR base or repository default.' })),
        baseRepo: Type.Optional(Type.String({ minLength: 3, maxLength: 140, description: 'User-authorized target OWNER/REPO on the origin push host. Defaults to the repository selected by GitHub CLI.' })),
        headRepo: Type.Optional(Type.String({ minLength: 3, maxLength: 140, description: 'User-authorized OWNER/REPO for a fork; must match the single origin push destination.' })),
        draft: Type.Optional(Type.Boolean()),
      }, { additionalProperties: false }),
      executionMode: 'sequential',
      async execute(_id, params, signal) {
        guard(signal);
        const branch = await currentBranch(cwd);
        const executable = await resolveGitHubCli(cwd, true);
        guard(signal);
        if (!executable) throw new Error(gitHubCliInstallError);
        const url = await originPushUrl(cwd);
        const push = pushRepository(url);
        if (!push) throw new Error('The effective origin push URL is not a supported GitHub repository URL. Nothing was pushed.');
        const selectedBase = params.baseRepo?.toLowerCase();
        if (selectedBase !== undefined && !repoSlug.test(selectedBase)) throw new Error('Specify baseRepo as OWNER/REPO. Nothing was pushed.');
        guard(signal);
        const { host, slug, base } = await pullRequestTarget(executable, cwd, branch, params.base,
          selectedBase ? { host: push.host, slug: selectedBase } : undefined, () => guard(signal), signal);
        guard(signal);
        const head = push.slug;
        const requestedHead = params.headRepo?.toLowerCase() ?? slug;
        if (push.host !== host || head !== requestedHead) throw new Error('The effective origin push URL does not match the pull request repository or the explicitly selected headRepo. Nothing was pushed.');
        if (head === slug && base === branch) throw new Error('The pull request head and base must be different branches.');
        if (head !== slug) {
          guard(signal);
          const [baseNetwork, headNetwork] = await Promise.all([
            forkNetwork(executable, cwd, host, slug, signal), forkNetwork(executable, cwd, host, head, signal),
          ]);
          if (!baseNetwork || baseNetwork !== headNetwork) throw new Error('The selected headRepo is not in the target repository’s fork network. Nothing was pushed.');
        }
        if (await currentBranch(cwd) !== branch) throw new Error('The current branch changed during pull request preflight. Retry on the intended branch.');
        const commit = await readGitReviewHead(cwd);
        if (!commit || await currentBranch(cwd) !== branch) throw new Error('The pull request requires a commit on the current branch.');
        guard(signal);
        await pushBranchToVerifiedUrl(cwd, branch, commit, url, () => guard(signal));
        try {
          guard(signal);
          const endpoint = `repos/${slug}/pulls`;
          const headRef = head === slug ? branch : `${head.split('/')[0]}:${branch}`;
          const draft = params.draft ? ['-F', 'draft=true'] : [];
          const headRepository = head === slug ? [] : ['-f', `head_repo=${head.split('/')[1]}`];
          const result = await gh(executable, cwd, ['api', '--hostname', host, '--method', 'POST', endpoint,
            '-f', `head=${headRef}`, '-f', `base=${base}`, '-f', `title=${params.title}`, '-f', `body=${params.body}`, ...draft, ...headRepository, '--jq', '.html_url'], signal);
          const created = URL.parse(result.trim());
          const prefix = `/${slug}/pull/`;
          if (!created || created.protocol !== 'https:' || created.host !== host || created.username || created.password || created.search || created.hash
            || !created.pathname.toLowerCase().startsWith(prefix) || !/^[1-9]\d*$/u.test(created.pathname.slice(prefix.length))) {
            throw new Error('GitHub did not return a verifiable pull request URL.');
          }
          return text(`Pull request created: ${created.href}`);
        } catch (error) {
          throw new Error(`The branch was pushed, but pull request creation did not complete or could not be verified. Check GitHub before retrying. ${(error as Error).message}`);
        }
      },
    }),
    defineTool({
      name: 'pr_status',
      label: 'Pull request status',
      description: 'Read pull request state and checks. At Read only or Edit files access, looks up only the published current commit on GitHub origin. Full access also supports PR numbers, review decision, mergeability, and failed CI logs.',
      promptSnippet: 'Read pull request state and checks',
      parameters: Type.Object({ number: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Pull request number (Full access only). Omit for the current branch.' })) }, { additionalProperties: false }),
      executionMode: 'parallel',
      async execute(_id, params, signal) {
        const assertRead = () => {
          assertAdmission();
          signal?.throwIfAborted();
          return true;
        };
        assertRead();
        if (!fullAccess()) {
          if (params.number !== undefined) throw new Error('Read-only PR status is limited to the published current commit. Omit the pull request number.');
          if (!projectTrusted) throw new Error('Restricted PR status requires a trusted workspace.');
          const status = await readCurrentPullRequestReview(cwd, assertRead, signal);
          assertRead();
          if (!status) return text('Pull request status requires a checked-out branch with a commit.');
          if (status.kind === 'unavailable') return text(`Pull request status unavailable for ${status.head}: ${unavailableReasons[status.reason]}`);
          return text([
            `#${status.number} ${status.title}`,
            `Commit ${status.head} · ${status.state}${status.draft ? ' (draft)' : ''}`,
            `Checks shown: ${status.checks.length}${status.checksTruncated ? ' (truncated)' : ''}`,
            ...status.checks.map((check) => `  ${check.state} ${check.name}`),
          ].join('\n'));
        }
        if (params.number !== undefined && (!Number.isSafeInteger(params.number) || params.number < 1)) throw new Error('Specify a positive pull request number.');
        const selector = params.number === undefined ? [] : [String(params.number)];
        const executable = await resolveGitHubCli(cwd, true);
        assertRead();
        if (!fullAccess()) throw new Error('Detailed PR status requires Full access.');
        if (!executable) throw new Error(gitHubCliInstallError);
        const raw = await gh(executable, cwd, ['pr', 'view', ...selector, '--json', 'number,title,url,state,isDraft,mergeable,reviewDecision,headRefName,baseRefName,statusCheckRollup'], signal);
        const pr = JSON.parse(raw) as { number: number; title: string; url: string; state: string; isDraft: boolean; mergeable: string; reviewDecision: string; headRefName: string; baseRefName: string; statusCheckRollup?: CheckRollup[] };
        const checks = pr.statusCheckRollup ?? [];
        const lines = [
          `#${pr.number} ${pr.title}`,
          pr.url,
          `state ${pr.state}${pr.isDraft ? ' (draft)' : ''} · ${pr.headRefName} → ${pr.baseRefName} · mergeable ${pr.mergeable || 'unknown'} · review ${pr.reviewDecision || 'none'}`,
          `checks: ${checks.length}`,
          ...checks.map((check) => `  ${checkState(check)} ${check.name || check.context || check.workflowName || 'check'}${check.detailsUrl ? ` ${check.detailsUrl}` : ''}`),
        ];
        const failed = checks.filter((check) => ['failure', 'error', 'timed_out', 'cancelled', 'action_required'].includes(checkState(check)));
        let shown = 0;
        for (const check of failed) {
          const match = /\/actions\/runs\/(\d+)/.exec(check.detailsUrl ?? '');
          if (!match || shown >= MAX_FAILED_RUNS) continue;
          assertRead();
          if (!fullAccess()) throw new Error('Detailed PR status requires Full access.');
          shown += 1;
          const log = await gh(executable, cwd, ['run', 'view', match[1]!, '--log-failed'], signal).catch((error: Error) => error.message);
          lines.push('', `--- failed log: ${check.name || check.workflowName || match[1]} ---`, log.length > MAX_FAILED_LOG_CHARS ? `…${log.slice(-MAX_FAILED_LOG_CHARS)}` : log);
        }
        assertRead();
        if (!fullAccess()) throw new Error('Detailed PR status requires Full access.');
        return text(lines.join('\n'));
      },
    }),
  ];
}
