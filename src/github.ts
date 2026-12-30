import type { ResultOf, TadaDocumentNode } from 'gql.tada';
import * as core from './core.ts';
import * as queries from './queries.ts';
import { createRegistries, HttpError, type Missing } from './registries.ts';
import type { Store } from './store.ts';

const githubOrigin = 'https://api.github.com';
const maxPages = 10;
const maxItems = core.limits.listItems;
const tooMany =
  'More than ' +
  core.formatNumber(maxItems) +
  ' results. The previous metric was kept instead of using a partial count.';
const rateLimitMessage = 'The GitHub API rate limit was reached.';

interface ApiError {
  type?: string;
  message: string;
  path?: (string | number)[];
}
interface Alert {
  security_advisory?: { severity?: string };
  security_vulnerability?: { severity?: string };
}
export interface RefreshOptions {
  security?: boolean;
  ci?: boolean;
  again?: boolean;
} // again: also ask for packages known to be missing.
// Where a running job is. `total` is 0 while there is nothing to count.
export interface Progress {
  step: string;
  done: number;
  total: number;
}
export type Report = (progress: Progress) => void;
// Which repositories a job read the metrics of, by id, which of them it could not read completely, and why.
export interface Reading {
  asked: string[];
  failed: string[];
  reason: string;
}
type Metadata = NonNullable<ResultOf<typeof queries.lookup>['repository']>;
interface Connection<Node> {
  totalCount: number;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: (Node | null)[] | null;
}
type PageQuery<Node> = TadaDocumentNode<
  { repository: { page: Connection<Node> } | null },
  { owner: string; name: string; after: string }
>;
type OpenedQuery = TadaDocumentNode<
  ResultOf<typeof queries.issuesOpened> | ResultOf<typeof queries.pullsOpened>,
  { owner: string; name: string; after?: string | null }
>;

class GitHubError extends Error {
  rateLimited: boolean;
  permission: string; // The permission the token lacks, when that is the reason.
  response?: Response;
  constructor(message: string, rateLimited = false, permission = '', response?: Response) {
    super(message);
    this.rateLimited = rateLimited;
    this.permission = permission;
    this.response = response;
  }
}

const denied = (error: ApiError) => error.type === 'FORBIDDEN' && /not accessible by/i.test(error.message);

// `permission` is the fine-grained permission the failed part of the query needs. FORBIDDEN also covers
// organization policies such as SAML, where GitHub's own message says more than a permission name would.
export function explain(error: ApiError, permission: string): string {
  if (denied(error)) return 'the token has no ' + permission + ' read permission.';
  if (error.type === 'RESOURCE_LIMITS_EXCEEDED')
    return 'GitHub stopped the query because it needed too many resources.';
  if (error.type === 'NOT_FOUND') return 'Repository not found or read access denied.';
  return error.message || 'Request failed.';
}

function failure(error: ApiError, permission: string, response?: Response): GitHubError {
  return new GitHubError(explain(error, permission), false, denied(error) ? permission : '', response);
}

// The Meta fragment as stored fields. Stars are absent: only refresh writes them, together with your own star.
function metadata(node: Metadata) {
  const slug = core.parseRepo(node.owner.login + '/' + node.name);
  const githubId = core.cleanNumber(node.fullDatabaseId);
  if (!slug || !githubId) throw Error('GitHub returned invalid repository metadata.');
  const license = node.licenseInfo?.spdxId ?? '';
  return {
    ...slug,
    githubId,
    archived: node.isArchived,
    visibility: node.visibility.toLowerCase() as Lowercase<Metadata['visibility']>,
    fork: node.isFork,
    template: node.isTemplate,
    mirror: !!node.mirrorUrl,
    license: license === 'NOASSERTION' ? '' : license,
    topics: (node.repositoryTopics.nodes ?? []).flatMap(item => (item ? [item.topic.name] : [])),
    lastPush: node.pushedAt ?? '',
    forks: node.forkCount,
    description: node.description ?? '',
    language: node.primaryLanguage?.name ?? '',
  };
}

// One repository of GitHub's public REST list. `open_issues_count` also counts PRs, and `watchers_count` is the stars, so neither is used.
interface PublicRepo {
  id: number;
  name: string;
  owner: { login: string };
  archived: boolean;
  fork: boolean;
  is_template?: boolean;
  mirror_url: string | null;
  pushed_at: string | null;
  forks_count: number;
  stargazers_count: number;
  description: string | null;
  language: string | null;
  license: { spdx_id: string | null } | null;
  topics?: string[];
}
const publicMetadata = (repo: PublicRepo): Listed => ({
  ...metadata({
    fullDatabaseId: String(repo.id),
    name: repo.name,
    owner: repo.owner,
    isArchived: repo.archived,
    visibility: 'PUBLIC',
    isFork: repo.fork,
    isTemplate: !!repo.is_template,
    mirrorUrl: repo.mirror_url,
    pushedAt: repo.pushed_at,
    forkCount: repo.forks_count,
    description: repo.description,
    primaryLanguage: repo.language ? { name: repo.language } : null,
    licenseInfo: repo.license && { spdxId: repo.license.spdx_id },
    repositoryTopics: { nodes: (repo.topics ?? []).map(name => ({ topic: { name } })) },
  }),
  stars: repo.stargazers_count,
});

// A repository on a list from GitHub. Only the public list has stars, because there is no own star to read with them.
type Listed = ReturnType<typeof metadata> & { stars?: number };

// The owner's repositories. Throws when one is there twice: the list then changed between two pages.
function owned(repos: Listed[], owner: string): Listed[] {
  const items = repos.filter(repo => repo.owner.toLowerCase() === owner);
  if (
    new Set(items.map(repo => repo.githubId)).size !== items.length ||
    new Set(items.map(core.repoKey)).size !== items.length
  ) {
    throw Error('The repository list changed during pagination. Retry the sync.');
  }
  return items;
}

// Finds the entry of a list that belongs to a saved repository.
function finder(remote: Listed[]) {
  const byId = new Map(remote.map(repo => [repo.githubId, repo]));
  const byName = new Map(remote.map(repo => [core.repoKey(repo), repo]));
  return (repo: core.Repo) =>
    repo.id.startsWith('demo-') ? undefined : repo.githubId ? byId.get(repo.githubId) : byName.get(core.repoKey(repo));
}

// Saves a complete list: updates what is there and adds what is new. `before` is what was saved when the list was requested.
// `verified` has what GitHub said about repositories that are not on the list, with null for "not found"; all others stay as
// they are. `keep` hears of those that cannot be updated.
async function saveList(
  store: Pick<Store, 'update'>,
  remote: Listed[],
  owner: string,
  before: core.Repo[],
  verified = new Map<string, Listed | null>(),
  keep = (_repo: core.Repo, _reason: string) => {},
) {
  const listed = finder(remote);
  const summary = { added: 0, refreshed: 0, unavailable: 0, restored: 0 };
  const merge = (previous: core.Repo | null, item: Listed) => {
    if (previous?.unavailable) summary.restored++;
    // A total that changed says nothing about whose star it was.
    const unknown = item.stars != null && item.stars !== previous?.stars ? { ownerStarred: null } : {};
    return core.normalizeRepo({ ...previous, ...item, ...unknown, syncOwner: owner, unavailable: false });
  };
  const saved = await store.update(current => {
    const next = [...current];
    const used = new Set<number>();
    for (const [index, repo] of current.entries()) {
      const match = listed(repo);
      if (!match) continue;
      used.add(match.githubId);
      next[index] = merge(repo, match);
      summary.refreshed++;
    }
    // After the listed ones, so that a second entry for one of them is noticed.
    for (const [index, repo] of current.entries()) {
      const match = verified.get(repo.id);
      if (match === undefined) continue;
      if (!match) {
        next[index] = { ...repo, syncOwner: owner, unavailable: true };
        if (!repo.unavailable) summary.unavailable++;
      } else if (next.some((item, other) => other !== index && item.githubId === match.githubId)) {
        // GraphQL follows renames, so an old name can lead to a repository that has its own entry.
        keep(repo, 'renamed to ' + core.repoKey(match) + ', which is already in the portfolio; entry retained.');
      } else if (match.owner.toLowerCase() === owner) {
        used.add(match.githubId);
        next[index] = merge(repo, match);
        summary.refreshed++;
      } else keep(repo, 'repository ownership changed; entry retained.');
    }
    // One that had an entry when the sync began but has none now was removed by the user meanwhile, so it is not new.
    const known = new Set(before.map(listed));
    for (const repo of remote)
      if (!used.has(repo.githubId) && !known.has(repo)) {
        next.push(merge(null, repo));
        summary.added++;
      }
    return next;
  });
  return { saved, summary };
}

// Reads every page of a list or throws; a partial list must never become a count.
async function all<Node>(first: Connection<Node>, next: (after: string) => Promise<Connection<Node>>): Promise<Node[]> {
  if (first.totalCount > maxItems) throw Error(tooMany);
  const items: Node[] = [];
  for (let page = first; ; page = await next(page.pageInfo.endCursor!)) {
    if (!page.nodes || page.nodes.includes(null)) throw Error('GitHub returned an incomplete list.');
    items.push(...(page.nodes as Node[]));
    if (!page.pageInfo.hasNextPage) return items;
    if (items.length >= maxItems) throw Error(tooMany);
    if (!page.nodes.length || !page.pageInfo.endCursor) throw Error('GitHub returned an incomplete list.');
  }
}

// Updates the decisions of the `included` repositories and returns how many changed. It runs after all metrics are read,
// because the star threshold comes from the whole portfolio.
export async function decide(
  store: Pick<Store, 'update'>,
  included: (repo: core.Repo) => boolean,
  report: Report,
): Promise<number> {
  report({ step: 'Updating decisions', done: 0, total: 0 });
  let changed = 0;
  await store.update(repos => {
    const context = core.portfolioContext(repos);
    const now = Date.now();
    return repos.map(repo => {
      if (!included(repo)) return repo;
      const updated = core.reconcileDecision(repo, now, context);
      if (repo.decision && repo.decision !== updated.decision) changed++;
      return updated;
    });
  });
  return changed;
}

export function createClient(token = '', fetcher = fetch, missing: Missing = new Map(), report: Report = () => {}) {
  // The only function that sends the token, and only to api.github.com.
  async function send(
    path: string,
    init: { method?: string; body?: string; headers: Record<string, string> },
  ): Promise<Response> {
    if (!path.startsWith('/') || path.startsWith('//')) throw Error('Invalid API path.');
    if (token) init.headers.Authorization = 'Bearer ' + token;
    const response = await fetcher(githubOrigin + path, {
      ...init,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok) return response;
    const messages: Record<number, string> = {
      401: 'The GitHub token is invalid.',
      403: 'GitHub permissions or rate limits blocked the request.',
      404: 'Repository not found or read access denied.',
      429: rateLimitMessage,
      502: 'GitHub could not finish the request in time.',
      504: 'GitHub could not finish the request in time.',
    };
    // GitHub's own text tells a missing permission from a disabled feature.
    const detail = response.status === 403 ? (await response.json().catch(() => null))?.message : '';
    throw new GitHubError(
      detail || messages[response.status] || 'GitHub API: HTTP ' + response.status,
      response.status === 429 || paused(response),
      '',
      response,
    );
  }

  const paused = (response: Response) =>
    response.headers.has('Retry-After') || response.headers.get('X-RateLimit-Remaining') === '0';

  // GraphQL answers most failures with HTTP 200 and an `errors` list next to partial data; the caller decides what each error affects.
  async function graphql<Result, Variables>(
    document: TadaDocumentNode<Result, Variables>,
    variables: Variables,
  ): Promise<{ data: Result | null; errors: ApiError[] }> {
    const response = await send('/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: document, variables }),
    });
    const body: { data?: Result | null; errors?: ApiError[]; message?: string } | null = await response
      .json()
      .catch(() => null);
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    if (
      errors.some(error => error.type === 'RATE_LIMITED' || error.type === 'RATE_LIMIT') ||
      /rate limit/i.test(body?.message ?? '') ||
      (!body?.data && paused(response))
    )
      throw new GitHubError(rateLimitMessage, true);
    if (!body?.data && !errors.length) throw new GitHubError('GitHub returned an unexpected response.');
    return { data: body?.data ?? null, errors };
  }

  // Only for the two optional checks that GraphQL answers wrongly. `permission` is named when GitHub refuses the token.
  async function rest(path: string, permission: string): Promise<Response> {
    try {
      return await send(path, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      });
    } catch (error) {
      if (error instanceof GitHubError && !error.rateLimited)
        throw failure({ type: 'FORBIDDEN', message: error.message }, permission, error.response);
      throw error;
    }
  }

  // Follows the Link header, which carries the address of the next page.
  async function pages<Item>(path: string, permission: string, most: number): Promise<Item[]> {
    const items: Item[] = [];
    for (let page = 0; page < most; page++) {
      const response = await rest(path, permission);
      const data = await response.json();
      if (!Array.isArray(data)) throw Error('GitHub returned an unexpected response.');
      items.push(...data);
      const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('Link') ?? '')?.[1];
      if (!next) return items;
      const url = new URL(next);
      if (url.origin !== githubOrigin) throw Error('GitHub returned an unexpected address for the next page.');
      path = url.pathname + url.search;
    }
    throw Error(tooMany);
  }

  // Without permission, GraphQL reports zero alerts instead of an error, which would read as "resolved". REST answers 403.
  // This endpoint rejects a page number.
  const openAlerts = (base: string) =>
    pages<Alert>(base + '/dependabot/alerts?state=open&per_page=100', 'Dependabot alerts', maxPages);

  // Works without a token, but GitHub then allows few requests an hour. Its own message for that contains the user's IP address.
  async function listPublic(name: string): Promise<Listed[]> {
    try {
      return owned(
        (
          await pages<PublicRepo>(
            '/users/' + encodeURIComponent(name) + '/repos?type=owner&per_page=100',
            'Metadata',
            60,
          )
        ).map(publicMetadata),
        name.toLowerCase(),
      );
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      if (error.response?.status === 404) throw Error('GitHub has no user or organization named ' + name + '.');
      if (!error.rateLimited) throw error;
      const reset = Number(error.response?.headers.get('X-RateLimit-Reset')) * 1000;
      throw Error(
        'GitHub’s limit for requests without a token is used up. ' +
          (reset
            ? 'Try again after ' + new Date(reset).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
            : 'Try again later') +
          ', or connect a token.',
      );
    }
  }

  async function verify(): Promise<string> {
    const { data, errors } = await graphql(queries.viewer, {});
    if (!data?.viewer.login) throw Error(errors[0]?.message || 'The GitHub user could not be verified.');
    return data.viewer.login;
  }

  const ownedPage = (after: string | null) => graphql(queries.owned, { after });

  async function listOwned(account: string) {
    if (!token || !account) throw Error('Connect a GitHub token before importing repositories.');
    const items: Listed[] = [];
    let after: string | null = null;
    for (let page = 0; page < 200; page++) {
      const { data, errors } = await ownedPage(after);
      // A partial list would mark the rest of the portfolio as missing.
      if (errors[0]) throw failure(errors[0], 'Metadata');
      const list = data?.viewer.repositories;
      if (!list?.nodes) throw Error('GitHub returned an invalid repository list.');
      for (const node of list.nodes) {
        if (!node) throw Error('GitHub returned an invalid repository list.');
        items.push(metadata(node));
      }
      if (!list.pageInfo.hasNextPage) return owned(items, account.toLowerCase());
      after = list.pageInfo.endCursor;
      if (!after) throw Error('GitHub returned an invalid repository list.');
    }
    throw Error('The repository list exceeded the pagination limit. No changes were made.');
  }

  // null only when GitHub says the repository is missing. Anything else unexpected throws, so the entry is kept.
  async function lookup(repo: core.Slug) {
    const { data, errors } = await graphql(queries.lookup, { owner: repo.owner, name: repo.name });
    const error = errors.find(item => item.type !== 'NOT_FOUND');
    if (error) throw failure(error, 'Metadata');
    if (data?.repository) return metadata(data.repository);
    if (!errors.length) throw Error('GitHub returned an unexpected response.');
    return null;
  }

  // Brings the portfolio in line with the connected account in four steps, each saved on its own: a sync that stops keeps what
  // it has saved so far. The page stays usable meanwhile, so every step starts from what is saved at that moment.
  async function syncOwned(store: Pick<Store, 'all' | 'update'>, account: string, options: RefreshOptions = {}) {
    const owner = account.toLowerCase();
    const warnings: string[] = [];

    // 1. Read the complete list. An error ends the sync here, with nothing changed.
    report({ step: 'Reading the list of repositories', done: 0, total: 0 });
    const remote = await listOwned(account);
    const listed = finder(remote);
    const before = await store.all();
    // Verify missing entries individually. NOT_FOUND can also mean lost access, so retain their data for recovery.
    // An entry that is already unavailable is not asked for again: it comes back through the list.
    const absent = before.filter(
      repo =>
        !listed(repo) &&
        !repo.unavailable &&
        !repo.id.startsWith('demo-') &&
        (repo.syncOwner === owner || repo.owner.toLowerCase() === owner),
    );
    const verified = new Map<string, Listed | null>();
    const unverified = new Set<string>();
    const keep = (repo: core.Repo, reason: string) => {
      unverified.add(repo.id);
      warnings.push(core.repoKey(repo) + ': ' + reason);
    };
    const total = absent.length;
    let done = 0;
    const checked = () => report({ step: 'Checking repositories that are not on the list', done: done++, total });
    if (total) checked();
    async function checkMissing() {
      for (let repo = absent.shift(); repo; repo = absent.shift()) {
        try {
          const current = await lookup(repo);
          verified.set(repo.id, current && (!repo.githubId || current.githubId === repo.githubId) ? current : null);
        } catch (error) {
          keep(repo, (error as Error).message || 'Verification failed.');
        }
        checked();
      }
    }
    await Promise.all(Array.from({ length: 6 }, checkMissing));

    // 2. Save the list.
    const { saved, summary: listSummary } = await saveList(store, remote, owner, before, verified, keep);
    const included = (repo: core.Repo) => repo.syncOwner === owner && !repo.unavailable && !unverified.has(repo.id);

    // 3. Refresh a bounded, oldest-first batch so large portfolios can catch up across syncs.
    const now = Date.now();
    const candidates = saved
      .filter(
        repo =>
          included(repo) &&
          (!Number.isFinite(Date.parse(repo.metricsAttemptedAt)) ||
            now - Date.parse(repo.metricsAttemptedAt) >= core.limits.metricsHours * 3600000),
      )
      .sort((a, b) => (Date.parse(a.metricsAttemptedAt) || 0) - (Date.parse(b.metricsAttemptedAt) || 0))
      .slice(0, core.limits.metricsPerSync);
    const metrics = await refreshMany(store, candidates, options);

    // 4. Decide.
    const decisionsChanged = await decide(store, included, report);
    const { asked, failed, reason } = metrics;
    return {
      summary: { ...listSummary, metricsUpdated: metrics.updated, decisionsChanged },
      warnings,
      metrics: { asked, failed, reason },
    };
  }

  // Adds the public repositories of a user or organization. Private ones are never on this list, so a saved repository that is
  // missing from it stays as it is. The time of the last metrics stays, too: a later sync with a token starts with these.
  async function importPublic(store: Pick<Store, 'all' | 'update'>, username: string) {
    const name = core.parseUser(username);
    if (!name) throw Error('Enter a GitHub username, such as octocat.');
    const owner = name.toLowerCase();
    report({ step: 'Reading the list of repositories', done: 0, total: 0 });
    const before = await store.all();
    const remote = await listPublic(name);
    const { saved, summary } = await saveList(store, remote, owner, before);
    // Those most likely to have a package first, because a limit can stop this.
    const later = (repo: core.Repo) => Number(repo.fork) + 2 * Number(repo.archived);
    const repos = saved.filter(finder(remote)).sort((a, b) => later(a) - later(b));
    const packages = await findPackages(store, repos);
    const decisionsChanged = await decide(store, repo => repo.syncOwner === owner && !repo.unavailable, report);
    return { ...summary, ...packages, decisionsChanged };
  }

  // Reads the packages of public repositories without a token: looks for one where none is known, and updates the numbers where
  // one is. A limit stops the search. Everything found is saved, and `unchecked` counts what was not read.
  async function findPackages(store: Pick<Store, 'update'>, repos: readonly core.Repo[]) {
    const registries = createRegistries(fetcher, missing);
    const result = { packages: 0, unchecked: repos.length, limited: false };
    const read = async (repo: core.Repo) =>
      repo.registry === 'none'
        ? await registries.detect(repo, ...(await registries.manifests(repo)), () => {})
        : repo.packageName
          ? await registries.known(repo.registry, repo.packageName, () => {})
          : null;
    await each('Looking for packages', repos, async repo => {
      const found = await read(repo).catch((error: unknown) => {
        if (error instanceof HttpError && error.status === 429) result.limited = true;
        return undefined;
      });
      if (found !== undefined) result.unchecked--;
      if (found) {
        await store.update(current => core.applyMetrics(current, repo, found));
        if (repo.registry === 'none') result.packages++;
      }
      return !result.limited;
    });
    return result;
  }

  // Runs three at a time and reports the count, until all are done or `run` answers false.
  async function each(step: string, repos: readonly core.Repo[], run: (repo: core.Repo) => Promise<boolean>) {
    const queue = [...repos];
    let done = 0;
    let going = true;
    const count = () => report({ step, done: done++, total: repos.length });
    if (repos.length) count();
    async function work() {
      for (let repo = queue.shift(); repo && going; repo = queue.shift()) {
        if (!(await run(repo))) going = false;
        count();
      }
    }
    await Promise.all([work(), work(), work()]);
  }

  // Reads metrics and saves each result as it arrives. A rate limit stops the rest.
  async function refreshMany(store: Pick<Store, 'update'>, repos: readonly core.Repo[], options: RefreshOptions) {
    const result = { updated: 0, warned: 0, rateLimited: false };
    const asked = repos.map(repo => repo.id);
    const failed = new Set(asked); // Until it was read, so that what a rate limit leaves out counts, too.
    const lacking = new Set<string>();
    let warning = '';
    await each('Reading metrics', repos, async repo => {
      const { patch, warnings, permissions, rateLimited } = await refresh(repo, options);
      await store.update(current =>
        core.applyMetrics(current, repo, { ...patch, metricsAttemptedAt: new Date().toISOString() }),
      );
      if (Object.keys(patch).length) result.updated++;
      if (warnings.length) {
        result.warned++;
        warning ||= warnings[0]!;
      } else failed.delete(repo.id);
      for (const permission of permissions) lacking.add(permission);
      if (rateLimited) result.rateLimited = true;
      return !result.rateLimited;
    });
    const reasons = [
      lacking.size ? 'The token is missing read permission for: ' + [...lacking].sort().join(', ') + '.' : '',
      result.rateLimited ? 'GitHub’s rate limit stopped the refresh.' : '',
    ].filter(Boolean);
    return { ...result, asked, failed: [...failed], reason: reasons.join(' ') || warning };
  }

  async function refresh(
    repo: core.Slug & Partial<core.Repo>,
    options: RefreshOptions = {},
  ): Promise<{ patch: Partial<core.Repo>; warnings: string[]; permissions: string[]; rateLimited: boolean }> {
    const slug = core.parseRepo(repo.owner + '/' + repo.name);
    if (!slug) throw Error('Invalid GitHub identifier.');
    if (!token) throw Error('Connect a GitHub token to read metrics.');
    const base = '/repos/' + encodeURIComponent(slug.owner) + '/' + encodeURIComponent(slug.name);
    const patch: Partial<core.Repo> = {};
    const warnings: string[] = [];
    const warn = (message: string) => {
      warnings.push(message);
    };
    const permissions = new Set<string>();
    let rateLimited = false;
    // `run` returns all fields of one group. When it throws, none are written and the previous values stay.
    const attempt = async (label: string, run: () => Partial<core.Repo> | Promise<Partial<core.Repo>>) => {
      try {
        Object.assign(patch, await run());
      } catch (error) {
        if (error instanceof GitHubError && error.rateLimited) rateLimited = true;
        if (error instanceof GitHubError && error.permission) permissions.add(error.permission);
        warn(label + ': ' + ((error as Error).message || 'Request failed.'));
      }
    };
    const registries = createRegistries(fetcher, missing, options.again);
    const registryName = repo.registry ?? 'none';
    let data: queries.Metrics | null = null;
    let errors: ApiError[] = [];
    await attempt('GitHub', async () => {
      ({ data, errors } = await graphql(queries.metrics, { ...slug, detect: registryName === 'none' }));
      const failed = errors.find(error => !data || (error.type === 'NOT_FOUND' && error.path?.[0] === 'meta'));
      if (failed) {
        data = null;
        throw failure(failed, 'Metadata');
      }
      // GraphQL follows renames, so a reused name can lead to a different repository than the stored one.
      if (repo.githubId && data?.meta && core.cleanNumber(data.meta.fullDatabaseId) !== repo.githubId) {
        data = null;
        throw Error('this name now belongs to a different repository. The previous metrics were kept.');
      }
      return {};
    });
    if (!data) return { patch, warnings, permissions: [...permissions], rateLimited };
    const metrics: queries.Metrics = data;
    // Each alias of the query needs one permission. An error inside it, or one without a path, fails that group only.
    const group = <Key extends keyof queries.Metrics>(
      key: Key,
      permission: string,
    ): NonNullable<queries.Metrics[Key]> => {
      const error = errors.find(item => !item.path || item.path[0] === key);
      if (error) throw failure(error, permission);
      const value = metrics[key];
      if (!value) throw Error('GitHub returned an unexpected response.');
      return value;
    };
    const page =
      <Node>(document: PageQuery<Node>, permission: string) =>
      async (after: string) => {
        const result = await graphql(document, { ...slug, after });
        if (result.errors[0]) throw failure(result.errors[0], permission);
        if (!result.data?.repository) throw Error('GitHub returned an unexpected response.');
        return result.data.repository.page;
      };
    await attempt('Repository', () => {
      const node = group('meta', 'Metadata');
      const { owner, name, githubId, ...fields } = metadata(node);
      return {
        ...fields,
        watchers: node.watchers.totalCount,
        forkParent: node.parent?.nameWithOwner ?? '',
        stars: node.stargazerCount,
        ownerStarred: node.viewerHasStarred,
      };
    });
    // Before the parallel part, because the CI request needs the default branch.
    await attempt('Activity', () => {
      const { isEmpty, defaultBranchRef } = group('commits', 'Contents');
      if (!defaultBranchRef) {
        if (!isEmpty) throw Error('the default branch could not be read.');
        return core.commitDates([]);
      }
      const commits =
        defaultBranchRef.target && 'history' in defaultBranchRef.target ? defaultBranchRef.target.history.nodes : null;
      if (!commits || commits.includes(null)) throw Error('GitHub returned an incomplete list.');
      return { defaultBranch: defaultBranchRef.name, ...core.commitDates(commits as core.Commit[]) };
    });
    const branch = patch.defaultBranch || repo.defaultBranch || '';
    const tasks = [
      attempt('External issues', async () => {
        const items = await all(group('issues', 'Issues').issues, page(queries.issuesPage, 'Issues'));
        const { internal, external, automated } = core.countWork(items);
        return { internalIssues: internal, openIssues: external, botIssues: automated };
      }),
      attempt('External PRs', async () => {
        const items = await all(group('pulls', 'Pull requests').pullRequests, page(queries.pullsPage, 'Pull requests'));
        const { internal, external, automated } = core.countWork(items);
        return { internalPrs: internal, openPrs: external, botPrs: automated };
      }),
      attempt('Releases', async () => {
        const { latestRelease, releases } = group('releases', 'Contents');
        const items = await all(releases, page(queries.releasesPage, 'Contents'));
        if (items.some(item => item.releaseAssets.totalCount > (item.releaseAssets.nodes?.length ?? 0)))
          throw Error('a release has more than 100 assets, so its downloads cannot be counted.');
        return {
          releaseDownloads: core.releaseDownloads(items),
          releases: items.map(item => ({
            tag: item.tagName,
            date: item.publishedAt ?? '',
            prerelease: item.isPrerelease,
            downloads: core.releaseDownloads([item]),
          })),
          lastRelease: latestRelease?.tagName ?? '',
          lastReleaseDate: latestRelease?.publishedAt ?? '',
          commitsSinceRelease: latestRelease?.tag?.compare?.aheadBy ?? null,
        };
      }),
    ];
    if (options.ci) {
      tasks.push(
        attempt('CI', async () => {
          if (!branch) throw Error('The default branch is unknown.');
          // GraphQL's status rollup covers only the newest commit and misses a failure on an earlier one.
          const response = await rest(
            base + '/actions/runs?branch=' + encodeURIComponent(branch) + '&exclude_pull_requests=true&per_page=50',
            'Actions',
          );
          const runs = (await response.json()).workflow_runs;
          if (!Array.isArray(runs)) throw Error('GitHub returned an unexpected response.');
          return { ciStatus: core.ciSummary(runs), ciRefreshed: new Date().toISOString() };
        }),
      );
    }
    if (registryName === 'none') {
      tasks.push(
        attempt('Registry detection', async () => {
          const files = group('files', 'Contents');
          const text = (file: typeof files.npm) => (file && 'text' in file && file.text) || '';
          return (await registries.detect(slug, text(files.npm), text(files.composer), warn)) ?? {};
        }),
      );
    } else if (repo.packageName) {
      const name = repo.packageName;
      tasks.push(
        attempt(
          registryName === 'npm' ? 'npm' : 'Packagist',
          async () => (await registries.known(registryName, name, warn)) ?? {},
        ),
      );
    }
    // GitHub offers no alerts for archived repositories and always answers 403.
    if (options.security && !(patch.archived ?? repo.archived)) {
      tasks.push(
        attempt('Dependabot', async () => {
          const items = await openAlerts(base);
          return {
            dependabotOpen: items.length,
            securityRefreshed: new Date().toISOString(),
            severeAlerts: items.filter(item =>
              ['high', 'critical'].includes(
                item.security_advisory?.severity ?? item.security_vulnerability?.severity ?? '',
              ),
            ).length,
          };
        }),
      );
    }
    await Promise.all(tasks);
    if (Object.keys(patch).length) patch.refreshed = new Date().toISOString();
    return { patch, warnings, permissions: [...permissions], rateLimited };
  }

  // When the issues or PRs of the last weeks were opened, and by whom. Reads the newest first, until the weeks are complete or
  // the limit of a list is reached.
  async function opened(
    repo: core.Slug & Partial<core.Repo>,
    kind: 'issues' | 'pulls',
    now = Date.now(),
  ): Promise<core.OpenedWork> {
    if (!token) throw Error('Connect a GitHub token first.');
    const [document, permission] = (
      kind === 'issues' ? [queries.issuesOpened, 'Issues'] : [queries.pullsOpened, 'Pull requests']
    ) as [OpenedQuery, string];
    const read = async (after: string | null) => {
      const { data, errors } = await graphql(document, { owner: repo.owner, name: repo.name, after });
      if (errors[0]) throw failure(errors[0], permission);
      if (!data?.repository) throw Error('GitHub returned an unexpected response.');
      // GraphQL follows renames, so a reused name can lead to a different repository than the stored one.
      if (repo.githubId && core.cleanNumber(data.repository.fullDatabaseId) !== repo.githubId)
        throw Error('this name now belongs to a different repository.');
      const { nodes, pageInfo } = data.repository.page;
      if (!nodes || nodes.includes(null) || (pageInfo.hasNextPage && !(nodes.length && pageInfo.endCursor)))
        throw Error('GitHub returned an incomplete list.');
      return { nodes: nodes as (core.WorkItem & { createdAt: string })[], pageInfo };
    };
    const start = core.monday(now) - core.limits.chartWeeks * core.week;
    let page = await read(null);
    const items = page.nodes;
    while (page.pageInfo.hasNextPage && items.length < maxItems && Date.parse(items.at(-1)!.createdAt) >= start) {
      page = await read(page.pageInfo.endCursor);
      items.push(...page.nodes);
    }
    return core.openedWeeks(items, !page.pageInfo.hasNextPage, now);
  }
  return { verify, refresh, refreshMany, syncOwned, importPublic, opened };
}
