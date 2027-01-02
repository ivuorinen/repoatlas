import type { components } from '@octokit/openapi-types';
import type { JsonObject, JsonPrimitive, JsonValue, Tagged } from 'type-fest';
import type { Failed, Result } from './result.ts';

// The values a field can have, in the order the page shows them. The type of a field comes from its list. A value
// that is only in the type would compile, and normalize() would then drop it from everything that is saved.
type Decisions = readonly ['KEEP', 'MAINTAIN', 'FOCUS', 'ARCHIVE'];
type Lifecycles = readonly ['active', 'maintenance', 'legacy', 'archive-review', 'archived'];
type SecurityStates = readonly ['unknown', 'good', 'attention', 'blocked'];
type Registries = readonly ['none', 'npm', 'packagist'];
type CiStates = readonly ['unknown', 'passing', 'failing', 'none'];
type Visibilities = readonly ['public', 'private', 'internal'];
type Priorities = readonly [1, 2, 3, 4, 5];
export type Decision = Decisions[number];
export type DecisionSource = 'automatic' | 'manual';
export type Lifecycle = Lifecycles[number];
export type Security = SecurityStates[number];
export type Registry = Registries[number];
export type PackageRegistry = Exclude<Registry, 'none'>;
export type CiStatus = CiStates[number];
export type Visibility = Visibilities[number];
export type Priority = Priorities[number];
// What the usage rules compare, and what a decision remembers.
type UsageFields = readonly ['registryDownloads', 'dependents', 'internalUsers'];
type BasisNumbers = readonly [...UsageFields, 'openIssues', 'openPrs', 'severeAlerts', 'botPrs'];
export type UsageField = UsageFields[number];
export type BasisNumber = BasisNumbers[number];
export type NumericField =
  | BasisNumber
  | 'releaseDownloads'
  | 'dependabotOpen'
  | 'stars'
  | 'forks'
  | 'watchers'
  | 'registryDependents'
  | 'internalIssues'
  | 'internalPrs'
  | 'botIssues'
  | 'commitsSinceRelease'
  | 'imageDownloads';

export const decisions: Decisions = ['KEEP', 'MAINTAIN', 'FOCUS', 'ARCHIVE'];
export const lifecycles: Lifecycles = ['active', 'maintenance', 'legacy', 'archive-review', 'archived'];
export const securityStates: SecurityStates = ['unknown', 'good', 'attention', 'blocked'];
export const registries: Registries = ['none', 'npm', 'packagist'];
export const ciStates: CiStates = ['unknown', 'passing', 'failing', 'none'];
export const visibilities: Visibilities = ['public', 'private', 'internal'];
export const priorities: Priorities = [1, 2, 3, 4, 5];

export type Limits = {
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
};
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

// Text that is known to be right. Only the check of each one gives it its type, so another text does not compile in its
// place.
export type RepoId = Tagged<string, 'RepoId'>; // gh-<number>, demo-<text>, or owner/name while there is no number.
export type PackageName = Tagged<string, 'PackageName'>;
export type Timestamp = Tagged<string, 'Timestamp'>; // A date, or a date with a time.
export const isRepoId = (text: string): text is RepoId => /^(?:gh-[1-9]\d*|demo-.*|[^/\s]+\/[^/\s]+)$/s.test(text);
export const isTimestamp = (text: string): text is Timestamp => Number.isFinite(Date.parse(text));
export function timestamp(time: number): Timestamp {
  const text: string = new Date(time).toISOString();
  if (!isTimestamp(text)) throw Error('Invalid time: ' + time);
  return text;
}
// A saved or received date. Anything else counts as not read yet.
export const dateOf = (value: JsonValue | undefined): Timestamp | '' => {
  const text: string = textOf(value, 40);
  return isTimestamp(text) ? text : '';
};

export type Slug = {
  readonly owner: string;
  readonly name: string;
};
// A published GitHub release and the downloads of its files.
export type Release = {
  readonly tag: string;
  readonly date: Timestamp;
  readonly prerelease: boolean;
  readonly downloads: number;
};
export type DecisionEntry = {
  readonly decision: Decision;
  readonly source: DecisionSource;
  readonly reason: string;
  readonly at: Timestamp | '';
};

// The recorded state a decision was made against. null means the signal was not known then.
export type DecisionBasis = Record<BasisNumber, number | null> & {
  at: Timestamp;
  archived: boolean;
  security: Security;
  lifecycle: Lifecycle;
  lastPush: Timestamp | '';
  lastCommit: Timestamp | '';
  lastChange: Timestamp | '';
  upkeepAt: Timestamp | '';
  starred: boolean | null;
  packageDeprecated: boolean | null;
};

// Without a registry there is no package, so there is nothing to say about one.
type PackageNumber = 'registryDownloads' | 'registryDependents';
type NoPackage = Record<PackageNumber | 'packageDeprecated', null> & {
  registry: 'none';
  packageName: '';
  packageDeprecationNote: '';
};
export type PublishedPackage = Record<PackageNumber, number | null> & {
  registry: PackageRegistry;
  packageName: PackageName;
  packageDeprecated: boolean | null;
  packageDeprecationNote: string;
};
export type PackageFields = NoPackage | PublishedPackage;
// Without a decision there is nobody who made it, and no reason. A decision from before the basis existed has none.
type Undecided = { decision: null; decisionSource: ''; decisionReason: ''; decisionBasis: null };
type Decided = {
  decision: Decision;
  decisionSource: DecisionSource;
  decisionReason: string;
  decisionBasis: Readonly<DecisionBasis> | null;
};
export type DecisionFields = Undecided | Decided;

// Everything stored about one repository, as plain values. null and '' mean "not read yet", never zero or false.
type RepoFields = Record<Exclude<NumericField, PackageNumber>, number | null> & {
  id: RepoId;
  githubId: number | null;
  syncOwner: string;
  unavailable: boolean;
  decisionHistory: readonly DecisionEntry[];
  priority: Priority;
  lifecycle: Lifecycle;
  security: Security;
  archived: boolean;
  visibility: Visibility | '';
  fork: boolean;
  forkParent: string;
  template: boolean;
  mirror: boolean;
  ownerStarred: boolean | null;
  ciStatus: CiStatus;
  topics: readonly string[];
  releases: readonly Release[]; // The newest ones, newest first.
  language: string;
  description: string;
  license: string;
  defaultBranch: string;
  lastPush: Timestamp | '';
  lastCommit: Timestamp | '';
  lastChange: Timestamp | '';
  lastRelease: string;
  lastReleaseDate: Timestamp | '';
  significantRelease: string;
  refreshed: Timestamp | '';
  securityRefreshed: Timestamp | '';
  metricsAttemptedAt: Timestamp | '';
  ciRefreshed: Timestamp | '';
  lifecycleNote: string;
  notes: string;
};
export type Repo = Slug & Readonly<RepoFields & PackageFields & DecisionFields>;

export interface PortfolioContext {
  starThreshold: number;
  settled: boolean;
}
export interface Recommendation {
  decision: Decision;
  reason: string;
}
// The field names of a type, with values that are not checked yet: what storage, a file or an answer may contain.
export type Unchecked<Type> = { readonly [Key in keyof Type]?: JsonValue };
// `private` is from older data.
export type RepoInput = Unchecked<Repo & { private: boolean }>;
// Other values for some fields. They are checked like any others. An owner or a name needs Repository.parse(), because
// it can be wrong, and so does an id, because another entry may have it.
export type Changes = Omit<RepoInput, keyof Slug | 'id' | 'githubId'>;
type NoteField = 'notes' | 'lifecycleNote';
// For a field, the old text and the new one.
type Translations = Partial<Record<NoteField, Record<string, string>>>;

// The checks that turn a JSON value into something known.
export const isList = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);
export const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !isList(value);
// The texts in a list. Anything else in it counts as not there.
export const textsOf = (value: JsonValue | undefined): string[] =>
  list(value).flatMap((item: JsonValue): string | never[] => (typeof item === 'string' ? item : []));
// A list of objects, or null for anything else.
export function objectsOf(value: JsonValue | undefined): readonly JsonObject[] | null {
  const items: readonly JsonValue[] | null = isList(value) ? value : null;
  return items?.every(isObject) ? items : null;
}
export const oneOf = <Value extends JsonPrimitive>(
  values: readonly Value[],
  value: JsonValue | undefined,
): Value | undefined => values.find((item: Value): boolean => item === value);
const list = (value: JsonValue | undefined): readonly JsonValue[] => (isList(value) ? value : []);
// A text of at most `max` characters, or '' for anything else.
export const textOf = (value: JsonValue | undefined, max: number = 500): string =>
  typeof value === 'string' ? value.slice(0, max) : '';
const flag = (value: JsonValue | undefined): boolean | null => (typeof value === 'boolean' ? value : null);
const invalid = (message: string): Failed => ({ ok: false, failure: { kind: 'invalid', message } });
export function parseJson(content: string): Result<JsonValue> {
  try {
    return { ok: true, value: JSON.parse(content) };
  } catch {
    return invalid('This is not valid JSON.');
  }
}

export function parseRepo(input: string): Slug | null {
  let value: string = input.trim();
  if (/^https?:\/\//i.test(value)) {
    if (!/^https?:\/\/(?:www\.)?github\.com\//i.test(value)) return null;
    value = value.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '');
  }
  value = value
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '');
  const [, owner, name]: readonly string[] =
    /^([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,100})$/i.exec(value) ?? [];
  return !owner || !name || name === '.' || name === '..' ? null : { owner, name };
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

export function cleanNumber(value: JsonValue | undefined): number | null {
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
function normalizeBasis(value: Unchecked<DecisionBasis>): DecisionBasis | null {
  const at: Timestamp | '' = dateOf(value.at);
  if (!at) return null;
  return {
    at,
    archived: value.archived === true,
    security: oneOf(securityStates, value.security) ?? 'unknown',
    lifecycle: oneOf(lifecycles, value.lifecycle) ?? 'active',
    lastPush: dateOf(value.lastPush),
    lastCommit: dateOf(value.lastCommit),
    lastChange: dateOf(value.lastChange),
    // When dates were filled in after the decision; they describe that moment, not `at`.
    upkeepAt: dateOf(value.upkeepAt),
    starred: flag(value.starred),
    packageDeprecated: flag(value.packageDeprecated),
    registryDownloads: cleanNumber(value.registryDownloads),
    dependents: cleanNumber(value.dependents),
    internalUsers: cleanNumber(value.internalUsers),
    openIssues: cleanNumber(value.openIssues),
    openPrs: cleanNumber(value.openPrs),
    severeAlerts: cleanNumber(value.severeAlerts),
    botPrs: cleanNumber(value.botPrs),
  };
}

export function decisionSnapshot(repo: Repo, now: number, context: PortfolioContext): DecisionBasis | null {
  // Starred status against a threshold that is still moving would later read as "became starred".
  return normalizeBasis({
    ...repo,
    at: timestamp(now),
    starred: context.settled ? starredState(repo, context) : null,
  });
}

function ageAtLeast(value: string, now: number, days: number): boolean {
  const date: number = Date.parse(value);
  return Number.isFinite(date) && now - date >= days * 86400000;
}

export function recommendDecision(repo: Repo, now: number, context: PortfolioContext): Recommendation {
  if (isArchived(repo)) return { decision: 'ARCHIVE', reason: 'The repository is marked as archived.' };
  if (repo.security === 'blocked' || repo.security === 'attention' || (repo.severeAlerts ?? 0) > 0) {
    return { decision: 'FOCUS', reason: 'Security work needs attention.' };
  }
  if (repo.openIssues != null && repo.openPrs != null && backlog(repo) >= limits.backlog) {
    return { decision: 'FOCUS', reason: 'The external backlog has at least ' + limits.backlog + ' open items.' };
  }
  const noOpenWork: boolean = repo.openIssues === 0 && repo.openPrs === 0;
  if (repo.packageDeprecated === true && noOpenWork) {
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

function majorChange(repo: Repo, basis: DecisionBasis, now: number, context: PortfolioContext): string {
  if (repo.archived !== basis.archived || (repo.lifecycle === 'archived') !== (basis.lifecycle === 'archived'))
    return 'Archive status changed.';
  if (
    (repo.security === 'blocked' && basis.security !== 'blocked') ||
    ((repo.severeAlerts ?? 0) > 0 && !((basis.severeAlerts ?? 0) > 0))
  )
    return 'A blocked security state or high/critical alert appeared.';
  if (
    (basis.security === 'blocked' && repo.security === 'good') ||
    ((basis.severeAlerts ?? 0) > 0 && repo.severeAlerts === 0)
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
  if (context.settled && basis.starred === false && starredState(repo, context) === true)
    return 'The repository is now among the most-starred in the portfolio.';
  // Registry dependents and image downloads stay out of these two rules: the deps.dev count resets with each
  // npm release, and an all-time download total cannot fall and grows without any change in use.
  const usage: UsageFields = ['registryDownloads', 'dependents', 'internalUsers'];
  const dropped: boolean = usage.some(
    (key: UsageField): boolean =>
      basis[key] != null &&
      basis[key] >= limits.usageBeforeDrop[key] &&
      repo[key] != null &&
      repo[key] * 100 <= basis[key] * (100 - limits.usageDropPercent),
  );
  if (dropped && ageAtLeast(activityDate(repo), now, limits.staleDays))
    return 'Recorded usage fell at least ' + limits.usageDropPercent + '% and activity is stale.';
  const grew: boolean = usage.some(
    (key: UsageField): boolean =>
      basis[key] != null &&
      repo[key] != null &&
      repo[key] >= limits.usageGrown[key] &&
      repo[key] >= Math.max(1, basis[key]) * limits.usageGrowth,
  );
  if (grew) return 'Recorded usage grew at least ' + limits.usageGrowth + '-fold to a significant level.';
  // A basis recorded before commit dates existed holds only lastPush; switching to commit dates is not "became
  // inactive".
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

// One entry of the history, or nothing when it does not say what was decided.
function decisionEntry(value: JsonValue): DecisionEntry | never[] {
  if (!isObject(value)) return [];
  const entry: Unchecked<DecisionEntry> = value;
  const decision: Decision | undefined = oneOf(decisions, entry.decision);
  if (!decision) return [];
  return {
    decision,
    source: entry.source === 'automatic' ? 'automatic' : 'manual',
    reason: textOf(entry.reason),
    at: dateOf(entry.at),
  };
}

function release(value: JsonValue): Release | never[] {
  if (!isObject(value)) return [];
  const item: Unchecked<Release> = value;
  const tag: string = textOf(item.tag, 100);
  const date: Timestamp | '' = dateOf(item.date);
  if (!tag || !date) return [];
  return { tag, date, prerelease: item.prerelease === true, downloads: cleanNumber(item.downloads) ?? 0 };
}

// The original Finnish examples, by name and id.
const examples: Record<string, Translations> = {
  'acme-labs/design-tokens:demo-1': {
    notes: {
      'Esimerkkidata: laaja sisäinen käyttö.': 'Example data: widely used internally.',
      'Esimerkkidata: laaja sisäinen käyttö. Seuraa uuden major-version migraatiota.':
        'Example data: widely used internally. Track the next major version migration.',
    },
  },
  'acme-labs/legacy-client:demo-2': {
    notes: {
      'Esimerkkidata: korvaaja on käytössä.': 'Example data: a replacement is in use.',
      'Esimerkkidata: korvaaja on käytössä, ylläpidetään vain tietoturvakorjaukset.':
        'Example data: a replacement is in use, with security fixes only.',
    },
    lifecycleNote: { 'Korvaava kirjasto saatavilla': 'A replacement library is available' },
  },
  'acme-labs/old-build-tools:demo-3': {
    notes: {
      'Esimerkkidata: tarkista riippuvuudet ennen arkistointia.': 'Example data: check dependencies before archiving.',
      'Esimerkkidata: käytöstä poistunut, tarkista viimeiset riippuvuudet ennen arkistointia.':
        'Example data: no longer used. Check remaining dependencies before archiving.',
    },
    lifecycleNote: { 'Tarkistus ennen arkistointia': 'Review before archiving' },
  },
};
// Translates only unchanged built-in examples. Notes that the user edited stay.
function translated({ owner, name }: Slug, id: RepoId, field: NoteField, text: string): string {
  const texts: Record<string, string> = examples[owner + '/' + name + ':' + id]?.[field] ?? {};
  const [, english = text]: readonly string[] =
    Object.entries(texts).find(([old]: [string, string]): boolean => old === text) ?? [];
  return english;
}

function identify(slug: Slug, githubId: number | null, saved: JsonValue | undefined): RepoId {
  const old: string = textOf(saved, 100);
  const id: string = githubId ? 'gh-' + githubId : old.startsWith('demo-') ? old : repoKey(slug);
  // Never happens, because the number and the name are checked. It gives the text its type.
  if (!isRepoId(id)) throw Error('Invalid identifier: ' + id);
  return id;
}

// A registry without a valid package name counts as none, so that the next refresh looks for the package.
function packageFields(input: RepoInput): PackageFields {
  const registry: Registry = oneOf(registries, input.registry) ?? 'none';
  const packageName: string = textOf(input.packageName).trim();
  if (registry === 'none' || !validPackageName(registry, packageName))
    return {
      registry: 'none',
      packageName: '',
      packageDeprecated: null,
      packageDeprecationNote: '',
      registryDownloads: null,
      registryDependents: null,
    };
  return {
    registry,
    packageName,
    packageDeprecated: flag(input.packageDeprecated),
    packageDeprecationNote: textOf(input.packageDeprecationNote),
    registryDownloads: cleanNumber(input.registryDownloads),
    registryDependents: cleanNumber(input.registryDependents),
  };
}

function decisionFields(input: RepoInput): DecisionFields {
  const decision: Decision | undefined = oneOf(decisions, input.decision);
  if (!decision) return { decision: null, decisionSource: '', decisionReason: '', decisionBasis: null };
  return {
    decision,
    decisionSource: input.decisionSource === 'automatic' ? 'automatic' : 'manual',
    decisionReason: textOf(input.decisionReason),
    decisionBasis: isObject(input.decisionBasis) ? normalizeBasis(input.decisionBasis) : null,
  };
}

// The fields of a repository from values that are not checked yet. What is unknown or makes no sense gets its default,
// and fields that are not listed are dropped.
function normalize({ owner, name }: Slug, input: RepoInput): Repo {
  const slug: Slug = { owner, name };
  const githubId: number | null = cleanNumber(input.githubId) || null;
  const id: RepoId = identify(slug, githubId, input.id);
  const syncOwner: string = textOf(input.syncOwner);
  const parent: Slug | null = parseRepo(textOf(input.forkParent));
  return {
    ...slug,
    id,
    githubId,
    syncOwner: parseUser(syncOwner) === syncOwner ? syncOwner.toLowerCase() : '',
    unavailable: input.unavailable === true,
    ...decisionFields(input),
    decisionHistory: list(input.decisionHistory).flatMap(decisionEntry).slice(-limits.decisionHistory),
    priority: oneOf(priorities, Number(input.priority)) ?? 3,
    lifecycle: oneOf(lifecycles, input.lifecycle) ?? 'active',
    security: oneOf(securityStates, input.security) ?? 'unknown',
    ...packageFields(input),
    archived: input.archived === true,
    // Older data stored only `private`; it maps to visibility until the next refresh reads the real value.
    visibility: oneOf(visibilities, input.visibility) ?? (input.private === true ? 'private' : ''),
    fork: input.fork === true,
    template: input.template === true,
    mirror: input.mirror === true,
    ownerStarred: flag(input.ownerStarred),
    ciStatus: oneOf(ciStates, input.ciStatus) ?? 'unknown',
    topics: textsOf(input.topics)
      .map((topic: string): string => topic.slice(0, 50))
      .slice(0, 20),
    releases: list(input.releases)
      .flatMap(release)
      .sort((a: Release, b: Release): number => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, 100),
    forkParent: parent ? parent.owner + '/' + parent.name : '',
    dependents: cleanNumber(input.dependents),
    internalUsers: cleanNumber(input.internalUsers),
    releaseDownloads: cleanNumber(input.releaseDownloads),
    openIssues: cleanNumber(input.openIssues),
    openPrs: cleanNumber(input.openPrs),
    dependabotOpen: cleanNumber(input.dependabotOpen),
    severeAlerts: cleanNumber(input.severeAlerts),
    stars: cleanNumber(input.stars),
    forks: cleanNumber(input.forks),
    watchers: cleanNumber(input.watchers),
    internalIssues: cleanNumber(input.internalIssues),
    internalPrs: cleanNumber(input.internalPrs),
    botIssues: cleanNumber(input.botIssues),
    botPrs: cleanNumber(input.botPrs),
    commitsSinceRelease: cleanNumber(input.commitsSinceRelease),
    imageDownloads: cleanNumber(input.imageDownloads),
    lastPush: dateOf(input.lastPush),
    lastRelease: textOf(input.lastRelease),
    lastReleaseDate: dateOf(input.lastReleaseDate),
    significantRelease: textOf(input.significantRelease),
    lifecycleNote: translated(slug, id, 'lifecycleNote', textOf(input.lifecycleNote)),
    language: textOf(input.language),
    description: textOf(input.description),
    refreshed: dateOf(input.refreshed),
    securityRefreshed: dateOf(input.securityRefreshed),
    metricsAttemptedAt: dateOf(input.metricsAttemptedAt),
    lastCommit: dateOf(input.lastCommit),
    lastChange: dateOf(input.lastChange),
    ciRefreshed: dateOf(input.ciRefreshed),
    defaultBranch: textOf(input.defaultBranch, 255),
    license: textOf(input.license, 100),
    notes: translated(slug, id, 'notes', textOf(input.notes, 20000)),
  };
}

// One repository of the portfolio. parse() is the only way to a new one, and every change returns another object, so
// each has passed the check. `data` is what is saved, exported and shown: the database would drop the methods.
export class Repository {
  readonly data: Repo;
  private constructor(data: Repo) {
    this.data = data;
  }

  static parse(value: JsonValue): Result<Repository> {
    if (!isObject(value)) return invalid('Invalid repository.');
    const slug: Slug | null = parseRepo((value.owner ?? '') + '/' + (value.name ?? ''));
    return slug ? { ok: true, value: new Repository(normalize(slug, value)) } : invalid('Invalid GitHub identifier.');
  }

  with(changes: Changes): Repository {
    return new Repository(normalize(this.data, { ...this.data, ...changes }));
  }

  decide(
    decision: Decision,
    source: DecisionSource,
    reason: string,
    now: number,
    context: PortfolioContext,
  ): Repository {
    const { data }: Repository = this;
    const history: DecisionEntry[] = [...data.decisionHistory];
    if (data.decision && data.decision !== decision)
      history.push({
        decision: data.decision,
        source: data.decisionSource,
        reason: data.decisionReason || 'Existing decision.',
        at: timestamp(now),
      });
    return new Repository({
      ...data,
      decision,
      decisionSource: source,
      decisionReason: reason || (source === 'manual' ? 'Selected manually.' : 'Recommended automatically.'),
      decisionBasis: decisionSnapshot(data, now, context),
      decisionHistory: history.slice(-limits.decisionHistory),
    });
  }

  // Makes the recommended decision. `because` is why it is made now.
  recommend(because: string, now: number, context: PortfolioContext): Repository {
    const { decision, reason }: Recommendation = recommendDecision(this.data, now, context);
    return this.decide(decision, 'automatic', because + reason, now, context);
  }

  // Keeps the decision, unless there is none or something important changed since it was made.
  reconcile(now: number, context: PortfolioContext): Repository {
    const { data }: Repository = this;
    if (isArchived(data)) {
      const { decision, decisionBasis: basis, archived, lifecycle }: Repo = data;
      const settled: boolean = decision === 'ARCHIVE' && basis?.archived === archived && basis.lifecycle === lifecycle;
      return settled ? this : this.recommend('', now, context);
    }
    if (!data.decision) return this.recommend('', now, context);
    if (!data.decisionBasis)
      return new Repository({
        ...data,
        decisionBasis: decisionSnapshot(data, now, context),
        decisionReason: data.decisionReason || 'Existing decision retained.',
      });
    const automatic: boolean = data.decisionSource === 'automatic';
    if (
      automatic &&
      (data.decisionBasis.openIssues == null || data.decisionBasis.openPrs == null) &&
      data.openIssues != null &&
      data.openPrs != null
    )
      return this.recommend('Initial backlog metrics are now available. ', now, context);
    // Automatic decisions made before bots were counted separately may rest on inflated work counts or the old archive
    // rule.
    if (automatic && data.decisionBasis.botPrs == null && data.botPrs != null)
      return this.recommend('Recommendation inputs were updated. ', now, context);
    const change: string = majorChange(data, data.decisionBasis, now, context);
    if (change) return this.recommend(change + ' ', now, context);
    // Fill unknown baseline fields as data becomes available without moving known baselines.
    const basis: DecisionBasis = { ...data.decisionBasis };
    for (const key of basisNumbers) if (basis[key] == null && data[key] != null) basis[key] = data[key];
    for (const key of ['lastPush', 'lastCommit', 'lastChange'] as const) {
      if (basis[key] || !data[key]) continue;
      basis[key] = data[key];
      basis.upkeepAt = timestamp(now);
    }
    if (basis.security === 'unknown' && data.security !== 'unknown') basis.security = data.security;
    if (basis.starred == null && context.settled) basis.starred = starredState(data, context);
    if (basis.packageDeprecated == null && typeof data.packageDeprecated === 'boolean')
      basis.packageDeprecated = data.packageDeprecated;
    return new Repository({ ...data, decisionBasis: basis });
  }
}

// All repositories. Two entries never share an id, and they share a name only while GitHub's ids tell them apart, as
// after a repository was deleted and recreated. Every change returns another portfolio.
export class Portfolio {
  static readonly empty: Portfolio = new Portfolio([]);
  readonly repositories: readonly Repository[];
  readonly data: readonly Repo[];
  #context: PortfolioContext | null = null;
  private constructor(repositories: readonly Repository[]) {
    this.repositories = repositories;
    this.data = repositories.map(({ data }: Repository): Repo => data);
  }

  static of(repositories: readonly Repository[]): Result<Portfolio> {
    const keys: Map<string, number | null> = new Map();
    for (const { data } of repositories) {
      const key: string = repoKey(data);
      if (keys.has(key) && (!data.githubId || !keys.get(key) || keys.get(key) === data.githubId))
        return invalid('Duplicate repository in portfolio: ' + key);
      keys.set(key, data.githubId);
    }
    if (new Set(repositories.map(({ data }: Repository): RepoId => data.id)).size !== repositories.length)
      return invalid('The portfolio contains duplicate identifiers.');
    return { ok: true, value: new Portfolio(repositories) };
  }

  static parse(items: JsonValue | undefined): Result<Portfolio> {
    if (!isList(items)) return invalid('The JSON file is missing the repositories list.');
    const repositories: Repository[] = [];
    for (const item of items) {
      const repository: Result<Repository> = Repository.parse(item);
      if (!repository.ok) return repository;
      repositories.push(repository.value);
    }
    return Portfolio.of(repositories);
  }

  // From the text of an exported file. The first versions exported only the list.
  static parseBackup(content: string): Result<Portfolio> {
    const data: Result<JsonValue> = parseJson(content);
    if (!data.ok) return data;
    if (!isObject(data.value)) return Portfolio.parse(data.value);
    const { schemaVersion = null, repositories }: JsonObject = data.value;
    if (schemaVersion !== null && schemaVersion !== 1) return invalid('Unknown data format.');
    return Portfolio.parse(repositories);
  }

  // What a decision about one repository needs to know about all of them.
  get context(): PortfolioContext {
    this.#context ??= portfolioContext(this.data);
    return this.#context;
  }

  // The entry an address, an open editor or a finished request refers to. An entry added by hand is known by its name
  // until the first sync gives it GitHub's id, so an id from before that moment is found by name.
  find(id: string): Repository | undefined {
    return (
      this.repositories.find(({ data }: Repository): boolean => data.id === id) ??
      this.repositories.find(({ data }: Repository): boolean => repoKey(data) === id)
    );
  }

  filter(keep: (repo: Repo) => boolean): Portfolio {
    return new Portfolio(this.repositories.filter(({ data }: Repository): boolean => keep(data)));
  }

  add(repository: Repository): Result<Portfolio> {
    return Portfolio.of([...this.repositories, repository]);
  }

  // Puts `next` in the place of `old`.
  replace(old: Repository, next: Repository): Result<Portfolio> {
    return Portfolio.of(this.repositories.map((item: Repository): Repository => (item === old ? next : item)));
  }

  // Makes a decision, or the recommended one when `decision` is null.
  decide(repository: Repository, decision: Decision | null, now: number = Date.now()): Portfolio {
    return this.#map((item: Repository): Repository => {
      if (item !== repository) return item;
      return decision ? item.decide(decision, 'manual', '', now, this.context) : item.recommend('', now, this.context);
    });
  }

  // Updates the decisions of the repositories that `included` names.
  reconcile(now: number = Date.now(), included: (repo: Repo) => boolean = (): boolean => true): Portfolio {
    return this.#map(
      (item: Repository): Repository => (included(item.data) ? item.reconcile(now, this.context) : item),
    );
  }

  // Adds metrics to the repository they were requested for. `read` is the entry as it was then. Meanwhile it may have
  // been removed or renamed, which drops the metrics, or connected to another package, which drops what was read about
  // the old one.
  measure(read: Repo, metrics: Changes): Portfolio {
    const current: Repository | undefined = this.find(read.id);
    if (!current || repoKey(current.data) !== repoKey(read)) return this;
    const {
      registry,
      packageName,
      registryDownloads,
      registryDependents,
      packageDeprecated,
      packageDeprecationNote,
      ...rest
    }: Changes = metrics;
    const samePackage: boolean =
      current.data.registry === read.registry && current.data.packageName === read.packageName;
    const next: Repository = current.with(samePackage ? metrics : rest);
    return this.#map((item: Repository): Repository => (item === current ? next : item));
  }

  // For changes that keep every id and name, so that the entries stay unique.
  #map(change: (item: Repository) => Repository): Portfolio {
    return new Portfolio(this.repositories.map(change));
  }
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

// The percentile (nearest rank) of outside stars across the active portfolio above which a repository is among the
// most-starred. `settled`: every active repository's outside stars are known, so reading more of them cannot move the
// threshold.
export function portfolioContext(repos: readonly Repo[]): PortfolioContext {
  const active: Repo[] = repos.filter(
    (repo: Repo): boolean => !repo.id.startsWith('demo-') && !repo.unavailable && !isArchived(repo),
  );
  const values: number[] = active
    .map(outsideStars)
    .filter((value: number | null): value is number => value != null)
    .sort((a: number, b: number): number => a - b);
  const percentile: number = values[Math.ceil((limits.starPercentile * values.length) / 100) - 1] ?? 0;
  return { starThreshold: Math.max(limits.minStars, percentile), settled: values.length === active.length };
}

// true or false when known. While the owner's star is unread, raw stars are an upper bound: below the threshold means
// not starred.
export function starredState(repo: Repo, { starThreshold: threshold }: PortfolioContext): boolean | null {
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

// The kinds of repository there are. A plain repository is a source; the filter has no 'archived', because that is a
// view.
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

type Views = readonly ['overview', 'maintenance', 'archive', 'archived', 'unavailable'];
export type View = Views[number];
export const views: Views = ['overview', 'maintenance', 'archive', 'archived', 'unavailable'];
// Which lists a repository is on. It is on exactly one of overview, archived and unavailable. The other two are parts
// of the overview.
export function inView(repo: Repo, view: View, now: number = Date.now()): boolean {
  if (repo.unavailable || view === 'unavailable') return repo.unavailable && view === 'unavailable';
  if (isArchived(repo) || view === 'archived') return isArchived(repo) && view === 'archived';
  return view === 'maintenance' ? needsAttention(repo, now) : view === 'archive' ? isArchiveCandidate(repo) : true;
}

// The status filter and the orders of the list, as the page offers them.
type Statuses = readonly ['attention', 'security', 'stale', 'archive'];
type Sorts = readonly ['priority', 'backlog', 'internal', 'automated', 'downloads', 'updated', 'name'];
export type Status = Statuses[number];
export type Sort = Sorts[number];
export const statuses: Statuses = ['attention', 'security', 'stale', 'archive'];
export const sorts: Sorts = ['priority', 'backlog', 'internal', 'automated', 'downloads', 'updated', 'name'];
export interface Selection {
  view?: View;
  query?: string;
  decision?: Decision | null;
  status?: Status | null;
  sort?: Sort;
  hiddenTypes?: ReadonlySet<RepoType>;
  now?: number;
}
// A repository of several types is hidden when any of them is in `hiddenTypes`.
export function selectRepos(
  repos: readonly Repo[],
  {
    view = 'overview',
    query = '',
    decision = null,
    status = null,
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
    if (status === 'attention' && !needsAttention(repo, now)) return false;
    if (
      status === 'security' &&
      !(['attention', 'blocked', 'unknown'].includes(repo.security) || (repo.dependabotOpen ?? 0) > 0)
    )
      return false;
    if (status === 'stale' && !isStale(repo, now)) return false;
    if (status === 'archive' && !isArchiveCandidate(repo)) return false;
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
export function figures(repos: readonly Repo[], view: View, now: number = Date.now()): Figure[] {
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
  // The same signals as in the rule that recommends ARCHIVE for what nobody uses.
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
      ? count((repo: Repo): boolean => usage.some((key: NumericField): boolean => (repo[key] ?? 0) > 0))
      : formatNumber(null),
    note: 'downloads, dependents or internal users',
  };
  const packages: Figure = {
    label: 'Packages',
    icon: 'package',
    tone: 'amber',
    value: count((repo: Repo): boolean => repo.registry !== 'none'),
    note: count((repo: Repo): boolean => repo.packageDeprecated === true) + ' deprecated or abandoned',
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

const entities: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/[&<>"']/g, (char: string): string => entities[char] ?? char);
}

// The parts of GitHub's answers these functions read. A deleted account is null.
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
export type WorkflowRun = Pick<
  components['schemas']['workflow-run'],
  'workflow_id' | 'status' | 'conclusion' | 'event'
>;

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
// `items` are the newest ones, newest first, and `all` tells whether there are no others. Counts the last full weeks
// from the first item on, but no week that was not read completely.
export function openedWeeks(items: readonly DatedItem[], all: boolean, now: number = Date.now()): OpenedWork {
  const end: number = monday(now);
  const start: number = end - limits.chartWeeks * week;
  const last: DatedItem | undefined = items.at(-1);
  const oldest: number = last ? Date.parse(last.createdAt) : end;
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

// GitHub lists commits newest first. GraphQL types a bot's commit account as a user, so only the [bot] suffix tells
// them apart.
export function commitDates(commits: readonly Commit[]): Pick<Repo, 'lastChange' | 'lastCommit'> {
  const human: Commit | undefined = commits.find(
    (commit: Commit): boolean => !botName(commit.author?.name) && !botName(commit.author?.user?.login),
  );
  // When every listed commit is automated, the last human commit is at least as old as the oldest one listed.
  return {
    lastChange: dateOf(commits[0]?.committedDate),
    lastCommit: dateOf((human ?? commits.at(-1))?.committedDate),
  };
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
      ['failure', 'timed_out', 'startup_failure'].includes(conclusion ?? ''),
    )
  )
    return 'failing';
  return conclusions.includes('success') ? 'passing' : 'none';
}

export function repositoryMatches(value: JsonValue | undefined, repo: Slug): boolean {
  const url: string = textOf(isObject(value) ? value.url : value);
  const path: string = url
    .trim()
    .replace(/#.*$/, '')
    .replace(/^git\+/, '')
    .replace(/^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|github:)/i, '');
  if (/[:@]/.test(path)) return false;
  const slug: Slug | null = parseRepo(path);
  return !!slug && repoKey(slug) === repoKey(repo);
}

export function validPackageName(registry: PackageRegistry, name: JsonValue | undefined): name is PackageName {
  if (typeof name !== 'string') return false;
  if (registry === 'npm') return /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name);
  // Each repetition starts with a separator, so there is only one way to read a name and the check is always fast.
  return /^[a-z0-9]+(?:[_.-][a-z0-9]+)*\/[a-z0-9]+(?:(?:[_.]|-{1,2})[a-z0-9]+)*$/.test(name);
}

export function packageUrl(repo: Pick<Repo, 'registry' | 'packageName'>): string {
  if (repo.registry === 'none') return '';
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
