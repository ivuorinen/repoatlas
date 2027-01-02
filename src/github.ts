import type { components } from '@octokit/openapi-types';
import type { TadaDocumentNode } from 'gql.tada';
import type { JsonObject, JsonValue } from 'type-fest';
import * as core from './core.ts';
import * as queries from './queries.ts';
import {
  createRegistries,
  type DetectedPackage,
  type Manifests,
  type Missing,
  type PackageMetrics,
  type Registries,
} from './registries.ts';
import { attempt, fail, guard, ok, type Failed, type Result } from './result.ts';
import type { Store } from './store.ts';

const githubOrigin: string = 'https://api.github.com';
const maxPages: number = 10;
const maxItems: number = core.limits.listItems;
const tooMany: string =
  'More than ' +
  core.formatNumber(maxItems) +
  ' results. The previous metric was kept instead of using a partial count.';
const rateLimitMessage: string = 'The GitHub API rate limit was reached.';
const unexpected: Failed = fail('invalid', 'GitHub returned an unexpected response.');
const incomplete: Failed = fail('invalid', 'GitHub returned an incomplete list.');

// An error in a GraphQL answer. `path` starts with the alias of the part that failed; without one it concerns all of
// them.
export interface ApiError {
  type?: string;
  message: string;
  path?: readonly JsonValue[];
}
// GitHub's REST answers, by the field names that its description promises.
type Alert = core.Unchecked<components['schemas']['dependabot-alert']>;
type PublicRepo = core.Unchecked<components['schemas']['minimal-repository']>;
type Runs = core.Unchecked<{ workflow_runs: components['schemas']['workflow-run'][] }>;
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
  asked: readonly core.RepoId[];
  failed: readonly core.RepoId[];
  reason: string;
}
type Metadata = NonNullable<queries.Lookup['repository']>;
type TopicNode = NonNullable<Metadata['repositoryTopics']['nodes']>[number];
interface ReleaseNode extends core.ReleaseFiles {
  tagName: string;
  publishedAt: string | null;
  isPrerelease: boolean;
  releaseAssets: core.ReleaseFiles['releaseAssets'] & { totalCount: number };
}
export interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}
export interface Connection<Node> {
  totalCount: number;
  pageInfo: PageInfo;
  nodes: (Node | null)[] | null;
}
type PageQuery<Node> = TadaDocumentNode<
  { repository: { page: Connection<Node> } | null },
  { owner: string; name: string; after: string }
>;
type OpenedQuery = TadaDocumentNode<queries.Opened, { owner: string; name: string; after?: string | null }>;

type Patch = Partial<core.Repo>;
// What a repository on a list from GitHub says about itself, as stored fields. Only the public list has stars, because
// there is no own star to read with them.
interface Listed
  extends core.Slug,
    Pick<
      core.Repo,
      | 'archived'
      | 'fork'
      | 'template'
      | 'mirror'
      | 'license'
      | 'topics'
      | 'lastPush'
      | 'forks'
      | 'description'
      | 'language'
    > {
  githubId: number;
  visibility: core.Visibility;
  stars?: number | null;
}
type Finder = (repo: core.Repo) => Listed | undefined;
type Keep = (repo: core.Repo, reason: string) => void;
interface ListSummary {
  added: number;
  refreshed: number;
  unavailable: number;
  restored: number;
}
interface SavedList {
  saved: core.Portfolio;
  summary: ListSummary;
}
interface Answer<Data> {
  data: Data | null;
  errors: ApiError[];
}
// The answers of the jobs. They only sum up what happened.
export interface SyncSummary extends ListSummary {
  metricsUpdated: number;
  decisionsChanged: number;
}
export interface SyncResult {
  summary: SyncSummary;
  warnings: string[];
  metrics: Reading;
}
interface PackageSearch {
  packages: number;
  unchecked: number;
  limited: boolean;
}
export interface ImportResult extends ListSummary, PackageSearch {
  decisionsChanged: number;
}
interface BatchCounts {
  updated: number;
  warned: number;
  rateLimited: boolean;
}
export interface BatchResult extends BatchCounts, Reading {}
export interface Refreshed {
  patch: Patch;
  warnings: string[];
  permissions: string[];
  rateLimited: boolean;
}
export type OpenedKind = 'issues' | 'pulls';
type Changeable = Pick<Store, 'update'>;
type Readable = Pick<Store, 'all' | 'update'>;
export interface GitHubClient {
  verify(): Promise<Result<string>>;
  refresh(repo: core.Repo, options?: RefreshOptions): Promise<Result<Refreshed>>;
  refreshMany(store: Changeable, repos: readonly core.Repo[], options: RefreshOptions): Promise<Result<BatchResult>>;
  syncOwned(store: Readable, account: string, options?: RefreshOptions): Promise<Result<SyncResult>>;
  importPublic(store: Readable, username: string): Promise<Result<ImportResult>>;
  opened(repo: core.Repo, kind: OpenedKind, now?: number): Promise<Result<core.OpenedWork>>;
}

const denied = (error: ApiError): boolean => error.type === 'FORBIDDEN' && /not accessible by/i.test(error.message);

// `permission` is the fine-grained permission the failed part of the query needs. FORBIDDEN also covers
// organization policies such as SAML, where GitHub's own message says more than a permission name would.
export function explain(error: ApiError, permission: string): string {
  if (denied(error)) return 'the token has no ' + permission + ' read permission.';
  if (error.type === 'RESOURCE_LIMITS_EXCEEDED')
    return 'GitHub stopped the query because it needed too many resources.';
  if (error.type === 'NOT_FOUND') return 'Repository not found or read access denied.';
  return error.message || 'Request failed.';
}

function failure(error: ApiError, permission: string): Failed {
  const message: string = explain(error, permission);
  if (denied(error)) return { ok: false, failure: { kind: 'refused', message, permission } };
  return fail(error.type === 'NOT_FOUND' ? 'missing' : 'other', message);
}

// Null for one without a message.
function apiError({ type, message, path }: core.Unchecked<ApiError>): ApiError | null {
  if (typeof message !== 'string') return null;
  return { message, ...(typeof type === 'string' ? { type } : {}), ...(core.isList(path) ? { path } : {}) };
}

// GitHub answers a query in the form of its schema, and gql.tada derives `Data` from the same schema. So this is the
// one answer whose fields are not checked one by one here; those of a repository are, in metadata() and
// core.Repository.parse().
const follows = <Data>(value: JsonValue | Data | undefined): value is Data =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// When GitHub allows requests again, from the header that says so.
function limited(message: string, response: Response): Failed {
  const reset: number = Number(response.headers.get('X-RateLimit-Reset')) * 1000;
  return { ok: false, failure: { kind: 'limited', by: 'GitHub', message, until: reset || null } };
}

const invalidMetadata: Failed = fail('invalid', 'GitHub returned invalid repository metadata.');
// GitHub's names for who can see a repository, all of them: the compiler refuses this when the schema gets another one.
const visibilities: Record<Metadata['visibility'], core.Visibility> = {
  PUBLIC: 'public',
  PRIVATE: 'private',
  INTERNAL: 'internal',
};
const licenseOf = (id: string): string => (id === 'NOASSERTION' ? '' : id);

// The Meta fragment as stored fields. Stars are absent: only refresh writes them, together with your own star.
function metadata(node: Metadata): Result<Listed> {
  const slug: core.Slug | null = core.parseRepo(node.owner.login + '/' + node.name);
  const githubId: number | null = core.cleanNumber(node.fullDatabaseId);
  if (!slug || !githubId) return invalidMetadata;
  return ok({
    ...slug,
    githubId,
    archived: node.isArchived,
    visibility: visibilities[node.visibility],
    fork: node.isFork,
    template: node.isTemplate,
    mirror: !!node.mirrorUrl,
    license: licenseOf(node.licenseInfo?.spdxId ?? ''),
    topics: (node.repositoryTopics.nodes ?? []).flatMap((item: TopicNode): string[] => (item ? [item.topic.name] : [])),
    lastPush: core.dateOf(node.pushedAt),
    forks: node.forkCount,
    description: node.description ?? '',
    language: node.primaryLanguage?.name ?? '',
  });
}

// The same from GitHub's public REST list. `open_issues_count` also counts PRs, and `watchers_count` is the stars, so
// neither is used.
function publicMetadata(repo: PublicRepo): Result<Listed> {
  const { owner, license }: PublicRepo = repo;
  const slug: core.Slug | null = core.isObject(owner) ? core.parseRepo(owner.login + '/' + repo.name) : null;
  const githubId: number | null = core.cleanNumber(repo.id);
  if (!slug || !githubId) return invalidMetadata;
  return ok({
    ...slug,
    githubId,
    archived: repo.archived === true,
    visibility: 'public',
    fork: repo.fork === true,
    template: repo.is_template === true,
    mirror: !!repo.mirror_url,
    license: licenseOf(core.isObject(license) ? core.textOf(license.spdx_id) : ''),
    topics: core.textsOf(repo.topics),
    lastPush: core.dateOf(repo.pushed_at),
    forks: core.cleanNumber(repo.forks_count),
    description: core.textOf(repo.description),
    language: core.textOf(repo.language),
    stars: core.cleanNumber(repo.stargazers_count),
  });
}

function severityOf(alert: Alert): string {
  const [severity = '']: string[] = [alert.security_advisory, alert.security_vulnerability].flatMap(
    (part: JsonValue | undefined): string | never[] => (core.isObject(part) && core.textOf(part.severity)) || [],
  );
  return severity;
}

// The fields of a workflow run that say how it ended, or null when one is missing.
function workflowRun(run: core.Unchecked<core.WorkflowRun>): core.WorkflowRun | null {
  const { workflow_id, event }: core.Unchecked<core.WorkflowRun> = run;
  if (typeof workflow_id !== 'number' || typeof event !== 'string') return null;
  return {
    workflow_id,
    event,
    status: core.textOf(run.status) || null,
    conclusion: core.textOf(run.conclusion) || null,
  };
}

// All values, or the first failure.
function together<Value>(results: readonly Result<Value>[]): Result<Value[]> {
  const values: Value[] = [];
  for (const result of results) {
    if (!result.ok) return result;
    values.push(result.value);
  }
  return ok(values);
}

// The owner's repositories. A failure when one is there twice: the list then changed between two pages.
function owned(repos: Result<Listed[]>, owner: string): Result<Listed[]> {
  if (!repos.ok) return repos;
  const items: Listed[] = repos.value.filter((repo: Listed): boolean => repo.owner.toLowerCase() === owner);
  if (
    new Set(items.map((repo: Listed): number => repo.githubId)).size !== items.length ||
    new Set(items.map(core.repoKey)).size !== items.length
  ) {
    return fail('other', 'The repository list changed during pagination. Retry the sync.');
  }
  return ok(items);
}

// Finds the entry of a list that belongs to a saved repository.
function finder(remote: Listed[]): Finder {
  const byId: Map<number, Listed> = new Map(remote.map((repo: Listed): [number, Listed] => [repo.githubId, repo]));
  const byName: Map<string, Listed> = new Map(
    remote.map((repo: Listed): [string, Listed] => [core.repoKey(repo), repo]),
  );
  return (repo: core.Repo): Listed | undefined =>
    repo.id.startsWith('demo-') ? undefined : repo.githubId ? byId.get(repo.githubId) : byName.get(core.repoKey(repo));
}

// Saves a complete list: updates what is there and adds what is new. `before` is what was saved when the list was
// requested. `verified` has what GitHub said about repositories that are not on the list, with null for "not found";
// all others stay as they are. `keep` hears of those that cannot be updated.
async function saveList(
  store: Changeable,
  remote: Listed[],
  owner: string,
  before: core.Portfolio,
  verified: Map<core.RepoId, Listed | null> = new Map(),
  keep: Keep = (_repo: core.Repo, _reason: string): void => {},
): Promise<Result<SavedList>> {
  const listed: Finder = finder(remote);
  const summary: ListSummary = { added: 0, refreshed: 0, unavailable: 0, restored: 0 };
  const merge = (previous: core.Repo | undefined, item: Listed): Result<core.Repository> => {
    if (previous?.unavailable) summary.restored++;
    // A total that changed says nothing about whose star it was.
    const unknown: Patch = item.stars != null && item.stars !== previous?.stars ? { ownerStarred: null } : {};
    return core.Repository.parse({ ...previous, ...item, ...unknown, syncOwner: owner, unavailable: false });
  };
  const saved: Result<core.Portfolio> = await store.update((current: core.Portfolio): Result<core.Portfolio> => {
    const next: core.Repository[] = [...current.repositories];
    const used: Set<number> = new Set();
    const put = (index: number, repo: core.Repo | undefined, match: Listed): Result<core.Repository> => {
      const merged: Result<core.Repository> = merge(repo, match);
      if (merged.ok) next[index] = merged.value;
      return merged;
    };
    for (const [index, repo] of current.data.entries()) {
      const match: Listed | undefined = listed(repo);
      if (!match) continue;
      used.add(match.githubId);
      const merged: Result<core.Repository> = put(index, repo, match);
      if (!merged.ok) return merged;
      summary.refreshed++;
    }
    // After the listed ones, so that a second entry for one of them is noticed.
    for (const [index, repository] of current.repositories.entries()) {
      const { data: repo }: core.Repository = repository;
      const match: Listed | null | undefined = verified.get(repo.id);
      if (match === undefined) continue;
      if (!match) {
        next[index] = repository.with({ syncOwner: owner, unavailable: true });
        if (!repo.unavailable) summary.unavailable++;
      } else if (
        next.some(
          ({ data }: core.Repository, other: number): boolean => other !== index && data.githubId === match.githubId,
        )
      ) {
        // GraphQL follows renames, so an old name can lead to a repository that has its own entry.
        keep(repo, 'renamed to ' + core.repoKey(match) + ', which is already in the portfolio; entry retained.');
      } else if (match.owner.toLowerCase() === owner) {
        used.add(match.githubId);
        const merged: Result<core.Repository> = put(index, repo, match);
        if (!merged.ok) return merged;
        summary.refreshed++;
      } else keep(repo, 'repository ownership changed; entry retained.');
    }
    // One that had an entry when the sync began but has none now was removed by the user meanwhile, so it is not new.
    const known: Set<Listed | undefined> = new Set(before.data.map(listed));
    for (const repo of remote)
      if (!used.has(repo.githubId) && !known.has(repo)) {
        const added: Result<core.Repository> = put(next.length, undefined, repo);
        if (!added.ok) return added;
        summary.added++;
      }
    return core.Portfolio.of(next);
  });
  return saved.ok ? ok({ saved: saved.value, summary }) : saved;
}

// The entries of a page, or null when one of them, or the list itself, is not there.
function complete<Node>(nodes: readonly (Node | null)[] | null | undefined): Node[] | null {
  const items: Node[] = (nodes ?? []).filter((node: Node | null): node is Node => node !== null);
  return items.length === nodes?.length ? items : null;
}

// Reads every page of a list or fails; a partial list must never become a count.
type PageReader<Node> = (after: string) => Promise<Result<Connection<Node>>>;
async function all<Node>(first: Connection<Node>, read: PageReader<Node>): Promise<Result<Node[]>> {
  if (first.totalCount > maxItems) return fail('other', tooMany);
  const items: Node[] = [];
  let page: Connection<Node> = first;
  while (true) {
    const nodes: Node[] | null = complete(page.nodes);
    if (!nodes) return incomplete;
    items.push(...nodes);
    const { hasNextPage, endCursor }: PageInfo = page.pageInfo;
    if (!hasNextPage) return ok(items);
    if (items.length >= maxItems) return fail('other', tooMany);
    if (!nodes.length || !endCursor) return incomplete;
    const next: Result<Connection<Node>> = await read(endCursor);
    if (!next.ok) return next;
    page = next.value;
  }
}

// Updates the decisions of the `included` repositories and returns how many changed. It runs after all metrics are
// read, because the star threshold comes from the whole portfolio.
export async function decide(
  store: Changeable,
  included: (repo: core.Repo) => boolean,
  report: Report,
): Promise<Result<number>> {
  report({ step: 'Updating decisions', done: 0, total: 0 });
  let changed: number = 0;
  const saved: Result<core.Portfolio> = await store.update((portfolio: core.Portfolio): Result<core.Portfolio> => {
    const next: core.Portfolio = portfolio.reconcile(Date.now(), included);
    changed = portfolio.data.filter(
      (repo: core.Repo, index: number): boolean => !!repo.decision && repo.decision !== next.data[index]?.decision,
    ).length;
    return ok(next);
  });
  return saved.ok ? ok(changed) : saved;
}

export function createClient(
  token: string = '',
  fetcher: typeof fetch = fetch,
  missing: Missing = new Map(),
  report: Report = (): void => {},
): GitHubClient {
  // The only function that sends the token, and only to api.github.com.
  async function send(
    path: string,
    init: { method?: string; body?: string; headers: Record<string, string> },
  ): Promise<Result<Response>> {
    if (!path.startsWith('/') || path.startsWith('//')) return fail('invalid', 'Invalid API path.');
    if (token) init.headers.Authorization = 'Bearer ' + token;
    const answer: Result<Response> = await attempt(
      (): Promise<Response> =>
        fetcher(githubOrigin + path, {
          ...init,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
        }),
    );
    if (!answer.ok || answer.value.ok) return answer;
    const response: Response = answer.value;
    const { status }: Response = response;
    const messages: Record<number, string> = {
      401: 'The GitHub token is invalid.',
      403: 'GitHub permissions or rate limits blocked the request.',
      404: 'Repository not found or read access denied.',
      429: rateLimitMessage,
      502: 'GitHub could not finish the request in time.',
      504: 'GitHub could not finish the request in time.',
    };
    // GitHub's own text tells a missing permission from a disabled feature.
    const detail: string = status === 403 ? core.textOf((await body(response)).message) : '';
    const message: string = detail || messages[status] || 'GitHub API: HTTP ' + status;
    if (status === 429 || paused(response)) return limited(message, response);
    return fail(status === 404 ? 'missing' : 'other', message);
  }

  const paused = (response: Response): boolean =>
    response.headers.has('Retry-After') || response.headers.get('X-RateLimit-Remaining') === '0';

  // The object that an answer holds. One that is no JSON, or anything but an object, says nothing.
  async function body(response: Response): Promise<JsonObject> {
    const data: Result<JsonValue> = await attempt((): Promise<JsonValue> => response.json());
    return data.ok && core.isObject(data.value) ? data.value : {};
  }

  // GraphQL answers most failures with HTTP 200 and an `errors` list next to partial data; the caller decides what each
  // error affects.
  async function graphql<Data, Variables>(
    document: TadaDocumentNode<Data, Variables>,
    variables: Variables,
  ): Promise<Result<Answer<Data>>> {
    const answer: Result<Response> = await send('/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: document, variables }),
    });
    if (!answer.ok) return answer;
    const { data: given, errors: failed, message }: JsonObject = await body(answer.value);
    const data: Data | null = follows<Data>(given) ? given : null;
    const errors: ApiError[] | null = complete(core.objectsOf(failed ?? [])?.map(apiError));
    if (
      errors?.some((error: ApiError): boolean => error.type === 'RATE_LIMITED' || error.type === 'RATE_LIMIT') ||
      /rate limit/i.test(core.textOf(message)) ||
      (!data && paused(answer.value))
    )
      return limited(rateLimitMessage, answer.value);
    return errors && (data || errors.length) ? ok({ data, errors }) : unexpected;
  }

  // Only for the two optional checks that GraphQL answers wrongly. `permission` is named when GitHub refuses the token.
  async function rest(path: string, permission: string): Promise<Result<Response>> {
    const answer: Result<Response> = await send(path, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    return answer.ok || answer.failure.kind !== 'other'
      ? answer
      : failure({ type: 'FORBIDDEN', message: answer.failure.message }, permission);
  }

  // Follows the Link header, which carries the address of the next page.
  async function pages(first: string, permission: string, most: number): Promise<Result<JsonObject[]>> {
    const items: JsonObject[] = [];
    let path: string = first;
    for (let page: number = 0; page < most; page++) {
      const answer: Result<Response> = await rest(path, permission);
      if (!answer.ok) return answer;
      const response: Response = answer.value;
      const data: Result<JsonValue> = await attempt((): Promise<JsonValue> => response.json());
      const found: readonly JsonObject[] | null = data.ok ? core.objectsOf(data.value) : null;
      if (!found) return unexpected;
      items.push(...found);
      const next: string | undefined = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('Link') ?? '')?.[1];
      if (!next) return ok(items);
      if (!next.startsWith(githubOrigin + '/'))
        return fail('invalid', 'GitHub returned an unexpected address for the next page.');
      path = next.slice(githubOrigin.length);
    }
    return fail('other', tooMany);
  }

  // Without permission, GraphQL reports zero alerts instead of an error, which would read as "resolved". REST answers
  // 403. This endpoint rejects a page number.
  const openAlerts = (base: string): Promise<Result<Alert[]>> =>
    pages(base + '/dependabot/alerts?state=open&per_page=100', 'Dependabot alerts', maxPages);

  // Works without a token, but GitHub then allows few requests an hour. Its own message for that contains the user's IP
  // address.
  async function listPublic(name: string): Promise<Result<Listed[]>> {
    const list: Result<PublicRepo[]> = await pages(
      '/users/' + encodeURIComponent(name) + '/repos?type=owner&per_page=100',
      'Metadata',
      60,
    );
    if (list.ok) return owned(together(list.value.map(publicMetadata)), name.toLowerCase());
    if (list.failure.kind === 'missing')
      return fail('missing', 'GitHub has no user or organization named ' + name + '.');
    if (list.failure.kind !== 'limited') return list;
    const { until }: { until: number | null } = list.failure;
    const message: string =
      'GitHub’s limit for requests without a token is used up. ' +
      (until
        ? 'Try again after ' + new Date(until).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
        : 'Try again later') +
      ', or connect a token.';
    return { ok: false, failure: { ...list.failure, message } };
  }

  async function verify(): Promise<Result<string>> {
    const answer: Result<Answer<queries.Viewer>> = await graphql(queries.viewer, {});
    if (!answer.ok) return answer;
    const { data, errors }: Answer<queries.Viewer> = answer.value;
    return data?.viewer.login
      ? ok(data.viewer.login)
      : fail('other', errors[0]?.message || 'The GitHub user could not be verified.');
  }

  async function listOwned(account: string): Promise<Result<Listed[]>> {
    if (!token || !account) return fail('disconnected', 'Connect a GitHub token before importing repositories.');
    const invalid: Failed = fail('invalid', 'GitHub returned an invalid repository list.');
    const items: Listed[] = [];
    let after: string | null = null;
    for (let page: number = 0; page < 200; page++) {
      const answer: Result<Answer<queries.Owned>> = await graphql(queries.owned, { after });
      if (!answer.ok) return answer;
      const { data, errors }: Answer<queries.Owned> = answer.value;
      // A partial list would mark the rest of the portfolio as missing.
      if (errors[0]) return failure(errors[0], 'Metadata');
      const list: queries.Owned['viewer']['repositories'] | undefined = data?.viewer.repositories;
      const nodes: Metadata[] | null = complete(list?.nodes);
      if (!list || !nodes) return invalid;
      const read: Result<Listed[]> = together(nodes.map(metadata));
      if (!read.ok) return read;
      items.push(...read.value);
      if (!list.pageInfo.hasNextPage) return owned(ok(items), account.toLowerCase());
      after = list.pageInfo.endCursor;
      if (!after) return invalid;
    }
    return fail('other', 'The repository list exceeded the pagination limit. No changes were made.');
  }

  // null only when GitHub says the repository is missing. Anything else unexpected is a failure, so the entry is kept.
  async function lookup(repo: core.Slug): Promise<Result<Listed | null>> {
    const answer: Result<Answer<queries.Lookup>> = await graphql(queries.lookup, {
      owner: repo.owner,
      name: repo.name,
    });
    if (!answer.ok) return answer;
    const { data, errors }: Answer<queries.Lookup> = answer.value;
    const error: ApiError | undefined = errors.find((item: ApiError): boolean => item.type !== 'NOT_FOUND');
    if (error) return failure(error, 'Metadata');
    if (data?.repository) return metadata(data.repository);
    return errors.length ? ok(null) : unexpected;
  }

  // Brings the portfolio in line with the connected account in four steps, each saved on its own: a sync that stops
  // keeps what it has saved so far. The page stays usable meanwhile, so every step starts from what is saved at that
  // moment.
  async function syncOwned(
    store: Readable,
    account: string,
    options: RefreshOptions = {},
  ): Promise<Result<SyncResult>> {
    const owner: string = account.toLowerCase();
    const warnings: string[] = [];

    // 1. Read the complete list. A failure ends the sync here, with nothing changed.
    report({ step: 'Reading the list of repositories', done: 0, total: 0 });
    const list: Result<Listed[]> = await listOwned(account);
    if (!list.ok) return list;
    const remote: Listed[] = list.value;
    const listed: Finder = finder(remote);
    const known: Result<core.Portfolio> = await store.all();
    if (!known.ok) return known;
    const before: core.Portfolio = known.value;
    // Verify missing entries individually. NOT_FOUND can also mean lost access, so retain their data for recovery.
    // An entry that is already unavailable is not asked for again: it comes back through the list.
    const absent: core.Repo[] = before.data.filter(
      (repo: core.Repo): boolean =>
        !listed(repo) &&
        !repo.unavailable &&
        !repo.id.startsWith('demo-') &&
        (repo.syncOwner === owner || repo.owner.toLowerCase() === owner),
    );
    const verified: Map<core.RepoId, Listed | null> = new Map();
    const unverified: Set<core.RepoId> = new Set();
    const keep = (repo: core.Repo, reason: string): void => {
      unverified.add(repo.id);
      warnings.push(core.repoKey(repo) + ': ' + reason);
    };
    const total: number = absent.length;
    let done: number = 0;
    const checked = (): void => report({ step: 'Checking repositories that are not on the list', done: done++, total });
    if (total) checked();
    async function checkMissing(): Promise<void> {
      for (let repo: core.Repo | undefined = absent.shift(); repo; repo = absent.shift()) {
        const answer: Result<Listed | null> = await lookup(repo);
        if (!answer.ok) keep(repo, answer.failure.message);
        else {
          const current: Listed | null = answer.value;
          verified.set(repo.id, current && (!repo.githubId || current.githubId === repo.githubId) ? current : null);
        }
        checked();
      }
    }
    await Promise.all(Array.from({ length: 6 }, checkMissing));

    // 2. Save the list.
    const merged: Result<SavedList> = await saveList(store, remote, owner, before, verified, keep);
    if (!merged.ok) return merged;
    const { saved, summary: listSummary }: SavedList = merged.value;
    const included = (repo: core.Repo): boolean =>
      repo.syncOwner === owner && !repo.unavailable && !unverified.has(repo.id);

    // 3. Refresh a bounded, oldest-first batch so large portfolios can catch up across syncs.
    const now: number = Date.now();
    const candidates: core.Repo[] = saved.data
      .filter(
        (repo: core.Repo): boolean =>
          included(repo) &&
          (!Number.isFinite(Date.parse(repo.metricsAttemptedAt)) ||
            now - Date.parse(repo.metricsAttemptedAt) >= core.limits.metricsHours * 3600000),
      )
      .sort(
        (a: core.Repo, b: core.Repo): number =>
          (Date.parse(a.metricsAttemptedAt) || 0) - (Date.parse(b.metricsAttemptedAt) || 0),
      )
      .slice(0, core.limits.metricsPerSync);
    const metrics: Result<BatchResult> = await refreshMany(store, candidates, options);
    if (!metrics.ok) return metrics;

    // 4. Decide.
    const decided: Result<number> = await decide(store, included, report);
    if (!decided.ok) return decided;
    const { updated, asked, failed, reason }: BatchResult = metrics.value;
    return ok({
      summary: { ...listSummary, metricsUpdated: updated, decisionsChanged: decided.value },
      warnings,
      metrics: { asked, failed, reason },
    });
  }

  // Adds the public repositories of a user or organization. Private ones are never on this list, so a saved repository
  // that is missing from it stays as it is. The time of the last metrics stays, too: a later sync with a token starts
  // with these.
  async function importPublic(store: Readable, username: string): Promise<Result<ImportResult>> {
    const name: string | null = core.parseUser(username);
    if (!name) return fail('invalid', 'Enter a GitHub username, such as octocat.');
    const owner: string = name.toLowerCase();
    report({ step: 'Reading the list of repositories', done: 0, total: 0 });
    const before: Result<core.Portfolio> = await store.all();
    if (!before.ok) return before;
    const list: Result<Listed[]> = await listPublic(name);
    if (!list.ok) return list;
    const merged: Result<SavedList> = await saveList(store, list.value, owner, before.value);
    if (!merged.ok) return merged;
    // Those most likely to have a package first, because a limit can stop this.
    const later = (repo: core.Repo): number => Number(repo.fork) + 2 * Number(repo.archived);
    const repos: core.Repo[] = merged.value.saved.data
      .filter(finder(list.value))
      .sort((a: core.Repo, b: core.Repo): number => later(a) - later(b));
    const packages: Result<PackageSearch> = await findPackages(store, repos);
    if (!packages.ok) return packages;
    const decided: Result<number> = await decide(
      store,
      (repo: core.Repo): boolean => repo.syncOwner === owner && !repo.unavailable,
      report,
    );
    return decided.ok ? ok({ ...merged.value.summary, ...packages.value, decisionsChanged: decided.value }) : decided;
  }

  // Reads the packages of public repositories without a token: looks for one where none is known, and updates the
  // numbers where one is. A limit stops the search. Everything found is saved, and `unchecked` counts what was not
  // read.
  async function findPackages(store: Changeable, repos: readonly core.Repo[]): Promise<Result<PackageSearch>> {
    const registries: Registries = createRegistries(fetcher, missing);
    const result: PackageSearch = { packages: 0, unchecked: repos.length, limited: false };
    const read = async (repo: core.Repo): Promise<Result<PackageMetrics | DetectedPackage | null>> => {
      if (repo.registry !== 'none') return await registries.known(repo.registry, repo.packageName, (): void => {});
      const files: Result<Manifests> = await registries.manifests(repo);
      return files.ok ? await registries.detect(repo, files.value, (): void => {}) : files;
    };
    const searched: Result<void> = await each(
      'Looking for packages',
      repos,
      async (repo: core.Repo): Promise<Result<boolean>> => {
        const answer: Result<PackageMetrics | DetectedPackage | null> = await read(repo);
        if (!answer.ok) {
          if (answer.failure.kind === 'limited') result.limited = true;
          return ok(!result.limited);
        }
        result.unchecked--;
        const found: PackageMetrics | DetectedPackage | null = answer.value;
        if (!found) return ok(!result.limited);
        const saved: Result<core.Portfolio> = await store.update(
          (current: core.Portfolio): Result<core.Portfolio> => ok(current.measure(repo, found)),
        );
        if (!saved.ok) return saved;
        if (repo.registry === 'none') result.packages++;
        return ok(!result.limited);
      },
    );
    return searched.ok ? ok(result) : searched;
  }

  // Runs three at a time and reports the count, until all are done or `run` answers false. A failure of `run` ends all
  // of it.
  async function each(
    step: string,
    repos: readonly core.Repo[],
    run: (repo: core.Repo) => Promise<Result<boolean>>,
  ): Promise<Result<void>> {
    const queue: core.Repo[] = [...repos];
    let done: number = 0;
    let going: boolean = true;
    const count = (): void => report({ step, done: done++, total: repos.length });
    if (repos.length) count();
    async function work(): Promise<Result<void>> {
      for (let repo: core.Repo | undefined = queue.shift(); repo && going; repo = queue.shift()) {
        const more: Result<boolean> = await run(repo);
        if (!more.ok || !more.value) going = false;
        if (!more.ok) return more;
        count();
      }
      return ok(undefined);
    }
    const ends: Result<void>[] = await Promise.all([work(), work(), work()]);
    return ends.find((end: Result<void>): boolean => !end.ok) ?? ok(undefined);
  }

  // Reads metrics and saves each result as it arrives. A rate limit stops the rest.
  async function refreshMany(
    store: Changeable,
    repos: readonly core.Repo[],
    options: RefreshOptions,
  ): Promise<Result<BatchResult>> {
    const result: BatchCounts = { updated: 0, warned: 0, rateLimited: false };
    const asked: core.RepoId[] = repos.map((repo: core.Repo): core.RepoId => repo.id);
    // Failed until it was read, so that what a rate limit leaves out counts, too.
    const failed: Set<core.RepoId> = new Set(asked);
    const lacking: Set<string> = new Set();
    let warning: string = '';
    const read: Result<void> = await each(
      'Reading metrics',
      repos,
      async (repo: core.Repo): Promise<Result<boolean>> => {
        const answer: Result<Refreshed> = await refresh(repo, options);
        if (!answer.ok) return answer;
        const { patch, warnings, permissions, rateLimited }: Refreshed = answer.value;
        const saved: Result<core.Portfolio> = await store.update(
          (current: core.Portfolio): Result<core.Portfolio> =>
            ok(current.measure(repo, { ...patch, metricsAttemptedAt: core.timestamp(Date.now()) })),
        );
        if (!saved.ok) return saved;
        if (Object.keys(patch).length) result.updated++;
        const [first]: readonly string[] = warnings;
        if (first) {
          result.warned++;
          warning ||= first;
        } else failed.delete(repo.id);
        for (const permission of permissions) lacking.add(permission);
        if (rateLimited) result.rateLimited = true;
        return ok(!result.rateLimited);
      },
    );
    if (!read.ok) return read;
    const reasons: string[] = [
      lacking.size ? 'The token is missing read permission for: ' + [...lacking].sort().join(', ') + '.' : '',
      result.rateLimited ? 'GitHub’s rate limit stopped the refresh.' : '',
    ].filter(Boolean);
    return ok({ ...result, asked, failed: [...failed], reason: reasons.join(' ') || warning });
  }

  async function refresh(repo: core.Repo, options: RefreshOptions = {}): Promise<Result<Refreshed>> {
    const slug: core.Slug = { owner: repo.owner, name: repo.name };
    if (!token) return fail('disconnected', 'Connect a GitHub token to read metrics.');
    const base: string = '/repos/' + encodeURIComponent(slug.owner) + '/' + encodeURIComponent(slug.name);
    const patch: Patch = {};
    const warnings: string[] = [];
    const warn = (message: string): void => {
      warnings.push(message);
    };
    const permissions: Set<string> = new Set();
    let rateLimited: boolean = false;
    const refreshed = (): Result<Refreshed> => ok({ patch, warnings, permissions: [...permissions], rateLimited });
    const note = (label: string, { failure }: Failed): void => {
      if (failure.kind === 'limited' && failure.by === 'GitHub') rateLimited = true;
      if (failure.kind === 'refused') permissions.add(failure.permission);
      warn(label + ': ' + failure.message);
    };
    // `run` returns all fields of one group. When it fails, none are written and the previous values stay. That
    // includes an error, which an answer from GraphQL could cause that is not in the form of its schema.
    const collect = async (label: string, run: () => Result<Patch> | Promise<Result<Patch>>): Promise<void> => {
      const fields: Result<Patch> = await guard(run);
      if (fields.ok) Object.assign(patch, fields.value);
      else note(label, fields);
    };
    const registries: Registries = createRegistries(fetcher, missing, options.again);
    const answer: Result<Answer<queries.Metrics>> = await graphql(queries.metrics, {
      ...slug,
      detect: repo.registry === 'none',
    });
    if (!answer.ok) {
      note('GitHub', answer);
      return refreshed();
    }
    const { data: metrics, errors }: Answer<queries.Metrics> = answer.value;
    const failed: ApiError | undefined = errors.find(
      (error: ApiError): boolean => !metrics || (error.type === 'NOT_FOUND' && error.path?.[0] === 'meta'),
    );
    // GraphQL follows renames, so a reused name can lead to a different repository than the stored one.
    const reused: boolean =
      !!repo.githubId && !!metrics?.meta && core.cleanNumber(metrics.meta.fullDatabaseId) !== repo.githubId;
    if (!metrics || failed || reused) {
      note(
        'GitHub',
        failed
          ? failure(failed, 'Metadata')
          : fail('other', 'this name now belongs to a different repository. The previous metrics were kept.'),
      );
      return refreshed();
    }
    // Each alias of the query needs one permission. An error inside it, or one without a path, fails that group only.
    const group = <Key extends keyof queries.Metrics>(key: Key, permission: string): Result<queries.Group<Key>> => {
      const error: ApiError | undefined = errors.find((item: ApiError): boolean => !item.path || item.path[0] === key);
      if (error) return failure(error, permission);
      const value: queries.Metrics[Key] = metrics[key];
      return value ? ok(value) : unexpected;
    };
    const page =
      <Node>(document: PageQuery<Node>, permission: string): PageReader<Node> =>
      async (after: string): Promise<Result<Connection<Node>>> => {
        const read: Result<Answer<{ repository: { page: Connection<Node> } | null }>> = await graphql(document, {
          ...slug,
          after,
        });
        if (!read.ok) return read;
        const { data, errors: failed }: Answer<{ repository: { page: Connection<Node> } | null }> = read.value;
        if (failed[0]) return failure(failed[0], permission);
        return data?.repository ? ok(data.repository.page) : unexpected;
      };
    await collect('Repository', (): Result<Patch> => {
      const node: Result<queries.Group<'meta'>> = group('meta', 'Metadata');
      if (!node.ok) return node;
      const read: Result<Listed> = metadata(node.value);
      if (!read.ok) return read;
      const { owner, name, githubId, ...fields }: Listed = read.value;
      return ok({
        ...fields,
        watchers: node.value.watchers.totalCount,
        forkParent: node.value.parent?.nameWithOwner ?? '',
        stars: node.value.stargazerCount,
        ownerStarred: node.value.viewerHasStarred,
      });
    });
    // Before the parallel part, because the CI request needs the default branch.
    await collect('Activity', (): Result<Patch> => {
      const read: Result<queries.Group<'commits'>> = group('commits', 'Contents');
      if (!read.ok) return read;
      const { isEmpty, defaultBranchRef }: queries.Group<'commits'> = read.value;
      if (!defaultBranchRef)
        return isEmpty ? ok(core.commitDates([])) : fail('other', 'the default branch could not be read.');
      const { name, target }: NonNullable<queries.Group<'commits'>['defaultBranchRef']> = defaultBranchRef;
      const commits: core.Commit[] | null = complete(target && 'history' in target ? target.history.nodes : null);
      return commits ? ok({ defaultBranch: name, ...core.commitDates(commits) }) : incomplete;
    });
    const branch: string = patch.defaultBranch || repo.defaultBranch;
    const tasks: Promise<void>[] = [
      collect('External issues', async (): Promise<Result<Patch>> => {
        const first: Result<queries.Group<'issues'>> = group('issues', 'Issues');
        if (!first.ok) return first;
        const items: Result<core.WorkItem[]> = await all(first.value.issues, page(queries.issuesPage, 'Issues'));
        if (!items.ok) return items;
        const { internal, external, automated }: core.WorkCounts = core.countWork(items.value);
        return ok({ internalIssues: internal, openIssues: external, botIssues: automated });
      }),
      collect('External PRs', async (): Promise<Result<Patch>> => {
        const first: Result<queries.Group<'pulls'>> = group('pulls', 'Pull requests');
        if (!first.ok) return first;
        const items: Result<core.WorkItem[]> = await all(
          first.value.pullRequests,
          page(queries.pullsPage, 'Pull requests'),
        );
        if (!items.ok) return items;
        const { internal, external, automated }: core.WorkCounts = core.countWork(items.value);
        return ok({ internalPrs: internal, openPrs: external, botPrs: automated });
      }),
      collect('Releases', async (): Promise<Result<Patch>> => {
        const first: Result<queries.Group<'releases'>> = group('releases', 'Contents');
        if (!first.ok) return first;
        const { latestRelease, releases }: queries.Group<'releases'> = first.value;
        const items: Result<ReleaseNode[]> = await all(releases, page(queries.releasesPage, 'Contents'));
        if (!items.ok) return items;
        if (
          items.value.some(
            (item: ReleaseNode): boolean => item.releaseAssets.totalCount > (item.releaseAssets.nodes?.length ?? 0),
          )
        )
          return fail('other', 'a release has more than 100 assets, so its downloads cannot be counted.');
        return ok({
          releaseDownloads: core.releaseDownloads(items.value),
          releases: items.value.flatMap((item: ReleaseNode): core.Release[] => {
            const date: core.Timestamp | '' = core.dateOf(item.publishedAt);
            const downloads: number = core.releaseDownloads([item]);
            return date ? [{ tag: item.tagName, date, prerelease: item.isPrerelease, downloads }] : [];
          }),
          lastRelease: latestRelease?.tagName ?? '',
          lastReleaseDate: core.dateOf(latestRelease?.publishedAt),
          commitsSinceRelease: latestRelease?.tag?.compare?.aheadBy ?? null,
        });
      }),
    ];
    if (options.ci) {
      tasks.push(
        collect('CI', async (): Promise<Result<Patch>> => {
          if (!branch) return fail('other', 'The default branch is unknown.');
          // GraphQL's status rollup covers only the newest commit and misses a failure on an earlier one.
          const answer: Result<Response> = await rest(
            base + '/actions/runs?branch=' + encodeURIComponent(branch) + '&exclude_pull_requests=true&per_page=50',
            'Actions',
          );
          if (!answer.ok) return answer;
          const { workflow_runs: listed }: Runs = await body(answer.value);
          const runs: core.WorkflowRun[] | null = complete(core.objectsOf(listed)?.map(workflowRun));
          return runs ? ok({ ciStatus: core.ciSummary(runs), ciRefreshed: core.timestamp(Date.now()) }) : unexpected;
        }),
      );
    }
    if (repo.registry === 'none') {
      tasks.push(
        collect('Registry detection', async (): Promise<Result<Patch>> => {
          const files: Result<queries.Group<'files'>> = group('files', 'Contents');
          if (!files.ok) return files;
          const text = (file: queries.Group<'files'>['npm']): string => (file && 'text' in file && file.text) || '';
          const { npm, composer }: queries.Group<'files'> = files.value;
          const found: Result<DetectedPackage | null> = await registries.detect(
            slug,
            { npm: text(npm), composer: text(composer) },
            warn,
          );
          return found.ok ? ok(found.value ?? {}) : found;
        }),
      );
    } else {
      const { registry, packageName }: core.PublishedPackage = repo;
      tasks.push(
        collect(
          registry === 'npm' ? 'npm' : 'Packagist',
          (): Promise<Result<Patch>> => registries.known(registry, packageName, warn),
        ),
      );
    }
    // GitHub offers no alerts for archived repositories and always answers 403.
    if (options.security && !(patch.archived ?? repo.archived)) {
      tasks.push(
        collect('Dependabot', async (): Promise<Result<Patch>> => {
          const alerts: Result<Alert[]> = await openAlerts(base);
          if (!alerts.ok) return alerts;
          return ok({
            dependabotOpen: alerts.value.length,
            securityRefreshed: core.timestamp(Date.now()),
            severeAlerts: alerts.value.filter((alert: Alert): boolean =>
              ['high', 'critical'].includes(severityOf(alert)),
            ).length,
          });
        }),
      );
    }
    await Promise.all(tasks);
    if (Object.keys(patch).length) Object.assign(patch, { refreshed: core.timestamp(Date.now()) });
    return refreshed();
  }

  // When the issues or PRs of the last weeks were opened, and by whom. Reads the newest first, until the weeks are
  // complete or the limit of a list is reached.
  async function opened(repo: core.Repo, kind: OpenedKind, now: number = Date.now()): Promise<Result<core.OpenedWork>> {
    if (!token) return fail('disconnected', 'Connect a GitHub token first.');
    const [document, permission]: [OpenedQuery, string] =
      kind === 'issues' ? [queries.issuesOpened, 'Issues'] : [queries.pullsOpened, 'Pull requests'];
    const start: number = core.monday(now) - core.limits.chartWeeks * core.week;
    const items: core.DatedItem[] = [];
    let after: string | null = null;
    while (true) {
      const answer: Result<Answer<queries.Opened>> = await graphql(document, {
        owner: repo.owner,
        name: repo.name,
        after,
      });
      if (!answer.ok) return answer;
      const { data, errors }: Answer<queries.Opened> = answer.value;
      if (errors[0]) return failure(errors[0], permission);
      if (!data?.repository) return unexpected;
      // GraphQL follows renames, so a reused name can lead to a different repository than the stored one.
      if (repo.githubId && core.cleanNumber(data.repository.fullDatabaseId) !== repo.githubId)
        return fail('other', 'this name now belongs to a different repository.');
      const { nodes, pageInfo }: Connection<core.DatedItem> = data.repository.page;
      const read: core.DatedItem[] | null = complete(nodes);
      if (!read || (pageInfo.hasNextPage && !(read.length && pageInfo.endCursor))) return incomplete;
      items.push(...read);
      const oldest: core.DatedItem | undefined = items.at(-1);
      if (!pageInfo.hasNextPage || items.length >= maxItems || !oldest || Date.parse(oldest.createdAt) < start)
        return ok(core.openedWeeks(items, !pageInfo.hasNextPage, now));
      after = pageInfo.endCursor;
    }
  }
  return { verify, refresh, refreshMany, syncOwned, importPublic, opened };
}
