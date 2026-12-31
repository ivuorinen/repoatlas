import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.ts';
import { present, failsAs, unwrap, type Content, type Fields } from './support.ts';

const repo = (overrides: Fields): core.Repo => core.normalizeRepo({ owner: 'Example', name: 'project', ...overrides });

test('parses GitHub URLs and rejects other hosts and paths', (): void => {
  assert.deepEqual(core.parseRepo('https://github.com/ivuorinen/example.git?tab=readme'), {
    owner: 'ivuorinen',
    name: 'example',
  });
  assert.deepEqual(core.parseRepo('Example/.github'), { owner: 'Example', name: '.github' });
  for (const value of ['https://evil.example/a/b', 'a/b/issues', 'a/..', 'a', 'a/b%2Fc', 'a b/c']) {
    assert.equal(core.parseRepo(value), null, value);
  }
});

test('checks and limits imported data without retaining unknown fields', (): void => {
  const clean: core.Repo = unwrap(
    core.parseRepository({
      owner: 'Example',
      name: 'project',
      id: 'foreign',
      priority: 99,
      decision: 'BAD',
      security: 'bad',
      openIssues: -1,
      internalUsers: '12',
      token: 'secret',
    }),
  );
  assert.equal(clean.id, 'example/project');
  assert.equal(clean.priority, 3);
  assert.equal(clean.decision, null);
  assert.equal(clean.security, 'unknown');
  assert.equal(clean.openIssues, null);
  assert.equal(clean.internalUsers, 12);
  assert.equal(Object.hasOwn(clean, 'token'), false);
});

test('an exported file is read back as it was, also in its first form', (): void => {
  const repos: core.Repo[] = [repo({ githubId: 1, notes: 'Mine', priority: 5 }), repo({ name: 'other' })];
  for (const file of [{ schemaVersion: 1, repositories: repos }, { repositories: repos }, repos])
    assert.deepEqual(unwrap(core.parseBackup(JSON.stringify(file))), repos);
});

test('a damaged file is refused with the reason', (): void => {
  const clean: core.Repo = repo({});
  const files: [content: Content, message: RegExp][] = [
    ['{not json', /not valid JSON/],
    ['', /not valid JSON/],
    ['null', /missing the repositories list/],
    ['5', /missing the repositories list/],
    [{}, /missing the repositories list/],
    [{ repositories: 5 }, /missing the repositories list/],
    [{ schemaVersion: 2, repositories: [] }, /Unknown data format/],
    [{ schemaVersion: '1', repositories: [] }, /Unknown data format/],
    [[clean, null], /Invalid repository/],
    [[clean, { owner: 'example' }], /Invalid GitHub identifier/],
    [[clean, { owner: 5, name: {} }], /Invalid GitHub identifier/],
    [[clean, { owner: null, name: 'app' }], /Invalid GitHub identifier/],
    [[clean, { owner: 'example', name: null }], /Invalid GitHub identifier/],
    [[clean, { ...clean, owner: 'example' }], /Duplicate repository/],
  ];
  for (const [content, message] of files)
    failsAs(core.parseBackup(typeof content === 'string' ? content : JSON.stringify(content)), 'invalid', message);
});

test('translates unchanged legacy examples while preserving edited notes', (): void => {
  const example: core.Repo = core.normalizeRepo({
    id: 'demo-2',
    owner: 'acme-labs',
    name: 'legacy-client',
    notes: 'Esimerkkidata: korvaaja on käytössä.',
    lifecycleNote: 'Korvaava kirjasto saatavilla',
  });
  assert.equal(example.notes, 'Example data: a replacement is in use.');
  assert.equal(example.lifecycleNote, 'A replacement library is available');
  const edited: core.Repo = core.normalizeRepo({ ...example, notes: 'My own notes' });
  assert.equal(edited.notes, 'My own notes');
});

test('stale, maintenance and archive views respect lifecycle', (): void => {
  const now: number = Date.parse('2026-12-01T00:00:00Z');
  const stale: core.Repo = repo({ lastPush: '2025-01-01', priority: 2 });
  const archived: core.Repo = repo({ name: 'archived', lastPush: '2025-01-01', archived: true });
  const focus: core.Repo = repo({ name: 'focus', decision: 'FOCUS', priority: 5 });
  const review: core.Repo = repo({ name: 'review', lifecycle: 'archive-review' });
  assert.equal(core.isStale(stale, now), true);
  assert.equal(core.needsAttention(archived, now), false);
  assert.deepEqual(
    core
      .selectRepos([stale, archived, focus, review], { view: 'maintenance', now })
      .map((r: core.Repo): string => r.name),
    ['focus', 'project'],
  );
  assert.deepEqual(
    core.selectRepos([stale, archived, focus, review], { view: 'archive', now }).map((r: core.Repo): string => r.name),
    ['review'],
  );
});

test('filters and sorts using notes, decisions, security and backlog', (): void => {
  const a: core.Repo = repo({
    name: 'alpha',
    notes: 'Review API',
    openIssues: 4,
    decision: 'MAINTAIN',
    dependabotOpen: 2,
  });
  const b: core.Repo = repo({ name: 'beta', notes: 'Review API', openPrs: 9, decision: 'KEEP' });
  assert.deepEqual(
    core.selectRepos([a, b], { query: 'review', sort: 'backlog' }).map((r: core.Repo): string => r.name),
    ['beta', 'alpha'],
  );
  assert.deepEqual(
    core.selectRepos([a, b], { health: 'security', decision: 'MAINTAIN' }).map((r: core.Repo): string => r.name),
    ['alpha'],
  );
  assert.equal(core.escapeHtml('<a "x">&'), '&lt;a &quot;x&quot;&gt;&amp;');
});

test('each kind of open work has its own order, with issues and PRs together', (): void => {
  const repos: core.Repo[] = [
    repo({ name: 'unread' }),
    repo({ name: 'busy', openIssues: 1, openPrs: 0, internalIssues: 0, internalPrs: 1, botIssues: 10, botPrs: 40 }),
    repo({ name: 'asked', openIssues: 2, openPrs: 3, internalIssues: 2, internalPrs: 0, botIssues: 2, botPrs: 0 }),
    repo({ name: 'planned', openIssues: 0, openPrs: 0, internalIssues: 3, internalPrs: 4, botIssues: 0, botPrs: 1 }),
    repo({ name: 'also-unread' }),
  ];
  const sorted = (sort: string): string[] => core.selectRepos(repos, { sort }).map((r: core.Repo): string => r.name);
  assert.deepEqual(sorted('backlog'), ['asked', 'busy', 'also-unread', 'planned', 'unread']);
  assert.deepEqual(sorted('internal'), ['planned', 'asked', 'busy', 'also-unread', 'unread']);
  assert.deepEqual(sorted('automated'), ['busy', 'asked', 'planned', 'also-unread', 'unread']);
});

const item = (
  authorAssociation: string,
  author: core.WorkItem['author'] = { __typename: 'User', login: 'someone' },
): core.WorkItem => ({ authorAssociation, author });

test('the newest 100 dated releases are kept, and damaged ones are dropped', (): void => {
  const many: core.Release[] = Array.from(
    { length: 130 },
    (_: undefined, index: number): core.Release => ({
      tag: 'v' + index,
      date: new Date(Date.UTC(2020, 0, 1 + index)).toISOString(),
      prerelease: index === 129,
      downloads: index,
    }),
  );
  const { releases }: core.Repo = repo({ releases: many });
  assert.equal(releases.length, 100);
  assert.deepEqual(
    [releases[0], present(releases.at(-1)).tag],
    [{ tag: 'v129', date: '2020-05-09T00:00:00.000Z', prerelease: true, downloads: 129 }, 'v30'],
  );
  assert.deepEqual(
    repo({
      releases: [
        null,
        'v1',
        7,
        {},
        { tag: 'draft', date: '' },
        { tag: '', date: '2026-01-01' },
        { tag: 5, date: '2026-01-01' },
        { tag: 'bad-date', date: 'soon' },
        { tag: 't'.repeat(300), date: '2026-01-01', prerelease: 'yes', downloads: -4, extra: 'x' },
      ],
    }).releases,
    [{ tag: 't'.repeat(100), date: '2026-01-01', prerelease: false, downloads: 0 }],
  );
  assert.deepEqual(repo({}).releases, []);
  for (const damaged of [null, 'v1', { length: 3 }]) assert.deepEqual(repo({ releases: damaged }).releases, []);
});

test('work belongs to people inside the repository, to people outside it or to bots', (): void => {
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR'])
    assert.equal(core.groupOf(item(association)), 'internal', association);
  for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'NONE'])
    assert.equal(core.groupOf(item(association)), 'external', association);
  assert.equal(core.groupOf(item('NONE', null)), 'external'); // A deleted account.
  // A bot stays one, whatever its rights in the repository are.
  const bot: core.WorkItem['author'] = { __typename: 'Bot', login: 'renovate' };
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'NONE'])
    assert.equal(core.groupOf(item(association, bot)), 'automated', association);
  assert.equal(core.groupOf(item('NONE', { __typename: 'User', login: 'dependabot[bot]' })), 'automated');
});

test('every item is counted in exactly one group', (): void => {
  const bot: core.WorkItem['author'] = { __typename: 'Bot', login: 'renovate' };
  const items: core.WorkItem[] = [
    item('OWNER'),
    item('MEMBER'),
    item('NONE'),
    item('OWNER', bot),
    item('NONE', bot),
    item('NONE', bot),
  ];
  assert.deepEqual(core.countWork(items), { internal: 2, external: 1, automated: 3 });
  assert.deepEqual(core.countWork([]), { internal: 0, external: 0, automated: 0 });
});

// A Wednesday, so the last full week is the one from Monday, December 21.
const wednesday: number = Date.parse('2026-12-30T12:00:00Z');
const openedAt = (
  createdAt: string,
  association: string = 'NONE',
  author?: core.WorkItem['author'],
): core.DatedItem => ({
  createdAt,
  ...item(association, author),
});

test('opened work is counted per week from Monday to Sunday and per group, without the week that is not over', (): void => {
  const bot: core.WorkItem['author'] = { __typename: 'Bot', login: 'renovate' };
  const { weeks, cut }: core.OpenedWork = core.openedWeeks(
    [
      openedAt('2026-12-28T00:00:00Z'),
      openedAt('2026-12-27T23:59:59Z', 'OWNER'),
      openedAt('2026-12-21T00:00:00Z', 'NONE', bot),
      openedAt('2026-12-21T00:00:00Z'),
      openedAt('2026-12-20T23:59:59Z', 'NONE', bot),
      openedAt('2026-12-08T09:00:00Z', 'MEMBER'),
    ],
    true,
    wednesday,
  );
  // It starts with the first one ever opened, and a week without any is a zero.
  assert.deepEqual(weeks, [
    { start: '2026-12-07', internal: 1, external: 0, automated: 0 },
    { start: '2026-12-14', internal: 0, external: 0, automated: 1 },
    { start: '2026-12-21', internal: 1, external: 1, automated: 1 },
  ]);
  assert.equal(cut, false);
});

test('opened work goes back 78 full weeks at most', (): void => {
  const items: core.DatedItem[] = [
    openedAt('2026-12-22T00:00:00Z'),
    openedAt('2025-06-30T00:00:00Z'),
    openedAt('2025-06-29T23:59:59Z'),
  ];
  const { weeks, cut }: core.OpenedWork = core.openedWeeks(items, false, wednesday);
  assert.equal(weeks.length, 78);
  assert.deepEqual(weeks[0], { start: '2025-06-30', internal: 0, external: 1, automated: 0 });
  assert.equal(cut, false); // There are more, but none of them belongs to these weeks.
});

test('when not every item of these weeks was read, only the weeks after the oldest one are counted', (): void => {
  const items: core.DatedItem[] = [
    openedAt('2026-12-22T00:00:00Z'),
    openedAt('2026-12-15T00:00:00Z'),
    openedAt('2026-12-10T00:00:00Z'),
  ];
  const { weeks, cut }: core.OpenedWork = core.openedWeeks(items, false, wednesday);
  assert.deepEqual(
    weeks.map(({ start, external }: core.OpenedWeek): (string | number)[] => [start, external]),
    [
      ['2026-12-14', 1],
      ['2026-12-21', 1],
    ],
  );
  assert.equal(cut, true);
  assert.deepEqual(core.openedWeeks([openedAt('2026-12-29T00:00:00Z')], false, wednesday), { weeks: [], cut: true });
});

test('there are no weeks when nothing was opened in them', (): void => {
  for (const dates of [[], ['2026-12-29T00:00:00Z'], ['2020-01-01T00:00:00Z']])
    assert.deepEqual(
      core.openedWeeks(
        dates.map((date: string): core.DatedItem => openedAt(date)),
        true,
        wednesday,
      ),
      { weeks: [], cut: false },
    );
});

test('release counts use explicit GitHub fields', (): void => {
  assert.equal(
    core.releaseDownloads([
      { releaseAssets: { nodes: [{ downloadCount: 2 }, { downloadCount: 1 }] } },
      { releaseAssets: { nodes: [{ downloadCount: 7 }] } },
      { releaseAssets: { nodes: [] } },
    ]),
    10,
  );
  assert.equal(core.releaseDownloads([]), 0);
});

test('normalizes repository type, registry and new signal fields', (): void => {
  const clean: core.Repo = repo({
    registry: 'packagist',
    visibility: 'internal',
    fork: true,
    forkParent: 'upstream/project',
    template: true,
    mirror: 'yes',
    defaultBranch: 'main',
    license: 'MIT',
    topics: ['cli', 42, 'x'.repeat(60), ...Array.from({ length: 30 }, (_: undefined, i: number): string => 't' + i)],
    watchers: '4',
    ownerStarred: 'true',
    packageDeprecated: true,
    packageDeprecationNote: 'n'.repeat(600),
    ciStatus: 'broken',
    registryDependents: 3,
    botIssues: 1,
    botPrs: 2,
    commitsSinceRelease: 7,
    imageDownloads: 50,
    lastCommit: '2026-12-01T00:00:00Z',
    lastChange: '2026-12-20T00:00:00Z',
    ciRefreshed: '2026-12-21T00:00:00Z',
  });
  assert.equal(clean.registry, 'packagist');
  assert.equal(clean.visibility, 'internal');
  assert.equal(clean.fork, true);
  assert.equal(clean.forkParent, 'upstream/project');
  assert.equal(clean.template, true);
  assert.equal(clean.mirror, false);
  assert.equal(clean.defaultBranch, 'main');
  assert.equal(clean.license, 'MIT');
  assert.equal(clean.topics.length, 20);
  assert.deepEqual(clean.topics.slice(0, 3), ['cli', 'x'.repeat(50), 't0']);
  assert.equal(clean.watchers, 4);
  assert.equal(clean.ownerStarred, null);
  assert.equal(clean.packageDeprecated, true);
  assert.equal(clean.packageDeprecationNote.length, 500);
  assert.equal(clean.ciStatus, 'unknown');
  assert.equal(clean.botPrs, 2);
  assert.equal(clean.imageDownloads, 50);
  assert.equal(clean.lastChange, '2026-12-20T00:00:00Z');
  assert.equal(Object.hasOwn(clean, 'private'), false);
  assert.equal(repo({ forkParent: 'not a slug' }).forkParent, '');
  assert.equal(repo({ registry: 'pypi' }).registry, 'none');
  assert.equal(repo({}).packageDeprecated, null);
  assert.equal(repo({ ownerStarred: false }).ownerStarred, false);
});

test('migrates the stored private flag to visibility', (): void => {
  assert.equal(repo({ private: true }).visibility, 'private');
  assert.equal(repo({ private: false }).visibility, '');
  assert.equal(repo({ private: true, visibility: 'public' }).visibility, 'public');
});

test('a GitHub user is recognized by name or profile address, and a repository is not one', (): void => {
  for (const input of [
    'octocat',
    ' @octocat ',
    'https://github.com/octocat',
    'http://www.github.com/octocat/',
    'github.com/octocat?tab=repositories',
  ])
    assert.equal(core.parseUser(input), 'octocat', input);
  for (const input of [
    '',
    '@',
    '-octocat',
    'octocat-',
    'octo cat',
    'octocat/hello',
    'https://github.com/octocat/hello',
    'https://github.com/orgs/github/repositories',
    'https://example.com/octocat',
    'a'.repeat(40),
    '../user',
  ])
    assert.equal(core.parseUser(input), null, input);
});

test('types name visibility and kind, and a plain repository is a source', (): void => {
  const types = (values: object): core.RepoType[] => core.typesOf(repo(values));
  assert.deepEqual(types({ visibility: 'public' }), ['public', 'source']);
  assert.deepEqual(
    types({ visibility: 'private', fork: true, forkParent: 'up/stream', template: true, mirror: true, archived: true }),
    ['private', 'fork', 'template', 'mirror', 'archived'],
  );
  assert.deepEqual(types({ visibility: 'internal', lifecycle: 'archived' }), ['internal', 'source', 'archived']);
  assert.deepEqual(types({}), ['source']);
});

test('a type filter hides a repository when any of its types is switched off', (): void => {
  const repos: core.Repo[] = [
    ...(['public', 'private', 'internal'] as const).map(
      (visibility: 'public' | 'private' | 'internal'): core.Repo => repo({ name: visibility, visibility }),
    ),
    repo({ name: 'fork', visibility: 'public', fork: true }),
    repo({ name: 'template', visibility: 'private', template: true }),
    repo({ name: 'both', visibility: 'public', fork: true, template: true }),
    repo({ name: 'mirror', visibility: 'public', mirror: true }),
    repo({ name: 'by-hand' }),
  ];
  const left = (...hidden: core.RepoType[]): string[] =>
    core.selectRepos(repos, { sort: 'name', hiddenTypes: new Set(hidden) }).map((item: core.Repo): string => item.name);
  const all: string[] = repos.map((item: core.Repo): string => item.name).sort();
  const without = (...names: string[]): string[] => all.filter((name: string): boolean => !names.includes(name));
  assert.deepEqual(left(), all);
  assert.deepEqual(left('public'), without('public', 'fork', 'both', 'mirror'));
  assert.deepEqual(left('private'), without('private', 'template'));
  assert.deepEqual(left('internal'), without('internal'));
  assert.deepEqual(left('source'), ['both', 'fork', 'mirror', 'template']);
  assert.deepEqual(left('fork'), without('fork', 'both'));
  assert.deepEqual(left('template'), without('template', 'both'));
  assert.deepEqual(left('mirror'), without('mirror'));
  // Every kind can be shown alone, and an unknown visibility is never hidden.
  assert.deepEqual(left('source', 'template', 'mirror'), ['fork']);
  assert.deepEqual(left('source', 'fork', 'mirror'), ['template']);
  assert.deepEqual(left('public', 'private', 'internal'), ['by-hand']);
  assert.deepEqual(left('public', 'private', 'internal', 'source', 'fork', 'template', 'mirror'), []);
});

test('commit dates separate human commits from any change', (): void => {
  const commit = (committedDate: string, name: string | null, login?: string): core.Commit => ({
    committedDate,
    author: { name, user: login ? { login } : null },
  });
  assert.deepEqual(
    core.commitDates([
      commit('2026-12-20T00:00:00Z', 'renovate[bot]', 'renovate[bot]'),
      commit('2026-12-10T00:00:00Z', 'github-actions[bot]'),
      commit('2026-12-05T00:00:00Z', 'Dependabot', 'dependabot[bot]'),
      commit('2026-10-28T00:00:00Z', 'Someone'),
      commit('2026-10-01T00:00:00Z', 'Me', 'me'),
    ]),
    { lastChange: '2026-12-20T00:00:00Z', lastCommit: '2026-10-28T00:00:00Z' },
  );
  assert.deepEqual(
    core.commitDates([
      commit('2026-12-20T00:00:00Z', 'renovate[bot]'),
      commit('2026-11-01T00:00:00Z', 'renovate[bot]'),
    ]),
    { lastChange: '2026-12-20T00:00:00Z', lastCommit: '2026-11-01T00:00:00Z' },
  );
  assert.deepEqual(core.commitDates([{ committedDate: '2026-12-20T00:00:00Z', author: null }]), {
    lastChange: '2026-12-20T00:00:00Z',
    lastCommit: '2026-12-20T00:00:00Z',
  });
  assert.deepEqual(core.commitDates([]), { lastChange: '', lastCommit: '' });
});

test('CI status uses the latest completed default-branch run per workflow', (): void => {
  const run = (
    workflow_id: number,
    conclusion: string,
    event: string = 'push',
    status: string = 'completed',
  ): core.WorkflowRun => ({
    workflow_id,
    conclusion,
    event,
    status,
  });
  assert.equal(core.ciSummary([run(1, 'success'), run(1, 'failure'), run(2, 'success')]), 'passing');
  assert.equal(core.ciSummary([run(1, 'success'), run(2, 'timed_out')]), 'failing');
  assert.equal(core.ciSummary([run(1, 'startup_failure', 'schedule')]), 'failing');
  assert.equal(core.ciSummary([run(1, 'failure', 'pull_request'), run(2, 'failure', 'push', 'in_progress')]), 'none');
  assert.equal(core.ciSummary([run(1, 'cancelled'), run(2, 'skipped', 'workflow_dispatch')]), 'none');
  assert.equal(core.ciSummary([run(1, 'cancelled'), run(2, 'success')]), 'passing');
  assert.equal(core.ciSummary([]), 'none');
});

test('repository links match only the same GitHub repository', (): void => {
  const target: core.Slug = { owner: 'Example', name: 'Project' };
  for (const value of [
    'git+https://github.com/example/project.git',
    'git+ssh://git@github.com/example/project.git',
    'https://github.com/Example/Project',
    'https://github.com/example/project#readme',
    'github:example/project',
    'example/project',
    'git://github.com/example/project.git',
    'git@github.com:example/project.git',
    { type: 'git', url: 'https://github.com/example/project.git', directory: 'packages/a' },
  ]) {
    assert.equal(core.repositoryMatches(value, target), true, JSON.stringify(value));
  }
  for (const value of [
    'https://github.com/other/project',
    'https://github.com/example/project-two',
    'gitlab:example/project',
    'https://gitlab.com/example/project',
    'bitbucket:example/project',
    'https://github.com/example/project/tree/main',
    '',
    null,
    {},
    42,
  ]) {
    assert.equal(core.repositoryMatches(value, target), false, JSON.stringify(value));
  }
});

test('package names follow each registry naming rules', (): void => {
  assert.equal(core.validPackageName('npm', '@scope/pkg'), true);
  assert.equal(core.validPackageName('npm', 'left-pad'), true);
  assert.equal(core.validPackageName('npm', 'a b'), false);
  assert.equal(core.validPackageName('packagist', 'monolog/monolog'), true);
  assert.equal(core.validPackageName('packagist', 'vendor/pkg--name'), true);
  assert.equal(core.validPackageName('packagist', 'Vendor/Pkg'), false);
  assert.equal(core.validPackageName('packagist', 'monolog'), false);
  assert.equal(core.validPackageName('none', 'x'), false);
  assert.equal(
    core.packageUrl({ registry: 'npm', packageName: '@scope/pkg' }),
    'https://www.npmjs.com/package/@scope/pkg',
  );
  assert.equal(
    core.packageUrl({ registry: 'packagist', packageName: 'monolog/monolog' }),
    'https://packagist.org/packages/monolog/monolog',
  );
  assert.equal(core.packageUrl({ registry: 'npm', packageName: 'a b' }), '');
});

test('activity uses the last human commit and upkeep uses the last change', (): void => {
  const now: number = Date.parse('2026-12-21T12:00:00Z');
  const botKept: core.Repo = repo({ lastPush: '2026-12-20', lastChange: '2026-12-19', lastCommit: '2026-03-01' });
  assert.equal(core.activityDate(botKept), '2026-03-01');
  assert.equal(core.upkeepDate(botKept), '2026-12-19');
  assert.equal(core.isStale(botKept, now), true);
  assert.equal(core.upkeepDate(repo({ lastPush: '2026-01-01' })), '2026-01-01');
  assert.equal(core.upkeepDate(repo({ lastPush: '2026-01-01', lastCommit: '2025-01-01' })), '2025-01-01');
  const fresh: core.Repo = repo({ name: 'fresh', lastPush: '2025-01-01', lastCommit: '2026-12-01' });
  assert.deepEqual(
    core.selectRepos([botKept, fresh], { sort: 'updated', now }).map((r: core.Repo): string => r.name),
    ['fresh', 'project'],
  );
});

test('outside stars exclude the owner and stay unknown until the owner star is read', (): void => {
  assert.equal(core.outsideStars(repo({})), null);
  assert.equal(core.outsideStars(repo({ stars: 0 })), 0);
  assert.equal(core.outsideStars(repo({ stars: 3, ownerStarred: true })), 2);
  assert.equal(core.outsideStars(repo({ stars: 3, ownerStarred: false })), 3);
  assert.equal(core.outsideStars(repo({ stars: 3 })), null);
  assert.equal(core.outsideStars(repo({ stars: 150 })), 150);
});

test('the star threshold is the 90th percentile of the portfolio, at least 2', (): void => {
  const many = (
    count: number,
    stars: number,
    extra: { tag?: string; archived?: boolean; unavailable?: boolean } = {},
  ): core.Repo[] =>
    Array.from(
      { length: count },
      (_: undefined, i: number): core.Repo =>
        repo({ name: 'r' + stars + '-' + i + (extra.tag ?? ''), stars, ownerStarred: false, ...extra }),
    );
  assert.deepEqual(core.portfolioContext([]), { starThreshold: 2, settled: true });
  assert.deepEqual(core.portfolioContext([...many(9, 0), ...many(1, 1)]), { starThreshold: 2, settled: true });
  assert.deepEqual(core.portfolioContext([...many(8, 1), ...many(2, 8)]), { starThreshold: 8, settled: true });
  assert.deepEqual(core.portfolioContext([...many(80, 1), ...many(10, 5), ...many(10, 40)]), {
    starThreshold: 5,
    settled: true,
  });
  // Excluded repositories do not count toward settled; one undetermined active repository does.
  assert.deepEqual(
    core.portfolioContext([
      ...many(9, 0),
      ...many(5, 50, { archived: true, tag: 'a' }),
      ...many(5, 50, { unavailable: true, tag: 'u' }),
      repo({ id: 'demo-9', name: 'demo', stars: 50 }),
    ]),
    { starThreshold: 2, settled: true },
  );
  assert.deepEqual(
    core.portfolioContext([
      ...many(9, 0),
      ...many(5, 50, { archived: true, tag: 'a' }),
      ...many(5, 50, { unavailable: true, tag: 'u' }),
      repo({ id: 'demo-9', name: 'demo', stars: 50, ownerStarred: false }),
      repo({ name: 'unknown', stars: 50 }),
    ]),
    { starThreshold: 2, settled: false },
  );
});

test('starred state uses outside stars and raw stars as an upper bound', (): void => {
  const context: Pick<core.PortfolioContext, 'starThreshold'> = { starThreshold: 3 };
  assert.equal(core.starredState(repo({ stars: 4, ownerStarred: true }), context), true);
  assert.equal(core.starredState(repo({ stars: 3, ownerStarred: true }), context), false);
  assert.equal(core.starredState(repo({ stars: 2 }), context), false);
  assert.equal(core.starredState(repo({ stars: 5 }), context), null);
  assert.equal(core.starredState(repo({}), context), null);
  assert.equal(core.starredState(repo({ stars: 2, ownerStarred: false })), true);
});

test('failing CI and automated PRs need maintenance attention', (): void => {
  const now: number = Date.parse('2026-12-21T12:00:00Z');
  assert.equal(core.needsAttention(repo({ lastPush: '2026-12-20', ciStatus: 'failing' }), now), true);
  assert.equal(core.needsAttention(repo({ lastPush: '2026-12-20', botPrs: 5 }), now), true);
  assert.equal(core.needsAttention(repo({ lastPush: '2026-12-20', botPrs: 4, ciStatus: 'passing' }), now), false);
});

test('an entry is still found after a sync replaced its name with an id', (): void => {
  const [manual, known]: [core.Repo, core.Repo] = [
    core.normalizeRepo({ owner: 'Example', name: 'Tool' }),
    core.normalizeRepo({ owner: 'example', name: 'tool', githubId: 7 }),
  ];
  assert.equal(core.findRepo([manual], manual.id), manual);
  assert.equal(core.findRepo([known], manual.id), known);
  assert.equal(core.findRepo([known], 'gh-7'), known);
  for (const id of ['', 'gh-8', 'example/other']) assert.equal(core.findRepo([known], id), undefined);
});

test('metrics that arrive late are added only where they still apply', (): void => {
  const read: core.Repo = core.normalizeRepo({
    owner: 'example',
    name: 'tool',
    githubId: 7,
    registry: 'npm',
    packageName: 'tool',
  });
  const patch: Partial<core.Repo> = {
    openIssues: 3,
    registry: 'npm',
    packageName: 'tool',
    registryDownloads: 50,
    registryDependents: 2,
    packageDeprecated: true,
    packageDeprecationNote: 'Old',
  };
  const other: core.Repo = core.normalizeRepo({ owner: 'example', name: 'other' });
  const apply = (changes: object): core.Repo[] =>
    core.applyMetrics([other, core.normalizeRepo({ ...read, ...changes })], read, patch);
  const [untouched, updated]: core.Repo[] = apply({ notes: 'New', dependents: 4 });
  assert.equal(untouched, other);
  assert.deepEqual(
    [
      present(updated).notes,
      present(updated).dependents,
      present(updated).openIssues,
      present(updated).registryDownloads,
      present(updated).packageDeprecated,
    ],
    ['New', 4, 3, 50, true],
  );
  for (const changes of [{ packageName: 'tool-2' }, { registry: 'packagist' }, { registry: 'none', packageName: '' }]) {
    const repo: core.Repo = present(apply(changes)[1]);
    assert.deepEqual({ ...repo, ...changes }, repo);
    assert.deepEqual(
      [
        repo.openIssues,
        repo.registryDownloads,
        repo.registryDependents,
        repo.packageDeprecated,
        repo.packageDeprecationNote,
      ],
      [3, null, null, null, ''],
    );
  }
  assert.equal(present(apply({ name: 'renamed' })[1]).openIssues, null);
  assert.deepEqual(core.applyMetrics([other], read, patch), [other]);
});

test('every view has four figures about its own repositories', (): void => {
  const now: number = Date.parse('2026-12-24T00:00:00Z');
  const fresh: Partial<core.Repo> = { lastCommit: '2026-12-01T00:00:00Z' };
  const repos: core.Repo[] = [
    repo({
      name: 'kept',
      ...fresh,
      decision: 'KEEP',
      registry: 'npm',
      registryDownloads: 100,
      openIssues: 2,
      openPrs: 1,
    }),
    repo({
      name: 'risky',
      ...fresh,
      decision: 'FOCUS',
      security: 'attention',
      dependabotOpen: 4,
      severeAlerts: 1,
      openIssues: 5,
      openPrs: 0,
      botPrs: 6,
      ciStatus: 'failing',
    }),
    repo({ name: 'alerts', ...fresh, decision: 'MAINTAIN', dependabotOpen: 2, severeAlerts: 0, ciStatus: 'passing' }),
    repo({ name: 'stale', lastCommit: '2026-01-01T00:00:00Z', decision: 'ARCHIVE', dependents: 3 }),
    repo({
      name: 'review',
      ...fresh,
      lifecycle: 'archive-review',
      decision: 'MAINTAIN',
      registry: 'npm',
      registryDownloads: 0,
      openPrs: 7,
    }),
    repo({
      name: 'old',
      archived: true,
      decision: 'ARCHIVE',
      registry: 'packagist',
      registryDownloads: 50,
      packageDeprecated: true,
      openIssues: 9,
    }),
    repo({
      name: 'marked',
      lifecycle: 'archived',
      decision: 'ARCHIVE',
      registry: 'npm',
      registryDownloads: 0,
      packageDeprecated: false,
    }),
    repo({
      name: 'gone',
      unavailable: true,
      archived: true,
      decision: 'KEEP',
      decisionSource: 'manual',
      notes: 'Moved',
      registry: 'npm',
      registryDownloads: 1000,
      openIssues: 1000,
    }),
    repo({
      name: 'lost',
      unavailable: true,
      decision: 'KEEP',
      decisionSource: 'automatic',
      lifecycleNote: 'Replaced',
      packageDeprecated: true,
    }),
  ];
  const shown = (view: string, list: core.Repo[] = repos): string[][] =>
    core.figures(list, view, now).map((figure: core.Figure): string[] => [figure.label, figure.value, figure.note]);
  assert.deepEqual(shown('overview'), [
    ['Repositories', '5', '1 KEEP · 2 MAINTAIN · 1 FOCUS · 1 ARCHIVE'],
    ['Registry downloads', '100', 'npm and Packagist · last 30 days'],
    ['Open external work', '15', '7 issues · 8 PRs'],
    ['Needs attention', '3', 'in the maintenance view'],
  ]);
  assert.deepEqual(shown('maintenance'), [
    ['Repositories', '3', '1 FOCUS · 1 with failing CI'],
    ['Security', '2', 'Dependabot: 6 open · 1 high or critical'],
    ['Not updated', '1', 'for more than 180 days'],
    ['Open external work', '5', '5 issues · 0 PRs · 6 automated PRs'],
  ]);
  assert.deepEqual(shown('archive'), [
    ['Repositories', '2', '1 decided ARCHIVE · 1 marked for review'],
    ['Still in use', '1', 'downloads, dependents or internal users'],
    ['Registry downloads', '0', 'npm and Packagist · last 30 days'],
    ['Open external work', '7', '— issues · 7 PRs'],
  ]);
  assert.deepEqual(shown('archived'), [
    ['Repositories', '2', '1 on GitHub · 1 only here'],
    ['Still in use', '1', 'downloads, dependents or internal users'],
    ['Registry downloads', '50', 'npm and Packagist · last 30 days'],
    ['Packages', '2', '1 deprecated or abandoned'],
  ]);
  assert.deepEqual(shown('unavailable'), [
    ['Repositories', '2', 'kept until you remove them'],
    ['With your notes', '2', 'notes or a lifecycle rationale'],
    ['Decided by you', '1', '1 recommended'],
    ['Packages', '1', '0 deprecated or abandoned'],
  ]);
  // What has never been read is unknown, not zero.
  const unread: core.Repo[] = [repo({ name: 'new', security: 'attention', decision: 'ARCHIVE' })];
  assert.deepEqual(
    shown('maintenance', unread).map(([, value, note]: string[]): string => value + ' | ' + note),
    [
      '1 | 0 FOCUS · CI not checked',
      '1 | Dependabot not checked',
      '0 | for more than 180 days',
      '— | — issues · — PRs · — automated PRs',
    ],
  );
  assert.deepEqual(
    shown('archive', unread).map(([, value]: string[]): string | undefined => value),
    ['1', '—', '—', '—'],
  );
  // Like in the rules, downloads count as usage only with a registry.
  assert.equal(present(shown('archive', [repo({ decision: 'ARCHIVE', registryDownloads: 5 })])[1])[1], '0');
});
