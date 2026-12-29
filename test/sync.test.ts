import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, type RefreshOptions } from '../src/github.ts';
import { openStore, type Store } from '../src/store.ts';
import type { Metrics } from '../src/queries.ts';
import * as core from '../src/core.ts';

type Node = NonNullable<Metrics['meta']>;
type Call = { url: string; options: RequestInit & { headers: Record<string, string> } };
const response = (data: unknown, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });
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
const local = (id: number, name: string, extra: object = {}) =>
  core.normalizeRepo({
    githubId: id,
    owner: 'example',
    name,
    syncOwner: 'example',
    decision: 'KEEP',
    notes: 'Keep my notes',
    ...extra,
  });
const list = <Item>(nodes: Item[]) => ({
  totalCount: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});
const queryError = (type: string, path: string, message = 'Resource not accessible by personal access token') => ({
  type,
  path: [path],
  message,
});

// Runs a sync on a new database that holds `repos`, and returns what is saved afterwards.
async function sync(
  client: ReturnType<typeof createClient>,
  repos: core.Repo[],
  account: string,
  options?: RefreshOptions,
  opened = (_store: Store) => {},
) {
  globalThis.indexedDB = new IDBFactory();
  const store = await openStore(() => ({ repos, accounts: [] }));
  opened(store);
  try {
    const result = await client.syncOwned(store, account, options);
    return { ...result, repositories: await store.all() };
  } finally {
    store.close();
  }
}

// pages: the owned list, one entry per page. direct: single lookups by name. metrics: refresh data by name.
// `meanwhile` runs before each answer: what the user or another tab does while that request is on its way.
function mock(
  pages: (Node[] | Response)[],
  direct: Record<string, Node | Response | { errors: readonly object[] }> = {},
  metrics: Record<
    string,
    { metadata: Node; issues?: number; branch?: string; alerts?: object[]; errors?: object[] }
  > = {},
  meanwhile: (operation: string, name: string, store: Store) => unknown = () => {},
) {
  const calls: Call[] = [];
  const queries: string[] = [];
  let store: Store;
  const fetcher = async (input: unknown, options: unknown) => {
    const call = { url: String(input), options } as Call;
    calls.push(call);
    const parsed = new URL(call.url);
    if (parsed.pathname.endsWith('/dependabot/alerts'))
      return response(metrics[parsed.pathname.split('/')[3]!]?.alerts ?? []);
    if (parsed.pathname.endsWith('/actions/runs')) return response({ workflow_runs: [] });
    if (parsed.pathname !== '/graphql') throw Error('Unexpected request: ' + call.url);
    const { query, variables } = JSON.parse(String(call.options.body));
    const operation = /^query (\w+)/.exec(query)![1]!;
    queries.push(operation);
    await meanwhile(operation, variables.name, store);
    if (operation === 'Owned') {
      const index = variables.after === null ? 0 : Number(variables.after);
      const page = pages[index]!;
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
      const value = direct[variables.name];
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
      metadata = remote(999, variables.name),
      issues = 0,
      branch = 'main',
      errors = [],
    } = metrics[variables.name] ?? {};
    const data: Metrics = {
      meta: metadata,
      issues: {
        issues: list(Array.from({ length: issues }, () => ({ authorAssociation: 'NONE' as const, author: null }))),
      },
      pulls: { pullRequests: list([]) },
      commits: { isEmpty: false, defaultBranchRef: { name: branch, target: { history: { nodes: [] } } } },
      releases: { latestRelease: null, releases: list([]) },
      files: { npm: null, composer: null },
    };
    return response({ data, errors });
  };
  const client = createClient('secret', fetcher);
  return {
    calls,
    queries,
    client: {
      syncOwned: (repos: core.Repo[], account: string, options?: RefreshOptions) =>
        sync(client, repos, account, options, opened => {
          store = opened;
        }),
    },
  };
}

test('imports all pages for the connected owner and recommends using refreshed metrics', async () => {
  const { client, calls } = mock(
    [[remote(1, 'one')], [remote(2, 'two'), remote(3, 'org', { owner: { login: 'another' } })]],
    {},
    {
      one: { metadata: remote(1, 'one'), issues: 10 },
      two: { metadata: remote(2, 'two'), alerts: [{ security_advisory: { severity: 'critical' } }] },
    },
  );
  const result = await client.syncOwned([], 'example', { security: true });
  assert.equal(result.summary.added, 2);
  assert.equal(result.summary.metricsUpdated, 2);
  assert.equal(result.repositories.find(r => r.name === 'one')!.decision, 'FOCUS');
  assert.equal(result.repositories.find(r => r.name === 'two')!.decision, 'FOCUS');
  assert.ok(
    calls.every(
      call => call.url.startsWith('https://api.github.com/') && call.options.headers.Authorization === 'Bearer secret',
    ),
  );
});

test('renames preserve decisions and notes and new repositories with reused names stay separate', async () => {
  const old = local(1, 'old');
  const { client } = mock(
    [[remote(1, 'renamed'), remote(2, 'old')]],
    {},
    {
      renamed: { metadata: remote(1, 'renamed') },
      old: { metadata: remote(2, 'old') },
    },
  );
  const { repositories, summary } = await client.syncOwned([old], 'example');
  const renamed = repositories.find(r => r.githubId === 1)!;
  assert.equal(renamed.name, 'renamed');
  assert.equal(renamed.notes, 'Keep my notes');
  assert.equal(renamed.decision, 'KEEP');
  assert.equal(renamed.decisionSource, 'manual');
  assert.equal(summary.added, 1);
  assert.equal(repositories.find(r => r.githubId === 2)!.name, 'old');
  assert.equal(old.name, 'old');
});

test('missing repositories leave normal views, retain notes, and restore on reappearance', async () => {
  const old = local(1, 'gone');
  const { client } = mock([[]]);
  const result = await client.syncOwned([old], 'example');
  assert.equal(result.summary.unavailable, 1);
  assert.equal(result.repositories[0]!.notes, 'Keep my notes');
  assert.equal(core.selectRepos(result.repositories).length, 0);
  const restoredClient = mock([[remote(1, 'gone')]], {}, { gone: { metadata: remote(1, 'gone') } }).client;
  const restored = await restoredClient.syncOwned(result.repositories, 'example');
  assert.equal(restored.summary.restored, 1);
  assert.equal(restored.repositories[0]!.unavailable, false);
  assert.equal(restored.repositories[0]!.notes, 'Keep my notes');
});

test('permission failures and incomplete pagination never remove existing entries', async () => {
  const old = local(1, 'private');
  const denied = mock([[]], { private: response({}, 403) }).client;
  const result = await denied.syncOwned([old], 'example');
  assert.equal(result.repositories[0]!.unavailable, false);
  assert.equal(result.warnings.length, 1);
  const broken = mock([[remote(2, 'new')], response({}, 403)]).client;
  await assert.rejects(() => broken.syncOwned([old], 'example'), /permissions or rate limits/);
  assert.equal(old.unavailable, false);
  const duplicate = mock([[remote(2, 'new')], [remote(2, 'new')]]).client;
  await assert.rejects(() => duplicate.syncOwned([old], 'example'), /changed during pagination/);
});

test('a recreated repository does not inherit the deleted repository decision or notes', async () => {
  const old = local(1, 'same', { decision: 'ARCHIVE' });
  const { client } = mock(
    [[remote(2, 'same')]],
    { same: remote(2, 'same') },
    { same: { metadata: remote(2, 'same') } },
  );
  const result = await client.syncOwned([old], 'example');
  assert.equal(result.repositories.length, 2);
  assert.equal(result.repositories.find(r => r.githubId === 1)!.unavailable, true);
  assert.equal(result.repositories.find(r => r.githubId === 2)!.notes, '');
  assert.notEqual(result.repositories.find(r => r.githubId === 2)!.decision, 'ARCHIVE');
});

test('archived GitHub repositories override previous decisions', async () => {
  const old = local(1, 'archived');
  const archived = remote(1, 'archived', { isArchived: true });
  const { client } = mock([[archived]], {}, { archived: { metadata: archived } });
  const result = await client.syncOwned([old], 'example');
  assert.equal(result.repositories[0]!.decision, 'ARCHIVE');
  assert.equal(result.summary.decisionsChanged, 1);
  assert.equal(result.repositories[0]!.decisionHistory.at(-1)!.decision, 'KEEP');
});

const recent = () => new Date().toISOString();

test('sync records repository type without writing stars', async () => {
  const listed = remote(1, 'one', {
    visibility: 'INTERNAL',
    isFork: true,
    isTemplate: true,
    licenseInfo: { spdxId: 'MIT' },
    repositoryTopics: { nodes: [{ topic: { name: 'a' } }] },
    stargazerCount: 9,
  });
  const old = local(1, 'one', { stars: 3, ownerStarred: true, metricsAttemptedAt: recent() });
  const repo = (await mock([[listed]]).client.syncOwned([old], 'example')).repositories[0]!;
  assert.deepEqual([repo.stars, repo.ownerStarred], [3, true]);
  assert.deepEqual(
    [repo.visibility, repo.fork, repo.template, repo.license, repo.topics],
    ['internal', true, true, 'MIT', ['a']],
  );
});

test('sync passes Dependabot and CI options to each refresh', async () => {
  const { client, calls } = mock([[remote(1, 'one')]], {}, { one: { metadata: remote(1, 'one') } });
  await client.syncOwned([], 'example', { security: true, ci: true });
  assert.ok(calls.some(call => call.url.includes('/repos/example/one/dependabot/alerts')));
  assert.ok(calls.some(call => call.url.includes('/repos/example/one/actions/runs?branch=main')));
});

test('sync recommends with the star threshold of the whole portfolio', async () => {
  const others = Array.from({ length: 9 }, (_, i) =>
    local(10 + i, 'popular' + i, { stars: 5, ownerStarred: false, metricsAttemptedAt: recent() }),
  );
  const quiet = local(1, 'quiet', {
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
  const portfolio = [quiet, ...others];
  const { repositories } = await mock([portfolio.map(item => remote(item.githubId!, item.name))]).client.syncOwned(
    portfolio,
    'example',
  );
  assert.equal(repositories.find(item => item.name === 'quiet')!.decision, 'ARCHIVE');
});

test('a renamed repository found by lookup keeps its notes and decision', async () => {
  // Added by hand, so it has no id and the list cannot match it.
  const old = core.normalizeRepo({
    owner: 'example',
    name: 'old',
    decision: 'MAINTAIN',
    notes: 'Keep my notes',
    metricsAttemptedAt: recent(),
  });
  const { client, queries } = mock([[remote(1, 'renamed')]], { old: remote(1, 'renamed') });
  const { repositories, summary, warnings } = await client.syncOwned([old], 'example');
  assert.deepEqual(warnings, []);
  assert.equal(repositories.length, 1);
  const [repo] = repositories;
  assert.deepEqual(
    [repo!.id, repo!.name, repo!.notes, repo!.decision, repo!.unavailable],
    ['gh-1', 'renamed', 'Keep my notes', 'MAINTAIN', false],
  );
  assert.deepEqual([summary.added, summary.refreshed, summary.unavailable], [0, 1, 0]);
  assert.deepEqual(
    queries.filter(name => name === 'Lookup'),
    ['Lookup'],
  );
});

test('an old name of a repository that has its own entry is kept with a warning', async () => {
  const old = core.normalizeRepo({ owner: 'example', name: 'old', notes: 'Old notes' });
  const current = local(1, 'renamed', { metricsAttemptedAt: recent() });
  const { repositories, warnings } = await mock([[remote(1, 'renamed')]], {
    old: remote(1, 'renamed'),
  }).client.syncOwned([old, current], 'example');
  assert.deepEqual(
    repositories.map(repo => [repo.id, repo.notes, repo.unavailable]),
    [
      ['example/old', 'Old notes', false],
      ['gh-1', 'Keep my notes', false],
    ],
  );
  assert.match(warnings.join(), /example\/old: renamed to example\/renamed, which is already in the portfolio/);
});

test('only an explicit NOT_FOUND marks an entry unavailable', async () => {
  for (const [reply, warned] of [
    [{ errors: [queryError('FORBIDDEN', 'repository')] }, /no Metadata read permission/],
    [response({ data: { repository: null } }), /unexpected response/],
    [response({}, 502), /could not finish/],
  ] as const) {
    const { repositories, summary, warnings } = await mock([[]], { kept: reply }).client.syncOwned(
      [local(1, 'kept', { metricsAttemptedAt: recent() })],
      'example',
    );
    assert.equal(repositories[0]!.unavailable, false);
    assert.equal(summary.unavailable, 0);
    assert.match(warnings.join(), warned);
  }
});

test('an error on a later list page changes nothing', async () => {
  const old = local(1, 'one');
  const partial = response({
    data: {
      viewer: { repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [remote(3, 'three')] } },
    },
    errors: [queryError('FORBIDDEN', 'viewer')],
  });
  const { client, queries } = mock([[remote(2, 'two')], partial]);
  await assert.rejects(() => client.syncOwned([old], 'example'), /Metadata/);
  assert.deepEqual(queries, ['Owned', 'Owned']);
  assert.equal(old.unavailable, false);
});

test('the sync warning names each missing permission once', async () => {
  const failing = (id: number, name: string) => ({
    metadata: remote(id, name),
    errors: [queryError('FORBIDDEN', 'issues'), queryError('FORBIDDEN', 'releases')],
  });
  const { warnings, metrics } = await mock(
    [[remote(1, 'one'), remote(2, 'two')]],
    {},
    { one: failing(1, 'one'), two: failing(2, 'two') },
  ).client.syncOwned([], 'example');
  assert.deepEqual(metrics, {
    asked: ['gh-1', 'gh-2'],
    failed: ['gh-1', 'gh-2'],
    reason: 'The token is missing read permission for: Contents, Issues.',
  });
  assert.deepEqual(warnings, [], 'these are only about the list');
});

test('a sync names the repositories it read and those it could not read completely', async () => {
  const fresh = { metricsAttemptedAt: new Date().toISOString() };
  const repos = [local(1, 'one'), local(2, 'two', fresh), local(3, 'three')];
  const pages = [repos.map(repo => remote(repo.githubId!, repo.name))];
  const failing = { metadata: remote(3, 'three'), errors: [queryError('INTERNAL', 'issues', 'Something went wrong.')] };
  const { metrics } = await mock(pages, {}, { one: { metadata: remote(1, 'one') }, three: failing }).client.syncOwned(
    repos,
    'example',
  );
  assert.deepEqual(metrics, {
    asked: ['gh-1', 'gh-3'],
    failed: ['gh-3'],
    reason: 'External issues: Something went wrong.',
  });
  const none = await mock(pages).client.syncOwned(
    repos.map(repo => ({ ...repo, ...fresh })),
    'example',
  );
  assert.deepEqual(none.metrics, { asked: [], failed: [], reason: '' });
});

const change = (store: Store, id: string, fields: object) =>
  store.update(repos => repos.map(repo => (repo.id === id ? { ...repo, ...fields } : repo)));

test('what the user changes during a sync survives it', async () => {
  const at = '2026-12-01T00:00:00Z';
  const start = [
    local(1, 'noted', { notes: 'Old' }),
    local(2, 'decided'),
    local(3, 'removed'),
    local(4, 'repackaged', { registry: 'npm', packageName: 'old-name', registryDownloads: 5 }),
    local(5, 'gone-early'),
    local(6, 'missing', { notes: 'Old' }),
  ];
  const names = ['noted', 'decided', 'removed', 'repackaged', 'gone-early'];
  const { client } = mock(
    [names.map((name, index) => remote(index + 1, name))],
    {},
    Object.fromEntries(names.map((name, index) => [name, { metadata: remote(index + 1, name), issues: 2 }])),
    async (operation, name, store) => {
      if (operation === 'Lookup') {
        await change(store, 'gh-6', { notes: 'New' });
        await store.update(repos => repos.filter(repo => repo.name !== 'gone-early'));
      }
      if (operation !== 'Metrics') return;
      if (name === 'noted') await change(store, 'gh-1', { notes: 'New' });
      if (name === 'decided')
        await store.update(repos =>
          repos.map(repo =>
            repo.id === 'gh-2' ? core.setDecision(repo, 'FOCUS', 'manual', '', Date.parse(at)) : repo,
          ),
        );
      if (name === 'removed') await store.update(repos => repos.filter(repo => repo.id !== 'gh-3'));
      if (name === 'repackaged') await change(store, 'gh-4', { packageName: 'new-name', registryDownloads: null });
    },
  );
  const { repositories, summary } = await client.syncOwned(start, 'example');
  const find = (id: string) => repositories.find(repo => repo.id === id);
  assert.deepEqual([find('gh-1')!.notes, find('gh-1')!.openIssues], ['New', 2]);
  assert.deepEqual(
    [find('gh-2')!.decision, find('gh-2')!.decisionSource, find('gh-2')!.openIssues],
    ['FOCUS', 'manual', 2],
  );
  assert.equal(find('gh-3'), undefined);
  assert.deepEqual(
    [find('gh-4')!.packageName, find('gh-4')!.registryDownloads, find('gh-4')!.openIssues],
    ['new-name', null, 2],
  );
  assert.equal(find('gh-5'), undefined, 'removed before the list was saved');
  assert.deepEqual([find('gh-6')!.notes, find('gh-6')!.unavailable], ['New', true]);
  assert.equal(summary.added, 0);
});

test('a sync that stops halfway keeps the repositories it had finished', async () => {
  const names = ['a', 'b', 'c', 'd', 'e'];
  let answered = 0;
  const { client } = mock(
    [names.map((name, index) => remote(index + 1, name))],
    {},
    Object.fromEntries(names.map((name, index) => [name, { metadata: remote(index + 1, name), issues: 1 }])),
    async (operation, _name, store) => {
      if (operation !== 'Metrics' || ++answered < 4) return;
      const saved = await store.all();
      assert.equal(saved.length, 5);
      assert.ok(saved.filter(repo => repo.openIssues === 1).length >= 1);
      assert.ok(
        saved.every(repo => repo.decision === null),
        'decisions wait for the whole portfolio',
      );
      store.close();
    },
  );
  await assert.rejects(client.syncOwned([], 'example'));
  const store = await openStore(() => {
    throw Error('The database is gone.');
  });
  const saved = await store.all();
  store.close();
  assert.equal(saved.length, 5);
  const finished = saved.filter(repo => repo.openIssues === 1);
  assert.ok(finished.length >= 1 && finished.length < 5);
});

test('an entry that is already unavailable is not looked up again', async () => {
  const gone = local(1, 'gone', { metricsAttemptedAt: recent() });
  const first = mock([[]]);
  const { repositories } = await first.client.syncOwned([gone], 'example');
  assert.deepEqual(first.queries, ['Owned', 'Lookup']);
  const second = mock([[]]);
  const result = await second.client.syncOwned(repositories, 'example');
  assert.deepEqual(second.queries, ['Owned']);
  assert.deepEqual([result.repositories[0]!.unavailable, result.summary.unavailable, result.warnings], [true, 0, []]);
});

test('two entries added by hand that turn out to be one repository are both kept', async () => {
  const manual = (name: string) =>
    core.normalizeRepo({ owner: 'example', name, notes: name, metricsAttemptedAt: recent() });
  const { repositories, warnings } = await mock([[remote(1, 'renamed')]], {
    old: remote(1, 'renamed'),
  }).client.syncOwned([manual('old'), manual('renamed')], 'example');
  assert.deepEqual(
    repositories.map(repo => [repo.id, repo.notes]),
    [
      ['example/old', 'old'],
      ['gh-1', 'renamed'],
    ],
  );
  assert.match(warnings.join(), /already in the portfolio/);
});

// GitHub's public list, one entry per page. Repositories are written as they are for a sync.
const publicRepo = (id: number, name: string, extra: object = {}) => ({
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
const nothing = {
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
  username = 'example',
  then = async (_store: Store) => {},
) {
  const calls: Call[] = [];
  const client = createClient('', async (input, options) => {
    calls.push({ url: String(input), options } as Call);
    const url = new URL(String(input));
    if (
      url.pathname !== '/users/example/repos' ||
      url.searchParams.get('per_page') !== '100' ||
      url.searchParams.get('type') !== 'owner'
    )
      return response({ message: 'Not Found' }, 404);
    const page = Number(url.searchParams.get('page') ?? 1);
    const answer = pages[page - 1]!;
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
  });
  globalThis.indexedDB = new IDBFactory();
  const store = await openStore(() => ({ repos, accounts: [] }));
  try {
    const summary = await client.importPublic(store, username).catch((error: Error) => error.message);
    await then(store);
    return { summary, calls, repositories: await store.all() };
  } finally {
    store.close();
  }
}

test('an import by username reads every page without a token and saves what the public list has', async () => {
  const { summary, calls, repositories } = await importPublic(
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
  assert.deepEqual(summary, { ...nothing, added: 2 });
  assert.equal(calls.filter(call => call.url.startsWith('https://api.github.com/')).length, 2);
  assert.ok(calls.every(call => !call.options.headers?.Authorization && call.options.credentials === 'omit'));
  const [one, two] = repositories as [core.Repo, core.Repo];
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

test('an import by username that cannot be read completely saves nothing and says why', async () => {
  const before = [local(1, 'one')];
  const reset = Date.parse('2026-12-23T12:34:00Z');
  const limit = () =>
    response({ message: 'API rate limit exceeded for 203.0.113.7.' }, 403, {
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(reset / 1000),
    });
  const time = new Date(reset).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  for (const [pages, name, message] of [
    [[[publicRepo(1, 'renamed')], response({}, 500)], 'example', /HTTP 500/],
    [
      [[publicRepo(1, 'renamed')], limit()],
      'example',
      RegExp('limit for requests without a token is used up. Try again after ' + time + ', or connect a token'),
    ],
    [[response({}, 429)], 'example', /Try again later, or connect a token/],
    [[[publicRepo(1, 'one')], [publicRepo(1, 'one')]], 'example', /changed during pagination/],
    [[], 'nobody', /no user or organization named nobody/],
    [[], 'example/one', /Enter a GitHub username/],
  ] as const) {
    const { summary, repositories } = await importPublic(pages as unknown as (object[] | Response)[], before, name);
    assert.match(String(summary), message);
    assert.doesNotMatch(String(summary), /203\.0/);
    assert.deepEqual(repositories, before);
  }
  assert.deepEqual((await importPublic([[]], before)).summary, nothing);
});

test('an import by username never marks a repository unavailable, and follows renames', async () => {
  const basis = { decisionBasis: core.decisionSnapshot(local(9, 'x')) };
  const before = [
    local(1, 'old-name', basis),
    local(2, 'private', { visibility: 'private', ...basis }),
    local(3, 'deleted', basis),
    local(4, 'gone', { unavailable: true, ...basis }),
    core.normalizeRepo({ owner: 'example', name: 'by-hand', notes: 'Mine', priority: 5 }),
    core.normalizeRepo({ id: 'demo-1', owner: 'example', name: 'demo' }),
  ];
  const { summary, repositories } = await importPublic(
    [[publicRepo(1, 'new-name'), publicRepo(4, 'gone'), publicRepo(5, 'by-hand')]],
    before,
  );
  assert.deepEqual(summary, { ...nothing, refreshed: 3, restored: 1 });
  assert.deepEqual(repositories.map(repo => [repo.id, repo.name, repo.unavailable, repo.notes]).sort(), [
    ['demo-1', 'demo', false, ''],
    ['gh-1', 'new-name', false, 'Keep my notes'],
    ['gh-2', 'private', false, 'Keep my notes'],
    ['gh-3', 'deleted', false, 'Keep my notes'],
    ['gh-4', 'gone', false, 'Keep my notes'],
    ['gh-5', 'by-hand', false, 'Mine'],
  ]);
  assert.equal(core.findRepo(repositories, 'gh-2')!.visibility, 'private');
  assert.equal(core.findRepo(repositories, 'gh-5')!.priority, 5);
});

test('a known own star stays known only while the number of stars is the same', async () => {
  const before = [
    local(1, 'same', { stars: 5, ownerStarred: true }),
    local(2, 'changed', { stars: 4, ownerStarred: true }),
  ];
  const { repositories } = await importPublic([[publicRepo(1, 'same'), publicRepo(2, 'changed')]], before);
  assert.deepEqual(
    repositories.map(repo => [repo.stars, repo.ownerStarred]),
    [
      [5, true],
      [5, null],
    ],
  );
});

test('a later sync with a token fills in what an import by username left open', async () => {
  const { client } = mock(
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
  const { repositories } = await importPublic([[publicRepo(1, 'one')]]);
  assert.equal(repositories[0]!.decision, 'KEEP');
  const result = await client.syncOwned(repositories, 'Example');
  assert.deepEqual([result.summary.added, result.summary.refreshed, result.summary.metricsUpdated], [1, 1, 2]);
  const one = result.repositories.find(repo => repo.name === 'one')!;
  assert.deepEqual([one.openIssues, one.ownerStarred, one.decision], [12, true, 'FOCUS']);
});
