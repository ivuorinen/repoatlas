import * as core from './core.ts';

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
  packageName: string;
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

// The fields read from the answers and files, not checked yet.
interface Manifest {
  name?: unknown;
  private?: unknown;
}
interface NpmVersion {
  version?: unknown;
  repository?: unknown;
  deprecated?: unknown;
}
interface NpmDownloads {
  downloads?: unknown;
}
interface NpmDay {
  day: string;
  downloads: number;
}
interface NpmDays {
  downloads?: NpmDay[];
}
interface NpmPackage {
  time?: Record<string, string>;
  versions?: object;
}
interface Dependents {
  directDependentCount?: unknown;
}
interface PackagistVersion {
  time?: string;
}
interface PackagistPackage {
  repository?: unknown;
  downloads?: { monthly?: unknown };
  abandoned?: unknown;
  dependents?: unknown;
  versions?: Record<string, PackagistVersion>;
}
interface PackagistAnswer {
  package?: PackagistPackage;
}
interface PackagistStats {
  labels?: string[];
  values?: Record<string, number[]>;
}

// The addresses that answered 404 and when. The app keeps them in the database; for a test, a Map has the same functions.
export interface Missing {
  get(address: string): number | undefined | Promise<number | undefined>;
  set(address: string, at: number): unknown;
  delete(address: string): unknown;
}

const { day, week, monday, isoDate: date }: typeof core = core;

export class HttpError extends Error {
  status: number;
  constructor(status: number) {
    super('HTTP ' + status);
    this.status = status;
  }
}

function manifest(text: string): Manifest | null {
  try {
    const value: Manifest | null = JSON.parse(text || 'null');
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

export interface Registries {
  known(registry: core.PackageRegistry, packageName: string, warn: Warn): Promise<PackageMetrics | null>;
  manifests(slug: core.Slug): Promise<[npm: string, composer: string]>;
  detect(source: core.Slug, npmText: string, composerText: string, warn: Warn): Promise<DetectedPackage | null>;
  history(registry: core.PackageRegistry, packageName: string, now?: number): Promise<History | null>;
}

// npm, Packagist and deps.dev, and the public files of a repository. This module never receives the GitHub token, so it cannot send it.
// `again` asks for everything, also for what is known to be missing.
export function createRegistries(fetcher: typeof fetch, missing: Missing, again: boolean = false): Registries {
  // No cookies and no redirects. null means "not found", now or when it was last asked: a missing address is not requested
  // again until `wait` has passed. By default that is never, because a name that was never published usually stays that way.
  // With 0 it is not remembered at all.
  async function request(url: string, wait: number = Infinity): Promise<Response | null> {
    const since: number | undefined = await missing.get(url);
    if (since !== undefined && !again && Date.now() - since < wait) return null;
    const response: Response = await fetcher(url, {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 404) {
      if (wait) await missing.set(url, Date.now());
      return null;
    }
    if (!response.ok) throw new HttpError(response.status);
    if (since !== undefined) await missing.delete(url);
    return response;
  }
  const read = async <T>(url: string, wait?: number): Promise<T | null> =>
    (await (await request(url, wait))?.json()) ?? null;

  // npm `deprecated` and Packagist `abandoned` are true or a message/replacement; '' and false mean "not deprecated".
  const deprecation = (value: unknown): Deprecation => ({
    packageDeprecated: value === true || (typeof value === 'string' && value !== ''),
    packageDeprecationNote: typeof value === 'string' ? value : '',
  });

  // `source` is set while detecting: a missing package or one published from another repository is then "not published", not an error.
  async function npm(name: string, source: core.Slug | null, warn: Warn): Promise<PackageMetrics | null> {
    const latest: NpmVersion | null = await read<NpmVersion>(
      'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest',
    );
    if (!latest) {
      if (source) return null;
      throw Error('package not found.');
    }
    if (source && !core.repositoryMatches(latest.repository, source)) return null;
    // The package exists, so its statistics can still appear.
    const downloads: number | null = core.cleanNumber(
      (await read<NpmDownloads>('https://api.npmjs.org/downloads/point/last-month/' + encodeURIComponent(name), week))
        ?.downloads,
    );
    if (downloads == null) throw Error('npm did not return a download count.');
    const fields: PackageMetrics = { registryDownloads: downloads, ...deprecation(latest.deprecated) };
    if (typeof latest.version === 'string' && latest.version) {
      // deps.dev counts dependents of one version, and this endpoint stops working on May 20, 2027.
      // It answers 404 for the first one to two weeks after a release, so that must not count as missing for good.
      try {
        const data: Dependents | null = await read<Dependents>(
          'https://api.deps.dev/v3alpha/systems/npm/packages/' +
            encodeURIComponent(name) +
            '/versions/' +
            encodeURIComponent(latest.version) +
            ':dependents',
          week,
        );
        const count: number | null = core.cleanNumber(data?.directDependentCount);
        if (count == null) throw Error('no dependent count was returned.');
        fields.registryDependents = count;
      } catch (error) {
        warn('deps.dev: ' + ((error as Error).message || 'Request failed.'));
      }
    }
    return fields;
  }

  async function packagist(name: string, source: core.Slug | null): Promise<PackageMetrics | null> {
    const data: PackagistAnswer | null = await read<PackagistAnswer>(
      'https://packagist.org/packages/' + name + '.json',
    );
    if (!data) {
      if (source) return null;
      throw Error('package not found.');
    }
    const pkg: PackagistPackage | undefined = data.package;
    if (!pkg || typeof pkg !== 'object') throw Error('Packagist returned an unexpected response.');
    if (source && !core.repositoryMatches(pkg.repository, source)) return null;
    const downloads: number | null = core.cleanNumber(pkg.downloads?.monthly);
    if (downloads == null) throw Error('Packagist did not return a download count.');
    const fields: PackageMetrics = { registryDownloads: downloads, ...deprecation(pkg.abandoned) };
    const dependents: number | null = core.cleanNumber(pkg.dependents);
    if (dependents != null) fields.registryDependents = dependents;
    return fields;
  }

  // The numbers of a package the portfolio already knows.
  async function known(
    registry: core.PackageRegistry,
    packageName: string,
    warn: Warn,
  ): Promise<PackageMetrics | null> {
    const name: string = packageName.trim();
    if (!core.validPackageName(registry, name))
      throw Error('Invalid ' + (registry === 'npm' ? 'npm' : 'Packagist') + ' package name.');
    return registry === 'npm' ? await npm(name, null, warn) : await packagist(name, null);
  }

  // The text of package.json and composer.json on the default branch of a public repository, '' when there is none.
  // GitHub's API allows too few requests without a token for this.
  async function manifests({ owner, name }: core.Slug): Promise<[npm: string, composer: string]> {
    const file = async (path: string): Promise<string> =>
      (await (
        await request(
          'https://raw.githubusercontent.com/' +
            encodeURIComponent(owner) +
            '/' +
            encodeURIComponent(name) +
            '/HEAD/' +
            path,
          week,
        )
      )?.text()) ?? '';
    return await Promise.all([file('package.json'), file('composer.json')]);
  }

  // Which package a repository publishes, from the text of its manifests. Accepts one only when its published repository
  // link points to `source`.
  async function detect(
    source: core.Slug,
    npmText: string,
    composerText: string,
    warn: Warn,
  ): Promise<DetectedPackage | null> {
    const npmManifest: Manifest | null = manifest(npmText);
    const composerManifest: Manifest | null = manifest(composerText);
    const npmName: string =
      npmManifest?.private !== true && core.validPackageName('npm', npmManifest?.name)
        ? (npmManifest!.name as string)
        : '';
    const composerName: string = core.validPackageName('packagist', composerManifest?.name)
      ? (composerManifest!.name as string)
      : '';
    // Either registry failing fails detection as a whole: choosing between them with one unread could pick the wrong one for good.
    const [ofNpm, ofPackagist]: [PackageMetrics | null, PackageMetrics | null] = await Promise.all([
      npmName ? npm(npmName, source, warn) : null,
      composerName ? packagist(composerName, source) : null,
    ]);
    if (ofNpm && (!ofPackagist || ofNpm.registryDownloads >= ofPackagist.registryDownloads))
      return { registry: 'npm', packageName: npmName, ...ofNpm };
    return ofPackagist && { registry: 'packagist', packageName: composerName, ...ofPackagist };
  }

  // The last 78 weeks of a package, or fewer when it is younger. null when the registry does not know it. The numbers of the
  // last two days are not final, so a week counts once they are over. Versions leave out pre-releases and branches.
  async function history(
    registry: core.PackageRegistry,
    packageName: string,
    now: number = Date.now(),
  ): Promise<History | null> {
    const name: string = packageName.trim();
    if (!core.validPackageName(registry, name)) throw Error('Invalid package name.');
    const end: number = monday(now - day);
    const start: number = end - core.limits.chartWeeks * week;
    const downloads: Map<number, number> = new Map();
    const add = (label: unknown, count: unknown): void => {
      const at: number = monday(Date.parse(String(label)));
      downloads.set(at, (downloads.get(at) ?? 0) + (core.cleanNumber(count) ?? 0));
    };
    let released: Released[];
    if (registry === 'npm') {
      const [stats, data]: [NpmDays | null, NpmPackage | null] = await Promise.all([
        read<NpmDays>(
          'https://api.npmjs.org/downloads/range/' +
            date(start) +
            ':' +
            date(end - day) +
            '/' +
            encodeURIComponent(name),
          0,
        ),
        read<NpmPackage>('https://registry.npmjs.org/' + encodeURIComponent(name), 0),
      ]);
      if (!data) return null;
      for (const item of stats?.downloads ?? []) add(item.day, item.downloads);
      released = Object.keys(data.versions ?? {}).map(
        (version: string): Released => ({
          name: version,
          at: Date.parse(data.time?.[version] ?? ''),
          stable: /^[\d.]+(\+|$)/.test(version),
        }),
      );
    } else {
      const address: string = 'https://packagist.org/packages/' + name;
      // Packagist allows the origin named in `for`, which is "null" for a page opened from a file.
      const [stats, data]: [PackagistStats | null, PackagistAnswer | null] = await Promise.all([
        read<PackagistStats>(
          address +
            '/stats/all.json?average=daily&from=' +
            date(start) +
            '&for=' +
            encodeURIComponent(globalThis.origin),
          0,
        ),
        read<PackagistAnswer>(address + '.json', 0),
      ]);
      if (!data) return null;
      const counts: number[] = stats?.values?.[name] ?? [];
      stats?.labels?.forEach((label: string, index: number): void => add(label, counts[index]));
      released = Object.entries(data.package?.versions ?? {}).map(
        ([version, { time }]: [string, PackagistVersion]): Released => ({
          name: version,
          at: Date.parse(time ?? ''),
          stable: !/^dev-|-(dev|alpha|beta|rc)/i.test(version),
        }),
      );
    }
    released = released
      .filter((version: Released): boolean => Number.isFinite(version.at))
      .sort((a: Released, b: Released): number => a.at - b.at);
    // Before the first version there was nothing to download.
    const first: number = Math.max(start, monday(released[0]?.at ?? start));
    const weeks: Week[] = [];
    if (downloads.size)
      for (let at: number = first; at < end; at += week)
        weeks.push({ start: date(at), downloads: downloads.get(at) ?? 0 });
    return {
      weeks,
      versions: released
        .filter(({ at, stable }: Released): boolean => stable && at >= first && at < end)
        .map((version: Released): Version => ({ name: version.name, date: new Date(version.at).toISOString() })),
    };
  }

  return { known, manifests, detect, history };
}
