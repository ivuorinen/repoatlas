import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chartHeight,
  draw,
  openedChart,
  releasesChart,
  table,
  weeksChart,
  type Chart,
  type Drawing,
  type Mark,
  type Point,
} from '../src/chart.ts';
import type { Week, Version } from '../src/registries.ts';
import { timestamp, type Release, type OpenedWeek } from '../src/core.ts';
import { present } from './support.ts';

const day: number = 86400000;
const first: number = Date.parse('2025-06-23');
const weeks = (count: number, value: (index: number) => number = (index: number): number => index * 100): Week[] =>
  Array.from(
    { length: count },
    (_: undefined, index: number): Week => ({
      start: new Date(first + index * 7 * day).toISOString().slice(0, 10),
      downloads: value(index),
    }),
  );
const version = (name: string, days: number): Version => ({ name, date: new Date(first + days * day).toISOString() });
const releases = (count: number, value: (index: number) => number = (index: number): number => index): Release[] =>
  Array.from(
    { length: count },
    (_: undefined, index: number): Release => ({
      tag: 'v1.' + index,
      date: timestamp(first - index * 3 * day),
      prerelease: index === 0,
      downloads: value(index),
    }),
  );
// What was opened in a week: internal, external and automated.
type Opened = [number, number, number];
const opened = (
  count: number,
  value: (index: number) => Opened = (index: number): Opened => [index, 1, index % 3],
): OpenedWeek[] =>
  weeks(count).map(({ start }: Week, index: number): OpenedWeek => {
    const [internal, external, automated]: Opened = value(index);
    return { start, internal, external, automated };
  });
// A mark of a version, and a text below the chart, as they were drawn.
interface DrawnMark {
  at: number;
  size: number;
}
interface DrawnText {
  x: number;
  text: string;
}
const texts = (svg: string, style: string): string[] =>
  [...svg.matchAll(RegExp('<text class="chart-' + style + '"[^>]*>([^<]*)</text>', 'g'))].map(
    ([, text = '']: RegExpExecArray): string => text,
  );

// Everything is inside the picture, and no number went wrong on the way.
function check(chart: Chart, width: number): Drawing {
  const drawing: Drawing = draw(chart, width);
  assert.doesNotMatch(drawing.svg, /NaN|Infinity|undefined|null/);
  assert.doesNotMatch(drawing.svg, / style=/); // The page's policy blocks it.
  assert.equal(drawing.x.length, chart.points.length);
  for (const [values, limit] of [
    [drawing.x, width],
    [drawing.y, chartHeight],
  ] as const)
    assert.ok(
      values.every((value: number): boolean => value >= 0 && value <= limit),
      JSON.stringify(values),
    );
  assert.deepEqual(
    drawing.x,
    [...drawing.x].sort((a: number, b: number): number => a - b),
  );
  return drawing;
}

test('any number of weeks and releases can be drawn at any width', (): void => {
  for (const width of [240, 380, 700, 1240]) {
    for (const count of [0, 1, 2, 9, 10, 30, 78])
      check(weeksChart({ weeks: weeks(count), versions: count ? [version('1.0.0', 0)] : [] }), width);
    for (const count of [0, 1, 2, 25, 100]) check(releasesChart(releases(count)), width);
    for (const count of [0, 1, 2, 9, 10, 30, 78]) check(openedChart(opened(count), ['issue', 'issues']), width);
  }
  assert.doesNotMatch(check(weeksChart({ weeks: weeks(1), versions: [] }), 700).svg, /chart-line/); // One point is a dot.
  assert.match(check(weeksChart({ weeks: weeks(2), versions: [] }), 700).svg, /chart-line/);
});

test('the scale starts at zero, has round whole steps and holds the highest value', (): void => {
  for (const [highest, ticks] of [
    [0, ['0', '1']],
    [1, ['0', '1']],
    [2, ['0', '1', '2']],
    [7, ['0', '5', '10']],
    [950, ['0', '500', '1,000']],
    [9000, ['0', '5K', '10K']],
    [29000, ['0', '10K', '20K', '30K']],
    [4.4e6, ['0', '2M', '4M', '6M']],
  ] as const) {
    const { svg, y }: Drawing = check(
      weeksChart({ weeks: weeks(12, (index: number): number => (index ? 0 : highest)), versions: [] }),
      700,
    );
    const labels: string[] = texts(svg, 'tick').filter((text: string): boolean => /^[\d,.]+[KM]?$/.test(text));
    assert.deepEqual(labels, ticks, String(highest));
    assert.ok(present(y[0]) <= present(y[1]));
  }
});

test('versions of one week share a mark that names the roundest', (): void => {
  const chart: Chart = weeksChart({
    weeks: weeks(20),
    versions: [version('1.9.9', 8), version('2.0.0', 9), version('2.0.1', 10), version('2.1.0', 40)],
  });
  assert.deepEqual(
    chart.marks.map(({ version, more }: Mark): (string | number)[] => [version, more]),
    [
      ['2.0.0', 2],
      ['2.1.0', 0],
    ],
  );
  assert.deepEqual(texts(check(chart, 700).svg, 'mark-label').sort(), ['2.0.0 +2', '2.1.0']);
  assert.deepEqual(
    [present(chart.points[1]).detail, present(chart.points[2]).detail, present(chart.points[5]).detail],
    ['1.9.9, 2.0.0, 2.0.1', '', '2.1.0'],
  );
  assert.match(present(chart.points[1]).label, /^Jun 30\s–\sJul 6, 2025$/);
  assert.equal((check(chart, 700).svg.match(/class="chart-mark"/g) ?? []).length, 2);
});

test('a mark stands above the point of its week and keeps its size when releases are a day apart', (): void => {
  const chart: Chart = weeksChart({
    weeks: weeks(78),
    versions: [version('1.0.0', 6), version('1.0.1', 7), version('2.0.0', 300)],
  });
  const { svg, x }: Drawing = check(chart, 1240);
  const marks: DrawnMark[] = [...svg.matchAll(/class="chart-mark" d="M([\d.]+) 19h([\d.]+)l/g)].map(
    (match: RegExpExecArray): DrawnMark => ({
      at: Number(match[1]) + Number(match[2]) / 2,
      size: Number(match[2]),
    }),
  );
  assert.deepEqual(
    marks.map((mark: DrawnMark): number => mark.size),
    [9, 9, 9],
  );
  for (const point of [0, 1, 42])
    assert.ok(
      marks.some((mark: DrawnMark): boolean => Math.abs(mark.at - present(x[point])) < 0.2),
      String(point),
    );
});

test('labels of releases appear where there is room, major versions first', (): void => {
  const many: Version[] = Array.from(
    { length: 78 },
    (_: undefined, index: number): Version => version(index === 40 ? '2.0.0' : '1.' + index + '.3', index * 7 + 1),
  );
  const chart: Chart = weeksChart({ weeks: weeks(78), versions: many });
  for (const width of [300, 700, 1240]) {
    const { svg }: Drawing = check(chart, width);
    const labels: string[] = texts(svg, 'mark-label');
    assert.ok(labels.length > 1 && labels.length < 40, String(labels.length));
    assert.ok(labels.includes('2.0.0'));
    assert.equal((svg.match(/class="chart-mark"/g) ?? []).length, 78, 'every release keeps its mark');
    assert.equal((svg.match(/class="chart-mark-line"/g) ?? []).length, labels.length);
  }
});

test('releases become bars in the order they came out, and the highest shows its number', (): void => {
  const chart: Chart = releasesChart(releases(4, (index: number): number => present([3, 0, 12345, 8][index])));
  assert.deepEqual(
    chart.points.map((point: Point): string => point.label),
    ['v1.3', 'v1.2', 'v1.1', 'v1.0'],
  );
  assert.equal(present(chart.points.at(-1)).detail, 'Jun 23, 2025 · pre-release');
  const { svg }: Drawing = check(chart, 700);
  assert.equal((svg.match(/class="chart-bar"/g) ?? []).length, 3, 'nothing is drawn for zero');
  assert.deepEqual(texts(svg, 'value'), ['12.3K']);
  assert.deepEqual(texts(svg, 'mark-label'), ['v1.0', 'v1.1', 'v1.2', 'v1.3']);
  assert.deepEqual(
    texts(
      check(
        releasesChart([
          { tag: 'x'.repeat(100), date: timestamp(Date.UTC(2026, 0, 1)), prerelease: false, downloads: 4 },
        ]),
        380,
      ).svg,
      'mark-label',
    ),
    [],
    'a name wider than the chart is left out',
  );
});

test('each date belongs to the name above it, and the newest release has both', (): void => {
  for (const [count, width] of [
    [5, 300],
    [40, 700],
    [100, 1240],
    [100, 300],
  ] as const) {
    const chart: Chart = releasesChart(releases(count));
    const { svg }: Drawing = check(chart, width);
    const row = (y: number): DrawnText[] =>
      [...svg.matchAll(RegExp('<text class="chart-[^"]*" x="([^"]+)" y="' + y + '"[^>]*>([^<]*)<', 'g'))].map(
        (match: RegExpExecArray): DrawnText => ({ x: Number(match[1]), text: present(match[2]) }),
      );
    const names: DrawnText[] = row(chartHeight - 21);
    const dates: DrawnText[] = row(chartHeight - 6);
    assert.ok(dates.length > 1);
    for (const date of dates) {
      const name: DrawnText = names.reduce(
        (nearest: DrawnText, other: DrawnText): DrawnText =>
          Math.abs(other.x - date.x) < Math.abs(nearest.x - date.x) ? other : nearest,
      );
      assert.equal(
        present(chart.points.find((point: Point): boolean => point.label === name.text)).detail.replace(
          ' · pre-release',
          '',
        ),
        date.text,
        count + ' at ' + width,
      );
    }
    assert.ok(
      names.some((name: DrawnText): boolean => name.text === 'v1.0') &&
        dates.some((date: DrawnText): boolean => date.text === 'Jun 23, 2025'),
      'the newest one',
    );
  }
});

test('opened work becomes one bar per week, stacked by who opened it', (): void => {
  const counts: Opened[] = [
    [4, 2, 6],
    [0, 0, 3],
    [0, 0, 0],
  ];
  const chart: Chart = openedChart(
    opened(3, (index: number): Opened => present(counts[index])),
    ['PR', 'PRs'],
  );
  assert.deepEqual(
    chart.points.map((point: Point): (string | number)[] => [point.label, point.value, point.detail]),
    [
      ['Jun 23 – 29, 2025', 12, '4\u00a0internal · 2\u00a0external · 6\u00a0automated'],
      ['Jun 30 – Jul 6, 2025', 3, '0\u00a0internal · 0\u00a0external · 3\u00a0automated'],
      ['Jul 7 – 13, 2025', 0, '0\u00a0internal · 0\u00a0external · 0\u00a0automated'],
    ].map(([label, value, detail]: (string | number)[]): (string | number | undefined)[] => [
      String(label).replace(/ – /g, '\u2009–\u2009'),
      value,
      detail,
    ]),
  );
  // The key of the chart names the parts in the order in which the points have them.
  assert.deepEqual(chart.parts, ['Internal', 'External', 'Automated']);
  assert.deepEqual(present(chart.points[0]).parts, [4, 2, 6]);
  const { svg, y }: Drawing = check(chart, 700);
  const parts: RegExpExecArray[] = [
    ...svg.matchAll(/class="chart-bar chart-part-(\d)" data-point="(\d)"[^>]* d="([^"]+)"/g),
  ];
  assert.deepEqual(
    parts.map((match: RegExpExecArray): string => match[2] + '/' + match[1]),
    ['0/0', '0/1', '0/2', '1/2'],
    'nothing is drawn for zero',
  );
  assert.deepEqual(texts(svg, 'value'), ['12']);
  // The parts of a week are as high as its total, and each begins where the one below it ends, except for the gap
  // between them.
  const floor: number = chartHeight - 24;
  const scale: number = (floor - present(y[0])) / 12;
  const edges: number[][] = parts.map((match: RegExpExecArray): number[] => {
    const [, bottom, up, round]: number[] = present(
      /^M[\d.]+ ([\d.]+)v(-?[\d.]+)q0 (-?[\d.]+)/.exec(present(match[3])),
    ).map(Number);
    return [present(bottom), present(bottom) + present(up) + present(round)];
  });
  const expected: number[][] = [
    [floor, floor - 4 * scale + 2],
    [floor - 4 * scale, floor - 6 * scale + 2],
    [floor - 6 * scale, present(y[0])],
    [floor, present(y[1])],
  ];
  for (const [index, [bottom, top]] of edges.entries()) {
    assert.ok(Math.abs(present(bottom) - present(present(expected[index])[0])) < 0.2, 'bottom of part ' + index);
    assert.ok(Math.abs(present(top) - present(present(expected[index])[1])) < 0.2, 'top of part ' + index);
  }
});

test('the table of opened work has a column per group and the total', (): void => {
  const counts: Opened[] = [
    [4, 2, 1234],
    [0, 0, 3],
  ];
  const html: string = table(
    openedChart(
      opened(2, (index: number): Opened => present(counts[index])),
      ['issue', 'issues'],
    ),
  );
  assert.deepEqual(
    [...html.matchAll(/<th scope="col"[^>]*>([^<]+)/g)].map((match: RegExpExecArray): string | undefined => match[1]),
    ['Week', 'Internal', 'External', 'Automated', 'Total'],
  );
  const rows: string[] = html.split('<tr>').slice(2);
  const numbers: (string | undefined)[][] = rows.map((row: string): (string | undefined)[] =>
    [...row.matchAll(/<td[^>]*>([^<]+)/g)].map((match: RegExpExecArray): string | undefined => match[1]),
  );
  assert.deepEqual(numbers, [
    ['0', '0', '3', '3'],
    ['4', '2', '1,234', '1,240'],
  ]);
});

test('names from outside are escaped in the chart and in the table', (): void => {
  const name: string = '<img src=x onerror="a()">&';
  const line: Chart = weeksChart({ weeks: weeks(12), versions: [version(name, 3)] });
  const bars: Chart = releasesChart([
    { tag: name, date: timestamp(Date.UTC(2026, 0, 1)), prerelease: false, downloads: 4 },
  ]);
  for (const html of [draw(line, 900).svg, table(line), table(bars)]) {
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img src=x onerror=&quot;a\(\)&quot;&gt;&amp;/);
  }
});

test('the table has every number in full, newest first', (): void => {
  const rows: string[] = table(
    weeksChart({ weeks: weeks(3, (index: number): number => index * 1234567), versions: [version('1.0.0', 1)] }),
  )
    .split('<tr>')
    .slice(2);
  assert.equal(rows.length, 3);
  assert.match(present(rows[0]), /2,469,134/);
  assert.match(present(rows[2]), /<td>0<\/td><td>1\.0\.0<\/td>/);
});
