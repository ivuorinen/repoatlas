import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createJobs, type Exclusive } from '../src/jobs.ts';
import { openStore, type Store } from '../src/store.ts';
import type { Metrics } from '../src/queries.ts';
import { normalizeRepo, type Repo } from '../src/core.ts';

type Call = { url: string; authorization: string; operation: string; name: string };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const list = <Item>(nodes: Item[]) => ({
  totalCount: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});
const entry = (id: number, name: string, extra: object = {}) =>
  normalizeRepo({ owner: 'example', name, githubId: id, decision: 'KEEP', decisionSource: 'automatic', ...extra });
const metrics = (id: number, name: string): Metrics => ({
  meta: {
    fullDatabaseId: String(id),
    name,
    owner: { login: 'example' },
    isArchived: false,
    visibility: 'PUBLIC',
    isFork: false,
    isTemplate: false,
    mirrorUrl: null,
    pushedAt: null,
    forkCount: 0,
    description: null,
    primaryLanguage: null,
    licenseInfo: null,
    repositoryTopics: { nodes: [] },
    stargazerCount: 1,
    viewerHasStarred: false,
    watchers: { totalCount: 0 },
    parent: null,
  },
  issues: { issues: list(Array.from({ length: 12 }, () => ({ authorAssociation: 'NONE' as const, author: null }))) },
  pulls: { pullRequests: list([]) },
  commits: { isEmpty: true, defaultBranchRef: null },
  releases: { latestRelease: null, releases: list([]) },
  files: { npm: { text: '{"name":"example-' + name + '"}' }, composer: null },
});

let store: Store;
let calls: Call[];
let reports: string[]; // As '{step} {done}/{total}'.
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  calls = [];
  reports = [];
});
afterEach(() => store.close());

// GitHub knows the tokens in `valid`. `answer` can replace the reply to a query.
async function start(
  repos: Repo[],
  answer = (_call: Call): Response | undefined | Promise<Response | undefined> => undefined,
) {
  store = await openStore(() => ({ repos, accounts: [] }));
  const valid = ['first-token', 'second-token'];
  const fetcher = async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const { query = '', variables = {} } = url.endsWith('/graphql') ? JSON.parse(String(init!.body)) : {};
    const call = {
      url,
      authorization: (init!.headers as Record<string, string> | undefined)?.Authorization ?? '',
      operation: /^query (\w+)/.exec(query)?.[1] ?? '',
      name: variables.name ?? '',
    };
    calls.push(call);
    if (!url.startsWith('https://api.github.com/')) return response({}, 404);
    if (url.startsWith('https://api.github.com/users/')) return response([]); // Public, so it needs no token.
    if (!valid.includes(call.authorization.replace('Bearer ', ''))) return response({}, 401);
    const replaced = await answer(call);
    if (replaced) return replaced;
    if (call.operation === 'Viewer') return response({ data: { viewer: { login: 'example' } } });
    if (call.operation === 'Owned')
      return response({
        data: { viewer: { repositories: list(repos.map(repo => metrics(repo.githubId!, repo.name).meta)) } },
      });
    return response({ data: metrics(repos.find(repo => repo.name === call.name)!.githubId!, call.name) });
  };
  let held = false;
  const exclusive: Exclusive = async run => {
    if (held) throw Error('Another sync is running.');
    held = true;
    try {
      return await run();
    } finally {
      held = false;
    }
  };
  return createJobs(store, fetcher as typeof fetch, exclusive, ({ step, done, total }) =>
    reports.push(step + ' ' + done + '/' + total),
  );
}

test('nothing is sent before a token is connected', async () => {
  const jobs = await start([entry(1, 'one')]);
  for (const run of [
    () => jobs.sync(),
    () => jobs.refresh('gh-1'),
    () => jobs.refreshAll(),
    () => jobs.opened('gh-1', 'issues'),
    () => jobs.connect('', {}),
  ])
    await assert.rejects(run, /Connect a GitHub token/);
  assert.equal(calls.length, 0);
});

test('a refused token keeps the previous one, and new options do not need the token again', async () => {
  const jobs = await start([entry(1, 'one')]);
  assert.equal(await jobs.connect('first-token', {}), 'example');
  await assert.rejects(jobs.connect('wrong', { security: true }), /token is invalid/);
  calls = [];
  await jobs.refresh('gh-1');
  assert.ok(calls.some(call => call.operation === 'Metrics' && call.authorization === 'Bearer first-token'));
  assert.ok(!calls.some(call => call.url.includes('/dependabot/')), 'the options of the refused attempt are not used');
  await jobs.connect('', { security: true });
  await jobs.refresh('gh-1');
  assert.ok(calls.some(call => call.url.includes('/dependabot/') && call.authorization === 'Bearer first-token'));
});

test('one repository is refreshed, decided and saved', async () => {
  const jobs = await start([
    entry(1, 'one', { openIssues: 0, openPrs: 0 }),
    normalizeRepo({ id: 'demo-1', owner: 'acme-labs', name: 'demo' }),
  ]);
  await jobs.connect('first-token', {});
  assert.deepEqual(await jobs.refresh('gh-1'), { ok: true, warnings: [] });
  const saved = (await store.all()).find(repo => repo.id === 'gh-1')!;
  assert.deepEqual([saved.openIssues, saved.stars, saved.decision], [12, 1, 'KEEP']);
  for (const id of ['demo-1', 'gh-9']) assert.equal((await jobs.refresh(id)).ok, false);
});

test('only one sync or full refresh runs at a time', async () => {
  let finish = () => {};
  const waiting = new Promise<void>(resolve => {
    finish = resolve;
  });
  const jobs = await start([entry(1, 'one')], async call => {
    if (call.operation === 'Owned') await waiting;
    return undefined;
  });
  await jobs.connect('first-token', {});
  const running = jobs.sync();
  await assert.rejects(jobs.sync(), /Another sync is running/);
  await assert.rejects(jobs.refreshAll(), /Another sync is running/);
  finish();
  assert.equal((await running).summary.refreshed, 1);
  assert.equal((await jobs.refreshAll()).updated, 1);
});

test('an import by username needs no token, never sends the one there is, and shares the lock of a sync', async () => {
  let release = () => {};
  const jobs = await start([entry(1, 'one')], call =>
    call.operation === 'Owned'
      ? new Promise(resolve => {
          release = () => resolve(undefined);
        })
      : undefined,
  );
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
  assert.deepEqual(await jobs.importPublic('example'), nothing);
  await jobs.connect('first-token', {});
  const running = jobs.sync();
  await assert.rejects(jobs.importPublic('example'), /Another sync/);
  while (!calls.some(call => call.operation === 'Owned')) await new Promise(setImmediate);
  release();
  await running;
  calls = [];
  assert.deepEqual(await jobs.importPublic('example'), nothing);
  assert.deepEqual(
    calls.map(call => [new URL(call.url).pathname, call.authorization]),
    [['/users/example/repos', '']],
  );
});

test('the download history needs no token and saves nothing', async () => {
  const jobs = await start([entry(1, 'one', { registry: 'npm', packageName: 'one' })]);
  const before = await store.all();
  assert.equal(await jobs.history('npm', 'one'), null); // The stub's registries answer 404.
  assert.deepEqual(calls.map(call => new URL(call.url).hostname).sort(), ['api.npmjs.org', 'registry.npmjs.org']);
  assert.ok(calls.every(call => !call.authorization));
  assert.deepEqual(await store.all(), before);
});

test('when issues and PRs were opened is read for one repository, and nothing is saved', async () => {
  const jobs = await start([entry(1, 'one')], call =>
    /Opened$/.test(call.operation)
      ? response({ data: { repository: { fullDatabaseId: '1', page: list([]) } } })
      : undefined,
  );
  await jobs.connect('first-token', {});
  const before = await store.all();
  assert.deepEqual(await jobs.opened('gh-1', 'issues'), { weeks: [], cut: false });
  assert.deepEqual(await jobs.opened('gh-1', 'pulls'), { weeks: [], cut: false });
  assert.deepEqual(
    calls.slice(1).map(call => call.operation + ' ' + call.name),
    ['IssuesOpened one', 'PullsOpened one'],
  );
  assert.deepEqual(await store.all(), before);
  await assert.rejects(jobs.opened('gh-9', 'issues'), /no longer in the portfolio/);
});

test('a full refresh reads what is available, decides at the end and stops at a rate limit', async () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const repos = [
    ...names.map((name, index) => entry(index + 1, name, { decision: null, decisionSource: '' })),
    entry(20, 'gone', { unavailable: true }),
  ];
  let limited = false;
  const jobs = await start(repos, call => (limited && call.name === 'c' ? response({}, 429) : undefined));
  await jobs.connect('first-token', {});
  const ids = names.map((_, index) => 'gh-' + (index + 1));
  assert.deepEqual(await jobs.refreshAll(), {
    total: 8,
    updated: 8,
    warned: 0,
    rateLimited: false,
    asked: ids,
    failed: [],
    reason: '',
  });
  assert.ok((await store.all()).every(repo => repo.unavailable || repo.decision === 'FOCUS'));
  limited = true;
  calls = [];
  const result = await jobs.refreshAll();
  assert.deepEqual([result.rateLimited, result.warned], [true, 1]);
  const read = calls.filter(call => call.operation === 'Metrics').map(call => call.name);
  assert.ok(read.length <= 5, 'three at a time, so at most two others were on their way');
  assert.deepEqual(
    result.failed,
    ids.filter((_, index) => names[index] === 'c' || !read.includes(names[index]!)),
    'what was not read any more counts as failed',
  );
  assert.equal(result.reason, 'GitHub’s rate limit stopped the refresh.');
});

test('a refresh names what failed, and can be repeated for only these', async () => {
  let broken = 'b';
  const jobs = await start(
    [entry(1, 'a'), entry(2, 'b'), entry(3, 'c'), entry(4, 'gone', { unavailable: true })],
    call => (call.name === broken ? response({}, 500) : undefined),
  );
  await jobs.connect('first-token', {});
  const first = await jobs.refreshAll();
  assert.deepEqual([first.asked, first.failed], [['gh-1', 'gh-2', 'gh-3'], ['gh-2']]);
  assert.match(first.reason, /^GitHub: /);
  broken = '';
  calls = [];
  const second = await jobs.refreshAll(first.failed);
  assert.deepEqual(
    [second.total, second.updated, second.asked, second.failed, second.reason],
    [1, 1, ['gh-2'], [], ''],
  );
  assert.deepEqual(
    calls.filter(call => call.operation === 'Metrics').map(call => call.name),
    ['b'],
  );
  assert.deepEqual((await jobs.refreshAll(['gh-4'])).asked, ['gh-4'], 'also one that a full refresh leaves out');
  assert.deepEqual((await jobs.refreshAll(['gh-9'])).total, 0);
});

test('a refresh of named repositories asks again for a missing package, a full one does not', async () => {
  const jobs = await start([entry(1, 'one')]);
  await jobs.connect('first-token', {});
  const registry = async (ids?: string[]) => {
    calls = [];
    await jobs.refreshAll(ids);
    return calls.filter(call => call.url.startsWith('https://registry.npmjs.org/')).length;
  };
  assert.deepEqual([await registry(), await registry(), await registry(['gh-1'])], [1, 0, 1]);
});

test('an id from before a sync still finds its repository, which is read and decided', async () => {
  const jobs = await start([entry(1, 'one', { decision: null, decisionSource: '' }), entry(2, 'two')]);
  await jobs.connect('first-token', {});
  assert.deepEqual((await jobs.refreshAll(['example/one'])).asked, ['gh-1']);
  assert.deepEqual(
    (await store.all()).map(repo => [repo.id, repo.decision]),
    [
      ['gh-1', 'FOCUS'],
      ['gh-2', 'KEEP'],
    ],
  );
});

test('a sync and a full refresh report their steps in order and count to the total', async () => {
  const present = [entry(1, 'one'), entry(2, 'two')];
  const jobs = await start(present, call =>
    call.operation === 'Lookup'
      ? response({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: '' }] })
      : undefined,
  );
  await store.update(repos => [...repos, entry(3, 'gone')]);
  await jobs.connect('first-token', {});
  assert.deepEqual(reports, []);
  await jobs.sync();
  const metrics = ['Reading metrics 0/2', 'Reading metrics 1/2', 'Reading metrics 2/2', 'Updating decisions 0/0'];
  const missing = 'Checking repositories that are not on the list ';
  assert.deepEqual(reports, ['Reading the list of repositories 0/0', missing + '0/1', missing + '1/1', ...metrics]);
  reports = [];
  await jobs.refreshAll();
  assert.deepEqual(reports, metrics);
  // Nothing to look up and, since the metrics are fresh, nothing to read.
  reports = [];
  await jobs.sync();
  assert.deepEqual(reports, ['Reading the list of repositories 0/0', 'Updating decisions 0/0']);
});

test('a rate limit ends the count early', async () => {
  const repos = Array.from({ length: 9 }, (_, index) => entry(index + 1, 'repo-' + index));
  const jobs = await start(repos, call => (call.operation === 'Metrics' ? response({}, 429) : undefined));
  await jobs.connect('first-token', {});
  await jobs.refreshAll();
  assert.deepEqual(reports, [
    'Reading metrics 0/9',
    'Reading metrics 1/9',
    'Reading metrics 2/9',
    'Reading metrics 3/9',
    'Updating decisions 0/0',
  ]);
});

test('the token is in no saved record, no message and no registry request', async () => {
  const heard: unknown[] = [];
  const channel = new BroadcastChannel('repoatlas');
  channel.onmessage = event => heard.push((event as MessageEvent).data);
  let broken = false;
  const jobs = await start([entry(1, 'one'), entry(2, 'two')], call =>
    broken && call.operation === 'Metrics' ? response({ message: 'No.' }, call.name === 'one' ? 500 : 403) : undefined,
  );
  await jobs.connect('first-token', { security: true, ci: true });
  const answers: unknown[] = [await jobs.sync(), await jobs.refresh('gh-1'), await jobs.refreshAll()];
  broken = true;
  const failed = await jobs.refreshAll();
  answers.push(failed, await jobs.refresh('gh-1'), await jobs.connect('wrong-token', {}).catch(error => error.message));
  await new Promise(resolve => setTimeout(resolve, 20));
  channel.close();
  assert.ok(heard.length > 0);
  assert.equal(failed.failed.length, 2);
  const saved = [await store.all(), await store.missing.keys(), await store.accounts.keys()];
  assert.ok(saved[1]!.length > 0);
  assert.doesNotMatch(JSON.stringify([heard, saved, answers, reports]), /first-token/);
  const registry = calls.filter(call => !call.url.startsWith('https://api.github.com/'));
  assert.ok(registry.length > 0);
  assert.ok(registry.every(call => !call.authorization && !call.url.includes('first-token')));
});
