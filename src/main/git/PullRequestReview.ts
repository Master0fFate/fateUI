import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { type PullRequestReviewStatus } from '../../shared/contracts/pullRequestReview';
import { executeGitInWorktree, githubRepositoryUrl, readGitReviewHead, validateSelectedRoot } from './GitService';

const checkLimit = 30;
const activeReviews = new Set<string>();
const githubSlug = /^[a-z\d](?:[a-z\d-]{0,38})\/[a-z\d_.-]{1,100}$/iu;

function validSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && githubSlug.test(slug) && !/\/(?:\.|\.\.)$/u.test(slug);
}

function hostOrigins(raw: string | undefined): ReadonlyMap<string, string> {
  if (!raw || raw.length > 128 * 1024) return new Map();
  try {
    const entries = Object.entries(z.record(z.string(), z.string()).parse(JSON.parse(raw)));
    if (entries.some(([root, slug]) => !path.isAbsolute(root) || root.includes('\0') || !validSlug(slug))) return new Map();
    return new Map(entries.map(([root, slug]) => [projectKey(root), slug.toLowerCase()]));
  } catch {
    return new Map();
  }
}

function projectKey(root: string): string {
  const normalized = path.normalize(root);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

const approvedOrigins = hostOrigins(process.env.FATE_UI_PR_ORIGINS);
const query = `query FatePullRequestReview($owner: String!, $repo: String!, $head: GitObjectID!, $branch: String!) {
  repository(owner: $owner, name: $repo) {
    nameWithOwner
    pullRequests(first: 20, headRefName: $branch, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage }
      nodes { number title state isDraft headRefOid headRefName headRepository { nameWithOwner } baseRepository { nameWithOwner } }
    }
    object(oid: $head) {
      ... on Commit {
        oid
        statusCheckRollup {
          contexts(first: ${checkLimit}) {
            totalCount
            nodes {
              __typename
              ... on CheckRun { name status conclusion }
              ... on StatusContext { context state }
            }
          }
        }
      }
    }
  }
}`;
const repositorySchema = z.object({ nameWithOwner: z.string().max(140) });
const pullRequest = z.object({
  number: z.number().int().positive().safe(), title: z.string().max(1_000), state: z.enum(['OPEN', 'CLOSED', 'MERGED']), isDraft: z.boolean(),
  headRefOid: z.string(), headRefName: z.string(), headRepository: repositorySchema.nullable(), baseRepository: repositorySchema.nullable(),
});
const checkContext = z.discriminatedUnion('__typename', [
  z.object({ __typename: z.literal('CheckRun'), name: z.string().max(1_000), status: z.string(), conclusion: z.string().nullable() }),
  z.object({ __typename: z.literal('StatusContext'), context: z.string().max(1_000), state: z.string() }),
]);
const reply = z.object({ errors: z.array(z.unknown()).max(0).optional(), data: z.object({ repository: repositorySchema.extend({
  pullRequests: z.object({ pageInfo: z.object({ hasNextPage: z.boolean() }), nodes: z.array(pullRequest.nullable()).max(20) }),
  object: z.object({ oid: z.string(),
  statusCheckRollup: z.object({ contexts: z.object({
    nodes: z.array(checkContext.nullable()).max(checkLimit), totalCount: z.number().int().nonnegative(),
  }) }).nullable(),
}).nullable() }).nullable() }) });

function unavailable(head: string, reason: Extract<PullRequestReviewStatus, { kind: 'unavailable' }>['reason']): PullRequestReviewStatus {
  return { kind: 'unavailable', head, reason };
}

function checkState(context: z.infer<typeof checkContext>): 'passed' | 'failed' | 'pending' | 'other' {
  const value = context.__typename === 'StatusContext' ? context.state : context.conclusion ?? context.status;
  switch (value) {
    case 'SUCCESS': return 'passed';
    case 'FAILURE': case 'ERROR': case 'TIMED_OUT': case 'CANCELLED': case 'ACTION_REQUIRED': case 'STARTUP_FAILURE': case 'STALE': return 'failed';
    case 'PENDING': case 'EXPECTED': case 'QUEUED': case 'IN_PROGRESS': case 'REQUESTED': case 'WAITING': case 'PENDING_DEPLOYMENT': return 'pending';
    default: return 'other';
  }
}

function label(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, max);
}

async function currentBranch(root: string): Promise<string | null> {
  try {
    const ref = (await executeGitInWorktree(root, ['symbolic-ref', '--quiet', 'HEAD'], 8_192)).toString('utf8').trim();
    return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) || null : null;
  } catch (error) {
    if ((error as { code?: number }).code === 1) return null;
    throw error;
  }
}

async function publishedHead(root: string, branch: string): Promise<string | null> {
  try {
    const ref = `refs/remotes/origin/${branch}`;
    return (await executeGitInWorktree(root, ['show-ref', '--verify', '--hash', '--', ref], 1_024)).toString('utf8').trim();
  } catch (error) {
    if ((error as { code?: number }).code === 128) return null;
    throw error;
  }
}

async function originRepository(root: string): Promise<string | null> {
  try {
    const origins = (await executeGitInWorktree(root, ['config', '--local', '--no-includes', '--null', '--get-all', 'remote.origin.url'], 8_192)).toString('utf8').split('\0');
    if (origins.length !== 2 || !origins[0] || origins[1] !== '') return null;
    const url = githubRepositoryUrl(origins[0]);
    const slug = url?.slice('https://github.com/'.length);
    return validSlug(slug) ? slug.toLowerCase() : null;
  } catch (error) {
    if ((error as { code?: number }).code === 1) return null;
    throw error;
  }
}

export const gitHubCliInstallError = 'GitHub CLI not found. Install the native GitHub CLI and run gh auth login. For a custom host installation, set FATE_UI_GH_PATH to its absolute executable path outside any checkout and restart Fate UI.';

async function outsideCheckout(root: string, executable: string): Promise<boolean> {
  const relative = path.relative(root, executable);
  if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) return false;
  for (let directory = path.dirname(executable); ; directory = path.dirname(directory)) {
    try {
      await lstat(path.join(directory, '.git'));
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
    if (path.dirname(directory) === directory) return true;
  }
}

export async function resolveGitHubCli(root: string, allowPath = false): Promise<string | null> {
  const windows = process.platform === 'win32';
  const name = windows ? 'gh.exe' : 'gh';
  const configured = process.env.FATE_UI_GH_PATH?.trim();
  const nativeInstalls = windows
    ? [process.env.ProgramW6432, process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)']]
      .filter((directory): directory is string => !!directory).map((directory) => path.join(directory, 'GitHub CLI', name))
    : ['/usr/bin/gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/opt/local/bin/gh'];
  const onPath = allowPath ? (process.env.PATH ?? '').split(path.delimiter).flatMap((entry) => {
    const directory = entry.trim().replace(/^"(.*)"$/u, '$1');
    return path.isAbsolute(directory) ? [path.join(directory, name)] : [];
  }) : [];
  for (const candidate of new Set([...(configured ? [configured] : []), ...onPath, ...nativeInstalls])) {
    if (!path.isAbsolute(candidate) || (windows && path.extname(candidate).toLowerCase() !== '.exe')) continue;
    try {
      const executable = await realpath(candidate);
      if (windows && path.extname(executable).toLowerCase() !== '.exe') continue;
      if (!allowPath && (!await outsideCheckout(root, candidate) || !await outsideCheckout(root, executable))) continue;
      if (!(await stat(executable)).isFile()) continue;
      await access(executable, constants.X_OK);
      return executable;
    } catch {
      continue;
    }
  }
  return null;
}

function lookup(executable: string, owner: string, repo: string, head: string, branch: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string> {
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    const value = process.env[key];
    if (value !== undefined && !value.startsWith('()')) env[key] = value;
  }
  Object.assign(env, { GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_PAGER: '', NO_COLOR: '1' });
  return new Promise((resolve, reject) => {
    execFile(executable, ['api', '--hostname', 'github.com', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-f', `head=${head}`, '-f', `branch=${branch}`], {
      cwd: path.dirname(executable), env, timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, windowsHide: true, shell: false, ...(signal ? { signal } : {}),
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

async function publicGitHub(route: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`https://api.github.com${route}`, {
    method: 'GET', credentials: 'omit', redirect: 'error', signal,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Fate-UI' },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Public GitHub lookup unavailable.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) throw new Error('Public GitHub response exceeds its size limit.');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const publicPrRef = z.object({ ref: z.string(), sha: z.string(), repo: z.object({ full_name: z.string() }).nullable() });
const publicPull = z.object({ number: z.number().int().positive().safe(), title: z.string().max(1_000), draft: z.boolean(),
  state: z.enum(['open', 'closed']), merged_at: z.string().nullish(), head: publicPrRef, base: publicPrRef });
const publicChecks = z.object({ total_count: z.number().int().nonnegative(), check_runs: z.array(z.object({ name: z.string().max(1_000),
  status: z.string(), conclusion: z.string().nullable() })).max(checkLimit) });
const publicStatuses = z.object({ total_count: z.number().int().nonnegative(), statuses: z.array(z.object({ context: z.string().max(1_000),
  state: z.string() })).max(checkLimit) });
const publicRepository = z.object({ full_name: z.string(), private: z.literal(false), visibility: z.literal('public') });
const publicBranchPageSize = 100;
const publicBranchPageLimit = 10;
const publicBranches = z.array(z.object({ name: z.string(), commit: z.object({ sha: z.string() }) })).max(publicBranchPageSize);

async function publicReview(slug: string, head: string, branch: string, current: () => boolean, stillPublished: () => Promise<boolean>, outerSignal?: AbortSignal): Promise<PullRequestReviewStatus> {
  const deadline = AbortSignal.timeout(10_000);
  const signal = outerSignal ? AbortSignal.any([deadline, outerSignal]) : deadline;
  const route = `/repos/${slug}`;
  const repo = publicRepository.parse(await publicGitHub(route, signal));
  if (repo.full_name.toLowerCase() !== slug) return unavailable(head, 'auth-or-network');
  let published = false;
  for (let page = 1; page <= publicBranchPageLimit; page++) {
    if (!current()) return unavailable(head, 'head-changed');
    const branches = publicBranches.parse(await publicGitHub(`${route}/branches?per_page=${publicBranchPageSize}&page=${page}`, signal));
    const remote = branches.find((item) => item.name === branch);
    if (remote) {
      published = remote.commit.sha === head;
      break;
    }
    if (branches.length < publicBranchPageSize) break;
  }
  if (!published) return unavailable(head, 'not-published');
  if (!await stillPublished() || !current()) return unavailable(head, 'head-changed');
  const owner = slug.split('/')[0];
  const pulls = z.array(publicPull).max(20).parse(await publicGitHub(`${route}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=20`, signal));
  const matches = pulls.filter((pr) => pr.head.sha === head && pr.head.ref === branch
    && pr.head.repo?.full_name.toLowerCase() === slug && pr.base.repo?.full_name.toLowerCase() === slug);
  if (!current()) return unavailable(head, 'head-changed');
  if (pulls.length === 20 || matches.length > 1) return unavailable(head, 'ambiguous');
  const pr = matches[0];
  if (!pr) return unavailable(head, 'no-pr');
  const [runs, statuses] = await Promise.all([
    publicGitHub(`${route}/commits/${head}/check-runs?per_page=${checkLimit}`, signal).then((value) => publicChecks.parse(value)),
    publicGitHub(`${route}/commits/${head}/status?per_page=${checkLimit}`, signal).then((value) => publicStatuses.parse(value)),
  ]);
  const checks = [...runs.check_runs.map(({ name, status, conclusion }) => ({ name: label(name, 240) || 'Check',
    state: checkState({ __typename: 'CheckRun', name, status: status.toUpperCase(), conclusion: conclusion?.toUpperCase() ?? null }) })),
  ...statuses.statuses.map(({ context, state }) => ({ name: label(context, 240) || 'Check',
    state: checkState({ __typename: 'StatusContext', context, state: state.toUpperCase() }) }))].slice(0, checkLimit);
  return { kind: 'available', head, number: pr.number, title: label(pr.title, 400),
    state: pr.merged_at ? 'MERGED' : pr.state === 'open' ? 'OPEN' : 'CLOSED', draft: pr.draft,
    checkedAt: Date.now(), checks, checksTruncated: runs.total_count + statuses.total_count > checks.length };
}

export async function readCurrentPullRequestReview(root: string, current: () => boolean, signal?: AbortSignal): Promise<PullRequestReviewStatus | null> {
  if (!current()) return null;
  const canonicalRoot = path.normalize(await realpath(root));
  await validateSelectedRoot(canonicalRoot);
  const [head, branch] = await Promise.all([readGitReviewHead(canonicalRoot), currentBranch(canonicalRoot)]);
  return head && branch ? readPullRequestReview(canonicalRoot, head, branch, current, { signal }) : null;
}

export async function readPullRequestReview(root: string, head: string, expectedBranch: string, current: () => boolean, restricted?: { signal: AbortSignal | undefined }): Promise<PullRequestReviewStatus> {
  if (!current()) return unavailable(head, 'head-changed');
  if (activeReviews.has(root) || activeReviews.size >= 3) return unavailable(head, 'busy');
  activeReviews.add(root);
  try {
    await validateSelectedRoot(root);
    const [start, branch, slug] = await Promise.all([readGitReviewHead(root), currentBranch(root), originRepository(root)]);
    if (start !== head || branch !== expectedBranch || !current()) return unavailable(head, 'head-changed');
    const expectedOrigin = restricted ? approvedOrigins.get(projectKey(root)) : undefined;
    if (expectedOrigin && slug !== expectedOrigin) return unavailable(head, 'head-changed');
    if (!slug || head.length !== 40) return unavailable(head, 'not-github');
    const usePublic = restricted && !expectedOrigin;
    if (await publishedHead(root, branch) !== head) return unavailable(head, 'not-published');
    const stillPublished = async () => {
      const [end, newBranch, newSlug, newPublishedHead] = await Promise.all([
        readGitReviewHead(root), currentBranch(root), originRepository(root), publishedHead(root, branch),
      ]);
      return end === head && branch === newBranch && slug === newSlug && newPublishedHead === head && current();
    };
    if (!current()) return unavailable(head, 'head-changed');
    if (usePublic) {
      const status = await publicReview(slug, head, branch, current, stillPublished, restricted.signal);
      return await stillPublished() ? status : unavailable(head, 'head-changed');
    }
    const executable = await resolveGitHubCli(root);
    if (!current()) return unavailable(head, 'head-changed');
    if (!executable) return unavailable(head, 'gh-missing');
    const { getDefaultEnvironment } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    if (!current()) return unavailable(head, 'head-changed');
    const [owner, repo] = slug.split('/') as [string, string];
    const response = await lookup(executable, owner, repo, head, branch, getDefaultEnvironment(), restricted?.signal).catch(() => null);
    if (!current() || !await stillPublished()) return unavailable(head, 'head-changed');
    if (response === null) return unavailable(head, 'auth-or-network');
    const parsed = reply.safeParse(JSON.parse(response));
    if (!parsed.success || parsed.data.data.repository?.nameWithOwner.toLowerCase() !== slug.toLowerCase()) return unavailable(head, 'auth-or-network');
    const { object: commit, pullRequests } = parsed.data.data.repository;
    const matches = pullRequests.nodes.filter((pr) => pr?.headRefOid === head && pr.headRefName === branch
      && pr.headRepository?.nameWithOwner.toLowerCase() === slug.toLowerCase() && pr.baseRepository?.nameWithOwner.toLowerCase() === slug.toLowerCase());
    if (pullRequests.pageInfo.hasNextPage || matches.length > 1) return unavailable(head, 'ambiguous');
    const pr = matches[0];
    if (!pr) return unavailable(head, 'no-pr');
    if (!commit || commit.oid !== head) return unavailable(head, 'auth-or-network');
    const contexts = commit.statusCheckRollup?.contexts;
    const checks = (contexts?.nodes ?? []).flatMap((entry) => entry ? [{
      name: label(entry.__typename === 'CheckRun' ? entry.name : entry.context, 240) || 'Check', state: checkState(entry),
    }] : []);
    return { kind: 'available', head, number: pr.number, title: label(pr.title, 400), state: pr.state, draft: pr.isDraft,
      checkedAt: Date.now(), checks, checksTruncated: (contexts?.totalCount ?? 0) > checks.length };
  } catch {
    return unavailable(head, current() ? 'auth-or-network' : 'head-changed');
  } finally {
    activeReviews.delete(root);
  }
}
