import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, explain } from '../src/github.ts';
import type { Metrics } from '../src/queries.ts';
import { normalizeRepo, type Repo } from '../src/core.ts';

type Call = { url: string; options: RequestInit & { headers?: Record<string, string> } };
type Route = [RegExp, unknown];
const response = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers });

// Routes are [pattern, reply]; the first match wins, so test-specific routes go before the defaults.
function stub(routes: Route[]) {
  const calls: Call[] = [];
  const fetcher = async (input: unknown, options: unknown) => {
    const call = { url: String(input), options } as Call;
    calls.push(call);
    const route = routes.find(([pattern]) => pattern.test(call.url));
    if (!route) throw Error('Unexpected request: ' + call.url);
    return typeof route[1] === 'function' ? route[1](call) : response(route[1]);
  };
  return { fetcher, calls };
}

const list = <Node>(nodes: Node[], totalCount = nodes.length, endCursor: string | null = null) => ({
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
  name = 'main',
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
type Replies = Record<string, (variables: Record<string, unknown>) => unknown>;
const graphql = (replies: Replies): Route => [
  /^https:\/\/api\.github\.com\/graphql$/,
  (call: Call) => {
    const { query, variables } = JSON.parse(String(call.options.body));
    const name = /^query (\w+)/.exec(query)![1]!;
    if (!replies[name]) throw Error('Unexpected query: ' + name);
    return response(replies[name](variables));
  },
];
const metrics = (groups: Partial<Metrics> = {}, errors: object[] = [], more: Replies = {}) =>
  graphql({
    Metrics: ({ detect }) => {
      const { files, ...data } = { ...defaults(), ...groups };
      return { data: detect ? { ...data, files } : data, errors };
    },
    ...more,
  });
const refresh = async (
  routes: Route[],
  repo: Parameters<ReturnType<typeof createClient>['refresh']>[0] = target,
  options = {},
) => {
  const { fetcher, calls } = stub(routes);
  return { ...(await createClient('secret', fetcher).refresh(repo, options)), calls };
};
const target = { owner: 'example', name: 'project', registry: 'none' } as const;
const human = { authorAssociation: 'NONE', author: { __typename: 'User', login: 'someone' } } as const;
const bot = { authorAssociation: 'NONE', author: { __typename: 'Bot', login: 'dependabot' } } as const;
const release = (
  downloads: number[],
  totalCount = downloads.length,
  tagName = 'v1',
  publishedAt: string | null = '2026-01-01T00:00:00Z',
  isPrerelease = false,
) => ({
  tagName,
  publishedAt,
  isPrerelease,
  releaseAssets: { totalCount, nodes: downloads.map(downloadCount => ({ downloadCount })) },
});

test('refresh records repository type, watchers and fork parent in one request', async () => {
  const { patch, warnings, calls } = await refresh([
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
  const unlicensed = await refresh([metrics({ meta: meta({ licenseInfo: { spdxId: 'NOASSERTION' } }) })]);
  assert.equal(unlicensed.patch.license, '');
});

test('issues and PRs are counted separately for people inside, people outside and bots', async () => {
  const inside = { ...human, authorAssociation: 'OWNER' } as const;
  const { patch } = await refresh([
    metrics({
      issues: { issues: list([human, bot, inside, inside, inside]) },
      pulls: { pullRequests: list([human, bot, bot, { ...human, authorAssociation: 'MEMBER' }]) },
    }),
  ]);
  assert.deepEqual([patch.internalIssues, patch.openIssues, patch.botIssues], [3, 1, 1]);
  assert.deepEqual([patch.internalPrs, patch.openPrs, patch.botPrs], [1, 1, 2]);
  const saved = normalizeRepo({ ...target, ...patch });
  assert.deepEqual([saved.internalIssues, saved.internalPrs], [3, 1]);
});

const opened = async (replies: Replies, repo: object = {}, kind: 'issues' | 'pulls' = 'issues') => {
  const { fetcher, calls } = stub([graphql(replies)]);
  const run = createClient('secret', fetcher).opened({ ...target, ...repo }, kind, Date.parse('2026-12-30T12:00:00Z'));
  return { ...(await run), calls };
};
const dated = (createdAt: string, item: object = human) => ({ createdAt, ...item });
const openedPage = (nodes: object[], next: string | null = null, fullDatabaseId = '1') => ({
  data: { repository: { fullDatabaseId, page: list(nodes, 5000, next) } },
});

test('opened issues and PRs are read newest first until the weeks are complete', async () => {
  const cursors: unknown[] = [];
  const { weeks, cut, calls } = await opened(
    {
      PullsOpened: ({ after }) => {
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
  assert.ok(calls.every(call => call.url === 'https://api.github.com/graphql'));
  const query = JSON.parse(String(calls[0]!.options.body)).query;
  assert.match(query, /orderBy: \{ field: CREATED_AT, direction: DESC \}/);
  assert.doesNotMatch(query, /states/, 'closed ones count, too');
});

test('opened issues stop at the limit of a list and say that weeks are missing', async () => {
  let pages = 0;
  const { weeks, cut } = await opened({
    IssuesOpened: () => {
      const day = 27 - pages++;
      return openedPage(
        Array.from({ length: 100 }, () => dated('2026-12-' + String(day).padStart(2, '0') + 'T00:00:00Z')),
        'i' + pages,
      );
    },
  });
  assert.equal(pages, 10);
  assert.deepEqual([weeks, cut], [[{ start: '2026-12-21', internal: 0, external: 700, automated: 0 }], true]);
});

test('opened issues of another repository, without permission or incomplete are an error', async () => {
  await assert.rejects(
    opened({ IssuesOpened: () => openedPage([], null, '2') }, { githubId: 1 }),
    /now belongs to a different repository/,
  );
  // Data next to an error can be partial, so it is not used.
  const denied = () => ({
    ...openedPage([dated('2026-12-22T00:00:00Z')]),
    errors: [
      { type: 'FORBIDDEN', path: ['repository', 'page'], message: 'Resource not accessible by personal access token' },
    ],
  });
  await assert.rejects(opened({ IssuesOpened: denied }), /the token has no Issues read permission/);
  await assert.rejects(opened({ PullsOpened: denied }, {}, 'pulls'), /the token has no Pull requests read permission/);
  for (const nodes of [[null], null])
    await assert.rejects(opened({ IssuesOpened: () => openedPage(nodes as unknown as object[]) }), /incomplete list/);
  await assert.rejects(opened({ IssuesOpened: () => openedPage([], 'i1') }), /incomplete list/);
  const { fetcher, calls } = stub([]);
  await assert.rejects(createClient('', fetcher).opened(target, 'issues'), /Connect a GitHub token/);
  assert.equal(calls.length, 0);
});

test('activity dates come from default-branch commits and only an empty repository leaves them empty', async () => {
  const { patch } = await refresh([
    metrics({
      commits: history([
        { committedDate: '2026-12-20T00:00:00Z', author: { name: 'renovate[bot]', user: { login: 'renovate[bot]' } } },
        { committedDate: '2026-10-28T00:00:00Z', author: { name: 'Example', user: { login: 'example' } } },
      ]),
    }),
  ]);
  assert.deepEqual([patch.lastChange, patch.lastCommit], ['2026-12-20T00:00:00Z', '2026-10-28T00:00:00Z']);
  const empty = await refresh([metrics({ commits: { isEmpty: true, defaultBranchRef: null } })]);
  assert.deepEqual(empty.warnings, []);
  assert.deepEqual([empty.patch.lastChange, empty.patch.lastCommit], ['', '']);
  assert.equal(Object.hasOwn(empty.patch, 'defaultBranch'), false);
  const hidden = await refresh([metrics({ commits: { isEmpty: false, defaultBranchRef: null } })]);
  assert.match(hidden.warnings[0]!, /^Activity: the default branch could not be read/);
  assert.equal(Object.hasOwn(hidden.patch, 'lastCommit'), false);
});

test('stars and your own star come from the same answer for any number of stars', async () => {
  for (const [stargazerCount, viewerHasStarred] of [
    [0, false],
    [2, true],
    [150, true],
  ] as const) {
    const { patch } = await refresh([metrics({ meta: meta({ stargazerCount, viewerHasStarred }) })]);
    assert.deepEqual([patch.stars, patch.ownerStarred], [stargazerCount, viewerHasStarred]);
  }
});

test('the latest release, its age in commits and all downloads are recorded', async () => {
  const latest = { tagName: 'v2', publishedAt: '2026-01-01T00:00:00Z', tag: { compare: { aheadBy: 4 } } };
  const { patch, warnings } = await refresh([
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
  assert.deepEqual(normalizeRepo({ ...target, ...patch }).releases, [
    { tag: 'v2', date: '2026-01-01T00:00:00Z', prerelease: false, downloads: 2 },
    { tag: 'v1-rc', date: '2025-01-01T00:00:00Z', prerelease: true, downloads: 8 },
  ]);
  const none = await refresh([metrics()]);
  assert.deepEqual(
    [none.patch.lastRelease, none.patch.commitsSinceRelease, none.patch.releaseDownloads],
    ['', null, 0],
  );
  const untagged = await refresh([
    metrics({ releases: { latestRelease: { ...latest, tag: null }, releases: list([release([1])]) } }),
  ]);
  assert.deepEqual([untagged.patch.lastRelease, untagged.patch.commitsSinceRelease], ['v2', null]);
  const large = await refresh([metrics({ releases: { latestRelease: latest, releases: list([release([1], 101)]) } })]);
  assert.match(large.warnings[0]!, /^Releases: .*more than 100 assets/);
  assert.equal(Object.hasOwn(large.patch, 'releaseDownloads'), false);
});

test('every page of a list is read before it becomes a count', async () => {
  const cursors: unknown[] = [];
  const follow =
    (nodes: object[], next: string | null = null) =>
    ({ after }: Record<string, unknown>) => {
      cursors.push(after);
      return { data: { repository: { page: list(nodes, 3, next) } } };
    };
  const { patch, warnings } = await refresh([
    metrics(
      {
        issues: { issues: list([human], 3, 'i1') },
        pulls: { pullRequests: list([bot], 3, 'p1') },
        releases: { latestRelease: null, releases: list([release([1])], 3, 'r1') },
      },
      [],
      {
        Issues: ({ after }) => ({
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

test('lists that are too long or incomplete keep the previous count', async () => {
  const cases: [Metrics['issues'], Replies, RegExp, number][] = [
    // Over the limit is known from the first answer, so no further page is requested.
    [{ issues: list([human], 1001, 'next') }, {}, /1,000/, 1],
    [
      { issues: list([human], 2, 'next') },
      {
        Issues: () => ({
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
      { Issues: () => ({ data: { repository: { page: list([], 2, 'same') } } }) },
      /incomplete list/,
      2,
    ],
    [{ issues: { ...list([]), totalCount: 1, nodes: [null] } }, {}, /incomplete list/, 1],
    [{ issues: { ...list([]), totalCount: 1, nodes: null } }, {}, /incomplete list/, 1],
  ];
  for (const [issues, more, message, requests] of cases) {
    const { patch, warnings, calls } = await refresh([
      metrics({ issues, pulls: { pullRequests: list([human]) } }, [], more),
    ]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, message);
    assert.equal(Object.hasOwn(patch, 'openIssues'), false);
    assert.equal(patch.openPrs, 1);
    assert.equal(calls.length, requests);
  }
});

test('one missing permission leaves every other group intact and is named in the warning', async () => {
  const groups = [
    ['meta', 'watchers', 'Metadata', ['stars', 'ownerStarred', 'visibility', 'watchers']],
    ['issues', 'issues', 'Issues', ['openIssues', 'internalIssues', 'botIssues']],
    ['pulls', 'pullRequests', 'Pull requests', ['openPrs', 'internalPrs', 'botPrs']],
    ['commits', 'defaultBranchRef', 'Contents', ['lastCommit', 'lastChange', 'defaultBranch']],
    ['releases', 'releases', 'Contents', ['lastRelease', 'releaseDownloads', 'releases', 'commitsSinceRelease']],
    ['files', 'npm', 'Contents', []],
  ] as const;
  for (const [key, field, permission, fields] of groups) {
    const { patch, warnings } = await refresh([
      metrics({ [key]: null }, [
        { type: 'FORBIDDEN', path: [key, field], message: 'Resource not accessible by personal access token' },
      ]),
    ]);
    assert.equal(warnings.length, 1, key);
    assert.match(warnings[0]!, new RegExp('no ' + permission + ' read permission'));
    for (const other of groups)
      for (const name of other[3]) assert.equal(Object.hasOwn(patch, name), other[0] !== key, key + ' / ' + name);
    assert.ok(fields.every(name => !Object.hasOwn(patch, name)));
  }
});

test('partial data next to an error in the same group is not used', async () => {
  const { patch, warnings } = await refresh([
    metrics({ releases: { latestRelease: null, releases: list([release([5])]) } }, [
      {
        type: 'RESOURCE_LIMITS_EXCEEDED',
        path: ['releases', 'releases', 'nodes', 3],
        message: 'Resource limits for this query exceeded.',
      },
    ]),
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /^Releases: .*too many resources/);
  assert.equal(Object.hasOwn(patch, 'releaseDownloads'), false);
  assert.equal(patch.openIssues, 0);
});

test('a missing repository, a reused name and a failed request write nothing', async () => {
  const missing = await refresh([
    graphql({
      Metrics: () => ({
        data: Object.fromEntries(Object.keys(defaults()).map(key => [key, null])),
        errors: Object.keys(defaults()).map(key => ({
          type: 'NOT_FOUND',
          path: [key],
          message: 'Could not resolve to a Repository',
        })),
      }),
    }),
  ]);
  assert.deepEqual(missing.patch, {});
  assert.deepEqual(missing.warnings, ['GitHub: Repository not found or read access denied.']);
  const reused = await refresh([metrics()], { ...target, githubId: 2 });
  assert.deepEqual(reused.patch, {});
  assert.match(reused.warnings.join(), /belongs to a different repository/);
  assert.equal((await refresh([metrics()], { ...target, githubId: 1 })).warnings.length, 0);
  const limited = await refresh([[/graphql$/, () => response({}, 429)]]);
  assert.deepEqual([limited.patch, limited.rateLimited, limited.warnings.length], [{}, true, 1]);
  await assert.rejects(
    () =>
      createClient('', async () => {
        throw Error('No request may be sent.');
      }).refresh(target),
    /Connect a GitHub token/,
  );
});

test('CI status is read only when enabled and a forbidden response then warns', async () => {
  const runs = { workflow_runs: [{ workflow_id: 1, status: 'completed', conclusion: 'failure', event: 'push' }] };
  const { patch, calls } = await refresh(
    [[/\/actions\/runs\?/, runs], metrics({ commits: history([], 'release/v2') })],
    target,
    { ci: true },
  );
  assert.equal(patch.ciStatus, 'failing');
  assert.ok(Number.isFinite(Date.parse(patch.ciRefreshed!)));
  assert.ok(
    calls.some(call => call.url.includes('/actions/runs?branch=release%2Fv2&exclude_pull_requests=true&per_page=50')),
  );
  const off = await refresh([metrics()]);
  assert.equal(Object.hasOwn(off.patch, 'ciStatus'), false);
  assert.ok(!off.calls.some(call => call.url.includes('/actions/')));
  const forbidden = await refresh([[/\/actions\/runs\?/, () => response({}, 403)], metrics()], target, { ci: true });
  assert.equal(forbidden.warnings.length, 1);
  assert.match(forbidden.warnings[0]!, /^CI:/);
});

// Like GitHub, refuses a page number: https://docs.github.com/rest/dependabot/alerts
const alerts = (reply: (call: Call) => Response): Route => [
  /\/dependabot\/alerts\?/,
  (call: Call) =>
    new URL(call.url).searchParams.has('page')
      ? response({ message: 'Pagination using the `page` parameter is not supported.' }, 400)
      : reply(call),
];
const next = (url: string) => ({
  Link: '<https://api.github.com/repositories/1/dependabot/alerts?before=x>; rel="prev", <' + url + '>; rel="next"',
});

test('Dependabot alerts are counted across cursor pages when enabled', async () => {
  const { patch, warnings, calls } = await refresh(
    [
      alerts(call =>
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
  assert.ok(Number.isFinite(Date.parse(patch.securityRefreshed!)));
  assert.equal(calls.filter(call => call.url.includes('/dependabot/')).length, 2);
  const off = await refresh([metrics()]);
  assert.equal(Object.hasOwn(off.patch, 'dependabotOpen'), false);
  const archived = await refresh([metrics({ meta: meta({ isArchived: true }) })], target, { security: true });
  assert.deepEqual(archived.warnings, []);
});

test('Dependabot pages on another host are refused and endless pages are not counted', async () => {
  const foreign = await refresh(
    [alerts(() => response([{}], 200, next('https://evil.example/alerts?after=x'))), metrics()],
    target,
    { security: true },
  );
  assert.match(foreign.warnings.join(), /^Dependabot: .*unexpected address/);
  assert.ok(foreign.calls.every(call => call.url.startsWith('https://api.github.com/')));
  assert.equal(Object.hasOwn(foreign.patch, 'dependabotOpen'), false);
  const endless = await refresh(
    [
      alerts(() => response([{}], 200, next('https://api.github.com/repositories/1/dependabot/alerts?after=x'))),
      metrics(),
    ],
    target,
    { security: true },
  );
  assert.match(endless.warnings.join(), /^Dependabot: More than 1,000/);
  assert.equal(endless.calls.filter(call => call.url.includes('/dependabot/')).length, 10);
});

test('a refused optional check keeps its previous values and says why', async () => {
  const denied = { message: 'Resource not accessible by personal access token' };
  const cases: [Route, object, RegExp][] = [
    [
      alerts(() => response(denied, 403)),
      { security: true },
      /^Dependabot: the token has no Dependabot alerts read permission\.$/,
    ],
    [
      alerts(() => response({ message: 'Dependabot alerts are disabled for this repository.' }, 403)),
      { security: true },
      /^Dependabot: Dependabot alerts are disabled/,
    ],
    [
      [/\/actions\/runs\?/, () => response(denied, 403)],
      { ci: true },
      /^CI: the token has no Actions read permission\.$/,
    ],
  ];
  for (const [route, options, message] of cases) {
    const { patch, warnings, rateLimited } = await refresh(
      [route, metrics({ meta: meta({ visibility: 'PRIVATE' }) })],
      target,
      options,
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, message);
    assert.equal(rateLimited, false);
    assert.equal(patch.visibility, 'private');
    assert.equal(patch.openIssues, 0);
    for (const field of ['dependabotOpen', 'severeAlerts', 'securityRefreshed', 'ciStatus', 'ciRefreshed'])
      assert.equal(Object.hasOwn(patch, field), false);
  }
});

const file = (content: unknown) => ({ text: typeof content === 'string' ? content : JSON.stringify(content) });
const npmFile = file({ name: '@example/project' });
const composerFile = file({ name: 'example/project' });
const npmRoutes = (latest = {}, downloads = 321): Route[] => [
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
const packagistRoutes = (pkg = {}): Route[] => [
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

test('detects a verified npm package and reads its metrics', async () => {
  const { patch, warnings } = await refresh([...npmRoutes(), metrics({ files: { npm: npmFile, composer: null } })]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [patch.registry, patch.packageName, patch.registryDownloads, patch.registryDependents],
    ['npm', '@example/project', 321, 4],
  );
  assert.deepEqual([patch.packageDeprecated, patch.packageDeprecationNote], [false, '']);
});

test('detection rejects packages of other repositories, private manifests, invalid JSON and unpublished names', async () => {
  const cases: [Route[], NonNullable<Metrics['files']>['npm']][] = [
    [npmRoutes({ repository: 'https://github.com/someone-else/project' }), npmFile],
    [npmRoutes(), file({ name: '@example/project', private: true })],
    [npmRoutes(), file('{not json')],
    [npmRoutes(), { text: null }],
    [npmRoutes(), {}],
    [[[/registry\.npmjs\.org/, () => response({}, 404)]], npmFile],
  ];
  for (const [routes, npm] of cases) {
    const { patch, warnings } = await refresh([...routes, metrics({ files: { npm, composer: null } })]);
    assert.deepEqual(warnings, []);
    assert.equal(Object.hasOwn(patch, 'registry'), false);
  }
});

test('detects a verified Packagist package with its abandonment state', async () => {
  const files = metrics({ files: { npm: null, composer: composerFile } });
  const { patch, warnings } = await refresh([...packagistRoutes({ abandoned: 'example/other' }), files]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [patch.registry, patch.packageName, patch.registryDownloads, patch.registryDependents],
    ['packagist', 'example/project', 55, 6],
  );
  assert.deepEqual([patch.packageDeprecated, patch.packageDeprecationNote], [true, 'example/other']);
  const active = await refresh([...packagistRoutes(), files]);
  assert.deepEqual([active.patch.packageDeprecated, active.patch.packageDeprecationNote], [false, '']);
  const abandoned = await refresh([...packagistRoutes({ abandoned: true }), files]);
  assert.deepEqual([abandoned.patch.packageDeprecated, abandoned.patch.packageDeprecationNote], [true, '']);
});

test('when both registries verify, more downloads win and npm wins a tie', async () => {
  const both = (npmDownloads: number, monthly: number) => [
    ...npmRoutes({}, npmDownloads),
    ...packagistRoutes({ downloads: { monthly } }),
    metrics({ files: { npm: npmFile, composer: composerFile } }),
  ];
  assert.equal((await refresh(both(100, 200))).patch.registry, 'packagist');
  assert.equal((await refresh(both(100, 100))).patch.registry, 'npm');
});

test('a registry set by the owner is read without detection, and deps.dev failures keep the previous count', async () => {
  const owned = {
    owner: 'example',
    name: 'project',
    registry: 'npm',
    packageName: '@example/project',
    registryDependents: 8,
  } as const;
  const { patch, calls } = await refresh([...npmRoutes({ deprecated: 'Use other-pkg' }), metrics()], owned);
  assert.equal(JSON.parse(String(calls[0]!.options.body)).variables.detect, false);
  assert.deepEqual([patch.packageDeprecated, patch.packageDeprecationNote], [true, 'Use other-pkg']);
  assert.equal((await refresh([...npmRoutes({ deprecated: '' }), metrics()], owned)).patch.packageDeprecated, false);
  const result = await refresh([[/api\.deps\.dev/, () => response({}, 500)], ...npmRoutes(), metrics()], owned);
  assert.equal(result.patch.registryDownloads, 321);
  assert.equal(Object.hasOwn(result.patch, 'registryDependents'), false);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /^deps\.dev:/);
});

const day = 86400000;
const hostsOf = (calls: Call[]) => calls.map(call => new URL(call.url).host).filter(host => host !== 'api.github.com');

test('a package that was never published is asked for once, until its owner refreshes it', async () => {
  const missing = new Map<string, number>();
  let published = false;
  const routes: Route[] = [
    [
      /registry\.npmjs\.org/,
      () =>
        published
          ? response({ name: '@example/project', version: '1.2.0', repository: 'https://github.com/example/project' })
          : response({}, 404),
    ],
    ...npmRoutes(),
    [/packagist\.org/, () => response({}, 404)],
    metrics({ files: { npm: npmFile, composer: composerFile } }),
  ];
  const run = async (repo: Parameters<typeof refresh>[1], options = {}) => {
    const { fetcher, calls } = stub(routes);
    return { ...(await createClient('secret', fetcher, missing).refresh(repo!, options)), hosts: hostsOf(calls) };
  };
  assert.deepEqual((await run(target)).hosts.sort(), ['packagist.org', 'registry.npmjs.org']);
  const second = await run(target);
  assert.deepEqual([second.hosts, second.warnings], [[], []]);
  // Named by the owner: still an error to show, but not a request.
  const named = { ...target, registry: 'npm', packageName: '@example/project' } as const;
  const known = await run(named);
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

test('a missing download or dependent count is asked for again after a week', async () => {
  const owned = { ...target, registry: 'npm', packageName: '@example/project' } as const;
  for (const host of ['api.deps.dev', 'api.npmjs.org']) {
    const missing = new Map<string, number>();
    const asked = async (age?: number) => {
      if (age !== undefined) for (const address of missing.keys()) missing.set(address, Date.now() - age);
      const { fetcher, calls } = stub([
        [new RegExp(host.replaceAll('.', '\\.')), () => response({}, 404)],
        ...npmRoutes(),
        metrics(),
      ]);
      await createClient('secret', fetcher, missing).refresh(owned);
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

test('only a 404 is remembered', async () => {
  const missing = new Map<string, number>();
  for (const reply of [
    () => response({}, 403),
    () => response({}, 429),
    () => response({}, 500),
    () => {
      throw TypeError('Failed to fetch');
    },
  ]) {
    const { fetcher } = stub([
      [/registry\.npmjs\.org|packagist\.org/, reply],
      metrics({ files: { npm: npmFile, composer: composerFile } }),
    ]);
    const { warnings } = await createClient('secret', fetcher, missing).refresh(target);
    assert.equal(warnings.length, 1);
  }
  assert.equal(missing.size, 0);
});

test('never sends the token, cookies or redirects to package registries', async () => {
  const { calls } = await refresh([
    ...npmRoutes(),
    ...packagistRoutes(),
    metrics({ files: { npm: npmFile, composer: composerFile } }),
  ]);
  const hosts = new Set(calls.map(call => new URL(call.url).host));
  for (const host of ['api.github.com', 'registry.npmjs.org', 'api.npmjs.org', 'api.deps.dev', 'packagist.org'])
    assert.ok(hosts.has(host), host);
  for (const call of calls) {
    if (call.url.startsWith('https://api.github.com/'))
      assert.equal(call.options.headers!.Authorization, 'Bearer secret');
    else assert.equal(call.options.headers?.Authorization, undefined);
    assert.equal(call.options.credentials, 'omit');
    assert.equal(call.options.redirect, 'error');
  }
});

// An import by username of example's public repositories `names`. `files` holds the public files by '{repository}/{file}'.
async function importPublic(
  names: string[],
  files: Record<string, unknown>,
  routes: Route[],
  saved: Parameters<typeof normalizeRepo>[0][] = [],
  missing = new Map<string, number>(),
) {
  let repos: Repo[] = saved.map(normalizeRepo);
  const store = {
    all: async () => repos,
    update: async (change: (repos: readonly Repo[]) => Repo[]) => (repos = change(repos)),
  };
  const reports: string[] = [];
  const { fetcher, calls } = stub([
    ...routes,
    [
      /^https:\/\/api\.github\.com\/users\/example\/repos\?/,
      names.map((name, index) => ({
        id: index + 1,
        name,
        owner: { login: 'example' },
        archived: name.startsWith('archived'),
        fork: name.startsWith('fork'),
        pushed_at: null,
        forks_count: 0,
        stargazers_count: 0,
      })),
    ],
    [
      /^https:\/\/raw\.githubusercontent\.com\/example\/[\w-]+\/HEAD\/(package|composer)\.json$/,
      ({ url }: Call) => {
        const content = files[url.slice('https://raw.githubusercontent.com/example/'.length).replace('/HEAD/', '/')];
        return content === undefined
          ? response('404: Not Found', 404)
          : content instanceof Response
            ? content.clone()
            : new Response(typeof content === 'string' ? content : JSON.stringify(content));
      },
    ],
  ]);
  const summary = await createClient('', fetcher, missing, ({ step, done, total }) =>
    reports.push(step + ' ' + done + '/' + total),
  ).importPublic(store, 'example');
  return { summary, calls, reports, repos, project: repos.find(repo => repo.name === 'project')!, missing };
}
const files = (calls: Call[]) =>
  calls
    .filter(call => call.url.startsWith('https://raw.'))
    .map(call => call.url.slice('https://raw.githubusercontent.com/example/'.length).replace('/HEAD/', '/'));

test('an import by username finds npm and Packagist packages, without a token, cookies or redirects', async () => {
  const npm = await importPublic(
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
  const packagist = await importPublic(
    ['project'],
    { 'project/composer.json': { name: 'example/project' } },
    packagistRoutes(),
  );
  assert.deepEqual(
    [packagist.project.registry, packagist.project.packageName, packagist.project.registryDownloads],
    ['packagist', 'example/project', 55],
  );
  for (const { calls } of [npm, packagist])
    for (const { options } of calls)
      assert.deepEqual(
        [options.headers?.Authorization, options.credentials, options.redirect],
        [undefined, 'omit', 'error'],
      );
  assert.deepEqual(npm.reports, [
    'Reading the list of repositories 0/0',
    'Looking for packages 0/2',
    'Looking for packages 1/2',
    'Looking for packages 2/2',
    'Updating decisions 0/0',
  ]);
});

test('an import by username accepts only packages that link back, and survives broken files', async () => {
  for (const [content, routes] of [
    [{ name: '@example/project' }, npmRoutes({ repository: 'https://github.com/someone-else/project' })],
    [{ name: '@example/project', private: true }, []],
    ['{not json', []],
    ['', []],
    ['null', []],
    [{ name: ['x'] }, []],
    ['[1]', []],
  ] as [unknown, Route[]][]) {
    const { summary, project } = await importPublic(['project'], { 'project/package.json': content }, routes);
    assert.deepEqual([summary.packages, summary.unchecked, project.registry], [0, 0, 'none'], JSON.stringify(content));
  }
});

test('an import by username updates the numbers of known packages and does not look for others', async () => {
  const saved = [
    {
      owner: 'example',
      name: 'project',
      githubId: 1,
      registry: 'npm',
      packageName: '@example/project',
      registryDownloads: 5,
    },
    { owner: 'example', name: 'unnamed', githubId: 2, registry: 'npm' },
  ] as const;
  const { summary, project, calls } = await importPublic(['project', 'unnamed'], {}, npmRoutes(), [...saved]);
  assert.deepEqual([summary.packages, summary.unchecked, project.registryDownloads, files(calls)], [0, 0, 321, []]);
  const failed = await importPublic(['project'], {}, [[/registry\.npmjs\.org/, () => response({}, 500)]], [...saved]);
  assert.deepEqual([failed.summary.unchecked, failed.summary.limited, failed.project.registryDownloads], [1, false, 5]);
});

test('a limit stops the search for packages, keeps what was found and starts with the likeliest', async () => {
  const names = ['archived-1', 'fork-1', 'project', 'a', 'b', 'c', 'd'];
  const limit = response('429: Too Many Requests', 429);
  const first = await importPublic(
    names,
    { 'project/package.json': { name: '@example/project' }, 'c/package.json': limit },
    npmRoutes(),
  );
  assert.deepEqual([first.summary.limited, first.summary.packages, first.project.registry], [true, 1, 'npm']);
  assert.equal(first.repos.length, 7);
  const asked = new Set(files(first.calls).map(path => path.split('/')[0]));
  assert.deepEqual(
    ['archived-1', 'fork-1'].filter(name => asked.has(name)),
    [],
  );
  assert.equal(first.summary.unchecked, 7 - (asked.size - 1));
  // The next import continues: files that were not there are not asked for again within a week.
  const second = await importPublic(names, {}, npmRoutes(), first.repos, first.missing);
  assert.deepEqual([second.summary.limited, second.summary.unchecked], [false, 0]);
  assert.ok(!files(second.calls).includes('a/package.json') && files(second.calls).includes('c/package.json'));
  for (const address of first.missing.keys()) first.missing.set(address, Date.now() - 7 * day);
  assert.ok(
    files((await importPublic(names, {}, npmRoutes(), first.repos, first.missing)).calls).includes('a/package.json'),
  );
});

// verify() is the smallest GraphQL request, so it drives the transport tests.
const verify = (reply: () => Response) => createClient('secret', async () => reply()).verify();
const rejects = async (reply: () => Response, message: RegExp, rateLimited: boolean) =>
  assert.rejects(
    () => verify(reply),
    (error: Error & { rateLimited?: boolean }) => message.test(error.message) && !!error.rateLimited === rateLimited,
  );

test('GraphQL requests post the query and send the token only to api.github.com', async () => {
  const { fetcher, calls } = stub([
    [/^https:\/\/api\.github\.com\/graphql$/, { data: { viewer: { login: 'example' } } }],
  ]);
  assert.equal(await createClient('secret', fetcher).verify(), 'example');
  assert.equal(calls.length, 1);
  const { url, options } = calls[0]!;
  assert.equal(new URL(url).origin, 'https://api.github.com');
  assert.deepEqual(
    [options.method, options.credentials, options.redirect, options.cache],
    ['POST', 'omit', 'error', 'no-store'],
  );
  assert.equal(options.headers!.Authorization, 'Bearer secret');
  assert.match(JSON.parse(String(options.body)).query, /viewer \{ login \}/);
});

test('rate limits are recognized in every form GitHub reports them', async () => {
  await rejects(() => response({}, 429), /rate limit/, true);
  await rejects(() => response({}, 403, { 'Retry-After': '60' }), /rate limits blocked/, true);
  await rejects(() => response({}, 403, { 'X-RateLimit-Remaining': '0' }), /rate limits blocked/, true);
  // GraphQL reports limits with HTTP 200.
  await rejects(
    () => response({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }),
    /rate limit/,
    true,
  );
  await rejects(() => response({ errors: [{ type: 'RATE_LIMIT', message: 'x' }] }), /rate limit/, true);
  await rejects(
    () => response({ errors: [{ message: 'x' }] }, 200, { 'X-RateLimit-Remaining': '0' }),
    /rate limit/,
    true,
  );
  await rejects(() => response({ message: 'You have exceeded a secondary rate limit.' }), /rate limit/, true);
  // The last allowed request still succeeds, and a plain 403 is not a rate limit.
  assert.equal(
    await verify(() => response({ data: { viewer: { login: 'example' } } }, 200, { 'X-RateLimit-Remaining': '0' })),
    'example',
  );
  await rejects(() => response({}, 403, { 'X-RateLimit-Remaining': '10' }), /permissions/, false);
});

test('failed requests give a readable message', async () => {
  await rejects(() => response({ message: 'Bad credentials' }, 401), /token is invalid/, false);
  for (const status of [502, 504])
    await rejects(() => new Response('<html>Unicorn</html>', { status }), /could not finish/, false);
  await rejects(() => new Response('<html>not json</html>', { status: 200 }), /unexpected response/, false);
  await rejects(() => response({ errors: [{ message: 'Something broke' }], data: null }), /Something broke/, false);
});

test('query errors name the missing permission or the reason', () => {
  const denied = 'Resource not accessible by personal access token';
  assert.equal(explain({ type: 'FORBIDDEN', message: denied }, 'Issues'), 'the token has no Issues read permission.');
  const saml = 'Resource protected by organization SAML enforcement.';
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
