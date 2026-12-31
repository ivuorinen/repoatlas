import type { Packument, PackumentVersion } from '@npm/types';
import type { JsonObject, JsonValue, PackageJson } from 'type-fest';
import * as core from './core.ts';
import { attempt, fail, ok, type Failed, type Result } from './result.ts';

type Warn = (message: string) => void;
export interface PackageMetrics {
  registryDownloads: number;
  packageDeprecated: boolean;
  packageDeprecationNote: string;
  registryDependents?: number;
}

type Deprecation = Pick<PackageMetrics, 'packageDeprecated' | 'packageDeprecationNote'>;
// A package found for a repository that had none.
export interface DetectedPackage extends PackageMetrics {
  registry: core.PackageRegistry;
  packageName: core.PackageName;
}

// Downloads per week, by the Monday it starts on, and when versions came out. All in UTC, oldest first.
export interface Week {
  start: string;
  downloads: number;
}
export interface Version {
  name: string;
  date: string;
}
export interface History {
  weeks: Week[];
  versions: Version[];
}
// `at` is NaN when the registry gives no date.
interface Released {
  name: string;
  at: number;
  stable: boolean;
}
// The downloads of one day, as the registry says them.
interface Day {
  label: JsonValue | undefined;
  count: JsonValue | undefined;
}
interface Records {
  days: Day[];
  released: Released[];
}

// The answers that no package has types for. Only the fields that are read, and each is checked before it is used.
interface NpmDownloads {
  downloads: number;
}
interface NpmDay {
  day: string;
  downloads: number;
}
interface NpmDays {
  downloads: NpmDay[];
}
interface Dependents {
  directDependentCount: number;
}
interface PackagistVersion {
  time: string;
}
interface PackagistPackage {
  repository: string;
  downloads: { monthly: number };
  abandoned: boolean | string;
  dependents: number;
  versions: Record<string, PackagistVersion>;
}
interface PackagistStats {
  labels: string[];
  values: Record<string, number[]>;
}

// The addresses that answered 404 and when. The app keeps them in the database; for a test, a Map has the same
// functions. Whether one could be saved does not matter: an address that is not remembered is only requested once more.
export interface Missing {
  get(address: string): number | undefined | Promise<number | undefined>;
  set(address: string, at: number): void;
  delete(address: string): void;
}

const { day, week, monday, isoDate: date }: typeof core = core;

const when = (value: JsonValue | undefined): number => (typeof value === 'string' ? Date.parse(value) : NaN);
// A map from Packagist. PHP writes one without entries as a list.
const mapOf = (value: JsonValue): JsonObject | null =>
  core.isObject(value) ? value : core.isList(value) && !value.length ? {} : null;
const unexpected = (from: string): Failed => fail('invalid', from + ' returned an unexpected response.');

// What a package.json or composer.json says. A broken one says nothing.
function manifest(text: string): core.Unchecked<PackageJson> {
  const data: Result<JsonValue> = core.parseJson(text);
  return data.ok && core.isObject(data.value) ? data.value : {};
}

// The texts of package.json and composer.json, '' for one that is not there.
export interface Manifests {
  npm: string;
  composer: string;
}
export interface Registries {
  known(registry: core.PackageRegistry, packageName: string, warn: Warn): Promise<Result<PackageMetrics>>;
  manifests(slug: core.Slug): Promise<Result<Manifests>>;
  detect(source: core.Slug, files: Manifests, warn: Warn): Promise<Result<DetectedPackage | null>>;
  history(registry: core.PackageRegistry, packageName: string, now?: number): Promise<Result<History | null>>;
}

// npm, Packagist and deps.dev, and the public files of a repository. This module never receives the GitHub token, so it
// cannot send it. `again` asks for everything, also for what is known to be missing.
export function createRegistries(fetcher: typeof fetch, missing: Missing, again: boolean = false): Registries {
  // No cookies and no redirects. null means "not found", now or when it was last asked: a missing address is not
  // requested again until `wait` has passed. By default that is never, because a name that was never published usually
  // stays that way. With 0 it is not remembered at all.
  async function request(url: string, wait: number = Infinity): Promise<Result<Response | null>> {
    const since: number | undefined = await missing.get(url);
    if (since !== undefined && !again && Date.now() - since < wait) return ok(null);
    const answer: Result<Response> = await attempt(
      (): Promise<Response> =>
        fetcher(url, {
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
        }),
    );
    if (!answer.ok) return answer;
    const { status, ok: good }: Response = answer.value;
    if (status === 404) {
      if (wait) missing.set(url, Date.now());
      return ok(null);
    }
    if (status === 429)
      return { ok: false, failure: { kind: 'limited', by: 'registry', message: 'HTTP 429', until: null } };
    if (!good) return fail('other', 'HTTP ' + status);
    if (since !== undefined) missing.delete(url);
    return answer;
  }
  // An answer in JSON. `from` is who answers. All of them answer with an object.
  async function read(from: string, url: string, wait?: number): Promise<Result<JsonObject | null>> {
    const answer: Result<Response | null> = await request(url, wait);
    if (!answer.ok) return answer;
    const response: Response | null = answer.value;
    if (!response) return ok(null);
    const data: Result<JsonValue> = await attempt((): Promise<JsonValue> => response.json());
    return data.ok && core.isObject(data.value) ? ok(data.value) : unexpected(from);
  }

  // npm `deprecated` and Packagist `abandoned` are true or a message/replacement; '' and false mean "not deprecated".
  const deprecation = (value: JsonValue | undefined): Deprecation => ({
    packageDeprecated: value === true || (typeof value === 'string' && value !== ''),
    packageDeprecationNote: typeof value === 'string' ? value : '',
  });

  // deps.dev counts dependents of one version, and this endpoint stops working on May 20, 2027.
  // It answers 404 for the first one to two weeks after a release, so that must not count as missing for good.
  async function dependentsOf(name: string, version: string): Promise<Result<number>> {
    const answer: Result<JsonObject | null> = await read(
      'deps.dev',
      'https://api.deps.dev/v3alpha/systems/npm/packages/' +
        encodeURIComponent(name) +
        '/versions/' +
        encodeURIComponent(version) +
        ':dependents',
      week,
    );
    if (!answer.ok) return answer;
    const data: core.Unchecked<Dependents> = answer.value ?? {};
    const count: number | null = core.cleanNumber(data.directDependentCount);
    return count == null ? fail('invalid', 'no dependent count was returned.') : ok(count);
  }

  // null when the package does not exist. `source` is set while detecting: a package published from another repository
  // then does not count either.
  async function npm(name: string, source: core.Slug | null, warn: Warn): Promise<Result<PackageMetrics | null>> {
    const answer: Result<JsonObject | null> = await read(
      'npm',
      'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest',
    );
    if (!answer.ok) return answer;
    if (!answer.value) return ok(null);
    const latest: core.Unchecked<PackumentVersion> = answer.value;
    if (source && !core.repositoryMatches(latest.repository, source)) return ok(null);
    // The package exists, so its statistics can still appear.
    const month: Result<JsonObject | null> = await read(
      'npm',
      'https://api.npmjs.org/downloads/point/last-month/' + encodeURIComponent(name),
      week,
    );
    if (!month.ok) return month;
    const statistics: core.Unchecked<NpmDownloads> = month.value ?? {};
    const downloads: number | null = core.cleanNumber(statistics.downloads);
    if (downloads == null) return fail('invalid', 'npm did not return a download count.');
    const fields: PackageMetrics = { registryDownloads: downloads, ...deprecation(latest.deprecated) };
    if (typeof latest.version !== 'string' || !latest.version) return ok(fields);
    const dependents: Result<number> = await dependentsOf(name, latest.version);
    if (dependents.ok) return ok({ ...fields, registryDependents: dependents.value });
    warn('deps.dev: ' + dependents.failure.message);
    return ok(fields);
  }

  // What Packagist says about a package, or null when it does not exist.
  async function packagistPackage(
    name: string,
    wait?: number,
  ): Promise<Result<core.Unchecked<PackagistPackage> | null>> {
    const answer: Result<JsonObject | null> = await read(
      'Packagist',
      'https://packagist.org/packages/' + name + '.json',
      wait,
    );
    if (!answer.ok) return answer;
    if (!answer.value) return ok(null);
    const data: JsonValue | undefined = answer.value.package;
    return core.isObject(data) ? ok(data) : unexpected('Packagist');
  }

  async function packagist(name: string, source: core.Slug | null): Promise<Result<PackageMetrics | null>> {
    const answer: Result<core.Unchecked<PackagistPackage> | null> = await packagistPackage(name);
    if (!answer.ok) return answer;
    if (!answer.value) return ok(null);
    const { repository, downloads, abandoned, dependents }: core.Unchecked<PackagistPackage> = answer.value;
    if (source && !core.repositoryMatches(repository, source)) return ok(null);
    const monthly: number | null = core.isObject(downloads) ? core.cleanNumber(downloads.monthly) : null;
    if (monthly == null) return fail('invalid', 'Packagist did not return a download count.');
    const fields: PackageMetrics = { registryDownloads: monthly, ...deprecation(abandoned) };
    const count: number | null = core.cleanNumber(dependents);
    return ok(count == null ? fields : { ...fields, registryDependents: count });
  }

  // The numbers of a package the portfolio already knows.
  async function known(
    registry: core.PackageRegistry,
    packageName: string,
    warn: Warn,
  ): Promise<Result<PackageMetrics>> {
    const name: string = packageName.trim();
    if (!core.validPackageName(registry, name))
      return fail('invalid', 'Invalid ' + (registry === 'npm' ? 'npm' : 'Packagist') + ' package name.');
    const found: Result<PackageMetrics | null> =
      registry === 'npm' ? await npm(name, null, warn) : await packagist(name, null);
    if (!found.ok) return found;
    return found.value ? ok(found.value) : fail('missing', 'package not found.');
  }

  // The text of package.json and composer.json on the default branch of a public repository. GitHub's API allows too
  // few requests without a token for this.
  async function manifests({ owner, name }: core.Slug): Promise<Result<Manifests>> {
    const file = async (path: string): Promise<Result<string>> => {
      const answer: Result<Response | null> = await request(
        'https://raw.githubusercontent.com/' +
          encodeURIComponent(owner) +
          '/' +
          encodeURIComponent(name) +
          '/HEAD/' +
          path,
        week,
      );
      if (!answer.ok) return answer;
      const response: Response | null = answer.value;
      return response ? await attempt((): Promise<string> => response.text()) : ok('');
    };
    const [npmFile, composerFile]: [Result<string>, Result<string>] = await Promise.all([
      file('package.json'),
      file('composer.json'),
    ]);
    if (!npmFile.ok) return npmFile;
    return composerFile.ok ? ok({ npm: npmFile.value, composer: composerFile.value }) : composerFile;
  }

  // Which package a repository publishes, from the text of its manifests. Accepts one only when its published
  // repository link points to `source`.
  async function detect(source: core.Slug, files: Manifests, warn: Warn): Promise<Result<DetectedPackage | null>> {
    const npmFile: core.Unchecked<PackageJson> = manifest(files.npm);
    const composerFile: core.Unchecked<PackageJson> = manifest(files.composer);
    const npmName: core.PackageName | null =
      npmFile.private !== true && core.validPackageName('npm', npmFile.name) ? npmFile.name : null;
    const composerName: core.PackageName | null = core.validPackageName('packagist', composerFile.name)
      ? composerFile.name
      : null;
    // Either registry failing fails detection as a whole: choosing between them with one unread could pick the wrong
    // one for good.
    const [npmAnswer, packagistAnswer]: [Result<PackageMetrics | null>, Result<PackageMetrics | null>] =
      await Promise.all([
        npmName ? npm(npmName, source, warn) : ok(null),
        composerName ? packagist(composerName, source) : ok(null),
      ]);
    if (!npmAnswer.ok) return npmAnswer;
    if (!packagistAnswer.ok) return packagistAnswer;
    const [ofNpm, ofPackagist]: (PackageMetrics | null)[] = [npmAnswer.value, packagistAnswer.value];
    if (npmName && ofNpm && (!ofPackagist || ofNpm.registryDownloads >= ofPackagist.registryDownloads))
      return ok({ registry: 'npm', packageName: npmName, ...ofNpm });
    return ok(
      composerName && ofPackagist ? { registry: 'packagist', packageName: composerName, ...ofPackagist } : null,
    );
  }

  // The downloads and versions of a package on npm, or null when it does not exist.
  async function npmHistory(name: string, from: string, to: string): Promise<Result<Records | null>> {
    const [statistics, answer]: [Result<JsonObject | null>, Result<JsonObject | null>] = await Promise.all([
      read('npm', 'https://api.npmjs.org/downloads/range/' + from + ':' + to + '/' + encodeURIComponent(name), 0),
      read('npm', 'https://registry.npmjs.org/' + encodeURIComponent(name), 0),
    ]);
    if (!statistics.ok) return statistics;
    if (!answer.ok) return answer;
    if (!answer.value) return ok(null);
    const { downloads = [] }: core.Unchecked<NpmDays> = statistics.value ?? {};
    const { versions = {}, time = {} }: core.Unchecked<Packument> = answer.value;
    const days: readonly JsonObject[] | null = core.objectsOf(downloads);
    if (!days || !core.isObject(versions) || !core.isObject(time)) return unexpected('npm');
    return ok({
      days: days.map(({ day: label, downloads: count }: core.Unchecked<NpmDay>): Day => ({ label, count })),
      released: Object.keys(versions).map(
        (version: string): Released => ({
          name: version,
          at: when(time[version]),
          stable: /^[\d.]+(\+|$)/.test(version),
        }),
      ),
    });
  }

  // The same from Packagist.
  async function packagistHistory(name: string, from: string): Promise<Result<Records | null>> {
    // Packagist allows the origin named in `for`, which is "null" for a page opened from a file.
    const query: string = '?average=daily&from=' + from + '&for=' + encodeURIComponent(globalThis.origin);
    const [statistics, answer]: [Result<JsonObject | null>, Result<core.Unchecked<PackagistPackage> | null>] =
      await Promise.all([
        read('Packagist', 'https://packagist.org/packages/' + name + '/stats/all.json' + query, 0),
        packagistPackage(name, 0),
      ]);
    if (!statistics.ok) return statistics;
    if (!answer.ok) return answer;
    if (!answer.value) return ok(null);
    const { labels = [], values = {} }: core.Unchecked<PackagistStats> = statistics.value ?? {};
    const { versions = {} }: core.Unchecked<PackagistPackage> = answer.value;
    const released: JsonObject | null = mapOf(versions);
    const series: JsonObject | null = mapOf(values);
    const counts: JsonValue = series?.[name] ?? [];
    if (!released || !series || !core.isList(labels) || !core.isList(counts)) return unexpected('Packagist');
    return ok({
      days: labels.map((label: JsonValue, index: number): Day => ({ label, count: counts[index] })),
      released: Object.entries(released).map(
        ([version, details]: [string, JsonValue]): Released => ({
          name: version,
          at: when(core.isObject(details) ? details.time : undefined),
          stable: !/^dev-|-(dev|alpha|beta|rc)/i.test(version),
        }),
      ),
    });
  }

  // The last 78 weeks of a package, or fewer when it is younger. null when the registry does not know it. The numbers
  // of the last two days are not final, so a week counts once they are over. Versions leave out pre-releases and
  // branches.
  async function history(
    registry: core.PackageRegistry,
    packageName: string,
    now: number = Date.now(),
  ): Promise<Result<History | null>> {
    const name: string = packageName.trim();
    if (!core.validPackageName(registry, name)) return fail('invalid', 'Invalid package name.');
    const end: number = monday(now - day);
    const start: number = end - core.limits.chartWeeks * week;
    const answer: Result<Records | null> =
      registry === 'npm'
        ? await npmHistory(name, date(start), date(end - day))
        : await packagistHistory(name, date(start));
    if (!answer.ok) return answer;
    if (!answer.value) return ok(null);
    const downloads: Map<number, number> = new Map();
    for (const { label, count } of answer.value.days) {
      const at: number = monday(when(label));
      downloads.set(at, (downloads.get(at) ?? 0) + (core.cleanNumber(count) ?? 0));
    }
    const released: Released[] = answer.value.released
      .filter((version: Released): boolean => Number.isFinite(version.at))
      .sort((a: Released, b: Released): number => a.at - b.at);
    // Before the first version there was nothing to download.
    const first: number = Math.max(start, monday(released[0]?.at ?? start));
    const weeks: Week[] = [];
    if (downloads.size)
      for (let at: number = first; at < end; at += week)
        weeks.push({ start: date(at), downloads: downloads.get(at) ?? 0 });
    return ok({
      weeks,
      versions: released
        .filter(({ at, stable }: Released): boolean => stable && at >= first && at < end)
        .map((version: Released): Version => ({ name: version.name, date: new Date(version.at).toISOString() })),
    });
  }

  return { known, manifests, detect, history };
}
