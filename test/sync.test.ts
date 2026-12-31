import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createClient,
  type ApiError,
  type Connection,
  type GitHubClient,
  type ImportResult,
  type SyncResult,
  type RefreshOptions,
} from '../src/github.ts';
import { openStore, type Store, type Contents } from '../src/store.ts';
import type { Group, Metrics } from '../src/queries.ts';
import * as core from '../src/core.ts';
import { fail, ok, type Done, type Failed, type Failure, type Result } from '../src/result.ts';
import {
  asked,
  authorization,
  changed,
  failsAs,
  portfolio,
  present,
  repository,
  response,
  unwrap,
  type Asked,
  type Call,
  type Fields,
} from './support.ts';

type Node = Group<'meta'>;
type Item = NonNullable<NonNullable<Group<'issues'>['issues']['nodes']>[number]>;
interface Page<Item> extends Connection<Item> {
  nodes: Item[];
}
const remote = (id: number, name: string, extra: Partial<Node> = {}): Node => ({
  fullDatabaseId: String(id),
  name,
  owner: { login: 'example' },
  isArchived: false,
  visibility: 'PRIVATE',
  isFork: false,
  isTemplate: false,
  mirrorUrl: null,
  pushedAt: '2026-12-20T00:00:00Z',
  forkCount: 0,
  description: null,
  primaryLanguage: null,
  licenseInfo: null,
  repositoryTopics: { nodes: [] },
  stargazerCount: 0,
  viewerHasStarred: false,
  watchers: { totalCount: 0 },
  parent: null,
  ...extra,
});
const local = (id: number, name: string, extra: Fields = {}): core.Repo =>
  repository({
    githubId: id,
    owner: 'example',
    name,
    syncOwner: 'example',
    decision: 'KEEP',
    notes: 'Keep my notes',
    ...extra,
  }).data;
const list = <Item>(nodes: Item[]): Page<Item> => ({
  totalCount: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});
const queryError = (
  type: string,
  path: string,
  message: string = 'Resource not accessible by personal access token',
): ApiError => ({
  type,
  path: [path],
  message,
});

// What a sync returned, and what is saved afterwards.
interface SyncRun extends SyncResult {
  repositories: readonly core.Repo[];
}
type Sync = (repos: readonly core.Repo[], account: string, options?: RefreshOptions) => Promise<Result<SyncRun>>;
// `synced` is a sync that has to succeed.
interface Mock {
  calls: Call[];
  queries: string[];
  client: { syncOwned: Sync; synced: (...args: Parameters<Sync>) => Promise<SyncRun> };
}
// How GitHub answers the metrics query of one repository.
interface Remote {
  metadata: Node;
  issues?: number;
  branch?: string;
  alerts?: object[];
  errors?: ApiError[];
}
// Runs a sync on a new database that holds `repos`, and returns what is saved afterwards.
async function sync(
  client: GitHubClient,
  repos: readonly core.Repo[],
  account: string,
  options?: RefreshOptions,
  opened: (_store: Store) => void = (_store: Store): void => {},
): Promise<Result<SyncRun>> {
  globalThis.indexedDB = new IDBFactory();
  const store: Store = unwrap(
    await openStore((): Done<Contents> => ok({ portfolio: portfolio(...repos), accounts: [] })),
  );
  opened(store);
  try {
    const result: Result<SyncResult> = await client.syncOwned(store, account, options);
    return result.ok ? ok({ ...result.value, repositories: unwrap(await store.all()).data }) : result;
  } finally {
    store.close();
  }
}

// pages: the owned list, one entry per page. direct: single lookups by name. metrics: refresh data by name.
// `meanwhile` runs before each answer: what the user or another tab does while that request is on its way.
function mock(
  pages: (Node[] | Response)[],
  direct: Record<string, Node | Response | { errors: readonly ApiError[] }> = {},
  metrics: Record<string, Remote> = {},
  meanwhile: (operation: string, name: string, store: Store) => void | Promise<void> = (): void => {},
): Mock {
  const calls: Call[] = [];
  const queries: string[] = [];
  let store: Store;
  const fetcher = async (input: string | URL | Request, options?: RequestInit): Promise<Response> => {
    const call: Call = { url: String(input), options: options ?? {} };
    calls.push(call);
    const parsed: URL = new URL(call.url);
    if (parsed.pathname.endsWith('/dependabot/alerts'))
      return response(metrics[parsed.pathname.split('/')[3] ?? '']?.alerts ?? []);
    if (parsed.pathname.endsWith('/actions/runs')) return response({ workflow_runs: [] });
    if (parsed.pathname !== '/graphql') throw Error('Unexpected request: ' + call.url);
    const { operation, variables }: Asked = asked(call);
    const name: string = core.textOf(variables.name);
    queries.push(operation);
    await meanwhile(operation, name, store);
    if (operation === 'Owned') {
      const index: number = variables.after === null ? 0 : Number(variables.after);
      const page: Node[] | Response = present(pages[index]);
      if (page instanceof Response) return page;
      return response({
        data: {
          viewer: {
            repositories: {
              pageInfo: { hasNextPage: index < pages.length - 1, endCursor: String(index + 1) },
              nodes: page,
            },
          },
        },
      });
    }
    if (operation === 'Lookup') {
      const value: Node | Response | { errors: readonly ApiError[] } | undefined = direct[name];
      if (value instanceof Response) return value;
      if (value && 'errors' in value) return response({ data: { repository: null }, ...value });
      return value
        ? response({ data: { repository: value } })
        : response({
            data: { repository: null },
            errors: [queryError('NOT_FOUND', 'repository', 'Could not resolve')],
          });
    }
    if (operation !== 'Metrics') throw Error('Unexpected query: ' + operation);
    const {
      metadata = remote(999, name),
      issues = 0,
      branch = 'main',
      errors = [],
    }: Partial<Remote> = metrics[name] ?? {};
    const data: Metrics = {
      meta: metadata,
      issues: {
        issues: list(Array.from({ length: issues }, (): Item => ({ authorAssociation: 'NONE', author: null }))),
      },
      pulls: { pullRequests: list([]) },
      commits: { isEmpty: false, defaultBranchRef: { name: branch, target: { history: { nodes: [] } } } },
      releases: { latestRelease: null, releases: list([]) },
      files: { npm: null, composer: null },
    };
    return response({ data, errors });
  };
  const client: GitHubClient = createClient('secret', fetcher);
  const syncOwned: Sync = (
    repos: readonly core.Repo[],
    account: string,
    options?: RefreshOptions,
  ): Promise<Result<SyncRun>> =>
    sync(client, repos, account, options, (opened: Store): void => {
      store = opened;
    });
  return {
    calls,
    queries,
    client: {
      syncOwned,
      synced: async (...args: Parameters<Sync>): Promise<SyncRun> => unwrap(await syncOwned(...args)),
    },
  };
}

test('imports all pages for the connected owner and recommends using refreshed metrics', async (): Promise<void> => {
  const { client, calls }: Mock = mock(
    [[remote(1, 'one')], [remote(2, 'two'), remote(3, 'org', { owner: { login: 'another' } })]],
    {},
    {
      one: { metadata: remote(1, 'one'), issues: 10 },
      two: { metadata: remote(2, 'two'), alerts: [{ security_advisory: { severity: 'critical' } }] },
    },
  );
  const result: SyncRun = await client.synced([], 'example', { security: true });
  assert.equal(result.summary.added, 2);
  assert.equal(result.summary.metricsUpdated, 2);
  assert.equal(present(result.repositories.find((r: core.Repo): boolean => r.name === 'one')).decision, 'FOCUS');
  assert.equal(present(result.repositories.find((r: core.Repo): boolean => r.name === 'two')).decision, 'FOCUS');
  assert.ok(
    calls.every(
      (call: Call): boolean =>
        call.url.startsWith('https://api.github.com/') && authorization(call) === 'Bearer secret',
    ),
  );
});

test('renames preserve decisions and notes and new repositories with reused names stay separate', async (): Promise<void> => {
  const old: core.Repo = local(1, 'old');
  const { client }: Mock = mock(
    [[remote(1, 'renamed'), remote(2, 'old')]],
    {},
    {
      renamed: { metadata: remote(1, 'renamed') },
      old: { metadata: remote(2, 'old') },
    },
  );
  const { repositories, summary }: SyncRun = await client.synced([old], 'example');
  const renamed: core.Repo = present(repositories.find((r: core.Repo): boolean => r.githubId === 1));
  assert.equal(renamed.name, 'renamed');
  assert.equal(renamed.notes, 'Keep my notes');
  assert.equal(renamed.decision, 'KEEP');
  assert.equal(renamed.decisionSource, 'manual');
  assert.equal(summary.added, 1);
  assert.equal(present(repositories.find((r: core.Repo): boolean => r.githubId === 2)).name, 'old');
  assert.equal(old.name, 'old');
});

test('missing repositories leave normal views, retain notes, and restore on reappearance', async (): Promise<void> => {
  const old: core.Repo = local(1, 'gone');
  const { client }: Mock = mock([[]]);
  const result: SyncRun = await client.synced([old], 'example');
  assert.equal(result.summary.unavailable, 1);
  assert.equal(present(result.repositories[0]).notes, 'Keep my notes');
  assert.equal(core.selectRepos(result.repositories).length, 0);
  const restoredClient: Mock['client'] = mock(
    [[remote(1, 'gone')]],
    {},
    { gone: { metadata: remote(1, 'gone') } },
  ).client;
  const restored: SyncRun = await restoredClient.synced(result.repositories, 'example');
  assert.equal(restored.summary.restored, 1);
  assert.equal(present(restored.repositories[0]).unavailable, false);
  assert.equal(present(restored.repositories[0]).notes, 'Keep my notes');
});

test('permission failures and incomplete pagination never remove existing entries', async (): Promise<void> => {
  const old: core.Repo = local(1, 'private');
  const denied: Mock['client'] = mock([[]], { private: response({}, 403) }).client;
  const result: SyncRun = await denied.synced([old], 'example');
  assert.equal(present(result.repositories[0]).unavailable, false);
  assert.equal(result.warnings.length, 1);
  const broken: Mock['client'] = mock([[remote(2, 'new')], response({}, 403)]).client;
  failsAs(await broken.syncOwned([old], 'example'), 'other', /permissions or rate limits/);
  assert.equal(old.unavailable, false);
  const duplicate: Mock['client'] = mock([[remote(2, 'new')], [remote(2, 'new')]]).client;
  failsAs(await duplicate.syncOwned([old], 'example'), 'other', /changed during pagination/);
});

test('a recreated repository does not inherit the deleted repository decision or notes', async (): Promise<void> => {
  const old: core.Repo = local(1, 'same', { decision: 'ARCHIVE' });
  const { client }: Mock = mock(
    [[remote(2, 'same')]],
    { same: remote(2, 'same') },
    { same: { metadata: remote(2, 'same') } },
  );
  const result: SyncRun = await client.synced([old], 'example');
  assert.equal(result.repositories.length, 2);
  assert.equal(present(result.repositories.find((r: core.Repo): boolean => r.githubId === 1)).unavailable, true);
  assert.equal(present(result.repositories.find((r: core.Repo): boolean => r.githubId === 2)).notes, '');
  assert.notEqual(present(result.repositories.find((r: core.Repo): boolean => r.githubId === 2)).decision, 'ARCHIVE');
});

test('archived GitHub repositories override previous decisions', async (): Promise<void> => {
  const old: core.Repo = local(1, 'archived');
  const archived: Node = remote(1, 'archived', { isArchived: true });
  const { client }: Mock = mock([[archived]], {}, { archived: { metadata: archived } });
  const result: SyncRun = await client.synced([old], 'example');
  assert.equal(present(result.repositories[0]).decision, 'ARCHIVE');
  assert.equal(result.summary.decisionsChanged, 1);
  assert.equal(present(present(result.repositories[0]).decisionHistory.at(-1)).decision, 'KEEP');
});

const recent = (): string => new Date().toISOString();

test('sync records repository type without writing stars', async (): Promise<void> => {
  const listed: Node = remote(1, 'one', {
    visibility: 'INTERNAL',
    isFork: true,
    isTemplate: true,
    licenseInfo: { spdxId: 'MIT' },
    repositoryTopics: { nodes: [{ topic: { name: 'a' } }] },
    stargazerCount: 9,
  });
  const old: core.Repo = local(1, 'one', { stars: 3, ownerStarred: true, metricsAttemptedAt: recent() });
  const repo: core.Repo = present((await mock([[listed]]).client.synced([old], 'example')).repositories[0]);
  assert.deepEqual([repo.stars, repo.ownerStarred], [3, true]);
  assert.deepEqual(
    [repo.visibility, repo.fork, repo.template, repo.license, repo.topics],
    ['internal', true, true, 'MIT', ['a']],
  );
});

test('sync passes Dependabot and CI options to each refresh', async (): Promise<void> => {
  const { client, calls }: Mock = mock([[remote(1, 'one')]], {}, { one: { metadata: remote(1, 'one') } });
  await client.synced([], 'example', { security: true, ci: true });
  assert.ok(calls.some((call: Call): boolean => call.url.includes('/repos/example/one/dependabot/alerts')));
  assert.ok(calls.some((call: Call): boolean => call.url.includes('/repos/example/one/actions/runs?branch=main')));
});

test('sync recommends with the star threshold of the whole portfolio', async (): Promise<void> => {
  const others: core.Repo[] = Array.from(
    { length: 9 },
    (_: undefined, i: number): core.Repo =>
      local(10 + i, 'popular' + i, { stars: 5, ownerStarred: false, metricsAttemptedAt: recent() }),
  );
  const quiet: core.Repo = local(1, 'quiet', {
    decision: null,
    stars: 3,
    ownerStarred: false,
    internalUsers: 0,
    dependents: 0,
    openIssues: 0,
    openPrs: 0,
    lastCommit: '2024-01-01T00:00:00Z',
    lastChange: '2024-01-01T00:00:00Z',
    metricsAttemptedAt: recent(),
  });
  const all: core.Repo[] = [quiet, ...others];
  const { repositories }: SyncRun = await mock([
    all.map((item: core.Repo): Node => remote(present(item.githubId), item.name)),
  ]).client.synced(all, 'example');
  assert.equal(present(repositories.find((item: core.Repo): boolean => item.name === 'quiet')).decision, 'ARCHIVE');
});

test('a renamed repository found by lookup keeps its notes and decision', async (): Promise<void> => {
  // Added by hand, so it has no id and the list cannot match it.
  const old: core.Repo = repository({
    owner: 'example',
    name: 'old',
    decision: 'MAINTAIN',
    notes: 'Keep my notes',
    metricsAttemptedAt: recent(),
  }).data;
  const { client, queries }: Mock = mock([[remote(1, 'renamed')]], { old: remote(1, 'renamed') });
  const { repositories, summary, warnings }: SyncRun = await client.synced([old], 'example');
  assert.deepEqual(warnings, []);
  assert.equal(repositories.length, 1);
  const [repo]: readonly core.Repo[] = repositories;
  assert.deepEqual(
    [present(repo).id, present(repo).name, present(repo).notes, present(repo).decision, present(repo).unavailable],
    ['gh-1', 'renamed', 'Keep my notes', 'MAINTAIN', false],
  );
  assert.deepEqual([summary.added, summary.refreshed, summary.unavailable], [0, 1, 0]);
  assert.deepEqual(
    queries.filter((name: string): name is 'Lookup' => name === 'Lookup'),
    ['Lookup'],
  );
});

test('an old name of a repository that has its own entry is kept with a warning', async (): Promise<void> => {
  const old: core.Repo = repository({ owner: 'example', name: 'old', notes: 'Old notes' }).data;
  const current: core.Repo = local(1, 'renamed', { metricsAttemptedAt: recent() });
  const { repositories, warnings }: SyncRun = await mock([[remote(1, 'renamed')]], {
    old: remote(1, 'renamed'),
  }).client.synced([old, current], 'example');
  assert.deepEqual(
    repositories.map((repo: core.Repo): (string | boolean)[] => [repo.id, repo.notes, repo.unavailable]),
    [
      ['example/old', 'Old notes', false],
      ['gh-1', 'Keep my notes', false],
    ],
  );
  assert.match(warnings.join(), /example\/old: renamed to example\/renamed, which is already in the portfolio/);
});

test('only an explicit NOT_FOUND marks an entry unavailable', async (): Promise<void> => {
  for (const [reply, warned] of [
    [{ errors: [queryError('FORBIDDEN', 'repository')] }, /no Metadata read permission/],
    [response({ data: { repository: null } }), /unexpected response/],
    [response({}, 502), /could not finish/],
  ] as const) {
    const { repositories, summary, warnings }: SyncRun = await mock([[]], { kept: reply }).client.synced(
      [local(1, 'kept', { metricsAttemptedAt: recent() })],
      'example',
    );
    assert.equal(present(repositories[0]).unavailable, false);
    assert.equal(summary.unavailable, 0);
    assert.match(warnings.join(), warned);
  }
});

test('an error on a later list page changes nothing', async (): Promise<void> => {
  const old: core.Repo = local(1, 'one');
  const partial: Response = response({
    data: {
      viewer: { repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [remote(3, 'three')] } },
    },
    errors: [queryError('FORBIDDEN', 'viewer')],
  });
  const { client, queries }: Mock = mock([[remote(2, 'two')], partial]);
  failsAs(await client.syncOwned([old], 'example'), 'refused', /Metadata/);
  assert.deepEqual(queries, ['Owned', 'Owned']);
  assert.equal(old.unavailable, false);
});

test('the sync warning names each missing permission once', async (): Promise<void> => {
  const failing = (id: number, name: string): Remote => ({
    metadata: remote(id, name),
    errors: [queryError('FORBIDDEN', 'issues'), queryError('FORBIDDEN', 'releases')],
  });
  const { warnings, metrics }: SyncRun = await mock(
    [[remote(1, 'one'), remote(2, 'two')]],
    {},
    { one: failing(1, 'one'), two: failing(2, 'two') },
  ).client.synced([], 'example');
  assert.deepEqual(metrics, {
    asked: ['gh-1', 'gh-2'],
    failed: ['gh-1', 'gh-2'],
    reason: 'The token is missing read permission for: Contents, Issues.',
  });
  assert.deepEqual(warnings, [], 'these are only about the list');
});

test('a sync names the repositories it read and those it could not read completely', async (): Promise<void> => {
  const fresh: Fields = { metricsAttemptedAt: new Date().toISOString() };
  const repos: core.Repo[] = [local(1, 'one'), local(2, 'two', fresh), local(3, 'three')];
  const pages: Node[][] = [repos.map((repo: core.Repo): Node => remote(present(repo.githubId), repo.name))];
  const failing: Remote = {
    metadata: remote(3, 'three'),
    errors: [queryError('INTERNAL', 'issues', 'Something went wrong.')],
  };
  const { metrics }: SyncRun = await mock(
    pages,
    {},
    { one: { metadata: remote(1, 'one') }, three: failing },
  ).client.synced(repos, 'example');
  assert.deepEqual(metrics, {
    asked: ['gh-1', 'gh-3'],
    failed: ['gh-3'],
    reason: 'External issues: Something went wrong.',
  });
  const none: SyncRun = await mock(pages).client.synced(
    repos.map((repo: core.Repo): core.Repo => repository({ ...repo, ...fresh }).data),
    'example',
  );
  assert.deepEqual(none.metrics, { asked: [], failed: [], reason: '' });
});

const change = async (store: Store, id: string, fields: Fields): Promise<void> => {
  unwrap(
    await store.update(
      changed((repos: readonly core.Repo[]): Fields[] =>
        repos.map((repo: core.Repo): Fields => (repo.id === id ? { ...repo, ...fields } : repo)),
      ),
    ),
  );
};

test('what the user changes during a sync survives it', async (): Promise<void> => {
  const at: string = '2026-12-01T00:00:00Z';
  const start: core.Repo[] = [
    local(1, 'noted', { notes: 'Old' }),
    local(2, 'decided'),
    local(3, 'removed'),
    local(4, 'repackaged', { registry: 'npm', packageName: 'old-name', registryDownloads: 5 }),
    local(5, 'gone-early'),
    local(6, 'missing', { notes: 'Old' }),
  ];
  const names: string[] = ['noted', 'decided', 'removed', 'repackaged', 'gone-early'];
  const { client }: Mock = mock(
    [names.map((name: string, index: number): Node => remote(index + 1, name))],
    {},
    Object.fromEntries(
      names.map((name: string, index: number): [string, Remote] => [
        name,
        { metadata: remote(index + 1, name), issues: 2 },
      ]),
    ),
    async (operation: string, name: string, store: Store): Promise<void> => {
      if (operation === 'Lookup') {
        await change(store, 'gh-6', { notes: 'New' });
        await store.update(
          (current: core.Portfolio): Result<core.Portfolio> =>
            ok(current.filter((repo: core.Repo): boolean => repo.name !== 'gone-early')),
        );
      }
      if (operation !== 'Metrics') return;
      if (name === 'noted') await change(store, 'gh-1', { notes: 'New' });
      if (name === 'decided')
        await store.update(
          (current: core.Portfolio): Result<core.Portfolio> =>
            ok(current.decide(present(current.find('gh-2')), 'FOCUS', Date.parse(at))),
        );
      if (name === 'removed')
        await store.update(
          (current: core.Portfolio): Result<core.Portfolio> =>
            ok(current.filter((repo: core.Repo): boolean => repo.id !== 'gh-3')),
        );
      if (name === 'repackaged') await change(store, 'gh-4', { packageName: 'new-name', registryDownloads: null });
    },
  );
  const { repositories, summary }: SyncRun = await client.synced(start, 'example');
  const find = (id: string): core.Repo | undefined => repositories.find((repo: core.Repo): boolean => repo.id === id);
  assert.deepEqual([present(find('gh-1')).notes, present(find('gh-1')).openIssues], ['New', 2]);
  assert.deepEqual(
    [present(find('gh-2')).decision, present(find('gh-2')).decisionSource, present(find('gh-2')).openIssues],
    ['FOCUS', 'manual', 2],
  );
  assert.equal(find('gh-3'), undefined);
  assert.deepEqual(
    [present(find('gh-4')).packageName, present(find('gh-4')).registryDownloads, present(find('gh-4')).openIssues],
    ['new-name', null, 2],
  );
  assert.equal(find('gh-5'), undefined, 'removed before the list was saved');
  assert.deepEqual([present(find('gh-6')).notes, present(find('gh-6')).unavailable], ['New', true]);
  assert.equal(summary.added, 0);
});

test('a sync that stops halfway keeps the repositories it had finished', async (): Promise<void> => {
  const names: string[] = ['a', 'b', 'c', 'd', 'e'];
  let answered: number = 0;
  const { client }: Mock = mock(
    [names.map((name: string, index: number): Node => remote(index + 1, name))],
    {},
    Object.fromEntries(
      names.map((name: string, index: number): [string, Remote] => [
        name,
        { metadata: remote(index + 1, name), issues: 1 },
      ]),
    ),
    async (operation: string, _name: string, store: Store): Promise<void> => {
      if (operation !== 'Metrics' || ++answered < 4) return;
      const saved: readonly core.Repo[] = unwrap(await store.all()).data;
      assert.equal(saved.length, 5);
      assert.ok(saved.filter((repo: core.Repo): boolean => repo.openIssues === 1).length >= 1);
      assert.ok(
        saved.every((repo: core.Repo): boolean => repo.decision === null),
        'decisions wait for the whole portfolio',
      );
      store.close();
    },
  );
  failsAs(await client.syncOwned([], 'example'), 'storage', /./);
  const store: Store = unwrap(await openStore((): Failed => fail('storage', 'The database is gone.')));
  const saved: readonly core.Repo[] = unwrap(await store.all()).data;
  store.close();
  assert.equal(saved.length, 5);
  const finished: core.Repo[] = saved.filter((repo: core.Repo): boolean => repo.openIssues === 1);
  assert.ok(finished.length >= 1 && finished.length < 5);
});

test('an entry that is already unavailable is not looked up again', async (): Promise<void> => {
  const gone: core.Repo = local(1, 'gone', { metricsAttemptedAt: recent() });
  const first: Mock = mock([[]]);
  const { repositories }: SyncRun = await first.client.synced([gone], 'example');
  assert.deepEqual(first.queries, ['Owned', 'Lookup']);
  const second: Mock = mock([[]]);
  const result: SyncRun = await second.client.synced(repositories, 'example');
  assert.deepEqual(second.queries, ['Owned']);
  assert.deepEqual(
    [present(result.repositories[0]).unavailable, result.summary.unavailable, result.warnings],
    [true, 0, []],
  );
});

test('two entries added by hand that turn out to be one repository are both kept', async (): Promise<void> => {
  const manual = (name: string): core.Repo =>
    repository({ owner: 'example', name, notes: name, metricsAttemptedAt: recent() }).data;
  const { repositories, warnings }: SyncRun = await mock([[remote(1, 'renamed')]], {
    old: remote(1, 'renamed'),
  }).client.synced([manual('old'), manual('renamed')], 'example');
  assert.deepEqual(
    repositories.map((repo: core.Repo): string[] => [repo.id, repo.notes]),
    [
      ['example/old', 'old'],
      ['gh-1', 'renamed'],
    ],
  );
  assert.match(warnings.join(), /already in the portfolio/);
});

interface PublicRepo {
  id: number;
  name: string;
  owner: { login: string };
  private: boolean;
  visibility: string;
  archived: boolean;
  fork: boolean;
  is_template: boolean;
  mirror_url: string | null;
  pushed_at: string;
  forks_count: number;
  stargazers_count: number;
  watchers_count: number;
  open_issues_count: number;
  description: string;
  language: string;
  license: { spdx_id: string };
  topics: string[];
}
interface ImportRun {
  summary: Result<ImportResult>;
  calls: Call[];
  repositories: readonly core.Repo[];
}
// GitHub's public list, one entry per page. Repositories are written as they are for a sync.
const publicRepo = (id: number, name: string, extra: object = {}): PublicRepo => ({
  id,
  name,
  owner: { login: 'Example' },
  private: false,
  visibility: 'public',
  archived: false,
  fork: false,
  is_template: false,
  mirror_url: null,
  pushed_at: '2026-12-20T00:00:00Z',
  forks_count: 2,
  stargazers_count: 5,
  watchers_count: 5,
  open_issues_count: 7,
  description: 'Text',
  language: 'Go',
  license: { spdx_id: 'MIT' },
  topics: ['cli'],
  ...extra,
});
const nothing: ImportResult = {
  added: 0,
  refreshed: 0,
  unavailable: 0,
  restored: 0,
  packages: 0,
  unchecked: 0,
  limited: false,
  decisionsChanged: 0,
};
async function importPublic(
  pages: (object[] | Response)[],
  repos: core.Repo[] = [],
  username: string = 'example',
  then: (_store: Store) => Promise<void> = async (_store: Store): Promise<void> => {},
): Promise<ImportRun> {
  const calls: Call[] = [];
  const client: GitHubClient = createClient(
    '',
    async (input: URL | RequestInfo, options: RequestInit | undefined): Promise<Response> => {
      calls.push({ url: String(input), options: options ?? {} });
      const url: URL = new URL(String(input));
      if (
        url.pathname !== '/users/example/repos' ||
        url.searchParams.get('per_page') !== '100' ||
        url.searchParams.get('type') !== 'owner'
      )
        return response({ message: 'Not Found' }, 404);
      const page: number = Number(url.searchParams.get('page') ?? 1);
      const answer: Response | object[] = present(pages[page - 1]);
      if (answer instanceof Response) return answer;
      return response(
        answer,
        200,
        page < pages.length
          ? {
              Link:
                '<https://api.github.com/users/example/repos?type=owner&per_page=100&page=' +
                (page + 1) +
                '>; rel="next"',
            }
          : {},
      );
    },
  );
  globalThis.indexedDB = new IDBFactory();
  const store: Store = unwrap(
    await openStore((): Done<Contents> => ok({ portfolio: portfolio(...repos), accounts: [] })),
  );
  try {
    const summary: Result<ImportResult> = await client.importPublic(store, username);
    await then(store);
    return { summary, calls, repositories: unwrap(await store.all()).data };
  } finally {
    store.close();
  }
}

test('an import by username reads every page without a token and saves what the public list has', async (): Promise<void> => {
  const { summary, calls, repositories }: ImportRun = await importPublic(
    [
      [
        publicRepo(1, 'one', {
          fork: true,
          is_template: true,
          mirror_url: 'https://example.com/x',
          license: { spdx_id: 'NOASSERTION' },
        }),
      ],
      [publicRepo(2, 'two', { archived: true }), publicRepo(3, 'other', { owner: { login: 'else' } })],
    ],
    [],
    '@example',
  );
  assert.deepEqual(unwrap(summary), { ...nothing, added: 2 });
  assert.equal(calls.filter((call: Call): boolean => call.url.startsWith('https://api.github.com/')).length, 2);
  assert.ok(calls.every((call: Call): boolean => authorization(call) === null && call.options.credentials === 'omit'));
  const one: core.Repo = present(repositories[0]);
  const two: core.Repo = present(repositories[1]);
  assert.deepEqual(
    [
      one.id,
      one.owner,
      one.visibility,
      one.fork,
      one.template,
      one.mirror,
      one.license,
      one.language,
      one.description,
      one.forks,
    ],
    ['gh-1', 'Example', 'public', true, true, true, '', 'Go', 'Text', 2],
  );
  assert.deepEqual(
    [two.license, two.topics, two.lastPush, two.archived, two.decision],
    ['MIT', ['cli'], '2026-12-20T00:00:00Z', true, 'ARCHIVE'],
  );
  // Known only as an upper limit, or not at all.
  assert.deepEqual(
    [one.stars, one.ownerStarred, one.watchers, one.openIssues, one.openPrs, one.metricsAttemptedAt],
    [5, null, null, null, null, ''],
  );
});

test('an import by username that cannot be read completely saves nothing and says why', async (): Promise<void> => {
  const before: core.Repo[] = [local(1, 'one')];
  const reset: number = Date.parse('2026-12-23T12:34:00Z');
  const limit = (): Response =>
    response({ message: 'API rate limit exceeded for 203.0.113.7.' }, 403, {
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(reset / 1000),
    });
  const time: string = new Date(reset).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  const cases: [pages: (object[] | Response)[], name: string, kind: Failure['kind'], message: RegExp][] = [
    [[[publicRepo(1, 'renamed')], response({}, 500)], 'example', 'other', /HTTP 500/],
    [
      [[publicRepo(1, 'renamed')], limit()],
      'example',
      'limited',
      RegExp('limit for requests without a token is used up. Try again after ' + time + ', or connect a token'),
    ],
    [[response({}, 429)], 'example', 'limited', /Try again later, or connect a token/],
    [[[publicRepo(1, 'one')], [publicRepo(1, 'one')]], 'example', 'other', /changed during pagination/],
    [[[{ id: 1, name: 'renamed', owner: 'example' }]], 'example', 'invalid', /invalid repository metadata/],
    [[], 'nobody', 'missing', /no user or organization named nobody/],
    [[], 'example/one', 'invalid', /Enter a GitHub username/],
  ];
  for (const [pages, name, kind, message] of cases) {
    const { summary, repositories }: ImportRun = await importPublic(pages, before, name);
    const failure: Failure = failsAs(summary, kind, message);
    assert.doesNotMatch(failure.message, /203\.0/);
    assert.deepEqual(repositories, before);
  }
  assert.deepEqual(unwrap((await importPublic([[]], before)).summary), nothing);
});

test('an import by username never marks a repository unavailable, and follows renames', async (): Promise<void> => {
  const basis: Pick<core.Repo, 'decisionBasis'> = {
    decisionBasis: core.decisionSnapshot(local(9, 'x'), Date.now(), { starThreshold: 2, settled: false }),
  };
  const before: core.Repo[] = [
    local(1, 'old-name', basis),
    local(2, 'private', { visibility: 'private', ...basis }),
    local(3, 'deleted', basis),
    local(4, 'gone', { unavailable: true, ...basis }),
    repository({ owner: 'example', name: 'by-hand', notes: 'Mine', priority: 5 }).data,
    repository({ id: 'demo-1', owner: 'example', name: 'demo' }).data,
  ];
  const { summary, repositories }: ImportRun = await importPublic(
    [[publicRepo(1, 'new-name'), publicRepo(4, 'gone'), publicRepo(5, 'by-hand')]],
    before,
  );
  assert.deepEqual(unwrap(summary), { ...nothing, refreshed: 3, restored: 1 });
  assert.deepEqual(
    repositories
      .map((repo: core.Repo): (string | boolean)[] => [repo.id, repo.name, repo.unavailable, repo.notes])
      .sort(),
    [
      ['demo-1', 'demo', false, ''],
      ['gh-1', 'new-name', false, 'Keep my notes'],
      ['gh-2', 'private', false, 'Keep my notes'],
      ['gh-3', 'deleted', false, 'Keep my notes'],
      ['gh-4', 'gone', false, 'Keep my notes'],
      ['gh-5', 'by-hand', false, 'Mine'],
    ],
  );
  assert.equal(present(portfolio(...repositories).find('gh-2')).data.visibility, 'private');
  assert.equal(present(portfolio(...repositories).find('gh-5')).data.priority, 5);
});

test('a known own star stays known only while the number of stars is the same', async (): Promise<void> => {
  const before: core.Repo[] = [
    local(1, 'same', { stars: 5, ownerStarred: true }),
    local(2, 'changed', { stars: 4, ownerStarred: true }),
  ];
  const { repositories }: ImportRun = await importPublic([[publicRepo(1, 'same'), publicRepo(2, 'changed')]], before);
  assert.deepEqual(
    repositories.map((repo: core.Repo): (number | boolean | null)[] => [repo.stars, repo.ownerStarred]),
    [
      [5, true],
      [5, null],
    ],
  );
});

test('a later sync with a token fills in what an import by username left open', async (): Promise<void> => {
  const { client }: Mock = mock(
    [[remote(1, 'one', { visibility: 'PUBLIC' }), remote(2, 'secret')]],
    {},
    {
      one: {
        metadata: remote(1, 'one', { visibility: 'PUBLIC', stargazerCount: 5, viewerHasStarred: true }),
        issues: 12,
      },
      secret: { metadata: remote(2, 'secret') },
    },
  );
  const { repositories }: ImportRun = await importPublic([[publicRepo(1, 'one')]]);
  assert.equal(present(repositories[0]).decision, 'KEEP');
  const result: SyncRun = await client.synced(repositories, 'Example');
  assert.deepEqual([result.summary.added, result.summary.refreshed, result.summary.metricsUpdated], [1, 1, 2]);
  const one: core.Repo = present(result.repositories.find((repo: core.Repo): boolean => repo.name === 'one'));
  assert.deepEqual([one.openIssues, one.ownerStarred, one.decision], [12, true, 'FOCUS']);
});
