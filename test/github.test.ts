import test from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from 'type-fest';
import {
  createClient,
  explain,
  type ApiError,
  type Connection,
  type ImportResult,
  type OpenedKind,
  type Refreshed,
  type RefreshOptions,
  type Progress,
} from '../src/github.ts';
import type { Group, Metrics } from '../src/queries.ts';
import { ok, type Failure, type Result } from '../src/result.ts';
import type { Store } from '../src/store.ts';
import type { DatedItem, OpenedWork, Portfolio, Repo, WorkflowRun, ReleaseFile } from '../src/core.ts';
import {
  asked,
  authorization,
  failsAs,
  portfolio,
  present,
  repository,
  response,
  unwrap,
  type Asked,
  type Call,
  type Content,
  type Fields,
} from './support.ts';

interface Stub {
  fetcher: typeof fetch;
  calls: Call[];
}
// What a call of the client returned, and the requests it took.
interface RefreshRun extends Refreshed {
  calls: Call[];
}
interface OpenedRun extends OpenedWork {
  calls: Call[];
}
interface Page<Node> extends Connection<Node> {
  nodes: Node[];
}
type Item = NonNullable<NonNullable<Group<'issues'>['issues']['nodes']>[number]>;
type ReleaseNode = NonNullable<NonNullable<Group<'releases'>['releases']['nodes']>[number]>;
interface Dated extends DatedItem {
  authorAssociation: Item['authorAssociation'];
}
interface GraphqlAnswer {
  data: object | null;
  errors?: ApiError[];
}
// An entry of the public list of repositories on REST.
interface PublicRepo {
  id: number;
  name: string;
  owner: { login: string };
  archived: boolean;
  fork: boolean;
  pushed_at: string | null;
  forks_count: number;
  stargazers_count: number;
}
// A reply that is not a function is sent as it is.
type Route = [pattern: RegExp, reply: Content | ((call: Call) => Response)];

const isReply = (reply: Route[1]): reply is (call: Call) => Response => typeof reply === 'function';

// Routes are [pattern, reply]; the first match wins, so test-specific routes go before the defaults.
function stub(routes: Route[]): Stub {
  const calls: Call[] = [];
  const fetcher = async (input: string | URL | Request, options?: RequestInit): Promise<Response> => {
    const call: Call = { url: String(input), options: options ?? {} };
    calls.push(call);
    const route: Route | undefined = routes.find(([pattern]: Route): boolean => pattern.test(call.url));
    if (!route) throw Error('Unexpected request: ' + call.url);
    const [, reply]: Route = route;
    return isReply(reply) ? reply(call) : response(reply);
  };
  return { fetcher, calls };
}

const list = <Node>(nodes: Node[], totalCount: number = nodes.length, endCursor: string | null = null): Page<Node> => ({
  totalCount,
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
  nodes,
});
const meta = (extra: Partial<NonNullable<Metrics['meta']>> = {}): Metrics['meta'] => ({
  fullDatabaseId: '1',
  name: 'project',
  owner: { login: 'example' },
  isArchived: false,
  visibility: 'PUBLIC',
  isFork: false,
  isTemplate: false,
  mirrorUrl: null,
  pushedAt: '2026-12-20T00:00:00Z',
  forkCount: 0,
  description: null,
  primaryLanguage: { name: 'JavaScript' },
  licenseInfo: { spdxId: 'MIT' },
  repositoryTopics: { nodes: [{ topic: { name: 'cli' } }] },
  stargazerCount: 0,
  viewerHasStarred: false,
  watchers: { totalCount: 2 },
  parent: null,
  ...extra,
});
const history = (
  nodes: { committedDate: string; author: { name: string | null; user: { login: string } | null } | null }[],
  name: string = 'main',
): Metrics['commits'] => ({ isEmpty: false, defaultBranchRef: { name, target: { history: { nodes } } } });
const defaults = (): Metrics => ({
  meta: meta(),
  issues: { issues: list([]) },
  pulls: { pullRequests: list([]) },
  commits: history([]),
  releases: { latestRelease: null, releases: list([]) },
  files: { npm: null, composer: null },
});

// Answers GraphQL requests by operation name. A query a test does not expect fails it.
type Variables = Asked['variables'];
type Replies = Record<string, (variables: Variables) => Content>;
const graphql = (replies: Replies): Route => [
  /^https:\/\/api\.github\.com\/graphql$/,
  (call: Call): Response => {
    const { operation, variables }: Asked = asked(call);
    const reply: Replies[string] | undefined = replies[operation];
    if (!reply) throw Error('Unexpected query: ' + operation);
    return response(reply(variables));
  },
];
const metrics = (groups: Partial<Metrics> = {}, errors: ApiError[] = [], more: Replies = {}): Route =>
  graphql({
    Metrics: ({ detect }: Variables): GraphqlAnswer => {
      const { files, ...data }: Metrics = { ...defaults(), ...groups };
      return { data: detect ? { ...data, files } : data, errors };
    },
    ...more,
  });
const refresh = async (routes: Route[], fields: Fields = target, options: RefreshOptions = {}): Promise<RefreshRun> => {
  const { fetcher, calls }: Stub = stub(routes);
  return { ...unwrap(await createClient('secret', fetcher).refresh(repository(fields).data, options)), calls };
};
const target: Fields = { owner: 'example', name: 'project', registry: 'none' };
const human: Item = { authorAssociation: 'NONE', author: { __typename: 'User', login: 'someone' } };
const bot: Item = { authorAssociation: 'NONE', author: { __typename: 'Bot', login: 'dependabot' } };
const release = (
  downloads: number[],
  totalCount: number = downloads.length,
  tagName: string = 'v1',
  publishedAt: string | null = '2026-01-01T00:00:00Z',
  isPrerelease: boolean = false,
): ReleaseNode => ({
  tagName,
  publishedAt,
  isPrerelease,
  releaseAssets: { totalCount, nodes: downloads.map((downloadCount: number): ReleaseFile => ({ downloadCount })) },
});

test('refresh records repository type, watchers and fork parent in one request', async (): Promise<void> => {
  const { patch, warnings, calls }: RefreshRun = await refresh([
    metrics({
      meta: meta({
        visibility: 'INTERNAL',
        isFork: true,
        parent: { nameWithOwner: 'up/stream' },
        isTemplate: true,
        mirrorUrl: 'https://example.org/x.git',
        watchers: { totalCount: 7 },
        description: 'Text',
        forkCount: 3,
      }),
      commits: history([], 'trunk'),
    }),
  ]);
  assert.deepEqual(warnings, []);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    [patch.visibility, patch.fork, patch.forkParent, patch.template, patch.mirror],
    ['internal', true, 'up/stream', true, true],
  );
  assert.deepEqual(
    [patch.defaultBranch, patch.license, patch.topics, patch.watchers, patch.forks],
    ['trunk', 'MIT', ['cli'], 7, 3],
  );
  assert.deepEqual(
    [patch.description, patch.language, patch.lastPush, patch.archived],
    ['Text', 'JavaScript', '2026-12-20T00:00:00Z', false],
  );
  // The stored identity belongs to sync; refresh must not rename or renumber an entry.
  for (const field of ['owner', 'name', 'githubId', 'id']) assert.equal(Object.hasOwn(patch, field), false, field);
  const unlicensed: RefreshRun = await refresh([metrics({ meta: meta({ licenseInfo: { spdxId: 'NOASSERTION' } }) })]);
  assert.equal(unlicensed.patch.license, '');
});

test('issues and PRs are counted separately for people inside, people outside and bots', async (): Promise<void> => {
  const inside: Item = { ...human, authorAssociation: 'OWNER' };
  const { patch }: RefreshRun = await refresh([
    metrics({
      issues: { issues: list([human, bot, inside, inside, inside]) },
      pulls: { pullRequests: list([human, bot, bot, { ...human, authorAssociation: 'MEMBER' }]) },
    }),
  ]);
  assert.deepEqual([patch.internalIssues, patch.openIssues, patch.botIssues], [3, 1, 1]);
  assert.deepEqual([patch.internalPrs, patch.openPrs, patch.botPrs], [1, 1, 2]);
  const saved: Repo = repository({ ...target, ...patch }).data;
  assert.deepEqual([saved.internalIssues, saved.internalPrs], [3, 1]);
});

const open = async (replies: Replies, fields: Fields = {}, kind: OpenedKind = 'issues'): Promise<Result<OpenedRun>> => {
  const { fetcher, calls }: Stub = stub([graphql(replies)]);
  const run: Result<OpenedWork> = await createClient('secret', fetcher).opened(
    repository({ ...target, ...fields }).data,
    kind,
    Date.parse('2026-12-30T12:00:00Z'),
  );
  return run.ok ? ok({ ...run.value, calls }) : run;
};
const opened = async (...args: Parameters<typeof open>): Promise<OpenedRun> => unwrap(await open(...args));
const dated = (createdAt: string, item: Item = human): Dated => ({ createdAt, ...item });
const openedPage = (
  nodes: (object | null)[],
  next: string | null = null,
  fullDatabaseId: string = '1',
): GraphqlAnswer => ({
  data: { repository: { fullDatabaseId, page: list(nodes, 5000, next) } },
});

test('opened issues and PRs are read newest first until the weeks are complete', async (): Promise<void> => {
  const cursors: (JsonValue | undefined)[] = [];
  const { weeks, cut, calls }: OpenedRun = await opened(
    {
      PullsOpened: ({ after }: Variables): GraphqlAnswer => {
        cursors.push(after);
        return after
          ? openedPage([dated('2025-07-01T00:00:00Z'), dated('2025-06-01T00:00:00Z')], 'p2')
          : openedPage([dated('2026-12-22T00:00:00Z', bot), dated('2026-12-21T00:00:00Z')], 'p1');
      },
    },
    { githubId: 1 },
    'pulls',
  );
  assert.deepEqual(cursors, [null, 'p1'], 'the third page has only older ones');
  assert.deepEqual([weeks.length, cut], [78, false]);
  assert.deepEqual(weeks[0], { start: '2025-06-30', internal: 0, external: 1, automated: 0 });
  assert.deepEqual(weeks.at(-1), { start: '2026-12-21', internal: 0, external: 1, automated: 1 });
  assert.ok(calls.every((call: Call): boolean => call.url === 'https://api.github.com/graphql'));
  const { query }: Asked = asked(present(calls[0]));
  assert.match(query, /orderBy: \{ field: CREATED_AT, direction: DESC \}/);
  assert.doesNotMatch(query, /states/, 'closed ones count, too');
});

test('opened issues stop at the limit of a list and say that weeks are missing', async (): Promise<void> => {
  let pages: number = 0;
  const { weeks, cut }: OpenedRun = await opened({
    IssuesOpened: (): GraphqlAnswer => {
      const day: number = 27 - pages++;
      return openedPage(
        Array.from({ length: 100 }, (): Dated => dated('2026-12-' + String(day).padStart(2, '0') + 'T00:00:00Z')),
        'i' + pages,
      );
    },
  });
  assert.equal(pages, 10);
  assert.deepEqual([weeks, cut], [[{ start: '2026-12-21', internal: 0, external: 700, automated: 0 }], true]);
});

test('opened issues of another repository, without permission or incomplete are a failure', async (): Promise<void> => {
  failsAs(
    await open({ IssuesOpened: (): GraphqlAnswer => openedPage([], null, '2') }, { githubId: 1 }),
    'other',
    /now belongs to a different repository/,
  );
  // Data next to an error can be partial, so it is not used.
  const denied = (): GraphqlAnswer => ({
    ...openedPage([dated('2026-12-22T00:00:00Z')]),
    errors: [
      { type: 'FORBIDDEN', path: ['repository', 'page'], message: 'Resource not accessible by personal access token' },
    ],
  });
  failsAs(await open({ IssuesOpened: denied }), 'refused', /the token has no Issues read permission/);
  failsAs(
    await open({ PullsOpened: denied }, {}, 'pulls'),
    'refused',
    /the token has no Pull requests read permission/,
  );
  const incomplete: (() => GraphqlAnswer)[] = [
    (): GraphqlAnswer => openedPage([null]),
    (): GraphqlAnswer => ({
      data: { repository: { fullDatabaseId: '1', page: { ...list([], 5000), nodes: null } } },
    }),
    (): GraphqlAnswer => openedPage([], 'i1'),
  ];
  for (const answer of incomplete) failsAs(await open({ IssuesOpened: answer }), 'invalid', /incomplete list/);
  const { fetcher, calls }: Stub = stub([]);
  failsAs(
    await createClient('', fetcher).opened(repository(target).data, 'issues'),
    'disconnected',
    /Connect a GitHub token/,
  );
  assert.equal(calls.length, 0);
});

test('activity dates come from default-branch commits and only an empty repository leaves them empty', async (): Promise<void> => {
  const { patch }: RefreshRun = await refresh([
    metrics({
      commits: history([
        { committedDate: '2026-12-20T00:00:00Z', author: { name: 'renovate[bot]', user: { login: 'renovate[bot]' } } },
        { committedDate: '2026-10-28T00:00:00Z', author: { name: 'Example', user: { login: 'example' } } },
      ]),
    }),
  ]);
  assert.deepEqual([patch.lastChange, patch.lastCommit], ['2026-12-20T00:00:00Z', '2026-10-28T00:00:00Z']);
  const empty: RefreshRun = await refresh([metrics({ commits: { isEmpty: true, defaultBranchRef: null } })]);
  assert.deepEqual(empty.warnings, []);
  assert.deepEqual([empty.patch.lastChange, empty.patch.lastCommit], ['', '']);
  assert.equal(Object.hasOwn(empty.patch, 'defaultBranch'), false);
  const hidden: RefreshRun = await refresh([metrics({ commits: { isEmpty: false, defaultBranchRef: null } })]);
  assert.match(present(hidden.warnings[0]), /^Activity: the default branch could not be read/);
  assert.equal(Object.hasOwn(hidden.patch, 'lastCommit'), false);
});

test('stars and your own star come from the same answer for any number of stars', async (): Promise<void> => {
  for (const [stargazerCount, viewerHasStarred] of [
    [0, false],
    [2, true],
    [150, true],
  ] as const) {
    const { patch }: RefreshRun = await refresh([metrics({ meta: meta({ stargazerCount, viewerHasStarred }) })]);
    assert.deepEqual([patch.stars, patch.ownerStarred], [stargazerCount, viewerHasStarred]);
  }
});

test('the latest release, its age in commits and all downloads are recorded', async (): Promise<void> => {
  const latest: Group<'releases'>['latestRelease'] = {
    tagName: 'v2',
    publishedAt: '2026-01-01T00:00:00Z',
    tag: { compare: { aheadBy: 4 } },
  };
  const { patch, warnings }: RefreshRun = await refresh([
    metrics({
      releases: {
        latestRelease: latest,
        releases: list([
          release([2], 1, 'v2'),
          release([7, 1], 2, 'v1-rc', '2025-01-01T00:00:00Z', true),
          release([], 0, 'draft', null),
        ]),
      },
    }),
  ]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [patch.lastRelease, patch.lastReleaseDate, patch.commitsSinceRelease, patch.releaseDownloads],
    ['v2', '2026-01-01T00:00:00Z', 4, 10],
  );
  assert.deepEqual(repository({ ...target, ...patch }).data.releases, [
    { tag: 'v2', date: '2026-01-01T00:00:00Z', prerelease: false, downloads: 2 },
    { tag: 'v1-rc', date: '2025-01-01T00:00:00Z', prerelease: true, downloads: 8 },
  ]);
  const none: RefreshRun = await refresh([metrics()]);
  assert.deepEqual(
    [none.patch.lastRelease, none.patch.commitsSinceRelease, none.patch.releaseDownloads],
    ['', null, 0],
  );
  const untagged: RefreshRun = await refresh([
    metrics({ releases: { latestRelease: { ...latest, tag: null }, releases: list([release([1])]) } }),
  ]);
  assert.deepEqual([untagged.patch.lastRelease, untagged.patch.commitsSinceRelease], ['v2', null]);
  const large: RefreshRun = await refresh([
    metrics({ releases: { latestRelease: latest, releases: list([release([1], 101)]) } }),
  ]);
  assert.match(present(large.warnings[0]), /^Releases: .*more than 100 assets/);
  assert.equal(Object.hasOwn(large.patch, 'releaseDownloads'), false);
});

test('every page of a list is read before it becomes a count', async (): Promise<void> => {
  const cursors: (JsonValue | undefined)[] = [];
  const follow =
    (nodes: object[], next: string | null = null): ((variables: Variables) => GraphqlAnswer) =>
    ({ after }: Variables): GraphqlAnswer => {
      cursors.push(after);
      return { data: { repository: { page: list(nodes, 3, next) } } };
    };
  const { patch, warnings }: RefreshRun = await refresh([
    metrics(
      {
        issues: { issues: list([human], 3, 'i1') },
        pulls: { pullRequests: list([bot], 3, 'p1') },
        releases: { latestRelease: null, releases: list([release([1])], 3, 'r1') },
      },
      [],
      {
        Issues: ({ after }: Variables): GraphqlAnswer => ({
          data: { repository: { page: after === 'i1' ? list([human], 3, 'i2') : list([bot], 3) } },
        }),
        Pulls: follow([human, bot]),
        Releases: follow([release([5]), release([6])]),
      },
    ),
  ]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [patch.openIssues, patch.botIssues, patch.openPrs, patch.botPrs, patch.releaseDownloads],
    [2, 1, 1, 2, 12],
  );
  assert.deepEqual(cursors.sort(), ['p1', 'r1']);
});

test('lists that are too long or incomplete keep the previous count', async (): Promise<void> => {
  const cases: [Metrics['issues'], Replies, RegExp, number][] = [
    // Over the limit is known from the first answer, so no further page is requested.
    [{ issues: list([human], 1001, 'next') }, {}, /1,000/, 1],
    [
      { issues: list([human], 2, 'next') },
      {
        Issues: (): GraphqlAnswer => ({
          data: { repository: null },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['repository', 'page'],
              message: 'Resource not accessible by personal access token',
            },
          ],
        }),
      },
      /no Issues read permission/,
      2,
    ],
    [
      { issues: list([human], 2, 'next') },
      { Issues: (): GraphqlAnswer => ({ data: { repository: { page: list([], 2, 'same') } } }) },
      /incomplete list/,
      2,
    ],
    [{ issues: { ...list([]), totalCount: 1, nodes: [null] } }, {}, /incomplete list/, 1],
    [{ issues: { ...list([]), totalCount: 1, nodes: null } }, {}, /incomplete list/, 1],
  ];
  for (const [issues, more, message, requests] of cases) {
    const { patch, warnings, calls }: RefreshRun = await refresh([
      metrics({ issues, pulls: { pullRequests: list([human]) } }, [], more),
    ]);
    assert.equal(warnings.length, 1);
    assert.match(present(warnings[0]), message);
    assert.equal(Object.hasOwn(patch, 'openIssues'), false);
    assert.equal(patch.openPrs, 1);
    assert.equal(calls.length, requests);
  }
});

test('one missing permission leaves every other group intact and is named in the warning', async (): Promise<void> => {
  type Expected = readonly [key: keyof Metrics, field: string, permission: string, fields: (keyof Repo)[]];
  const groups: Expected[] = [
    ['meta', 'watchers', 'Metadata', ['stars', 'ownerStarred', 'visibility', 'watchers']],
    ['issues', 'issues', 'Issues', ['openIssues', 'internalIssues', 'botIssues']],
    ['pulls', 'pullRequests', 'Pull requests', ['openPrs', 'internalPrs', 'botPrs']],
    ['commits', 'defaultBranchRef', 'Contents', ['lastCommit', 'lastChange', 'defaultBranch']],
    ['releases', 'releases', 'Contents', ['lastRelease', 'releaseDownloads', 'releases', 'commitsSinceRelease']],
    ['files', 'npm', 'Contents', []],
  ];
  for (const [key, field, permission, fields] of groups) {
    const { patch, warnings }: RefreshRun = await refresh([
      metrics({ [key]: null }, [
        { type: 'FORBIDDEN', path: [key, field], message: 'Resource not accessible by personal access token' },
      ]),
    ]);
    assert.equal(warnings.length, 1, key);
    assert.match(present(warnings[0]), new RegExp('no ' + permission + ' read permission'));
    for (const other of groups)
      for (const name of other[3]) assert.equal(Object.hasOwn(patch, name), other[0] !== key, key + ' / ' + name);
    assert.ok(fields.every((name: keyof Repo): boolean => !Object.hasOwn(patch, name)));
  }
});

test('partial data next to an error in the same group is not used', async (): Promise<void> => {
  const { patch, warnings }: RefreshRun = await refresh([
    metrics({ releases: { latestRelease: null, releases: list([release([5])]) } }, [
      {
        type: 'RESOURCE_LIMITS_EXCEEDED',
        path: ['releases', 'releases', 'nodes', 3],
        message: 'Resource limits for this query exceeded.',
      },
    ]),
  ]);
  assert.equal(warnings.length, 1);
  assert.match(present(warnings[0]), /^Releases: .*too many resources/);
  assert.equal(Object.hasOwn(patch, 'releaseDownloads'), false);
  assert.equal(patch.openIssues, 0);
});

test('a missing repository, a reused name and a failed request write nothing', async (): Promise<void> => {
  const missing: RefreshRun = await refresh([
    graphql({
      Metrics: (): GraphqlAnswer => ({
        data: Object.fromEntries(Object.keys(defaults()).map((key: string): [string, null] => [key, null])),
        errors: Object.keys(defaults()).map(
          (key: string): ApiError => ({
            type: 'NOT_FOUND',
            path: [key],
            message: 'Could not resolve to a Repository',
          }),
        ),
      }),
    }),
  ]);
  assert.deepEqual(missing.patch, {});
  assert.deepEqual(missing.warnings, ['GitHub: Repository not found or read access denied.']);
  const reused: RefreshRun = await refresh([metrics()], { ...target, githubId: 2 });
  assert.deepEqual(reused.patch, {});
  assert.match(reused.warnings.join(), /belongs to a different repository/);
  assert.equal((await refresh([metrics()], { ...target, githubId: 1 })).warnings.length, 0);
  const limited: RefreshRun = await refresh([[/graphql$/, (): Response => response({}, 429)]]);
  assert.deepEqual([limited.patch, limited.rateLimited, limited.warnings.length], [{}, true, 1]);
  const { fetcher, calls }: Stub = stub([]);
  failsAs(await createClient('', fetcher).refresh(repository(target).data), 'disconnected', /Connect a GitHub token/);
  assert.equal(calls.length, 0);
});

test('CI status is read only when enabled and a forbidden response then warns', async (): Promise<void> => {
  const runs: { workflow_runs: WorkflowRun[] } = {
    workflow_runs: [{ workflow_id: 1, status: 'completed', conclusion: 'failure', event: 'push' }],
  };
  const { patch, calls }: RefreshRun = await refresh(
    [[/\/actions\/runs\?/, runs], metrics({ commits: history([], 'release/v2') })],
    target,
    { ci: true },
  );
  assert.equal(patch.ciStatus, 'failing');
  assert.ok(Number.isFinite(Date.parse(present(patch.ciRefreshed))));
  assert.ok(
    calls.some((call: Call): boolean =>
      call.url.includes('/actions/runs?branch=release%2Fv2&exclude_pull_requests=true&per_page=50'),
    ),
  );
  const off: RefreshRun = await refresh([metrics()]);
  assert.equal(Object.hasOwn(off.patch, 'ciStatus'), false);
  assert.ok(!off.calls.some((call: Call): boolean => call.url.includes('/actions/')));
  const forbidden: RefreshRun = await refresh(
    [[/\/actions\/runs\?/, (): Response => response({}, 403)], metrics()],
    target,
    { ci: true },
  );
  assert.equal(forbidden.warnings.length, 1);
  assert.match(present(forbidden.warnings[0]), /^CI:/);
});

// Like GitHub, refuses a page number: https://docs.github.com/rest/dependabot/alerts
const alerts = (reply: (call: Call) => Response): Route => [
  /\/dependabot\/alerts\?/,
  (call: Call): Response =>
    new URL(call.url).searchParams.has('page')
      ? response({ message: 'Pagination using the `page` parameter is not supported.' }, 400)
      : reply(call),
];
const next = (url: string): Record<string, string> => ({
  Link: '<https://api.github.com/repositories/1/dependabot/alerts?before=x>; rel="prev", <' + url + '>; rel="next"',
});

test('Dependabot alerts are counted across cursor pages when enabled', async (): Promise<void> => {
  const { patch, warnings, calls }: RefreshRun = await refresh(
    [
      alerts(
        (call: Call): Response =>
          call.url.includes('after=CURSOR')
            ? response([{ security_vulnerability: { severity: 'critical' } }])
            : response(
                [{ security_advisory: { severity: 'high' } }, { security_advisory: { severity: 'low' } }, {}],
                200,
                next('https://api.github.com/repositories/1/dependabot/alerts?state=open&per_page=100&after=CURSOR'),
              ),
      ),
      metrics(),
    ],
    target,
    { security: true },
  );
  assert.deepEqual(warnings, []);
  assert.deepEqual([patch.dependabotOpen, patch.severeAlerts], [4, 2]);
  assert.ok(Number.isFinite(Date.parse(present(patch.securityRefreshed))));
  assert.equal(calls.filter((call: Call): boolean => call.url.includes('/dependabot/')).length, 2);
  const off: RefreshRun = await refresh([metrics()]);
  assert.equal(Object.hasOwn(off.patch, 'dependabotOpen'), false);
  const archived: RefreshRun = await refresh([metrics({ meta: meta({ isArchived: true }) })], target, {
    security: true,
  });
  assert.deepEqual(archived.warnings, []);
});

test('Dependabot pages on another host are refused and endless pages are not counted', async (): Promise<void> => {
  const foreign: RefreshRun = await refresh(
    [alerts((): Response => response([{}], 200, next('https://evil.example/alerts?after=x'))), metrics()],
    target,
    { security: true },
  );
  assert.match(foreign.warnings.join(), /^Dependabot: .*unexpected address/);
  assert.ok(foreign.calls.every((call: Call): boolean => call.url.startsWith('https://api.github.com/')));
  assert.equal(Object.hasOwn(foreign.patch, 'dependabotOpen'), false);
  const endless: RefreshRun = await refresh(
    [
      alerts(
        (): Response => response([{}], 200, next('https://api.github.com/repositories/1/dependabot/alerts?after=x')),
      ),
      metrics(),
    ],
    target,
    { security: true },
  );
  assert.match(endless.warnings.join(), /^Dependabot: More than 1,000/);
  assert.equal(endless.calls.filter((call: Call): boolean => call.url.includes('/dependabot/')).length, 10);
});

test('a refused optional check keeps its previous values and says why', async (): Promise<void> => {
  const denied: { message: string } = { message: 'Resource not accessible by personal access token' };
  const cases: [Route, object, RegExp][] = [
    [
      alerts((): Response => response(denied, 403)),
      { security: true },
      /^Dependabot: the token has no Dependabot alerts read permission\.$/,
    ],
    [
      alerts((): Response => response({ message: 'Dependabot alerts are disabled for this repository.' }, 403)),
      { security: true },
      /^Dependabot: Dependabot alerts are disabled/,
    ],
    [
      [/\/actions\/runs\?/, (): Response => response(denied, 403)],
      { ci: true },
      /^CI: the token has no Actions read permission\.$/,
    ],
  ];
  for (const [route, options, message] of cases) {
    const { patch, warnings, rateLimited }: RefreshRun = await refresh(
      [route, metrics({ meta: meta({ visibility: 'PRIVATE' }) })],
      target,
      options,
    );
    assert.equal(warnings.length, 1);
    assert.match(present(warnings[0]), message);
    assert.equal(rateLimited, false);
    assert.equal(patch.visibility, 'private');
    assert.equal(patch.openIssues, 0);
    for (const field of ['dependabotOpen', 'severeAlerts', 'securityRefreshed', 'ciStatus', 'ciRefreshed'])
      assert.equal(Object.hasOwn(patch, field), false);
  }
});

test('an answer in another form than GitHub promises fails only its group and says so', async (): Promise<void> => {
  const text = (): Response => new Response('<html>not json</html>');
  const runs = (reply: Route[1]): [Route, RefreshOptions, string] => [[/\/actions\/runs\?/, reply], { ci: true }, 'CI'];
  const dependabot = (reply: () => Response): [Route, RefreshOptions, string] => [
    alerts(reply),
    { security: true },
    'Dependabot',
  ];
  for (const [route, options, group] of [
    runs(null),
    runs([]),
    runs({ workflow_runs: 'none' }),
    runs({ workflow_runs: [null] }),
    runs({ workflow_runs: [{ workflow_id: 'one', status: 'completed', conclusion: 'success', event: 'push' }] }),
    runs(text),
    dependabot((): Response => response({})),
    dependabot((): Response => response([null])),
    dependabot((): Response => response(['high'])),
    dependabot(text),
  ]) {
    const { patch, warnings }: RefreshRun = await refresh([route, metrics()], target, options);
    assert.deepEqual(warnings, [group + ': GitHub returned an unexpected response.'], JSON.stringify(route[1]));
    assert.equal(patch.openIssues, 0);
    for (const field of ['ciStatus', 'dependabotOpen']) assert.equal(Object.hasOwn(patch, field), false);
  }
  for (const errors of [[null], ['text'], [{ type: 'FORBIDDEN' }]]) {
    const { patch, warnings }: RefreshRun = await refresh([
      graphql({ Metrics: (): object => ({ data: null, errors }) }),
    ]);
    assert.deepEqual([patch, warnings], [{}, ['GitHub: GitHub returned an unexpected response.']]);
  }
});

const file = (content: Content): { text: string } => ({
  text: typeof content === 'string' ? content : JSON.stringify(content),
});
const npmFile: ReturnType<typeof file> = file({ name: '@example/project' });
const composerFile: ReturnType<typeof file> = file({ name: 'example/project' });
const npmRoutes = (latest: object = {}, downloads: number = 321): Route[] => [
  [
    /^https:\/\/registry\.npmjs\.org\/%40example%2Fproject\/latest$/,
    {
      name: '@example/project',
      version: '1.2.0',
      repository: { type: 'git', url: 'git+https://github.com/example/project.git' },
      ...latest,
    },
  ],
  [/^https:\/\/api\.npmjs\.org\/downloads\/point\/last-month\/%40example%2Fproject$/, { downloads }],
  [
    /^https:\/\/api\.deps\.dev\/v3alpha\/systems\/npm\/packages\/%40example%2Fproject\/versions\/1\.2\.0:dependents$/,
    { dependentCount: 9, directDependentCount: 4 },
  ],
];
const packagistRoutes = (pkg: object = {}): Route[] => [
  [
    /^https:\/\/packagist\.org\/packages\/example\/project\.json$/,
    {
      package: {
        repository: 'https://github.com/example/project',
        downloads: { total: 900, monthly: 55, daily: 2 },
        dependents: 6,
        abandoned: false,
        ...pkg,
      },
    },
  ],
];

test('detects a verified npm package and reads its metrics', async (): Promise<void> => {
  const { patch, warnings }: RefreshRun = await refresh([
    ...npmRoutes(),
    metrics({ files: { npm: npmFile, composer: null } }),
  ]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [patch.registry, patch.packageName, patch.registryDownloads, patch.registryDependents],
    ['npm', '@example/project', 321, 4],
  );
  assert.deepEqual([patch.packageDeprecated, patch.packageDeprecationNote], [false, '']);
});

test('detection rejects packages of other repositories, private manifests, invalid JSON and unpublished names', async (): Promise<void> => {
  const cases: [Route[], NonNullable<Metrics['files']>['npm']][] = [
    [npmRoutes({ repository: 'https://github.com/someone-else/project' }), npmFile],
    [npmRoutes(), file({ name: '@example/project', private: true })],
    [npmRoutes(), file('{not json')],
    [npmRoutes(), { text: null }],
    [npmRoutes(), {}],
    [[[/registry\.npmjs\.org/, (): Response => response({}, 404)]], npmFile],
  ];
  for (const [routes, npm] of cases) {
    const { patch, warnings }: RefreshRun = await refresh([...routes, metrics({ files: { npm, composer: null } })]);
    assert.deepEqual(warnings, []);
    assert.equal(Object.hasOwn(patch, 'registry'), false);
  }
});

test('detects a verified Packagist package with its abandonment state', async (): Promise<void> => {
  const files: Route = metrics({ files: { npm: null, composer: composerFile } });
  const { patch, warnings }: RefreshRun = await refresh([...packagistRoutes({ abandoned: 'example/other' }), files]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [patch.registry, patch.packageName, patch.registryDownloads, patch.registryDependents],
    ['packagist', 'example/project', 55, 6],
  );
  assert.deepEqual([patch.packageDeprecated, patch.packageDeprecationNote], [true, 'example/other']);
  const active: RefreshRun = await refresh([...packagistRoutes(), files]);
  assert.deepEqual([active.patch.packageDeprecated, active.patch.packageDeprecationNote], [false, '']);
  const abandoned: RefreshRun = await refresh([...packagistRoutes({ abandoned: true }), files]);
  assert.deepEqual([abandoned.patch.packageDeprecated, abandoned.patch.packageDeprecationNote], [true, '']);
});

test('when both registries verify, more downloads win and npm wins a tie', async (): Promise<void> => {
  const both = (npmDownloads: number, monthly: number): Route[] => [
    ...npmRoutes({}, npmDownloads),
    ...packagistRoutes({ downloads: { monthly } }),
    metrics({ files: { npm: npmFile, composer: composerFile } }),
  ];
  assert.equal((await refresh(both(100, 200))).patch.registry, 'packagist');
  assert.equal((await refresh(both(100, 100))).patch.registry, 'npm');
});

test('a registry set by the owner is read without detection, and deps.dev failures keep the previous count', async (): Promise<void> => {
  const owned: Fields = {
    owner: 'example',
    name: 'project',
    registry: 'npm',
    packageName: '@example/project',
    registryDependents: 8,
  };
  const { patch, calls }: RefreshRun = await refresh([...npmRoutes({ deprecated: 'Use other-pkg' }), metrics()], owned);
  assert.equal(asked(present(calls[0])).variables.detect, false);
  assert.deepEqual([patch.packageDeprecated, patch.packageDeprecationNote], [true, 'Use other-pkg']);
  assert.equal((await refresh([...npmRoutes({ deprecated: '' }), metrics()], owned)).patch.packageDeprecated, false);
  const result: RefreshRun = await refresh(
    [[/api\.deps\.dev/, (): Response => response({}, 500)], ...npmRoutes(), metrics()],
    owned,
  );
  assert.equal(result.patch.registryDownloads, 321);
  assert.equal(Object.hasOwn(result.patch, 'registryDependents'), false);
  assert.equal(result.warnings.length, 1);
  assert.match(present(result.warnings[0]), /^deps\.dev:/);
});

const day: number = 86400000;
const hostsOf = (calls: Call[]): string[] =>
  calls
    .map((call: Call): string => new URL(call.url).host)
    .filter((host: string): boolean => host !== 'api.github.com');

test('a package that was never published is asked for once, until its owner refreshes it', async (): Promise<void> => {
  const missing: Map<string, number> = new Map();
  let published: boolean = false;
  const routes: Route[] = [
    [
      /registry\.npmjs\.org/,
      (): Response =>
        published
          ? response({ name: '@example/project', version: '1.2.0', repository: 'https://github.com/example/project' })
          : response({}, 404),
    ],
    ...npmRoutes(),
    [/packagist\.org/, (): Response => response({}, 404)],
    metrics({ files: { npm: npmFile, composer: composerFile } }),
  ];
  interface HostsRun extends Refreshed {
    hosts: string[];
  }
  const run = async (fields: Fields, options: RefreshOptions = {}): Promise<HostsRun> => {
    const { fetcher, calls }: Stub = stub(routes);
    return {
      ...unwrap(await createClient('secret', fetcher, missing).refresh(repository(fields).data, options)),
      hosts: hostsOf(calls),
    };
  };
  assert.deepEqual((await run(target)).hosts.sort(), ['packagist.org', 'registry.npmjs.org']);
  const second: HostsRun = await run(target);
  assert.deepEqual([second.hosts, second.warnings], [[], []]);
  // Named by the owner: still an error to show, but not a request.
  const named: Fields = { ...target, registry: 'npm', packageName: '@example/project' };
  const known: HostsRun = await run(named);
  assert.deepEqual([known.hosts, known.warnings], [[], ['npm: package not found.']]);
  assert.deepEqual(
    (await run({ ...named, packageName: 'another-name' })).hosts,
    ['registry.npmjs.org'],
    'another name is another address',
  );
  published = true;
  assert.deepEqual((await run(named)).hosts, [], 'not noticed by itself');
  assert.equal((await run(named, { again: true })).patch.registryDownloads, 321);
  assert.equal((await run(named)).patch.registryDownloads, 321, 'and it stays found');
});

test('a missing download or dependent count is asked for again after a week', async (): Promise<void> => {
  const owned: Fields = { ...target, registry: 'npm', packageName: '@example/project' };
  for (const host of ['api.deps.dev', 'api.npmjs.org']) {
    const missing: Map<string, number> = new Map();
    const asked = async (age?: number): Promise<boolean> => {
      if (age !== undefined) for (const address of missing.keys()) missing.set(address, Date.now() - age);
      const { fetcher, calls }: Stub = stub([
        [new RegExp(host.replaceAll('.', '\\.')), (): Response => response({}, 404)],
        ...npmRoutes(),
        metrics(),
      ]);
      unwrap(await createClient('secret', fetcher, missing).refresh(repository(owned).data));
      return hostsOf(calls).includes(host);
    };
    assert.deepEqual(
      [await asked(), await asked(), await asked(6.9 * day), await asked(7 * day), await asked()],
      [true, false, false, true, false],
      host,
    );
    assert.equal(missing.size, 1);
  }
});

test('only a 404 is remembered', async (): Promise<void> => {
  const missing: Map<string, number> = new Map();
  for (const reply of [
    (): Response => response({}, 403),
    (): Response => response({}, 429),
    (): Response => response({}, 500),
    (): never => {
      throw TypeError('Failed to fetch');
    },
  ]) {
    const { fetcher }: Stub = stub([
      [/registry\.npmjs\.org|packagist\.org/, reply],
      metrics({ files: { npm: npmFile, composer: composerFile } }),
    ]);
    const { warnings }: Refreshed = unwrap(
      await createClient('secret', fetcher, missing).refresh(repository(target).data),
    );
    assert.equal(warnings.length, 1);
  }
  assert.equal(missing.size, 0);
});

test('never sends the token, cookies or redirects to package registries', async (): Promise<void> => {
  const { calls }: RefreshRun = await refresh([
    ...npmRoutes(),
    ...packagistRoutes(),
    metrics({ files: { npm: npmFile, composer: composerFile } }),
  ]);
  const hosts: Set<string> = new Set(calls.map((call: Call): string => new URL(call.url).host));
  for (const host of ['api.github.com', 'registry.npmjs.org', 'api.npmjs.org', 'api.deps.dev', 'packagist.org'])
    assert.ok(hosts.has(host), host);
  for (const call of calls) {
    assert.equal(authorization(call), call.url.startsWith('https://api.github.com/') ? 'Bearer secret' : null);
    assert.equal(call.options.credentials, 'omit');
    assert.equal(call.options.redirect, 'error');
  }
});

interface ImportRun {
  summary: ImportResult;
  calls: Call[];
  reports: string[];
  repos: readonly Repo[];
  project: Repo;
  missing: Map<string, number>;
}
// An import by username of example's public repositories `names`. `files` holds the public files by
// '{repository}/{file}'.
async function importPublic(
  names: string[],
  files: Record<string, Content>,
  routes: Route[],
  saved: readonly Fields[] = [],
  missing: Map<string, number> = new Map(),
): Promise<ImportRun> {
  let kept: Portfolio = portfolio(...saved);
  const store: Pick<Store, 'all' | 'update'> = {
    all: async (): Promise<Result<Portfolio>> => ok(kept),
    async update(change: (current: Portfolio) => Result<Portfolio>): Promise<Result<Portfolio>> {
      const next: Result<Portfolio> = change(kept);
      if (next.ok) kept = next.value;
      return next;
    },
  };
  const reports: string[] = [];
  const { fetcher, calls }: Stub = stub([
    ...routes,
    [
      /^https:\/\/api\.github\.com\/users\/example\/repos\?/,
      names.map(
        (name: string, index: number): PublicRepo => ({
          id: index + 1,
          name,
          owner: { login: 'example' },
          archived: name.startsWith('archived'),
          fork: name.startsWith('fork'),
          pushed_at: null,
          forks_count: 0,
          stargazers_count: 0,
        }),
      ),
    ],
    [
      /^https:\/\/raw\.githubusercontent\.com\/example\/[\w-]+\/HEAD\/(package|composer)\.json$/,
      ({ url }: Call): Response => {
        const content: Content | undefined =
          files[url.slice('https://raw.githubusercontent.com/example/'.length).replace('/HEAD/', '/')];
        return content === undefined
          ? response('404: Not Found', 404)
          : content instanceof Response
            ? content.clone()
            : new Response(typeof content === 'string' ? content : JSON.stringify(content));
      },
    ],
  ]);
  const summary: ImportResult = unwrap(
    await createClient('', fetcher, missing, ({ step, done, total }: Progress): number =>
      reports.push(step + ' ' + done + '/' + total),
    ).importPublic(store, 'example'),
  );
  const repos: readonly Repo[] = kept.data;
  return {
    summary,
    calls,
    reports,
    repos,
    project: present(repos.find((repo: Repo): boolean => repo.name === 'project')),
    missing,
  };
}
const files = (calls: Call[]): string[] =>
  calls
    .filter((call: Call): boolean => call.url.startsWith('https://raw.'))
    .map((call: Call): string =>
      call.url.slice('https://raw.githubusercontent.com/example/'.length).replace('/HEAD/', '/'),
    );

test('an import by username finds npm and Packagist packages, without a token, cookies or redirects', async (): Promise<void> => {
  const npm: ImportRun = await importPublic(
    ['project', 'none'],
    { 'project/package.json': { name: '@example/project' } },
    npmRoutes({ deprecated: 'Old' }),
  );
  assert.deepEqual([npm.summary.packages, npm.summary.unchecked, npm.summary.limited], [1, 0, false]);
  assert.deepEqual(
    [
      npm.project.registry,
      npm.project.packageName,
      npm.project.registryDownloads,
      npm.project.registryDependents,
      npm.project.packageDeprecated,
    ],
    ['npm', '@example/project', 321, 4, true],
  );
  // Nothing else was read, so nothing may look as if it was.
  assert.deepEqual([npm.project.refreshed, npm.project.metricsAttemptedAt, npm.project.openIssues], ['', '', null]);
  const packagist: ImportRun = await importPublic(
    ['project'],
    { 'project/composer.json': { name: 'example/project' } },
    packagistRoutes(),
  );
  assert.deepEqual(
    [packagist.project.registry, packagist.project.packageName, packagist.project.registryDownloads],
    ['packagist', 'example/project', 55],
  );
  for (const { calls } of [npm, packagist])
    for (const call of calls)
      assert.deepEqual([authorization(call), call.options.credentials, call.options.redirect], [null, 'omit', 'error']);
  assert.deepEqual(npm.reports, [
    'Reading the list of repositories 0/0',
    'Looking for packages 0/2',
    'Looking for packages 1/2',
    'Looking for packages 2/2',
    'Updating decisions 0/0',
  ]);
});

test('an import by username accepts only packages that link back, and survives broken files', async (): Promise<void> => {
  const cases: [content: Content, routes: Route[]][] = [
    [{ name: '@example/project' }, npmRoutes({ repository: 'https://github.com/someone-else/project' })],
    [{ name: '@example/project', private: true }, []],
    ['{not json', []],
    ['', []],
    ['null', []],
    [{ name: ['x'] }, []],
    ['[1]', []],
  ];
  for (const [content, routes] of cases) {
    const { summary, project }: ImportRun = await importPublic(
      ['project'],
      { 'project/package.json': content },
      routes,
    );
    assert.deepEqual([summary.packages, summary.unchecked, project.registry], [0, 0, 'none'], JSON.stringify(content));
  }
});

test('an import by username updates the numbers of known packages and does not look for others', async (): Promise<void> => {
  const saved: Fields[] = [
    {
      owner: 'example',
      name: 'project',
      githubId: 1,
      registry: 'npm',
      packageName: '@example/project',
      registryDownloads: 5,
    },
    { owner: 'example', name: 'unnamed', githubId: 2, registry: 'npm' },
  ];
  const { summary, project, calls }: ImportRun = await importPublic(['project', 'unnamed'], {}, npmRoutes(), saved);
  // The one without a name has no known package, so only its files are read.
  assert.deepEqual(
    [summary.packages, summary.unchecked, project.registryDownloads, files(calls)],
    [0, 0, 321, ['unnamed/package.json', 'unnamed/composer.json']],
  );
  const failed: ImportRun = await importPublic(
    ['project'],
    {},
    [[/registry\.npmjs\.org/, (): Response => response({}, 500)]],
    saved,
  );
  assert.deepEqual([failed.summary.unchecked, failed.summary.limited, failed.project.registryDownloads], [1, false, 5]);
});

test('a limit stops the search for packages, keeps what was found and starts with the likeliest', async (): Promise<void> => {
  const names: string[] = ['archived-1', 'fork-1', 'project', 'a', 'b', 'c', 'd'];
  const limit: Response = response('429: Too Many Requests', 429);
  const first: ImportRun = await importPublic(
    names,
    { 'project/package.json': { name: '@example/project' }, 'c/package.json': limit },
    npmRoutes(),
  );
  assert.deepEqual([first.summary.limited, first.summary.packages, first.project.registry], [true, 1, 'npm']);
  assert.equal(first.repos.length, 7);
  const asked: Set<string | undefined> = new Set(
    files(first.calls).map((path: string): string | undefined => path.split('/')[0]),
  );
  assert.deepEqual(
    ['archived-1', 'fork-1'].filter((name: string): boolean => asked.has(name)),
    [],
  );
  assert.equal(first.summary.unchecked, 7 - (asked.size - 1));
  // The next import continues: files that were not there are not asked for again within a week.
  const second: ImportRun = await importPublic(names, {}, npmRoutes(), first.repos, first.missing);
  assert.deepEqual([second.summary.limited, second.summary.unchecked], [false, 0]);
  assert.ok(!files(second.calls).includes('a/package.json') && files(second.calls).includes('c/package.json'));
  for (const address of first.missing.keys()) first.missing.set(address, Date.now() - 7 * day);
  assert.ok(
    files((await importPublic(names, {}, npmRoutes(), first.repos, first.missing)).calls).includes('a/package.json'),
  );
});

// verify() is the smallest GraphQL request, so it drives the transport tests.
const verify = (reply: () => Response): Promise<Result<string>> =>
  createClient('secret', async (): Promise<Response> => reply()).verify();
const rejects = async (reply: () => Response, message: RegExp, kind: Failure['kind']): Promise<void> => {
  failsAs(await verify(reply), kind, message);
};

test('GraphQL requests post the query and send the token only to api.github.com', async (): Promise<void> => {
  const { fetcher, calls }: Stub = stub([
    [/^https:\/\/api\.github\.com\/graphql$/, { data: { viewer: { login: 'example' } } }],
  ]);
  assert.equal(unwrap(await createClient('secret', fetcher).verify()), 'example');
  assert.equal(calls.length, 1);
  const call: Call = present(calls[0]);
  const { url, options }: Call = call;
  assert.equal(new URL(url).origin, 'https://api.github.com');
  assert.deepEqual(
    [options.method, options.credentials, options.redirect, options.cache],
    ['POST', 'omit', 'error', 'no-store'],
  );
  assert.equal(authorization(call), 'Bearer secret');
  assert.match(asked(call).query, /viewer \{ login \}/);
});

test('rate limits are recognized in every form GitHub reports them', async (): Promise<void> => {
  await rejects((): Response => response({}, 429), /rate limit/, 'limited');
  await rejects((): Response => response({}, 403, { 'Retry-After': '60' }), /rate limits blocked/, 'limited');
  await rejects((): Response => response({}, 403, { 'X-RateLimit-Remaining': '0' }), /rate limits blocked/, 'limited');
  // GraphQL reports limits with HTTP 200.
  await rejects(
    (): Response => response({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }),
    /rate limit/,
    'limited',
  );
  await rejects((): Response => response({ errors: [{ type: 'RATE_LIMIT', message: 'x' }] }), /rate limit/, 'limited');
  await rejects(
    (): Response => response({ errors: [{ message: 'x' }] }, 200, { 'X-RateLimit-Remaining': '0' }),
    /rate limit/,
    'limited',
  );
  await rejects(
    (): Response => response({ message: 'You have exceeded a secondary rate limit.' }),
    /rate limit/,
    'limited',
  );
  // The last allowed request still succeeds, and a plain 403 is not a rate limit.
  assert.equal(
    unwrap(
      await verify(
        (): Response => response({ data: { viewer: { login: 'example' } } }, 200, { 'X-RateLimit-Remaining': '0' }),
      ),
    ),
    'example',
  );
  await rejects((): Response => response({}, 403, { 'X-RateLimit-Remaining': '10' }), /permissions/, 'other');
});

test('failed requests give a readable message', async (): Promise<void> => {
  await rejects((): Response => response({ message: 'Bad credentials' }, 401), /token is invalid/, 'other');
  for (const status of [502, 504])
    await rejects((): Response => new Response('<html>Unicorn</html>', { status }), /could not finish/, 'other');
  await rejects(
    (): Response => new Response('<html>not json</html>', { status: 200 }),
    /unexpected response/,
    'invalid',
  );
  await rejects(
    (): Response => response({ errors: [{ message: 'Something broke' }], data: null }),
    /Something broke/,
    'other',
  );
});

test('query errors name the missing permission or the reason', (): void => {
  const denied: string = 'Resource not accessible by personal access token';
  assert.equal(explain({ type: 'FORBIDDEN', message: denied }, 'Issues'), 'the token has no Issues read permission.');
  const saml: string = 'Resource protected by organization SAML enforcement.';
  assert.equal(explain({ type: 'FORBIDDEN', message: saml }, 'Issues'), saml);
  assert.match(
    explain({ type: 'RESOURCE_LIMITS_EXCEEDED', message: 'Resource limits for this query exceeded.' }, 'Contents'),
    /too many resources/,
  );
  assert.match(
    explain({ type: 'NOT_FOUND', message: 'Could not resolve' }, 'Metadata'),
    /not found or read access denied/,
  );
});
