import * as core from './core.ts';

type Warn = (message: string) => void;
export interface PackageMetrics {
  registryDownloads: number;
  packageDeprecated: boolean;
  packageDeprecationNote: string;
  registryDependents?: number;
}

// Downloads per week, by the Monday it starts on, and when versions came out. All in UTC, oldest first.
export interface History {
  weeks: { start: string; downloads: number }[];
  versions: { name: string; date: string }[];
}

// The addresses that answered 404 and when. The app keeps them in the database; for a test, a Map has the same functions.
export interface Missing {
  get(address: string): number | undefined | Promise<number | undefined>;
  set(address: string, at: number): unknown;
  delete(address: string): unknown;
}

const day = 86400000;
const week = 7 * day;
const date = (time: number) => new Date(time).toISOString().slice(0, 10);
function monday(time: number): number {
  const midnight = Math.floor(time / day) * day;
  return midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * day;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number) {
    super('HTTP ' + status);
    this.status = status;
  }
}

function manifest(text: string): { name?: unknown; private?: unknown } | null {
  try {
    const value = JSON.parse(text || 'null');
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

// npm, Packagist and deps.dev, and the public files of a repository. This module never receives the GitHub token, so it cannot send it.
// `again` asks for everything, also for what is known to be missing.
export function createRegistries(fetcher: typeof fetch, missing: Missing, again = false) {
  // No cookies and no redirects. null means "not found", now or when it was last asked: a missing address is not requested
  // again until `wait` has passed. By default that is never, because a name that was never published usually stays that way.
  // With 0 it is not remembered at all.
  async function request(url: string, wait = Infinity): Promise<Response | null> {
    const since = await missing.get(url);
    if (since !== undefined && !again && Date.now() - since < wait) return null;
    const response = await fetcher(url, {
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
  const deprecation = (value: unknown) => ({
    packageDeprecated: value === true || (typeof value === 'string' && value !== ''),
    packageDeprecationNote: typeof value === 'string' ? value : '',
  });

  // `source` is set while detecting: a missing package or one published from another repository is then "not published", not an error.
  async function npm(name: string, source: core.Slug | null, warn: Warn): Promise<PackageMetrics | null> {
    const latest = await read<{ version?: unknown; repository?: unknown; deprecated?: unknown }>(
      'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest',
    );
    if (!latest) {
      if (source) return null;
      throw Error('package not found.');
    }
    if (source && !core.repositoryMatches(latest.repository, source)) return null;
    // The package exists, so its statistics can still appear.
    const downloads = core.cleanNumber(
      (
        await read<{ downloads?: unknown }>(
          'https://api.npmjs.org/downloads/point/last-month/' + encodeURIComponent(name),
          week,
        )
      )?.downloads,
    );
    if (downloads == null) throw Error('npm did not return a download count.');
    const fields: PackageMetrics = { registryDownloads: downloads, ...deprecation(latest.deprecated) };
    if (typeof latest.version === 'string' && latest.version) {
      // deps.dev counts dependents of one version, and this endpoint stops working on May 20, 2027.
      // It answers 404 for the first one to two weeks after a release, so that must not count as missing for good.
      try {
        const data = await read<{ directDependentCount?: unknown }>(
          'https://api.deps.dev/v3alpha/systems/npm/packages/' +
            encodeURIComponent(name) +
            '/versions/' +
            encodeURIComponent(latest.version) +
            ':dependents',
          week,
        );
        const count = core.cleanNumber(data?.directDependentCount);
        if (count == null) throw Error('no dependent count was returned.');
        fields.registryDependents = count;
      } catch (error) {
        warn('deps.dev: ' + ((error as Error).message || 'Request failed.'));
      }
    }
    return fields;
  }

  async function packagist(name: string, source: core.Slug | null): Promise<PackageMetrics | null> {
    const data = await read<{
      package?: { repository?: unknown; downloads?: { monthly?: unknown }; abandoned?: unknown; dependents?: unknown };
    }>('https://packagist.org/packages/' + name + '.json');
    if (!data) {
      if (source) return null;
      throw Error('package not found.');
    }
    const pkg = data.package;
    if (!pkg || typeof pkg !== 'object') throw Error('Packagist returned an unexpected response.');
    if (source && !core.repositoryMatches(pkg.repository, source)) return null;
    const downloads = core.cleanNumber(pkg.downloads?.monthly);
    if (downloads == null) throw Error('Packagist did not return a download count.');
    const fields: PackageMetrics = { registryDownloads: downloads, ...deprecation(pkg.abandoned) };
    const dependents = core.cleanNumber(pkg.dependents);
    if (dependents != null) fields.registryDependents = dependents;
    return fields;
  }

  // The numbers of a package the portfolio already knows.
  async function known(registry: 'npm' | 'packagist', packageName: string, warn: Warn): Promise<PackageMetrics | null> {
    const name = packageName.trim();
    if (!core.validPackageName(registry, name))
      throw Error('Invalid ' + (registry === 'npm' ? 'npm' : 'Packagist') + ' package name.');
    return registry === 'npm' ? await npm(name, null, warn) : await packagist(name, null);
  }

  // The text of package.json and composer.json on the default branch of a public repository, '' when there is none.
  // GitHub's API allows too few requests without a token for this.
  async function manifests({ owner, name }: core.Slug): Promise<[npm: string, composer: string]> {
    const file = async (path: string) =>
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
  async function detect(source: core.Slug, npmText: string, composerText: string, warn: Warn) {
    const npmManifest = manifest(npmText);
    const composerManifest = manifest(composerText);
    const npmName =
      npmManifest?.private !== true && core.validPackageName('npm', npmManifest?.name)
        ? (npmManifest!.name as string)
        : '';
    const composerName = core.validPackageName('packagist', composerManifest?.name)
      ? (composerManifest!.name as string)
      : '';
    // Either registry failing fails detection as a whole: choosing between them with one unread could pick the wrong one for good.
    const [ofNpm, ofPackagist] = await Promise.all([
      npmName ? npm(npmName, source, warn) : null,
      composerName ? packagist(composerName, source) : null,
    ]);
    if (ofNpm && (!ofPackagist || ofNpm.registryDownloads >= ofPackagist.registryDownloads))
      return { registry: 'npm' as const, packageName: npmName, ...ofNpm };
    return ofPackagist && { registry: 'packagist' as const, packageName: composerName, ...ofPackagist };
  }

  // The last 78 weeks of a package, or fewer when it is younger. null when the registry does not know it. The numbers of the
  // last two days are not final, so a week counts once they are over. Versions leave out pre-releases and branches.
  async function history(
    registry: 'npm' | 'packagist',
    packageName: string,
    now = Date.now(),
  ): Promise<History | null> {
    const name = packageName.trim();
    if (!core.validPackageName(registry, name)) throw Error('Invalid package name.');
    const end = monday(now - day);
    const start = end - 78 * week;
    const downloads = new Map<number, number>();
    const add = (label: unknown, count: unknown) => {
      const at = monday(Date.parse(String(label)));
      downloads.set(at, (downloads.get(at) ?? 0) + (core.cleanNumber(count) ?? 0));
    };
    let released: { name: string; at: number; stable: boolean }[];
    if (registry === 'npm') {
      const [stats, data] = await Promise.all([
        read<{ downloads?: { day: string; downloads: number }[] }>(
          'https://api.npmjs.org/downloads/range/' +
            date(start) +
            ':' +
            date(end - day) +
            '/' +
            encodeURIComponent(name),
          0,
        ),
        read<{ time?: Record<string, string>; versions?: object }>(
          'https://registry.npmjs.org/' + encodeURIComponent(name),
          0,
        ),
      ]);
      if (!data) return null;
      for (const item of stats?.downloads ?? []) add(item.day, item.downloads);
      released = Object.keys(data.versions ?? {}).map(version => ({
        name: version,
        at: Date.parse(data.time?.[version] ?? ''),
        stable: /^[\d.]+(\+|$)/.test(version),
      }));
    } else {
      const address = 'https://packagist.org/packages/' + name;
      // Packagist allows the origin named in `for`, which is "null" for a page opened from a file.
      const [stats, data] = await Promise.all([
        read<{ labels?: string[]; values?: Record<string, number[]> }>(
          address +
            '/stats/all.json?average=daily&from=' +
            date(start) +
            '&for=' +
            encodeURIComponent(globalThis.origin),
          0,
        ),
        read<{ package?: { versions?: Record<string, { time?: string }> } }>(address + '.json', 0),
      ]);
      if (!data) return null;
      const counts = stats?.values?.[name] ?? [];
      stats?.labels?.forEach((label, index) => add(label, counts[index]));
      released = Object.entries(data.package?.versions ?? {}).map(([version, { time }]) => ({
        name: version,
        at: Date.parse(time ?? ''),
        stable: !/^dev-|-(dev|alpha|beta|rc)/i.test(version),
      }));
    }
    released = released.filter(version => Number.isFinite(version.at)).sort((a, b) => a.at - b.at);
    // Before the first version there was nothing to download.
    const first = Math.max(start, monday(released[0]?.at ?? start));
    const weeks: History['weeks'] = [];
    if (downloads.size)
      for (let at = first; at < end; at += week) weeks.push({ start: date(at), downloads: downloads.get(at) ?? 0 });
    return {
      weeks,
      versions: released
        .filter(({ at, stable }) => stable && at >= first && at < end)
        .map(version => ({ name: version.name, date: new Date(version.at).toISOString() })),
    };
  }

  return { known, manifests, detect, history };
}
