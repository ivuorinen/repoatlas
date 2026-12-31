import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistries, type History, type Version, type Week } from '../src/registries.ts';
import type { Result } from '../src/result.ts';
import { present, response, type Call, type Content } from './support.ts';

const day: number = 86400000;
const date = (time: number): string => new Date(time).toISOString().slice(0, 10);

interface Run {
  result: History | null | string;
  calls: Call[];
  missing: Map<string, number>;
}
// What an address answers. A function gets the whole address.
type Route = Content | ((url: string) => Content);
type Routes = Record<string, Route>;
const isAsked = (route: Route): route is (url: string) => Content => typeof route === 'function';
interface Days {
  downloads: { day: string; downloads: number }[];
}
// Answers the addresses in `routes`, and 404 for any other.
async function history(registry: 'npm' | 'packagist', name: string, now: string, routes: Routes): Promise<Run> {
  const calls: Call[] = [];
  const missing: Map<string, number> = new Map();
  const fetcher = async (input: string | URL | Request, options?: RequestInit): Promise<Response> => {
    const url: string = String(input);
    calls.push({ url, options: present(options) });
    const [, found]: [string, Route | null] = Object.entries(routes).find(([address]: [string, Route]): boolean =>
      url.startsWith(address),
    ) ?? ['', null];
    if (found === null) return response({ error: 'not found' }, 404);
    if (found instanceof Response) return found;
    return response(isAsked(found) ? found(url) : found);
  };
  const answer: Result<History | null> = await createRegistries(fetcher, missing).history(
    registry,
    name,
    Date.parse(now),
  );
  return { result: answer.ok ? answer.value : answer.failure.message, calls, missing };
}
// One download on the first day of the range, two on the second and so on, for the days asked for.
const perDay =
  (count: (_index: number) => number = (_index: number): number => 1): ((url: string) => Days) =>
  (url: string): Days => {
    const [, from = NaN, to = NaN]: number[] = present(/range\/([\d-]+):([\d-]+)\//.exec(url)).map(Date.parse);
    return {
      downloads: Array.from(
        { length: (to - from) / day + 1 },
        (_: undefined, index: number): Days['downloads'][number] => ({
          day: date(from + index * day),
          downloads: count(index),
        }),
      ),
    };
  };
const npm = (versions: Record<string, string>, downloads: Route = perDay()): Routes => ({
  'https://api.npmjs.org/downloads/range/': downloads,
  'https://registry.npmjs.org/': {
    time: { created: '2014-01-01T00:00:00Z', ...versions },
    versions: Object.fromEntries(
      Object.keys(versions)
        .filter((name: string): boolean => name !== 'gone')
        .map((name: string): [string, object] => [name, {}]),
    ),
  },
});
const old: Record<string, string> = { '1.0.0': '2015-01-01T00:00:00Z' };

test('npm days become full weeks from Monday to Sunday, without the last two days', async (): Promise<void> => {
  // Wednesday: the week that ended on Sunday is complete.
  const { result, calls }: Run = await history(
    'npm',
    '@example/pkg',
    '2026-12-23T10:00:00Z',
    npm(
      old,
      perDay((index: number): number => index),
    ),
  );
  assert.ok(result && typeof result === 'object');
  assert.deepEqual(calls.map((call: Call): string => call.url).sort(), [
    'https://api.npmjs.org/downloads/range/2025-06-23:2026-12-20/%40example%2Fpkg',
    'https://registry.npmjs.org/%40example%2Fpkg',
  ]);
  assert.ok(
    calls.every(
      ({ options }: Call): boolean =>
        options.credentials === 'omit' && options.redirect === 'error' && !options.headers,
    ),
  );
  assert.equal(result.weeks.length, 78);
  assert.deepEqual(
    [result.weeks[0], result.weeks[1], present(result.weeks.at(-1)).start],
    [{ start: '2025-06-23', downloads: 21 }, { start: '2025-06-30', downloads: 70 }, '2026-12-14'],
  );
  // On a Monday, Sunday is not final yet; on a Tuesday it is.
  for (const [now, last] of [
    ['2026-12-21T23:59:00Z', '2026-12-07'],
    ['2026-12-22T00:01:00Z', '2026-12-14'],
    ['2026-12-27T12:00:00Z', '2026-12-14'],
  ] as const) {
    const { result }: Run = await history('npm', 'pkg', now, npm(old));
    assert.ok(result && typeof result === 'object');
    assert.deepEqual([result.weeks.length, result.weeks.at(-1)], [78, { start: last, downloads: 7 }], now);
  }
});

// Its averages per week are rounded to whole downloads per day, which is far off for small packages.
test('Packagist is asked for every day, and only answers the origin it is told', async (): Promise<void> => {
  const labels: string[] = Array.from({ length: 549 }, (_: undefined, index: number): string =>
    date(Date.parse('2025-06-23') + index * day),
  );
  const before: string = globalThis.origin;
  try {
    for (const [origin, address] of [
      ['null', 'null'],
      ['http://localhost:8000', 'http%3A%2F%2Flocalhost%3A8000'],
    ] as const) {
      globalThis.origin = origin;
      const { result, calls }: Run = await history('packagist', 'example/pkg', '2026-12-23T10:00:00Z', {
        'https://packagist.org/packages/example/pkg/stats/': {
          labels,
          values: { 'example/pkg': labels.map((_: string, index: number): number => index) },
          average: 'daily',
        },
        'https://packagist.org/packages/example/pkg.json': {
          package: {
            versions: {
              'dev-main': { time: '2026-12-01T00:00:00+00:00' },
              '2.x-dev': { time: '2026-12-01T00:00:00+00:00' },
              '2.0.0-beta1': { time: '2026-11-01T00:00:00+00:00' },
              '2.0.0-RC1': { time: '2026-11-02T00:00:00+00:00' },
              'v2.0.0': { time: '2026-11-03T02:00:00+02:00' },
              '1.0.0': { time: '2015-01-01T00:00:00+00:00' },
              '1.0.1': {},
            },
          },
        },
      });
      assert.ok(result && typeof result === 'object');
      assert.ok(
        calls.some(
          (call: Call): boolean =>
            call.url ===
            'https://packagist.org/packages/example/pkg/stats/all.json?average=daily&from=2025-06-23&for=' + address,
        ),
      );
      assert.deepEqual(
        [result.weeks.length, result.weeks[2], result.weeks.at(-1)],
        [78, { start: '2025-07-07', downloads: 7 * 17 }, { start: '2026-12-14', downloads: 7 * (77 * 7 + 3) }],
      );
      assert.deepEqual(result.versions, [{ name: 'v2.0.0', date: '2026-11-03T00:00:00.000Z' }]);
    }
  } finally {
    globalThis.origin = before;
  }
});

test('versions leave out pre-releases, unpublished ones and those outside the weeks', async (): Promise<void> => {
  const { result }: Run = await history(
    'npm',
    'pkg',
    '2026-12-23T10:00:00Z',
    npm({
      '2.0.0': '2026-10-02T00:00:00Z',
      '1.9.0': '2026-10-01T00:00:00Z',
      '2.1.0-beta.1': '2026-10-03T00:00:00Z',
      '2.1.0+build-5': '2026-10-04T00:00:00Z',
      gone: '2026-10-05T00:00:00Z',
      '3.0.0': '2026-12-22T00:00:00Z',
      ...old,
    }),
  );
  assert.ok(result && typeof result === 'object');
  assert.deepEqual(
    result.versions.map((version: Version): string => version.name),
    ['1.9.0', '2.0.0', '2.1.0+build-5'],
  );
});

test('a young package starts with the week of its first version, also when that was a pre-release', async (): Promise<void> => {
  const { result }: Run = await history(
    'npm',
    'pkg',
    '2026-12-23T10:00:00Z',
    npm({ '0.1.0-alpha.1': '2026-12-03T00:00:00Z', '0.1.0': '2026-12-10T00:00:00Z' }),
  );
  assert.deepEqual(result, {
    weeks: ['2026-11-30', '2026-12-07', '2026-12-14'].map((start: string): Week => ({ start, downloads: 7 })),
    versions: [{ name: '0.1.0', date: '2026-12-10T00:00:00.000Z' }],
  });
  assert.deepEqual(
    (await history('npm', 'pkg', '2026-12-23T10:00:00Z', npm({ '1.0.0': '2026-12-22T00:00:00Z' }))).result,
    { weeks: [], versions: [] },
  );
});

test('no downloads, an unknown package and a failed request are different answers, and no 404 is remembered', async (): Promise<void> => {
  const none: Run = await history(
    'npm',
    'pkg',
    '2026-12-23T10:00:00Z',
    npm(
      old,
      perDay((): number => 0),
    ),
  );
  assert.ok(none.result && typeof none.result === 'object');
  assert.deepEqual(
    [none.result.weeks.length, none.result.weeks.every((week: Week): boolean => week.downloads === 0)],
    [78, true],
  );
  const uncounted: Run = await history('npm', 'pkg', '2026-12-23T10:00:00Z', {
    'https://registry.npmjs.org/': { time: old, versions: { '1.0.0': {} } },
  });
  assert.deepEqual([uncounted.result, uncounted.missing.size], [{ weeks: [], versions: [] }, 0]);
  for (const [registry, name] of [
    ['npm', 'pkg'],
    ['packagist', 'example/pkg'],
  ] as const) {
    const unknown: Run = await history(registry, name, '2026-12-23T10:00:00Z', {});
    assert.deepEqual([unknown.result, unknown.missing.size], [null, 0]);
  }
  assert.equal(
    (
      await history('npm', 'pkg', '2026-12-23T10:00:00Z', {
        ...npm(old),
        'https://api.npmjs.org/': response({}, 500),
        'https://api.npmjs.org/downloads/range/': response({}, 500),
      })
    ).result,
    'HTTP 500',
  );
  const invalid: Run = await history('npm', '../escape', '2026-12-23T10:00:00Z', {});
  assert.deepEqual([invalid.result, invalid.calls.length], ['Invalid package name.', 0]);
});

test('a Packagist package without any version has no numbers, which is no error', async (): Promise<void> => {
  // PHP writes a map without entries as a list.
  const { result, missing }: Run = await history('packagist', 'example/project', '2026-12-23T10:00:00Z', {
    'https://packagist.org/packages/example/project.json': { package: { versions: [] } },
    'https://packagist.org/packages/example/project/stats/all.json': { labels: [], values: [] },
  });
  assert.deepEqual([result, missing.size], [{ weeks: [], versions: [] }, 0]);
});

test('an answer in another form than the registry promises is an error that says so', async (): Promise<void> => {
  const range: string = 'https://api.npmjs.org/downloads/range/';
  const stats: string = 'https://packagist.org/packages/example/project/stats/all.json';
  const known: Routes = { 'https://packagist.org/packages/example/project.json': { package: { versions: {} } } };
  const cases: ['npm' | 'packagist', Routes][] = [
    ['npm', { ...npm(old), [range]: ['a list'] }],
    ['npm', npm(old, { downloads: 'many' })],
    ['npm', npm(old, { downloads: [null] })],
    ['npm', { ...npm(old), 'https://registry.npmjs.org/': 'text' }],
    ['npm', { ...npm(old), 'https://registry.npmjs.org/': { versions: { '1.0.0': {} }, time: 'now' } }],
    ['packagist', { ...known, [stats]: { labels: 'days', values: {} } }],
    ['packagist', { ...known, [stats]: { labels: ['2026-12-01'], values: { 'example/project': 5 } } }],
    ['packagist', { ...known, [stats]: { labels: [], values: ['2026-12-01'] } }],
    [
      'packagist',
      {
        'https://packagist.org/packages/example/project.json': { package: { versions: ['1.0.0'] } },
        [stats]: { labels: [], values: {} },
      },
    ],
    ['packagist', { 'https://packagist.org/packages/example/project.json': { package: 'text' } }],
  ];
  for (const [registry, routes] of cases) {
    const [project, name]: string[] = registry === 'npm' ? ['project', 'npm'] : ['example/project', 'Packagist'];
    const { result }: Run = await history(registry, project ?? '', '2026-12-23T10:00:00Z', routes);
    assert.equal(result, name + ' returned an unexpected response.', JSON.stringify(routes));
  }
});
