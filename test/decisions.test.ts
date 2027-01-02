import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.ts';
import { present, repository, unwrap, type Fields } from './support.ts';

const now: number = Date.parse('2026-12-21T12:00:00Z');
const repo = (values: Fields = {}): core.Repo =>
  repository({
    owner: 'example',
    name: 'project',
    lastPush: '2026-12-20',
    openIssues: 0,
    openPrs: 0,
    ...values,
  }).data;
// A portfolio whose stars are not all known.
const unsettled: core.PortfolioContext = { starThreshold: 2, settled: false };
const recommend = (item: Fields, at: number, context: core.PortfolioContext = unsettled): core.Recommendation =>
  core.recommendDecision(repository(item).data, at, context);
const reconcile = (item: Fields, at: number, context: core.PortfolioContext = unsettled): core.Repo =>
  repository(item).reconcile(at, context).data;
const decide = (
  item: Fields,
  decision: core.Decision,
  source: core.DecisionSource,
  at: number,
  context: core.PortfolioContext = unsettled,
): core.Repo => repository(item).decide(decision, source, '', at, context).data;

test('recommends all four decisions using recorded signals', (): void => {
  assert.equal(recommend(repo(), now).decision, 'KEEP');
  assert.equal(recommend(repo({ lifecycle: 'maintenance' }), now).decision, 'MAINTAIN');
  assert.equal(recommend(repo({ severeAlerts: 1 }), now).decision, 'FOCUS');
  assert.equal(recommend(repo({ openIssues: 10 }), now).decision, 'FOCUS');
  assert.equal(recommend(repo({ archived: true }), now).decision, 'ARCHIVE');
  assert.equal(
    recommend(repo({ lastPush: '2024-01-01', internalUsers: 0, dependents: 0, stars: 0 }), now).decision,
    'ARCHIVE',
  );
  assert.equal(recommend(repo({ lastPush: '2024-01-01' }), now).decision, 'MAINTAIN');
});

test('retains a manual decision through routine changes and records an archive transition', (): void => {
  const initial: core.Repo = decide(repo(), 'KEEP', 'manual', now);
  const routine: core.Repo = reconcile({ ...initial, openIssues: 12 }, now + 1000);
  assert.equal(routine.decision, 'KEEP');
  assert.equal(routine.decisionSource, 'manual');
  const archived: core.Repo = reconcile({ ...routine, archived: true }, now + 2000);
  assert.equal(archived.decision, 'ARCHIVE');
  assert.equal(archived.decisionSource, 'automatic');
  assert.equal(present(archived.decisionHistory.at(-1)).decision, 'KEEP');
  const reopened: core.Repo = reconcile({ ...archived, archived: false }, now + 3000);
  assert.equal(reopened.decision, 'FOCUS');
});

test('changes decisions for substantial changes and preserves a legacy decision on migration', (): void => {
  const legacy: core.Repo = reconcile(repo({ decision: 'MAINTAIN' }), now);
  assert.equal(legacy.decision, 'MAINTAIN');
  assert.equal(legacy.decisionSource, 'manual');
  const risky: core.Repo = reconcile({ ...legacy, severeAlerts: 1 }, now + 1000);
  assert.equal(risky.decision, 'FOCUS');
  assert.match(risky.decisionReason, /alert appeared/);
  const resolved: core.Repo = reconcile({ ...risky, severeAlerts: 0 }, now + 2000);
  assert.equal(resolved.decision, 'KEEP');
  const backlog: core.Repo = reconcile({ ...legacy, openIssues: 20 }, now + 1000);
  assert.equal(backlog.decision, 'FOCUS');
});

test('uses first available backlog for provisional recommendations while respecting manual choices', (): void => {
  const initial: core.Repo = reconcile(repo({ openIssues: null, openPrs: null }), now);
  const enriched: core.Repo = reconcile({ ...initial, openIssues: 12, openPrs: 0 }, now + 1000);
  assert.equal(enriched.decision, 'FOCUS');
  const manual: core.Repo = decide(initial, 'MAINTAIN', 'manual', now);
  assert.equal(reconcile({ ...manual, openIssues: 12, openPrs: 0 }, now + 1000).decision, 'MAINTAIN');
});

test('only substantial usage changes replace an existing decision', (): void => {
  const initial: core.Repo = decide(repo({ dependents: 10, lastPush: '2024-01-01' }), 'KEEP', 'manual', now);
  assert.equal(reconcile({ ...initial, dependents: 9 }, now).decision, 'KEEP');
  assert.equal(reconcile({ ...initial, dependents: 1 }, now).decision, 'MAINTAIN');
  const grow: core.Repo = decide(repo({ internalUsers: 1 }), 'MAINTAIN', 'manual', now);
  assert.equal(reconcile({ ...grow, internalUsers: 5 }, now).decision, 'KEEP');
});

test('every repository is in exactly one of overview, archived and unavailable', (): void => {
  const mixed: core.Repo[] = [false, true].flatMap((unavailable: boolean): core.Repo[] =>
    [false, true].flatMap((archived: boolean): core.Repo[] =>
      core.lifecycles.flatMap((lifecycle: core.Lifecycle): core.Repo[] =>
        core.decisions.map(
          (decision: core.Decision): core.Repo =>
            repo({
              name: [unavailable, archived, lifecycle, decision].join('.'),
              unavailable,
              archived,
              lifecycle,
              decision,
              security: 'attention',
            }),
        ),
      ),
    ),
  );
  const names = (view: core.View): string[] =>
    core.selectRepos(mixed, { view, now }).map((item: core.Repo): string => item.name);
  const [overview, archived, unavailable]: [string[], string[], string[]] = [
    names('overview'),
    names('archived'),
    names('unavailable'),
  ];
  assert.deepEqual(
    [...overview, ...archived, ...unavailable].sort(),
    mixed.map((item: core.Repo): string => item.name).sort(),
  );
  assert.deepEqual([overview.length, archived.length, unavailable.length], [16, 24, 40]);
  assert.ok(overview.every((name: string): boolean => name.startsWith('false.false.') && !name.includes('.archived.')));
  // The two remaining views show parts of the overview.
  for (const view of ['maintenance', 'archive'] as const)
    assert.ok(names(view).length > 0 && names(view).every((name: string): boolean => overview.includes(name)), view);
});

test('unavailable entries are excluded from normal views and recoverable separately', (): void => {
  const items: core.Repo[] = [repo(), repo({ name: 'removed', unavailable: true })];
  assert.deepEqual(
    core.selectRepos(items).map((item: core.Repo): string => item.name),
    ['project'],
  );
  assert.deepEqual(
    core.selectRepos(items, { view: 'unavailable' }).map((item: core.Repo): string => item.name),
    ['removed'],
  );
});

const context: core.PortfolioContext = { starThreshold: 2, settled: true };
const unused = (values: object = {}): core.Repo =>
  repo({ lastPush: '2025-06-01', stars: 0, internalUsers: 0, dependents: 0, imageDownloads: 0, ...values });

test('recommendation rules apply in order with bots, deprecation and CI', (): void => {
  assert.equal(recommend(repo({ botPrs: 12 }), now, context).decision, 'MAINTAIN');
  const deprecated: core.Repo = repo({
    registry: 'npm',
    packageName: 'pkg',
    packageDeprecated: true,
    packageDeprecationNote: 'Use other-pkg',
    registryDownloads: 900,
  });
  const archived: core.Recommendation = recommend(deprecated, now, context);
  assert.equal(archived.decision, 'ARCHIVE');
  assert.match(archived.reason, /npm package is deprecated: Use other-pkg\./);
  assert.equal(recommend({ ...deprecated, openIssues: 1 }, now, context).decision, 'MAINTAIN');
  assert.equal(recommend({ ...deprecated, openIssues: 10 }, now, context).decision, 'FOCUS');
  assert.equal(recommend({ ...deprecated, severeAlerts: 1 }, now, context).decision, 'FOCUS');
  assert.match(
    recommend(
      repo({ registry: 'packagist', packageName: 'v/p', packageDeprecated: true, packageDeprecationNote: 'v/q' }),
      now,
      context,
    ).reason,
    /Packagist package is abandoned in favor of v\/q\./,
  );
  const failing: core.Recommendation = recommend(repo({ ciStatus: 'failing', botPrs: 5 }), now, context);
  assert.equal(failing.decision, 'MAINTAIN');
  assert.match(failing.reason, /5 automated PRs, failing CI on the default branch\.$/);
  assert.equal(recommend(repo({ botPrs: 4 }), now, context).decision, 'KEEP');
});

test('work by people inside the repository changes no decision, and the reasons name the work they mean', (): void => {
  const internal: Fields = { internalIssues: 30, internalPrs: 30 };
  assert.equal(recommend(repo(internal), now, context).decision, 'KEEP');
  const archived: core.Recommendation = recommend(unused(internal), now, context);
  assert.equal(archived.decision, 'ARCHIVE');
  assert.match(archived.reason, /^No usage, open external work, or upkeep /);
  const kept: core.Repo = decide(repo(), 'KEEP', 'automatic', now, context);
  assert.equal(reconcile({ ...kept, ...internal }, now, context).decision, 'KEEP');
});

test('the inactivity archive rule counts unentered usage as none but needs every value the app reads', (): void => {
  const recorded: core.Recommendation = recommend(unused(), now, context);
  assert.equal(recorded.decision, 'ARCHIVE');
  assert.doesNotMatch(recorded.reason, /not recorded/);
  const unentered: core.Recommendation = recommend(
    unused({ internalUsers: null, dependents: null, imageDownloads: null }),
    now,
    context,
  );
  assert.equal(unentered.decision, 'ARCHIVE');
  assert.match(unentered.reason, /Usage was not recorded and is counted as none\. Review before archiving\.$/);
  for (const blocking of [
    { stars: null },
    { openIssues: null },
    { lastPush: '' },
    { registry: 'npm', packageName: 'pkg' },
    { registry: 'npm', packageName: 'pkg', registryDownloads: 3 },
    { imageDownloads: 1 },
    { registry: 'npm', packageName: 'pkg', registryDownloads: 0, registryDependents: 1 },
    { dependents: 1 },
    { stars: 2 },
    { stars: 3, ownerStarred: true },
    { lastPush: '2026-01-01' },
  ]) {
    assert.notEqual(recommend(unused(blocking), now, context).decision, 'ARCHIVE', JSON.stringify(blocking));
  }
  assert.equal(
    recommend(unused({ registry: 'npm', packageName: 'pkg', registryDownloads: 0 }), now, context).decision,
    'ARCHIVE',
  );
  assert.equal(recommend(unused({ stars: 2, ownerStarred: true }), now, context).decision, 'ARCHIVE');
  assert.equal(
    recommend(unused({ lastPush: '2026-12-20', lastChange: '2025-06-01', lastCommit: '2025-06-01' }), now, context)
      .decision,
    'ARCHIVE',
  );
  assert.equal(
    recommend(unused({ lastChange: '2026-12-01', lastCommit: '2025-06-01' }), now, context).decision,
    'MAINTAIN',
  );
});

test('becoming starred or deprecated replaces a manual decision, an undetermined star does not', (): void => {
  const base: core.Repo = decide(
    repo({ stars: 1, ownerStarred: true, registry: 'npm', packageName: 'pkg', packageDeprecated: false }),
    'MAINTAIN',
    'manual',
    now,
    context,
  );
  assert.equal(present(base.decisionBasis).starred, false);
  assert.equal(present(base.decisionBasis).packageDeprecated, false);
  const starred: core.Repo = reconcile({ ...base, stars: 3 }, now + 1000, context);
  assert.match(starred.decisionReason, /^The repository is now among the most-starred in the portfolio\./);
  assert.equal(starred.decisionSource, 'automatic');
  const deprecated: core.Repo = reconcile({ ...base, packageDeprecated: true }, now + 1000, context);
  assert.match(deprecated.decisionReason, /^The package was deprecated or abandoned\./);
  assert.equal(deprecated.decision, 'ARCHIVE');
  const undetermined: core.Repo = reconcile({ ...base, stars: 5, ownerStarred: null }, now + 1000, context);
  assert.equal(undetermined.decision, 'MAINTAIN');
  assert.equal(undetermined.decisionSource, 'manual');
});

test('decisions made before the new signals keep their decision and fill the new basis fields', (): void => {
  const oldBasis: core.Unchecked<core.DecisionBasis> = {
    at: '2026-06-01T00:00:00Z',
    archived: false,
    security: 'unknown',
    lifecycle: 'active',
    lastPush: '2026-05-30',
    openIssues: 0,
    openPrs: 0,
  };
  const manual: core.Repo = repo({
    decision: 'KEEP',
    decisionSource: 'manual',
    decisionBasis: oldBasis,
    stars: 5,
    ownerStarred: false,
    botPrs: 12,
    registry: 'npm',
    packageName: 'pkg',
    lastCommit: '2025-01-01',
    lastChange: '2025-01-01',
    lastPush: '2026-12-20',
  });
  assert.equal(present(manual.decisionBasis).starred, null);
  assert.equal(present(manual.decisionBasis).botPrs, null);
  assert.equal(present(manual.decisionBasis).packageDeprecated, null);
  const kept: core.Repo = reconcile(manual, now, context);
  assert.equal(kept.decision, 'KEEP');
  assert.equal(kept.decisionSource, 'manual');
  assert.equal(present(kept.decisionBasis).starred, true);
  assert.equal(present(kept.decisionBasis).botPrs, 12);
  assert.equal(present(kept.decisionBasis).lastCommit, '2025-01-01');
  assert.equal(present(kept.decisionBasis).lastChange, '2025-01-01');
  assert.equal(present(kept.decisionBasis).packageDeprecated, null);
  const firstRead: core.Repo = reconcile({ ...kept, packageDeprecated: true }, now + 1000, context);
  assert.equal(firstRead.decision, 'KEEP');
  assert.equal(firstRead.decisionSource, 'manual');
  assert.equal(present(firstRead.decisionBasis).packageDeprecated, true);
  assert.equal(reconcile(firstRead, now + 2000, context).decisionSource, 'manual');
  const quiet: core.Repo = unused({
    decision: 'KEEP',
    decisionSource: 'manual',
    decisionBasis: oldBasis,
    lastPush: '2026-12-20',
    lastCommit: '2025-01-01',
    lastChange: '2025-01-01',
  });
  assert.equal(recommend(quiet, now, context).decision, 'ARCHIVE');
  const switched: core.Repo = reconcile(quiet, now, context);
  assert.equal(switched.decision, 'KEEP');
  assert.equal(switched.decisionSource, 'manual');
});

test('the first arrival of bot counts re-runs automatic decisions once', (): void => {
  const oldBasis: core.Unchecked<core.DecisionBasis> = {
    at: '2026-06-01T00:00:00Z',
    archived: false,
    security: 'unknown',
    lifecycle: 'active',
    lastPush: '2026-05-30',
    openIssues: 6,
    openPrs: 6,
  };
  const automatic: core.Repo = repo({
    decision: 'FOCUS',
    decisionSource: 'automatic',
    decisionBasis: oldBasis,
    botPrs: 12,
  });
  const updated: core.Repo = reconcile(automatic, now, context);
  assert.equal(updated.decision, 'MAINTAIN');
  assert.match(updated.decisionReason, /^Recommendation inputs were updated\. /);
  assert.equal(present(updated.decisionBasis).botPrs, 12);
  assert.equal(reconcile(updated, now + 1000, context).decisionReason, updated.decisionReason);
  const manual: core.Repo = repo({ ...automatic, decisionSource: 'manual' });
  assert.equal(reconcile(manual, now, context).decision, 'FOCUS');
});

test('commit dates filled after a decision are never read as becoming inactive', (): void => {
  const day: number = 86400000;
  const ago = (days: number): string => new Date(now - days * day).toISOString();
  const stored: core.Repo = repo({
    decision: 'KEEP',
    decisionSource: 'manual',
    stars: 0,
    lastPush: ago(2),
    decisionBasis: {
      at: ago(200),
      archived: false,
      security: 'unknown',
      lifecycle: 'active',
      lastPush: ago(201),
      openIssues: 0,
      openPrs: 0,
    },
  });
  const loaded: core.Repo = reconcile(stored, now, context);
  const refreshed: core.Repo = reconcile(
    { ...loaded, lastCommit: ago(400), lastChange: ago(400), ownerStarred: false, botPrs: 3 },
    now + 1000,
    context,
  );
  assert.equal(recommend(refreshed, now, context).decision, 'ARCHIVE');
  // Later reconciles start from storage, as a page load does.
  const reloaded: core.Repo = unwrap(core.Repository.parse(JSON.parse(JSON.stringify(refreshed)))).data;
  for (const later of [now + 2000, now + 30 * day]) {
    const next: core.Repo = reconcile(reloaded, later, context);
    assert.equal(next.decision, 'KEEP');
    assert.equal(next.decisionSource, 'manual');
  }
  const recent: core.Repo = reconcile(
    { ...loaded, lastCommit: ago(300), lastChange: ago(300), ownerStarred: false, botPrs: 3 },
    now + 1000,
    context,
  );
  assert.equal(recent.decisionSource, 'manual');
  const inactive: core.Repo = reconcile(recent, now + 70 * day, context);
  assert.equal(inactive.decision, 'ARCHIVE');
  assert.match(inactive.decisionReason, /^The repository became inactive for a year .* or open external work\./);
});

test('starred status is recorded and compared only once every repository has known stars', (): void => {
  const oldBasis: core.Unchecked<core.DecisionBasis> = {
    at: '2026-06-01T00:00:00Z',
    archived: false,
    security: 'unknown',
    lifecycle: 'active',
    lastPush: '2026-05-30',
    openIssues: 0,
    openPrs: 0,
  };
  const zeros: core.Repo[] = Array.from(
    { length: 8 },
    (_: undefined, i: number): core.Repo => repo({ name: 'zero' + i, stars: 0, ownerStarred: false }),
  );
  // The repository's own star is unread: a provisional threshold must not be recorded as "not starred".
  const popular: core.Repo = repo({ name: 'popular', stars: 150 });
  const b: core.Repo = repo({
    name: 'b',
    stars: 30,
    decision: 'MAINTAIN',
    decisionSource: 'manual',
    decisionBasis: oldBasis,
  });
  const loaded: core.Repo = reconcile(b, now, core.portfolioContext([popular, ...zeros, b]));
  assert.equal(present(loaded.decisionBasis).starred, null);
  assert.equal(
    present(decide(b, 'KEEP', 'manual', now, core.portfolioContext([popular, ...zeros, b])).decisionBasis).starred,
    null,
  );
  const refreshed: core.Repo = { ...loaded, ownerStarred: false };
  const after: core.Repo = reconcile(refreshed, now + 1000, core.portfolioContext([popular, ...zeros, refreshed]));
  assert.deepEqual([after.decision, after.decisionSource], ['MAINTAIN', 'manual']);
  // Other repositories' stars arrive in later sync batches and move the threshold.
  const a: core.Repo = repo({
    name: 'a',
    stars: 2,
    ownerStarred: false,
    decision: 'KEEP',
    decisionSource: 'manual',
    decisionBasis: oldBasis,
  });
  const x: core.Repo = repo({ name: 'x', stars: 3, ownerStarred: false });
  const unread: core.Repo[] = Array.from(
    { length: 7 },
    (_: undefined, i: number): core.Repo => repo({ name: 'unread' + i, stars: 1 }),
  );
  const first: core.Repo = reconcile(a, now, core.portfolioContext([a, x, present(zeros[0]), ...unread]));
  const read: core.Repo[] = unread.map((item: core.Repo): core.Repo => ({ ...item, ownerStarred: true }));
  const second: core.Repo = reconcile(first, now + 1000, core.portfolioContext([first, x, present(zeros[0]), ...read]));
  assert.deepEqual([second.decision, second.decisionSource], ['KEEP', 'manual']);
  assert.equal(present(second.decisionBasis).starred, true);
  // A recorded "not starred" is not compared while newly added repositories are unread and the threshold is
  // provisional.
  const recorded: core.Repo = decide(repo({ name: 'c', stars: 2, ownerStarred: false }), 'MAINTAIN', 'manual', now, {
    starThreshold: 5,
    settled: true,
  });
  assert.equal(present(recorded.decisionBasis).starred, false);
  const kept: core.Repo = reconcile(recorded, now + 1000, { starThreshold: 2, settled: false });
  assert.deepEqual([kept.decision, kept.decisionSource], ['MAINTAIN', 'manual']);
});
