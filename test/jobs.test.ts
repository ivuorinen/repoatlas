import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from 'type-fest';
import {
  createJobs,
  type Answer,
  type Exclusive,
  type JobName,
  type Jobs,
  type RefreshAllResult,
} from '../src/jobs.ts';
import type { Connection, Progress, ImportResult } from '../src/github.ts';
import { fail, ok, type Done, type Result } from '../src/result.ts';
import { openStore, type Store, type Contents } from '../src/store.ts';
import type { Group, Metrics } from '../src/queries.ts';
import { textOf, type Repo, type RepoId } from '../src/core.ts';
import {
  asked,
  authorization,
  changed,
  failsAs,
  portfolio,
  present,
  repoId,
  repository,
  response,
  unwrap,
  type Asked,
  type Fields,
} from './support.ts';

interface Call {
  url: string;
  authorization: string;
  operation: string;
  name: string;
}
type Reply = Response | undefined;
type Item = NonNullable<NonNullable<Group<'issues'>['issues']['nodes']>[number]>;
interface Page<Node> extends Connection<Node> {
  nodes: Node[];
}
const list = <Item>(nodes: Item[]): Page<Item> => ({
  totalCount: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});
const entry = (id: number, name: string, extra: Fields = {}): Repo =>
  repository({ owner: 'example', name, githubId: id, decision: 'KEEP', decisionSource: 'automatic', ...extra }).data;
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
  issues: {
    issues: list(Array.from({ length: 12 }, (): Item => ({ authorAssociation: 'NONE', author: null }))),
  },
  pulls: { pullRequests: list([]) },
  commits: { isEmpty: true, defaultBranchRef: null },
  releases: { latestRelease: null, releases: list([]) },
  files: { npm: { text: '{"name":"example-' + name + '"}' }, composer: null },
});

let store: Store;
let calls: Call[];
let reports: string[]; // As '{step} {done}/{total}'.
beforeEach((): void => {
  globalThis.indexedDB = new IDBFactory();
  calls = [];
  reports = [];
});
afterEach((): void => store.close());

// GitHub knows the tokens in `valid`. `answer` can replace the reply to a query.
async function start(
  repos: Repo[],
  answer: (_call: Call) => Reply | Promise<Reply> = (_call: Call): Reply | Promise<Reply> => undefined,
): Promise<Jobs> {
  store = unwrap(await openStore((): Done<Contents> => ok({ portfolio: portfolio(...repos), accounts: [] })));
  const valid: string[] = ['first-token', 'second-token'];
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url: string = String(input);
    const { operation, variables }: Asked = asked({ url, options: init ?? {} });
    const call: Call = {
      url,
      authorization: authorization({ url, options: init ?? {} }) ?? '',
      operation,
      name: textOf(variables.name),
    };
    calls.push(call);
    if (!url.startsWith('https://api.github.com/')) return response({}, 404);
    if (url.startsWith('https://api.github.com/users/')) return response([]); // Public, so it needs no token.
    if (!valid.includes(call.authorization.replace('Bearer ', ''))) return response({}, 401);
    const replaced: Reply = await answer(call);
    if (replaced) return replaced;
    if (call.operation === 'Viewer') return response({ data: { viewer: { login: 'example' } } });
    if (call.operation === 'Owned')
      return response({
        data: {
          viewer: {
            repositories: list(
              repos.map((repo: Repo): Metrics['meta'] => metrics(present(repo.githubId), repo.name).meta),
            ),
          },
        },
      });
    return response({
      data: metrics(present(present(repos.find((repo: Repo): boolean => repo.name === call.name)).githubId), call.name),
    });
  };
  let held: boolean = false;
  const exclusive: Exclusive = async <Value>(run: () => Promise<Result<Value>>): Promise<Result<Value>> => {
    if (held) return fail('busy', 'Another sync is running.');
    held = true;
    try {
      return await run();
    } finally {
      held = false;
    }
  };
  return createJobs(store, fetcher, exclusive, ({ step, done, total }: Progress): number =>
    reports.push(step + ' ' + done + '/' + total),
  );
}

test('nothing is sent before a token is connected', async (): Promise<void> => {
  const jobs: Jobs = await start([entry(1, 'one')]);
  for (const run of [
    (): Promise<Answer<JobName>> => jobs.sync(),
    (): Promise<Answer<JobName>> => jobs.refresh(repoId('gh-1')),
    (): Promise<Answer<JobName>> => jobs.refreshAll(),
    (): Promise<Answer<JobName>> => jobs.opened(repoId('gh-1'), 'issues'),
    (): Promise<Answer<JobName>> => jobs.connect('', {}),
  ])
    failsAs(await run(), 'disconnected', /Connect a GitHub token/);
  assert.equal(calls.length, 0);
});

test('a refused token keeps the previous one, and new options do not need the token again', async (): Promise<void> => {
  const jobs: Jobs = await start([entry(1, 'one')]);
  assert.equal(unwrap(await jobs.connect('first-token', {})), 'example');
  failsAs(await jobs.connect('wrong', { security: true }), 'other', /token is invalid/);
  calls = [];
  await jobs.refresh(repoId('gh-1'));
  assert.ok(
    calls.some((call: Call): boolean => call.operation === 'Metrics' && call.authorization === 'Bearer first-token'),
  );
  assert.ok(
    !calls.some((call: Call): boolean => call.url.includes('/dependabot/')),
    'the options of the refused attempt are not used',
  );
  await jobs.connect('', { security: true });
  await jobs.refresh(repoId('gh-1'));
  assert.ok(
    calls.some(
      (call: Call): boolean => call.url.includes('/dependabot/') && call.authorization === 'Bearer first-token',
    ),
  );
});

test('one repository is refreshed, decided and saved', async (): Promise<void> => {
  const jobs: Jobs = await start([
    entry(1, 'one', { openIssues: 0, openPrs: 0 }),
    repository({ id: 'demo-1', owner: 'acme-labs', name: 'demo' }).data,
  ]);
  await jobs.connect('first-token', {});
  assert.deepEqual(unwrap(await jobs.refresh(repoId('gh-1'))), { warnings: [] });
  const saved: Repo = present(unwrap(await store.all()).data.find((repo: Repo): boolean => repo.id === 'gh-1'));
  assert.deepEqual([saved.openIssues, saved.stars, saved.decision], [12, 1, 'KEEP']);
  failsAs(await jobs.refresh(repoId('demo-1')), 'invalid', /Example data is not refreshed/);
  failsAs(await jobs.refresh(repoId('gh-9')), 'missing', /no longer in the portfolio/);
});

test('only one sync or full refresh runs at a time', async (): Promise<void> => {
  let finish = (): void => {};
  const waiting: Promise<void> = new Promise<void>((resolve: (value: void | PromiseLike<void>) => void): void => {
    finish = resolve;
  });
  const jobs: Jobs = await start([entry(1, 'one')], async (call: Call): Promise<undefined> => {
    if (call.operation === 'Owned') await waiting;
    return undefined;
  });
  await jobs.connect('first-token', {});
  const running: Promise<Answer<'sync'>> = jobs.sync();
  failsAs(await jobs.sync(), 'busy', /Another sync is running/);
  failsAs(await jobs.refreshAll(), 'busy', /Another sync is running/);
  finish();
  assert.equal(unwrap(await running).summary.refreshed, 1);
  assert.equal(unwrap(await jobs.refreshAll()).updated, 1);
});

test('an import by username needs no token, never sends the one there is, and shares the lock of a sync', async (): Promise<void> => {
  let release = (): void => {};
  const jobs: Jobs = await start([entry(1, 'one')], (call: Call): Promise<Response | undefined> | undefined =>
    call.operation === 'Owned'
      ? new Promise((resolve: (reply: Reply) => void): void => {
          release = (): void => resolve(undefined);
        })
      : undefined,
  );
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
  assert.deepEqual(unwrap(await jobs.importPublic('example')), nothing);
  await jobs.connect('first-token', {});
  const running: Promise<Answer<'sync'>> = jobs.sync();
  failsAs(await jobs.importPublic('example'), 'busy', /Another sync/);
  while (!calls.some((call: Call): boolean => call.operation === 'Owned')) await new Promise(setImmediate);
  release();
  unwrap(await running);
  calls = [];
  assert.deepEqual(unwrap(await jobs.importPublic('example')), nothing);
  assert.deepEqual(
    calls.map((call: Call): string[] => [new URL(call.url).pathname, call.authorization]),
    [['/users/example/repos', '']],
  );
});

test('the download history needs no token and saves nothing', async (): Promise<void> => {
  const named: Repo = entry(1, 'one', { registry: 'npm', packageName: 'one' });
  if (named.registry === 'none') assert.fail('It has a package.');
  const jobs: Jobs = await start([named]);
  const before: readonly Repo[] = unwrap(await store.all()).data;
  // The stub's registries answer 404.
  assert.equal(unwrap(await jobs.history(named.registry, named.packageName)), null);
  assert.deepEqual(calls.map((call: Call): string => new URL(call.url).hostname).sort(), [
    'api.npmjs.org',
    'registry.npmjs.org',
  ]);
  assert.ok(calls.every((call: Call): boolean => !call.authorization));
  assert.deepEqual(unwrap(await store.all()).data, before);
});

test('when issues and PRs were opened is read for one repository, and nothing is saved', async (): Promise<void> => {
  const jobs: Jobs = await start([entry(1, 'one')], (call: Call): Response | undefined =>
    /Opened$/.test(call.operation)
      ? response({ data: { repository: { fullDatabaseId: '1', page: list([]) } } })
      : undefined,
  );
  await jobs.connect('first-token', {});
  const before: readonly Repo[] = unwrap(await store.all()).data;
  assert.deepEqual(unwrap(await jobs.opened(repoId('gh-1'), 'issues')), { weeks: [], cut: false });
  assert.deepEqual(unwrap(await jobs.opened(repoId('gh-1'), 'pulls')), { weeks: [], cut: false });
  assert.deepEqual(
    calls.slice(1).map((call: Call): string => call.operation + ' ' + call.name),
    ['IssuesOpened one', 'PullsOpened one'],
  );
  assert.deepEqual(unwrap(await store.all()).data, before);
  failsAs(await jobs.opened(repoId('gh-9'), 'issues'), 'missing', /no longer in the portfolio/);
});

test('a full refresh reads what is available, decides at the end and stops at a rate limit', async (): Promise<void> => {
  const names: string[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const repos: Repo[] = [
    ...names.map((name: string, index: number): Repo => entry(index + 1, name, { decision: null, decisionSource: '' })),
    entry(20, 'gone', { unavailable: true }),
  ];
  let limited: boolean = false;
  const jobs: Jobs = await start(repos, (call: Call): Response | undefined =>
    limited && call.name === 'c' ? response({}, 429) : undefined,
  );
  await jobs.connect('first-token', {});
  const ids: string[] = names.map((_: string, index: number): string => 'gh-' + (index + 1));
  assert.deepEqual(unwrap(await jobs.refreshAll()), {
    total: 8,
    updated: 8,
    warned: 0,
    rateLimited: false,
    asked: ids,
    failed: [],
    reason: '',
  });
  assert.ok(
    unwrap(await store.all()).data.every((repo: Repo): boolean => repo.unavailable || repo.decision === 'FOCUS'),
  );
  limited = true;
  calls = [];
  const result: RefreshAllResult = unwrap(await jobs.refreshAll());
  assert.deepEqual([result.rateLimited, result.warned], [true, 1]);
  const read: string[] = calls
    .filter((call: Call): boolean => call.operation === 'Metrics')
    .map((call: Call): string => call.name);
  assert.ok(read.length <= 5, 'three at a time, so at most two others were on their way');
  assert.deepEqual(
    result.failed,
    ids.filter((_: string, index: number): boolean => names[index] === 'c' || !read.includes(present(names[index]))),
    'what was not read any more counts as failed',
  );
  assert.equal(result.reason, 'GitHub’s rate limit stopped the refresh.');
});

test('a refresh names what failed, and can be repeated for only these', async (): Promise<void> => {
  let broken: string = 'b';
  const jobs: Jobs = await start(
    [entry(1, 'a'), entry(2, 'b'), entry(3, 'c'), entry(4, 'gone', { unavailable: true })],
    (call: Call): Response | undefined => (call.name === broken ? response({}, 500) : undefined),
  );
  await jobs.connect('first-token', {});
  const first: RefreshAllResult = unwrap(await jobs.refreshAll());
  assert.deepEqual([first.asked, first.failed], [['gh-1', 'gh-2', 'gh-3'], ['gh-2']]);
  assert.match(first.reason, /^GitHub: /);
  broken = '';
  calls = [];
  const second: RefreshAllResult = unwrap(await jobs.refreshAll(first.failed));
  assert.deepEqual(
    [second.total, second.updated, second.asked, second.failed, second.reason],
    [1, 1, ['gh-2'], [], ''],
  );
  assert.deepEqual(
    calls.filter((call: Call): boolean => call.operation === 'Metrics').map((call: Call): string => call.name),
    ['b'],
  );
  assert.deepEqual(
    unwrap(await jobs.refreshAll([repoId('gh-4')])).asked,
    ['gh-4'],
    'also one that a full refresh leaves out',
  );
  assert.deepEqual(unwrap(await jobs.refreshAll([repoId('gh-9')])).total, 0);
});

test('a refresh of named repositories asks again for a missing package, a full one does not', async (): Promise<void> => {
  const jobs: Jobs = await start([entry(1, 'one')]);
  await jobs.connect('first-token', {});
  const registry = async (ids?: RepoId[]): Promise<number> => {
    calls = [];
    await jobs.refreshAll(ids);
    return calls.filter((call: Call): boolean => call.url.startsWith('https://registry.npmjs.org/')).length;
  };
  assert.deepEqual([await registry(), await registry(), await registry([repoId('gh-1')])], [1, 0, 1]);
});

test('an id from before a sync still finds its repository, which is read and decided', async (): Promise<void> => {
  const jobs: Jobs = await start([entry(1, 'one', { decision: null, decisionSource: '' }), entry(2, 'two')]);
  await jobs.connect('first-token', {});
  assert.deepEqual(unwrap(await jobs.refreshAll([repoId('example/one')])).asked, ['gh-1']);
  assert.deepEqual(
    unwrap(await store.all()).data.map((repo: Repo): (string | null)[] => [repo.id, repo.decision]),
    [
      ['gh-1', 'FOCUS'],
      ['gh-2', 'KEEP'],
    ],
  );
});

test('a sync and a full refresh report their steps in order and count to the total', async (): Promise<void> => {
  const present: Repo[] = [entry(1, 'one'), entry(2, 'two')];
  const jobs: Jobs = await start(present, (call: Call): Response | undefined =>
    call.operation === 'Lookup'
      ? response({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: '' }] })
      : undefined,
  );
  unwrap(await store.update(changed((repos: readonly Repo[]): Fields[] => [...repos, entry(3, 'gone')])));
  await jobs.connect('first-token', {});
  assert.deepEqual(reports, []);
  await jobs.sync();
  const metrics: string[] = [
    'Reading metrics 0/2',
    'Reading metrics 1/2',
    'Reading metrics 2/2',
    'Updating decisions 0/0',
  ];
  const missing: string = 'Checking repositories that are not on the list ';
  assert.deepEqual(reports, ['Reading the list of repositories 0/0', missing + '0/1', missing + '1/1', ...metrics]);
  reports = [];
  await jobs.refreshAll();
  assert.deepEqual(reports, metrics);
  // Nothing to look up and, since the metrics are fresh, nothing to read.
  reports = [];
  await jobs.sync();
  assert.deepEqual(reports, ['Reading the list of repositories 0/0', 'Updating decisions 0/0']);
});

test('a rate limit ends the count early', async (): Promise<void> => {
  const repos: Repo[] = Array.from(
    { length: 9 },
    (_: undefined, index: number): Repo => entry(index + 1, 'repo-' + index),
  );
  const jobs: Jobs = await start(repos, (call: Call): Response | undefined =>
    call.operation === 'Metrics' ? response({}, 429) : undefined,
  );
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

test('the token is in no saved record, no message and no registry request', async (): Promise<void> => {
  const heard: JsonValue[] = [];
  const channel: BroadcastChannel = new BroadcastChannel('repoatlas');
  channel.onmessage = ({ data }: MessageEvent<JsonValue>): number => heard.push(data);
  let broken: boolean = false;
  const jobs: Jobs = await start([entry(1, 'one'), entry(2, 'two')], (call: Call): Response | undefined =>
    broken && call.operation === 'Metrics' ? response({ message: 'No.' }, call.name === 'one' ? 500 : 403) : undefined,
  );
  await jobs.connect('first-token', { security: true, ci: true });
  const answers: Answer<JobName>[] = [await jobs.sync(), await jobs.refresh(repoId('gh-1')), await jobs.refreshAll()];
  broken = true;
  const failed: Answer<'refreshAll'> = await jobs.refreshAll();
  answers.push(failed, await jobs.refresh(repoId('gh-1')), await jobs.connect('wrong-token', {}));
  await new Promise<void>((resolve: () => void): NodeJS.Timeout => setTimeout(resolve, 20));
  channel.close();
  assert.ok(heard.length > 0);
  assert.equal(unwrap(failed).failed.length, 2);
  const missing: string[] = unwrap(await store.missing.keys());
  assert.ok(missing.length > 0);
  const saved: (string[] | readonly Repo[])[] = [
    unwrap(await store.all()).data,
    missing,
    unwrap(await store.accounts.keys()),
  ];
  assert.doesNotMatch(JSON.stringify([heard, saved, answers, reports]), /first-token/);
  const registry: Call[] = calls.filter((call: Call): boolean => !call.url.startsWith('https://api.github.com/'));
  assert.ok(registry.length > 0);
  assert.ok(registry.every((call: Call): boolean => !call.authorization && !call.url.includes('first-token')));
});
