// The values a field can have, in the order the page shows them. The type of a field comes from its list: a value that is
// only in the type would compile, and normalizeRepo would then drop it from everything that is saved.
type Decisions = readonly ['KEEP', 'MAINTAIN', 'FOCUS', 'ARCHIVE'];
type Lifecycles = readonly ['active', 'maintenance', 'legacy', 'archive-review', 'archived'];
type SecurityStates = readonly ['unknown', 'good', 'attention', 'blocked'];
type Registries = readonly ['none', 'npm', 'packagist'];
type CiStates = readonly ['unknown', 'passing', 'failing', 'none'];
export type Decision = Decisions[number];
export type DecisionSource = 'automatic' | 'manual';
export type Lifecycle = Lifecycles[number];
export type Security = SecurityStates[number];
export type Registry = Registries[number];
export type PackageRegistry = Exclude<Registry, 'none'>;
export type CiStatus = CiStates[number];
export type Visibility = 'public' | 'private' | 'internal';
// What the usage rules compare, what a decision remembers, and every field that holds a number.
type UsageFields = readonly ['registryDownloads', 'dependents', 'internalUsers'];
type BasisNumbers = readonly [...UsageFields, 'openIssues', 'openPrs', 'severeAlerts', 'botPrs'];
type NumericFields = readonly [
  'dependents',
  'internalUsers',
  'registryDownloads',
  'releaseDownloads',
  'openIssues',
  'openPrs',
  'dependabotOpen',
  'severeAlerts',
  'stars',
  'forks',
  'watchers',
  'registryDependents',
  'internalIssues',
  'internalPrs',
  'botIssues',
  'botPrs',
  'commitsSinceRelease',
  'imageDownloads',
];
export type UsageField = UsageFields[number];
export type BasisNumber = BasisNumbers[number];
export type NumericField = NumericFields[number];

export const decisions: Decisions = ['KEEP', 'MAINTAIN', 'FOCUS', 'ARCHIVE'];
export const lifecycles: Lifecycles = ['active', 'maintenance', 'legacy', 'archive-review', 'archived'];
export const securityStates: SecurityStates = ['unknown', 'good', 'attention', 'blocked'];
export const registries: Registries = ['none', 'npm', 'packagist'];
export const ciStates: CiStates = ['unknown', 'passing', 'failing', 'none'];
export const numericFields: NumericFields = [
  'dependents',
  'internalUsers',
  'registryDownloads',
  'releaseDownloads',
  'openIssues',
  'openPrs',
  'dependabotOpen',
  'severeAlerts',
  'stars',
  'forks',
  'watchers',
  'registryDependents',
  'internalIssues',
  'internalPrs',
  'botIssues',
  'botPrs',
  'commitsSinceRelease',
  'imageDownloads',
];

export interface Limits {
  readonly backlog: number;
  readonly staleDays: number;
  readonly unusedDays: number;
  readonly botPrs: number;
  readonly starPercentile: number;
  readonly minStars: number;
  readonly ownStarMatters: number;
  readonly backlogGrowth: number;
  readonly backlogGrown: number;
  readonly usageDropPercent: number;
  readonly usageBeforeDrop: Readonly<Record<UsageField, number>>;
  readonly usageGrowth: number;
  readonly usageGrown: Readonly<Record<UsageField, number>>;
  readonly decisionHistory: number;
  readonly syncMinutes: number;
  readonly metricsPerSync: number;
  readonly metricsHours: number;
  readonly listItems: number;
  readonly chartWeeks: number;
  readonly notices: number;
}
// Every number in the rules. src/help.ts explains the rules with the same ones, so its text and the code cannot differ.
export const limits: Limits = {
  backlog: 10, // Open external issues and PRs that need focus.
  staleDays: 180, // Without a human commit.
  unusedDays: 365, // Without any commit, for archiving.
  botPrs: 5,
  starPercentile: 90,
  minStars: 2, // Among the most-starred of the portfolio.
  ownStarMatters: 100, // Above this many stars, your own makes no difference.
  // What replaces an existing decision.
  backlogGrowth: 3,
  backlogGrown: 20,
  usageDropPercent: 80,
  usageBeforeDrop: { registryDownloads: 100, dependents: 5, internalUsers: 3 },
  usageGrowth: 5,
  usageGrown: { registryDownloads: 1000, dependents: 10, internalUsers: 5 },
  decisionHistory: 10,
  // Reading from GitHub.
  syncMinutes: 30,
  metricsPerSync: 50,
  metricsHours: 6,
  listItems: 1000,
  chartWeeks: 78,
  notices: 100, // Kept in the list of notifications.
};

export interface Slug {
  owner: string;
  name: string;
}
// A published GitHub release and the downloads of its files.
export interface Release {
  tag: string;
  date: string;
  prerelease: boolean;
  downloads: number;
}
export interface DecisionEntry {
  decision: Decision;
  source: DecisionSource;
  reason: string;
  at: string;
}

// The recorded state a decision was made against. null means the signal was not known then.
export interface DecisionBasis extends Record<BasisNumber, number | null> {
  at: string;
  archived: boolean;
  security: Security;
  lifecycle: Lifecycle;
  lastPush: string;
  lastCommit: string;
  lastChange: string;
  upkeepAt: string;
  starred: boolean | null;
  packageDeprecated: boolean | null;
}

// Everything stored about one repository. null and '' mean "not read yet", never zero or false.
export interface Repo extends Slug, Record<NumericField, number | null> {
  id: string;
  githubId: number | null;
  syncOwner: string;
  unavailable: boolean;
  decision: Decision | null;
  decisionSource: DecisionSource | '';
  decisionReason: string;
  decisionBasis: DecisionBasis | null;
  decisionHistory: DecisionEntry[];
  priority: number;
  lifecycle: Lifecycle;
  security: Security;
  registry: Registry;
  archived: boolean;
  visibility: Visibility | '';
  fork: boolean;
  forkParent: string;
  template: boolean;
  mirror: boolean;
  ownerStarred: boolean | null;
  packageDeprecated: boolean | null;
  ciStatus: CiStatus;
  topics: string[];
  releases: Release[]; // The newest ones, newest first.
  packageName: string;
  packageDeprecationNote: string;
  language: string;
  description: string;
  license: string;
  defaultBranch: string;
  lastPush: string;
  lastCommit: string;
  lastChange: string;
  lastRelease: string;
  lastReleaseDate: string;
  significantRelease: string;
  refreshed: string;
  securityRefreshed: string;
  metricsAttemptedAt: string;
  ciRefreshed: string;
  lifecycleNote: string;
  notes: string;
}

export interface PortfolioContext {
  starThreshold: number;
  settled: boolean;
}
export interface Recommendation {
  decision: Decision;
  reason: string;
}
// Known field names with unchecked values: what storage, imports and API data may contain. `private` is from older data.
type Unchecked<T> = { readonly [K in keyof T]?: unknown };
export type RepoInput = Unchecked<Repo & { private: boolean }>;
type NoteField = 'notes' | 'lifecycleNote';
// For a field, the old text and the new one.
type Translations = Partial<Record<NoteField, Record<string, string>>>;

export function parseRepo(input: unknown): Slug | null {
  let value: string = String(input ?? '').trim();
  if (/^https?:\/\//i.test(value)) {
    if (!/^https?:\/\/(?:www\.)?github\.com\//i.test(value)) return null;
    value = value.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '');
  }
  value = value
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '');
  const match: RegExpExecArray | null = /^([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,100})$/i.exec(value);
  if (!match || match[2] === '.' || match[2] === '..') return null;
  return { owner: match[1]!, name: match[2]! };
}

// A GitHub user or organization: `name`, `@name` or the address of the profile.
export function parseUser(input: string): string | null {
  const name: string = input
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')
    .replace(/^@/, '');
  return /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(name) ? name : null;
}

export function repoKey(repo: Slug): string {
  return (repo.owner + '/' + repo.name).toLowerCase();
}

export function cleanNumber(value: unknown): number | null {
  if (value === '' || value == null || typeof value === 'boolean') return null;
  const number: number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

const basisNumbers: BasisNumbers = [
  'registryDownloads',
  'dependents',
  'internalUsers',
  'openIssues',
  'openPrs',
  'severeAlerts',
  'botPrs',
];

// Fields a basis lacks (decisions recorded before a signal existed) stay unknown, never false or 0,
// so a major-change rule only ever compares against a value that was actually recorded.
function normalizeBasis(value: Unchecked<DecisionBasis> | null | undefined): DecisionBasis | null {
  if (!value || typeof value !== 'object' || !Number.isFinite(Date.parse(value.at as string))) return null;
  const text = (key: keyof DecisionBasis): string => (typeof value[key] === 'string' ? value[key].slice(0, 40) : '');
  const basis: DecisionBasis = {
    at: String(value.at).slice(0, 40),
    archived: value.archived === true,
    security: (securityStates as readonly unknown[]).includes(value.security) ? value.security : 'unknown',
    lifecycle: (lifecycles as readonly unknown[]).includes(value.lifecycle) ? value.lifecycle : 'active',
    lastPush: text('lastPush'),
    lastCommit: text('lastCommit'),
    lastChange: text('lastChange'),
    // When dates were filled in after the decision; they describe that moment, not `at`.
    upkeepAt: text('upkeepAt'),
    starred: typeof value.starred === 'boolean' ? value.starred : null,
    packageDeprecated: typeof value.packageDeprecated === 'boolean' ? value.packageDeprecated : null,
  } as DecisionBasis;
  for (const key of basisNumbers) basis[key] = cleanNumber(value[key]);
  return basis;
}

export function decisionSnapshot(
  repo: Repo,
  now: number = Date.now(),
  context?: PortfolioContext,
): DecisionBasis | null {
  // Starred status against a threshold that is still moving would later read as "became starred".
  return normalizeBasis({
    ...repo,
    at: new Date(now).toISOString(),
    starred: context?.settled ? starredState(repo, context) : null,
  });
}

function ageAtLeast(value: string, now: number, days: number): boolean {
  const date: number = Date.parse(value);
  return Number.isFinite(date) && now - date >= days * 86400000;
}

export function recommendDecision(repo: Repo, now: number = Date.now(), context?: PortfolioContext): Recommendation {
  if (isArchived(repo)) return { decision: 'ARCHIVE', reason: 'The repository is marked as archived.' };
  if (repo.security === 'blocked' || repo.security === 'attention' || (repo.severeAlerts ?? 0) > 0) {
    return { decision: 'FOCUS', reason: 'Security work needs attention.' };
  }
  if (repo.openIssues != null && repo.openPrs != null && backlog(repo) >= limits.backlog) {
    return { decision: 'FOCUS', reason: 'The external backlog has at least ' + limits.backlog + ' open items.' };
  }
  const noOpenWork: boolean = repo.openIssues === 0 && repo.openPrs === 0;
  if (repo.registry !== 'none' && repo.packageDeprecated === true && noOpenWork) {
    const note: string = repo.packageDeprecationNote;
    const state: string =
      repo.registry === 'npm'
        ? 'The npm package is deprecated' + (note ? ': ' + note : '')
        : 'The Packagist package is abandoned' + (note ? ' in favor of ' + note : '');
    return { decision: 'ARCHIVE', reason: state + '. No external work is open. Review before archiving.' };
  }
  // Usage the owner has not entered counts as none. Everything the app reads itself must be known.
  const manualUsage: (number | null)[] = [repo.internalUsers, repo.dependents, repo.imageDownloads];
  const unused: boolean =
    manualUsage.every((value: number | null): boolean => (value ?? 0) === 0) &&
    (repo.registryDependents ?? 0) === 0 &&
    (repo.registry === 'none' || repo.registryDownloads === 0) &&
    starredState(repo, context) === false;
  if (unused && noOpenWork && ageAtLeast(upkeepDate(repo), now, limits.unusedDays)) {
    const unentered: string = manualUsage.some((value: number | null): value is null => value == null)
      ? 'Usage was not recorded and is counted as none. '
      : '';
    return {
      decision: 'ARCHIVE',
      reason:
        'No usage, open external work, or upkeep for at least ' +
        limits.unusedDays +
        ' days. ' +
        unentered +
        'Review before archiving.',
    };
  }
  const signals: string[] = [];
  if (['maintenance', 'legacy', 'archive-review'].includes(repo.lifecycle)) signals.push('lifecycle ' + repo.lifecycle);
  if (isStale(repo, now))
    signals.push((repo.lastCommit ? 'no human commits' : 'no updates') + ' for over ' + limits.staleDays + ' days');
  if (backlog(repo) > 0) signals.push('open external work');
  if ((repo.botPrs ?? 0) >= limits.botPrs) signals.push(repo.botPrs + ' automated PRs');
  if (repo.ciStatus === 'failing') signals.push('failing CI on the default branch');
  if (signals.length) return { decision: 'MAINTAIN', reason: 'Maintenance signals: ' + signals.join(', ') + '.' };
  return { decision: 'KEEP', reason: 'No strong maintenance or archive signal is recorded.' };
}

function majorChange(repo: Repo, basis: DecisionBasis, now: number, context?: PortfolioContext): string {
  if (repo.archived !== basis.archived || (repo.lifecycle === 'archived') !== (basis.lifecycle === 'archived'))
    return 'Archive status changed.';
  if (
    (repo.security === 'blocked' && basis.security !== 'blocked') ||
    ((repo.severeAlerts ?? 0) > 0 && !(basis.severeAlerts! > 0))
  )
    return 'A blocked security state or high/critical alert appeared.';
  if (
    (basis.security === 'blocked' && repo.security === 'good') ||
    (basis.severeAlerts! > 0 && repo.severeAlerts === 0)
  )
    return 'A previously blocking security signal was resolved.';
  const oldBacklog: number | null =
    basis.openIssues == null || basis.openPrs == null ? null : basis.openIssues + basis.openPrs;
  if (
    oldBacklog != null &&
    backlog(repo) >= limits.backlogGrown &&
    backlog(repo) >= Math.max(1, oldBacklog) * limits.backlogGrowth &&
    repo.openIssues != null &&
    repo.openPrs != null
  )
    return (
      'The external backlog grew at least ' +
      limits.backlogGrowth +
      '-fold to ' +
      limits.backlogGrown +
      ' or more items.'
    );
  if (basis.packageDeprecated === false && repo.packageDeprecated === true)
    return 'The package was deprecated or abandoned.';
  if (context?.settled && basis.starred === false && starredState(repo, context) === true)
    return 'The repository is now among the most-starred in the portfolio.';
  // Registry dependents and image downloads stay out of these two rules: the deps.dev count resets with each
  // npm release, and an all-time download total cannot fall and grows without any change in use.
  const usage: UsageFields = ['registryDownloads', 'dependents', 'internalUsers'];
  const dropped: boolean = usage.some(
    (key: UsageField): boolean =>
      basis[key]! >= limits.usageBeforeDrop[key] &&
      repo[key] != null &&
      repo[key] * 100 <= basis[key]! * (100 - limits.usageDropPercent),
  );
  if (dropped && ageAtLeast(activityDate(repo), now, limits.staleDays))
    return 'Recorded usage fell at least ' + limits.usageDropPercent + '% and activity is stale.';
  const grew: boolean = usage.some(
    (key: UsageField): boolean =>
      basis[key] != null &&
      repo[key]! >= limits.usageGrown[key] &&
      repo[key]! >= Math.max(1, basis[key]) * limits.usageGrowth,
  );
  if (grew) return 'Recorded usage grew at least ' + limits.usageGrowth + '-fold to a significant level.';
  // A basis recorded before commit dates existed holds only lastPush; switching to commit dates is not "became inactive".
  const comparable: boolean = !!(basis.lastChange || basis.lastCommit) || !(repo.lastChange || repo.lastCommit);
  const recordedAt: number = Date.parse(basis.upkeepAt) || Date.parse(basis.at);
  if (
    comparable &&
    ageAtLeast(upkeepDate(repo), now, limits.unusedDays) &&
    !ageAtLeast(upkeepDate(basis), recordedAt, limits.unusedDays) &&
    recommendDecision(repo, now, context).decision === 'ARCHIVE'
  )
    return 'The repository became inactive for a year with no recorded usage or open external work.';
  return '';
}

export function setDecision(
  repo: Repo,
  decision: Decision,
  source: DecisionSource = 'manual',
  reason: string = '',
  now: number = Date.now(),
  context?: PortfolioContext,
): Repo {
  if (!decisions.includes(decision)) throw Error('Invalid portfolio decision.');
  const at: string = new Date(now).toISOString();
  const history: DecisionEntry[] = [...(repo.decisionHistory ?? [])];
  if (repo.decision && repo.decision !== decision) {
    history.push({
      decision: repo.decision,
      source: repo.decisionSource || 'manual',
      reason: repo.decisionReason || 'Existing decision.',
      at,
    });
  }
  return {
    ...repo,
    decision,
    decisionSource: source,
    decisionReason: reason || (source === 'manual' ? 'Selected manually.' : 'Recommended automatically.'),
    decisionBasis: decisionSnapshot(repo, now, context),
    decisionHistory: history.slice(-limits.decisionHistory),
  };
}

export function reconcileDecision(repo: Repo, now: number = Date.now(), context?: PortfolioContext): Repo {
  const recommend = (prefix: string): Repo => {
    const recommendation: Recommendation = recommendDecision(repo, now, context);
    return setDecision(repo, recommendation.decision, 'automatic', prefix + recommendation.reason, now, context);
  };
  if (isArchived(repo)) {
    if (
      repo.decision === 'ARCHIVE' &&
      repo.decisionBasis?.archived === repo.archived &&
      repo.decisionBasis?.lifecycle === repo.lifecycle
    )
      return repo;
    return recommend('');
  }
  if (!repo.decision) return recommend('');
  if (!repo.decisionBasis)
    return {
      ...repo,
      decisionBasis: decisionSnapshot(repo, now, context),
      decisionReason: repo.decisionReason || 'Existing decision retained.',
    };
  if (
    repo.decisionSource === 'automatic' &&
    (repo.decisionBasis.openIssues == null || repo.decisionBasis.openPrs == null) &&
    repo.openIssues != null &&
    repo.openPrs != null
  ) {
    return recommend('Initial backlog metrics are now available. ');
  }
  // Automatic decisions made before bots were counted separately may rest on inflated work counts or the old archive rule.
  if (repo.decisionSource === 'automatic' && repo.decisionBasis.botPrs == null && repo.botPrs != null) {
    return recommend('Recommendation inputs were updated. ');
  }
  const change: string = majorChange(repo, repo.decisionBasis, now, context);
  if (change) return recommend(change + ' ');
  // Fill unknown baseline fields as data becomes available without moving known baselines.
  const basis: DecisionBasis = { ...repo.decisionBasis };
  for (const key of basisNumbers) if (basis[key] == null && repo[key] != null) basis[key] = repo[key];
  for (const key of ['lastPush', 'lastCommit', 'lastChange'] as const) {
    if (!basis[key] && repo[key]) Object.assign(basis, { [key]: repo[key], upkeepAt: new Date(now).toISOString() });
  }
  if (basis.security === 'unknown' && repo.security !== 'unknown') basis.security = repo.security;
  if (basis.starred == null && context?.settled) basis.starred = starredState(repo, context);
  if (basis.packageDeprecated == null && typeof repo.packageDeprecated === 'boolean')
    basis.packageDeprecated = repo.packageDeprecated;
  return { ...repo, decisionBasis: basis };
}

export function normalizeRepo(input: RepoInput): Repo {
  if (!input || typeof input !== 'object') throw Error('Invalid repository.');
  const slug: Slug | null = parseRepo(String(input.owner ?? '') + '/' + String(input.name ?? ''));
  if (!slug) throw Error('Invalid GitHub identifier.');
  const str = (key: keyof RepoInput, max: number = 500): string =>
    typeof input[key] === 'string' ? input[key].slice(0, max) : '';
  const githubId: number | null = cleanNumber(input.githubId);
  const decision: unknown = (decisions as readonly unknown[]).includes(input.decision) ? input.decision : null;
  const repo: Repo = {
    ...slug,
    id: githubId
      ? 'gh-' + githubId
      : typeof input.id === 'string' && input.id.startsWith('demo-')
        ? input.id.slice(0, 100)
        : repoKey(slug),
    githubId: githubId || null,
    syncOwner:
      typeof input.syncOwner === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(input.syncOwner)
        ? input.syncOwner.toLowerCase()
        : '',
    unavailable: input.unavailable === true,
    decision,
    decisionSource: decision ? (input.decisionSource === 'automatic' ? 'automatic' : 'manual') : '',
    decisionReason: typeof input.decisionReason === 'string' ? input.decisionReason.slice(0, 500) : '',
    decisionBasis: normalizeBasis(input.decisionBasis as Unchecked<DecisionBasis> | null | undefined),
    decisionHistory: Array.isArray(input.decisionHistory)
      ? input.decisionHistory
          .filter((entry: DecisionEntry | null): boolean | null => entry && decisions.includes(entry.decision))
          .slice(-10)
          .map(
            (entry: DecisionEntry): DecisionEntry => ({
              decision: entry.decision,
              source: entry.source === 'automatic' ? 'automatic' : 'manual',
              reason: typeof entry.reason === 'string' ? entry.reason.slice(0, 500) : '',
              at: typeof entry.at === 'string' ? entry.at.slice(0, 40) : '',
            }),
          )
      : [],
    priority: [1, 2, 3, 4, 5].includes(Number(input.priority)) ? Number(input.priority) : 3,
    lifecycle: (lifecycles as readonly unknown[]).includes(input.lifecycle) ? input.lifecycle : 'active',
    security: (securityStates as readonly unknown[]).includes(input.security) ? input.security : 'unknown',
    registry: (registries as readonly unknown[]).includes(input.registry) ? input.registry : 'none',
    archived: input.archived === true,
    // Older data stored only `private`; it maps to visibility until the next refresh reads the real value.
    visibility: (['public', 'private', 'internal'] as readonly unknown[]).includes(input.visibility)
      ? input.visibility
      : input.private === true
        ? 'private'
        : '',
    fork: input.fork === true,
    template: input.template === true,
    mirror: input.mirror === true,
    ownerStarred: typeof input.ownerStarred === 'boolean' ? input.ownerStarred : null,
    packageDeprecated: typeof input.packageDeprecated === 'boolean' ? input.packageDeprecated : null,
    ciStatus: (ciStates as readonly unknown[]).includes(input.ciStatus) ? input.ciStatus : 'unknown',
    topics: Array.isArray(input.topics)
      ? input.topics
          .filter((topic: unknown): topic is string => typeof topic === 'string')
          .map((topic: string): string => topic.slice(0, 50))
          .slice(0, 20)
      : [],
  } as Repo;
  repo.releases = (Array.isArray(input.releases) ? (input.releases as (Unchecked<Release> | null)[]) : [])
    .flatMap((item: Unchecked<Release> | null): Release | never[] => {
      if (
        typeof item?.tag !== 'string' ||
        !item.tag ||
        typeof item.date !== 'string' ||
        !Number.isFinite(Date.parse(item.date))
      )
        return [];
      return {
        tag: item.tag.slice(0, 100),
        date: item.date.slice(0, 40),
        prerelease: item.prerelease === true,
        downloads: cleanNumber(item.downloads) ?? 0,
      };
    })
    .sort((a: Release, b: Release): number => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, 100);
  const parent: Slug | null = parseRepo(str('forkParent'));
  repo.forkParent = parent ? parent.owner + '/' + parent.name : '';
  for (const key of numericFields) repo[key] = cleanNumber(input[key]);
  for (const key of [
    'packageName',
    'lastPush',
    'lastRelease',
    'lastReleaseDate',
    'significantRelease',
    'lifecycleNote',
    'language',
    'description',
    'refreshed',
    'securityRefreshed',
    'metricsAttemptedAt',
    'packageDeprecationNote',
  ] as const)
    repo[key] = str(key);
  for (const key of ['lastCommit', 'lastChange', 'ciRefreshed'] as const) repo[key] = str(key, 40);
  repo.defaultBranch = str('defaultBranch', 255);
  repo.license = str('license', 100);
  repo.notes = str('notes', 20000);
  // Translate only unchanged built-in examples. Preserve user-edited notes.
  if (repo.owner === 'acme-labs') {
    const examples: Record<string, Translations> = {
      'demo-1:design-tokens': {
        notes: {
          'Esimerkkidata: laaja sisäinen käyttö.': 'Example data: widely used internally.',
          'Esimerkkidata: laaja sisäinen käyttö. Seuraa uuden major-version migraatiota.':
            'Example data: widely used internally. Track the next major version migration.',
        },
      },
      'demo-2:legacy-client': {
        notes: {
          'Esimerkkidata: korvaaja on käytössä.': 'Example data: a replacement is in use.',
          'Esimerkkidata: korvaaja on käytössä, ylläpidetään vain tietoturvakorjaukset.':
            'Example data: a replacement is in use, with security fixes only.',
        },
        lifecycleNote: { 'Korvaava kirjasto saatavilla': 'A replacement library is available' },
      },
      'demo-3:old-build-tools': {
        notes: {
          'Esimerkkidata: tarkista riippuvuudet ennen arkistointia.':
            'Example data: check dependencies before archiving.',
          'Esimerkkidata: käytöstä poistunut, tarkista viimeiset riippuvuudet ennen arkistointia.':
            'Example data: no longer used. Check remaining dependencies before archiving.',
        },
        lifecycleNote: { 'Tarkistus ennen arkistointia': 'Review before archiving' },
      },
    };
    const translations: Translations | undefined = examples[repo.id + ':' + repo.name];
    for (const field of ['notes', 'lifecycleNote'] as const) {
      if (translations?.[field] && Object.hasOwn(translations[field], repo[field]))
        repo[field] = translations[field][repo[field]]!;
    }
  }
  return repo;
}

// The entry an address, an open editor or a finished request refers to. An entry added by hand is known by its name until
// the first sync gives it GitHub's id, so an id from before that moment is found by name.
export function findRepo(repos: readonly Repo[], id: string): Repo | undefined {
  return (
    repos.find((repo: Repo): boolean => repo.id === id) ?? repos.find((repo: Repo): boolean => repoKey(repo) === id)
  );
}

// Adds metrics to the repository they were requested for. `read` is the entry as it was then. Meanwhile it may have been
// removed or renamed, which drops the metrics, or connected to another package, which drops what was read about the old one.
export function applyMetrics(repos: readonly Repo[], read: Repo, patch: Partial<Repo>): Repo[] {
  const current: Repo | undefined = findRepo(repos, read.id);
  if (!current || repoKey(current) !== repoKey(read)) return [...repos];
  const {
    registry,
    packageName,
    registryDownloads,
    registryDependents,
    packageDeprecated,
    packageDeprecationNote,
    ...rest
  }: Partial<Repo> = patch;
  const samePackage: boolean = current.registry === read.registry && current.packageName === read.packageName;
  return repos.map(
    (repo: Repo): Repo => (repo === current ? normalizeRepo({ ...current, ...(samePackage ? patch : rest) }) : repo),
  );
}

// `next`, but with the object from `old` for every repository whose content is the same. The database returns new objects
// on every read; after this, a different object means a real change.
export function keepUnchanged(old: readonly Repo[], next: readonly Repo[]): Repo[] {
  const known: Map<string, Repo> = new Map(old.map((repo: Repo): [string, Repo] => [repo.id, repo]));
  return next.map((repo: Repo): Repo => {
    const before: Repo | undefined = known.get(repo.id);
    return before && JSON.stringify(before) === JSON.stringify(repo) ? before : repo;
  });
}

// Two entries may share a name only while GitHub's ids tell them apart, as after a repository was deleted and recreated.
export function assertUnique(repos: readonly Repo[]): void {
  const keys: Map<string, number | null> = new Map();
  for (const repo of repos) {
    const key: string = repoKey(repo);
    if (keys.has(key) && (!repo.githubId || !keys.get(key) || keys.get(key) === repo.githubId))
      throw Error('Duplicate repository in portfolio: ' + key);
    keys.set(key, repo.githubId);
  }
  if (new Set(repos.map((repo: Repo): string => repo.id)).size !== repos.length)
    throw Error('The portfolio contains duplicate identifiers.');
}

export function normalizePortfolio(items: unknown): Repo[] {
  if (!Array.isArray(items)) throw Error('The JSON file is missing the repositories list.');
  const repos: Repo[] = items.map(normalizeRepo);
  assertUnique(repos);
  return repos;
}

// Activity: the last human commit on the default branch. Before commits are read, the last push to any branch.
export function activityDate(repo: Pick<Repo, 'lastCommit' | 'lastPush'>): string {
  return repo.lastCommit || repo.lastPush;
}

// Upkeep: the last change of any kind on the default branch, including merged bot PRs.
export function upkeepDate(repo: Pick<Repo, 'lastChange' | 'lastCommit' | 'lastPush'>): string {
  return repo.lastChange || repo.lastCommit || repo.lastPush;
}

// Stars from anyone but you. Unknown until your own star has been checked.
export function outsideStars(repo: Repo): number | null {
  if (repo.stars == null) return null;
  if (repo.stars === 0 || repo.stars > limits.ownStarMatters) return repo.stars;
  if (repo.ownerStarred == null) return null;
  return repo.ownerStarred ? repo.stars - 1 : repo.stars;
}

// The percentile (nearest rank) of outside stars across the active portfolio above which a repository is among the most-starred.
// `settled`: every active repository's outside stars are known, so reading more of them cannot move the threshold.
export function portfolioContext(repos: readonly Repo[]): PortfolioContext {
  const active: Repo[] = repos.filter(
    (repo: Repo): boolean => !repo.id?.startsWith('demo-') && !repo.unavailable && !isArchived(repo),
  );
  const values: number[] = active
    .map(outsideStars)
    .filter((value: number | null): value is number => value != null)
    .sort((a: number, b: number): number => a - b);
  const percentile: number = values.length ? values[Math.ceil((limits.starPercentile * values.length) / 100) - 1]! : 0;
  return { starThreshold: Math.max(limits.minStars, percentile), settled: values.length === active.length };
}

// true or false when known. While the owner's star is unread, raw stars are an upper bound: below the threshold means not starred.
export function starredState(repo: Repo, context?: Pick<PortfolioContext, 'starThreshold'>): boolean | null {
  const threshold: number = context?.starThreshold ?? limits.minStars;
  const outside: number | null = outsideStars(repo);
  if (outside != null) return outside >= threshold;
  if (repo.stars != null && repo.stars < threshold) return false;
  return null;
}

// Archived on GitHub, or marked as archived here.
export function isArchived(repo: Pick<Repo, 'archived' | 'lifecycle'>): boolean {
  return repo.archived || repo.lifecycle === 'archived';
}

export function isStale(repo: Repo, now: number = Date.now()): boolean {
  const active: number = Date.parse(activityDate(repo));
  return !isArchived(repo) && Number.isFinite(active) && now - active > limits.staleDays * 86400000;
}

export function needsAttention(repo: Repo, now: number = Date.now()): boolean {
  return (
    !isArchived(repo) &&
    (['attention', 'blocked'].includes(repo.security) ||
      ['maintenance', 'legacy'].includes(repo.lifecycle) ||
      repo.decision === 'FOCUS' ||
      isStale(repo, now) ||
      (repo.dependabotOpen ?? 0) > 0 ||
      repo.ciStatus === 'failing' ||
      (repo.botPrs ?? 0) >= limits.botPrs)
  );
}

export function isArchiveCandidate(repo: Repo): boolean {
  return !isArchived(repo) && (repo.lifecycle === 'archive-review' || repo.decision === 'ARCHIVE');
}

export function backlog(repo: Repo): number {
  return (repo.openIssues ?? 0) + (repo.openPrs ?? 0);
}
const internalWork = (repo: Repo): number => (repo.internalIssues ?? 0) + (repo.internalPrs ?? 0);
const automatedWork = (repo: Repo): number => (repo.botIssues ?? 0) + (repo.botPrs ?? 0);

// The kinds of repository there are. A plain repository is a source; the filter has no 'archived', because that is a view.
type SpecialTypes = readonly ['fork', 'template', 'mirror'];
type RepoTypes = readonly ['public', 'private', 'internal', 'source', ...SpecialTypes, 'archived'];
export type SpecialType = SpecialTypes[number];
export type RepoType = RepoTypes[number];
export const repoTypes: RepoTypes = [
  'public',
  'private',
  'internal',
  'source',
  'fork',
  'template',
  'mirror',
  'archived',
];
const specialTypes: SpecialTypes = ['fork', 'template', 'mirror'];
export function typesOf(repo: Repo): RepoType[] {
  const special: SpecialType[] = specialTypes.filter((type: SpecialType): boolean => repo[type]);
  return [
    ...(repo.visibility ? [repo.visibility] : []),
    ...(special.length ? special : (['source'] as const)),
    ...(isArchived(repo) ? (['archived'] as const) : []),
  ];
}

export type View = 'overview' | 'maintenance' | 'archive' | 'archived' | 'unavailable';
// Which lists a repository is on. It is on exactly one of overview, archived and unavailable. The other two are parts of the overview.
export function inView(repo: Repo, view: string, now: number = Date.now()): boolean {
  if (repo.unavailable || view === 'unavailable') return repo.unavailable && view === 'unavailable';
  if (isArchived(repo) || view === 'archived') return isArchived(repo) && view === 'archived';
  return view === 'maintenance' ? needsAttention(repo, now) : view === 'archive' ? isArchiveCandidate(repo) : true;
}

export interface Selection {
  view?: string;
  query?: string;
  decision?: string;
  health?: string;
  sort?: string;
  hiddenTypes?: ReadonlySet<RepoType>;
  now?: number;
}
// A repository of several types is hidden when any of them is in `hiddenTypes`.
export function selectRepos(
  repos: readonly Repo[],
  {
    view = 'overview',
    query = '',
    decision = '',
    health = '',
    sort = 'priority',
    hiddenTypes = new Set<RepoType>(),
    now = Date.now(),
  }: Selection = {},
): Repo[] {
  const needle: string = query.trim().toLocaleLowerCase('en-US');
  const filtered: Repo[] = repos.filter((repo: Repo): boolean => {
    if (!inView(repo, view, now) || typesOf(repo).some((type: RepoType): boolean => hiddenTypes.has(type)))
      return false;
    if (decision && repo.decision !== decision) return false;
    if (health === 'attention' && !needsAttention(repo, now)) return false;
    if (
      health === 'security' &&
      !(['attention', 'blocked', 'unknown'].includes(repo.security) || (repo.dependabotOpen ?? 0) > 0)
    )
      return false;
    if (health === 'stale' && !isStale(repo, now)) return false;
    if (health === 'archive' && !isArchiveCandidate(repo)) return false;
    return (
      !needle ||
      [repoKey(repo), repo.packageName, repo.language, repo.notes, repo.lifecycleNote]
        .join(' ')
        .toLocaleLowerCase('en-US')
        .includes(needle)
    );
  });
  const nameOrder = (a: Repo, b: Repo): number => repoKey(a).localeCompare(repoKey(b), 'en-US');
  return filtered.sort((a: Repo, b: Repo): number => {
    if (sort === 'name') return nameOrder(a, b);
    if (sort === 'backlog') return backlog(b) - backlog(a) || nameOrder(a, b);
    if (sort === 'internal') return internalWork(b) - internalWork(a) || nameOrder(a, b);
    if (sort === 'automated') return automatedWork(b) - automatedWork(a) || nameOrder(a, b);
    if (sort === 'downloads') return (b.registryDownloads ?? -1) - (a.registryDownloads ?? -1) || nameOrder(a, b);
    if (sort === 'updated')
      return (Date.parse(activityDate(b)) || 0) - (Date.parse(activityDate(a)) || 0) || nameOrder(a, b);
    return b.priority - a.priority || backlog(b) - backlog(a) || nameOrder(a, b);
  });
}

// The figures at the top of a view. They count all its repositories, whatever the filters.
export interface Figure {
  label: string;
  icon: string;
  tone: '' | 'teal' | 'amber' | 'red';
  value: string;
  note: string;
}
export function figures(repos: readonly Repo[], view: string, now: number = Date.now()): Figure[] {
  const shown: Repo[] = repos.filter((repo: Repo): boolean => inView(repo, view, now));
  const count = (test: (repo: Repo) => boolean): string => formatNumber(shown.filter(test).length);
  // What has never been read is unknown, not zero.
  const known = (...keys: NumericField[]): boolean =>
    shown.some((repo: Repo): boolean => keys.some((key: NumericField): boolean => repo[key] != null));
  const sum = (...keys: NumericField[]): string =>
    formatNumber(
      known(...keys)
        ? shown.reduce(
            (total: number, repo: Repo): number =>
              keys.reduce((part: number, key: NumericField): number => part + (repo[key] ?? 0), total),
            0,
          )
        : null,
    );
  const repositories = (note: string): Figure => ({
    label: 'Repositories',
    icon: 'repo',
    tone: '',
    value: count((): boolean => true),
    note,
  });
  const downloads: Figure = {
    label: 'Registry downloads',
    icon: 'download',
    tone: 'teal',
    value: sum('registryDownloads'),
    note: 'npm and Packagist · last 30 days',
  };
  const work: Figure = {
    label: 'Open external work',
    icon: 'list',
    tone: 'amber',
    value: sum('openIssues', 'openPrs'),
    note: sum('openIssues') + ' issues · ' + sum('openPrs') + ' PRs',
  };
  // The same signals as in the rule that recommends ARCHIVE for what nobody uses. Without a registry, downloads do not count.
  const usage: readonly NumericField[] = [
    'registryDownloads',
    'dependents',
    'registryDependents',
    'internalUsers',
    'imageDownloads',
  ];
  const used: Figure = {
    label: 'Still in use',
    icon: 'users',
    tone: 'red',
    value: known(...usage)
      ? count((repo: Repo): boolean =>
          usage.some(
            (key: NumericField): boolean =>
              (repo[key] ?? 0) > 0 && (key !== 'registryDownloads' || repo.registry !== 'none'),
          ),
        )
      : formatNumber(null),
    note: 'downloads, dependents or internal users',
  };
  const packages: Figure = {
    label: 'Packages',
    icon: 'package',
    tone: 'amber',
    value: count((repo: Repo): boolean => repo.registry !== 'none'),
    note:
      count((repo: Repo): boolean => repo.registry !== 'none' && repo.packageDeprecated === true) +
      ' deprecated or abandoned',
  };
  if (view === 'maintenance')
    return [
      repositories(
        count((repo: Repo): boolean => repo.decision === 'FOCUS') +
          ' FOCUS · ' +
          (shown.some((repo: Repo): boolean => repo.ciStatus !== 'unknown')
            ? count((repo: Repo): boolean => repo.ciStatus === 'failing') + ' with failing CI'
            : 'CI not checked'),
      ),
      {
        label: 'Security',
        icon: 'shield',
        tone: 'red',
        value: count(
          (repo: Repo): boolean => ['attention', 'blocked'].includes(repo.security) || (repo.dependabotOpen ?? 0) > 0,
        ),
        note: known('dependabotOpen')
          ? 'Dependabot: ' + sum('dependabotOpen') + ' open · ' + sum('severeAlerts') + ' high or critical'
          : 'Dependabot not checked',
      },
      {
        label: 'Not updated',
        icon: 'clock',
        tone: '',
        value: count((repo: Repo): boolean => isStale(repo, now)),
        note: 'for more than ' + limits.staleDays + ' days',
      },
      { ...work, note: work.note + ' · ' + sum('botPrs') + ' automated PRs' },
    ];
  if (view === 'archive')
    return [
      repositories(
        count((repo: Repo): boolean => repo.decision === 'ARCHIVE') +
          ' decided ARCHIVE · ' +
          count((repo: Repo): boolean => repo.lifecycle === 'archive-review') +
          ' marked for review',
      ),
      used,
      downloads,
      work,
    ];
  if (view === 'archived')
    return [
      repositories(
        count((repo: Repo): boolean => repo.archived) +
          ' on GitHub · ' +
          count((repo: Repo): boolean => !repo.archived) +
          ' only here',
      ),
      used,
      downloads,
      packages,
    ];
  if (view === 'unavailable')
    return [
      repositories('kept until you remove them'),
      {
        label: 'With your notes',
        icon: 'edit',
        tone: 'teal',
        value: count((repo: Repo): boolean => !!(repo.notes || repo.lifecycleNote)),
        note: 'notes or a lifecycle rationale',
      },
      {
        label: 'Decided by you',
        icon: 'review',
        tone: '',
        value: count((repo: Repo): boolean => repo.decisionSource === 'manual'),
        note: count((repo: Repo): boolean => repo.decisionSource === 'automatic') + ' recommended',
      },
      packages,
    ];
  return [
    repositories(
      decisions
        .map(
          (decision: Decision): string => count((repo: Repo): boolean => repo.decision === decision) + ' ' + decision,
        )
        .join(' · '),
    ),
    downloads,
    work,
    {
      label: 'Needs attention',
      icon: 'alert',
      tone: 'red',
      value: count((repo: Repo): boolean => needsAttention(repo, now)),
      note: 'in the maintenance view',
    },
  ];
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char: string): string =>
      (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }) as Record<string, string>)[char]!,
  );
}

// The parts of GitHub's GraphQL types these functions read. A deleted account is null.
export interface WorkItem {
  authorAssociation: string;
  author: { __typename: string; login: string } | null;
}
export interface Commit {
  committedDate: string;
  author: { name: string | null; user: { login: string } | null } | null;
}
export interface ReleaseFile {
  downloadCount: number;
}
export interface ReleaseFiles {
  releaseAssets: { nodes: readonly (ReleaseFile | null)[] | null };
}
export interface WorkflowRun {
  workflow_id: number;
  status: string | null;
  conclusion: string | null;
  event: string;
}

const botName = (value: string | null | undefined): boolean => /\[bot\]$/i.test(value ?? '');

// Who opened an issue or a PR: someone who belongs to the repository, anyone else, or a bot, whatever its rights are.
export type WorkGroup = 'internal' | 'external' | 'automated';
export function groupOf(item: WorkItem): WorkGroup {
  if (item.author?.__typename === 'Bot' || botName(item.author?.login)) return 'automated';
  return ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(item.authorAssociation) ? 'internal' : 'external';
}

export type WorkCounts = Record<WorkGroup, number>;
export function countWork(items: readonly WorkItem[]): WorkCounts {
  const counts: WorkCounts = { internal: 0, external: 0, automated: 0 };
  for (const item of items) counts[groupOf(item)]++;
  return counts;
}

export const day: number = 86400000;
export const week: number = 7 * day;
export const isoDate = (time: number): string => new Date(time).toISOString().slice(0, 10);
// The start of a week: Monday, 0:00 UTC.
export function monday(time: number): number {
  const midnight: number = Math.floor(time / day) * day;
  return midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * day;
}

// How many issues or PRs each group opened per week. `cut`: weeks are missing, because there were too many to read.
export interface OpenedWeek extends WorkCounts {
  start: string;
}
export interface OpenedWork {
  weeks: OpenedWeek[];
  cut: boolean;
}
export interface DatedItem extends WorkItem {
  createdAt: string;
}
// `items` are the newest ones, newest first, and `all` tells whether there are no others. Counts the last full weeks from the
// first item on, but no week that was not read completely.
export function openedWeeks(items: readonly DatedItem[], all: boolean, now: number = Date.now()): OpenedWork {
  const end: number = monday(now);
  const start: number = end - limits.chartWeeks * week;
  const oldest: number = items.length ? Date.parse(items.at(-1)!.createdAt) : end;
  const cut: boolean = !all && oldest >= start;
  const byWeek: Map<number, WorkItem[]> = new Map();
  for (const item of items) {
    const at: number = monday(Date.parse(item.createdAt));
    byWeek.set(at, [...(byWeek.get(at) ?? []), item]);
  }
  const weeks: OpenedWeek[] = [];
  for (let at: number = Math.max(start, monday(oldest) + (cut ? week : 0)); at < end; at += week)
    weeks.push({ start: isoDate(at), ...countWork(byWeek.get(at) ?? []) });
  const some: boolean = weeks.some(
    ({ internal, external, automated }: OpenedWeek): boolean => internal + external + automated > 0,
  );
  return { weeks: some ? weeks : [], cut };
}

// GitHub lists commits newest first. GraphQL types a bot's commit account as a user, so only the [bot] suffix tells them apart.
export function commitDates(commits: readonly Commit[]): Pick<Repo, 'lastChange' | 'lastCommit'> {
  const human: Commit | undefined = commits.find(
    (commit: Commit): boolean => !botName(commit.author?.name) && !botName(commit.author?.user?.login),
  );
  // When every listed commit is automated, the last human commit is at least as old as the oldest one listed.
  return { lastChange: commits[0]?.committedDate ?? '', lastCommit: (human ?? commits.at(-1))?.committedDate ?? '' };
}

// GitHub lists workflow runs newest first, so the first run seen per workflow is its latest.
export function ciSummary(runs: readonly WorkflowRun[]): CiStatus {
  const latest: Map<number, WorkflowRun> = new Map();
  for (const run of runs) {
    if (
      run.status === 'completed' &&
      ['push', 'schedule', 'workflow_dispatch'].includes(run.event) &&
      !latest.has(run.workflow_id)
    )
      latest.set(run.workflow_id, run);
  }
  const conclusions: (string | null)[] = [...latest.values()].map((run: WorkflowRun): string | null => run.conclusion);
  if (
    conclusions.some((conclusion: string | null): boolean =>
      ['failure', 'timed_out', 'startup_failure'].includes(conclusion!),
    )
  )
    return 'failing';
  return conclusions.includes('success') ? 'passing' : 'none';
}

export function repositoryMatches(value: unknown, repo: Slug): boolean {
  const url: string =
    typeof value === 'string'
      ? value
      : typeof (value as { url?: unknown } | null)?.url === 'string'
        ? (value as { url: string }).url
        : '';
  const path: string = url
    .trim()
    .replace(/#.*$/, '')
    .replace(/^git\+/, '')
    .replace(/^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|github:)/i, '');
  if (/[:@]/.test(path)) return false;
  const slug: Slug | null = parseRepo(path);
  return !!slug && repoKey(slug) === repoKey(repo);
}

export function validPackageName(registry: string, name: unknown): name is string {
  if (typeof name !== 'string') return false;
  if (registry === 'npm') return /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name);
  if (registry === 'packagist') return /^[a-z0-9]([_.-]?[a-z0-9]+)*\/[a-z0-9](([_.]|-{1,2})?[a-z0-9]+)*$/.test(name);
  return false;
}

export function packageUrl(repo: Pick<Repo, 'registry' | 'packageName'>): string {
  if (!validPackageName(repo.registry, repo.packageName)) return '';
  return repo.registry === 'npm'
    ? 'https://www.npmjs.com/package/' + repo.packageName
    : 'https://packagist.org/packages/' + repo.packageName;
}

export function releaseDownloads(releases: readonly ReleaseFiles[]): number {
  return releases.reduce(
    (sum: number, release: ReleaseFiles): number =>
      sum +
      (release.releaseAssets.nodes ?? []).reduce(
        (count: number, asset: ReleaseFile | null): number => count + (asset?.downloadCount ?? 0),
        0,
      ),
    0,
  );
}

// Creating a formatter takes far longer than using it.
const plain: Intl.NumberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const compact: Intl.NumberFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
export function formatNumber(value: number | null): string {
  return value == null ? '—' : (value >= 100000 ? compact : plain).format(value);
}

export function formatAge(value: string, now: number = Date.now()): string {
  const date: number = Date.parse(value);
  if (!Number.isFinite(date)) return '—';
  const days: number = Math.floor((now - date) / 86400000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago';
}
