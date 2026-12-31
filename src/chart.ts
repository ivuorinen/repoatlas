import * as core from './core.ts';
import type { History, Week } from './registries.ts';

// Draws numbers over time as SVG text. No DOM, so tests can read it. The colors come from the style sheet, because the
// page's policy blocks style attributes.

// `label` names the point, `detail` says more about it: the versions of a week, or the date of a release.
export interface Point {
  label: string;
  at: number;
  value: number;
  detail: string;
}
// One per part of a stack, from the bottom up.
type Parts<Item> = readonly [Item, ...Item[]];
// `value` is the sum of the parts.
export interface StackedPoint extends Point {
  parts: Parts<number>;
}
// Versions that came out in one week, drawn above the line. `version` is the roundest of them.
export interface Mark {
  point: number;
  version: string;
  more: number;
}
interface Labels {
  unit: [one: string, many: string];
  columns: string[]; // Of the table with the same numbers.
  marks: Mark[];
}
interface PlainChart extends Labels {
  kind: 'line' | 'bars';
  points: Point[];
}
export interface StackedChart extends Labels {
  kind: 'stack';
  parts: Parts<string>; // Their names.
  points: StackedPoint[];
}
export type Chart = PlainChart | StackedChart;
// Where the points are, for reading them with the pointer or the keyboard.
export interface Drawing {
  svg: string;
  x: number[];
  y: number[];
}

type Place = Pick<Point, 'label' | 'at'>;
// A point with its place in the drawing.
type Spot = (Point | StackedPoint) & { index: number; x: number; y: number };

const day: number = 86400000;
const format = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
const full: Intl.DateTimeFormat = format({ dateStyle: 'medium' });
const month: Intl.DateTimeFormat = format({ month: 'short' });
const monthYear: Intl.DateTimeFormat = format({ month: 'short', year: 'numeric' });
const monthDay: Intl.DateTimeFormat = format({ month: 'short', day: 'numeric' });
const plain: Intl.NumberFormat = new Intl.NumberFormat('en-US');
const compact: Intl.NumberFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

// 0 for 2.0.0, 1 for 2.1.0 and 2 for anything else: the rounder a version, the more it says about the project.
const detailOf = (version: string): number =>
  /^\D*\d+(\.0)*$/.test(version) ? 0 : /^\D*\d+\.\d+(\.0)*$/.test(version) ? 1 : 2;

const weekOf = (from: number): Place => ({ label: full.formatRange(from, from + 6 * day), at: from + 3.5 * day });

// The total of each week, with the versions that came out in it.
export function weeksChart({ weeks, versions }: History): Chart {
  const start: number = Date.parse(weeks[0]?.start ?? '');
  const marks: Map<number, string[]> = new Map();
  for (const { name, date } of versions) {
    const point: number = Math.floor((Date.parse(date) - start) / (7 * day));
    marks.set(point, [...(marks.get(point) ?? []), name]);
  }
  return {
    kind: 'line',
    unit: ['download', 'downloads'],
    columns: ['Week', 'Downloads', 'Released'],
    points: weeks.map((week: Week, index: number): Point => {
      const from: number = Date.parse(week.start);
      return {
        ...weekOf(from),
        value: week.downloads,
        detail: (marks.get(index) ?? []).join(', '),
      };
    }),
    marks: [...marks].map(
      ([point, names]: [number, string[]]): Mark => ({
        point,
        more: names.length - 1,
        version: names.reduce((best: string, name: string): string => (detailOf(name) <= detailOf(best) ? name : best)),
      }),
    ),
  };
}

// What the files of each release have been downloaded so far, oldest release first.
export function releasesChart(releases: readonly core.Release[]): Chart {
  return {
    kind: 'bars',
    unit: ['download', 'downloads'],
    columns: ['Release', 'Downloads', 'Published'],
    marks: [],
    points: [...releases].reverse().map(
      (release: core.Release): Point => ({
        label: release.tag,
        at: Date.parse(release.date),
        value: release.downloads,
        detail: full.format(Date.parse(release.date)) + (release.prerelease ? ' · pre-release' : ''),
      }),
    ),
  };
}

// How many issues or PRs were opened in each week, by the people of the repository, by others and by bots.
export function openedChart(weeks: core.OpenedWeek[], unit: Chart['unit']): StackedChart {
  return {
    kind: 'stack',
    unit,
    columns: ['Week', 'Internal', 'External', 'Automated', 'Total'],
    parts: ['Internal', 'External', 'Automated'],
    marks: [],
    points: weeks.map(
      ({ start, internal, external, automated }: core.OpenedWeek): StackedPoint => ({
        ...weekOf(Date.parse(start)),
        value: internal + external + automated,
        parts: [internal, external, automated],
        detail: Object.entries({ internal, external, automated })
          .map(([group, count]: [string, number]): string => plain.format(count) + '\u00a0' + group) // A number stays on one line with its word.
          .join(' · '),
      }),
    ),
  };
}

// Round numbers from 0 to at least `max`, in about three steps. Downloads are whole numbers, so steps are too.
function scale(max: number): number[] {
  const rough: number = Math.max(max, 1) / 3;
  const power: number = 10 ** Math.floor(Math.log10(rough));
  const step: number = Math.max(
    1,
    [1, 2, 5].map((factor: number): number => factor * power).find((value: number): boolean => value >= rough) ??
      10 * power,
  );
  return Array.from(
    { length: Math.ceil(Math.max(max, 1) / step) + 1 },
    (_: undefined, index: number): number => index * step,
  );
}

export const chartHeight: number = 240;
// At least what the 11 px of the style sheet need: capitals and other scripts are up to as wide as they are high.
const textWidth = (text: string): number =>
  [...text].reduce((width: number, character: string): number => width + (/[\da-z.,+ -]/.test(character) ? 7 : 11), 0);

export function draw({ kind, points, marks }: Chart, width: number): Drawing {
  const steps: number[] = scale(Math.max(0, ...points.map((point: Point): number => point.value)));
  const top: number = Math.max(...steps);
  const number: Intl.NumberFormat = top >= 10000 ? compact : plain;
  const last: Point | undefined = points.at(-1);
  const left: number = Math.max(...steps.map((step: number): number => textWidth(number.format(step)))) + 10;
  // Room for the last number, or enough for the date of the last bar to stay below it. Dates are about 90 wide.
  const right: number =
    width -
    {
      line: textWidth(number.format(last?.value ?? 0)) + 14,
      bars: Math.max(4, 28 - (width - left) / points.length / 2),
      stack: 4,
    }[kind];
  // Room above for the marks with their labels, or for the number on the highest bar. Room below for the dates, and for
  // the names of the releases above them.
  const ceiling: number = kind === 'line' ? 36 : 20;
  const floor: number = chartHeight - (kind === 'bars' ? 38 : 24);
  const slot: number = (right - left) / Math.max(points.length, 1);
  const from: number = (points[0]?.at ?? 0) - 3.5 * day;
  const across = (at: number): number => left + ((right - left) * (at - from)) / (points.length * 7 * day);
  const spots: Spot[] = points.map(
    (point: Point | StackedPoint, index: number): Spot => ({
      ...point,
      index,
      x: kind === 'bars' ? left + slot * (index + 0.5) : across(point.at),
      y: floor - ((floor - ceiling) * point.value) / top,
    }),
  );
  const n = (value: number): string => String(Math.round(value * 10) / 10);
  const text = (style: string, atX: number, atY: number, anchor: string, value: string): string =>
    '<text class="chart-' +
    style +
    '" x="' +
    n(atX) +
    '" y="' +
    n(atY) +
    '" text-anchor="' +
    anchor +
    '">' +
    core.escapeHtml(value) +
    '</text>';
  const line = (style: string, x1: number, y1: number, x2: number, y2: number): string =>
    '<line class="chart-' + style + '" x1="' + n(x1) + '" y1="' + n(y1) + '" x2="' + n(x2) + '" y2="' + n(y2) + '"/>';

  const parts: string[] = steps.map((step: number): string => {
    const at: number = floor - ((floor - ceiling) * step) / top;
    return (
      line(step ? 'grid' : 'axis', left, at, right, at) + text('tick', left - 8, at + 4, 'end', number.format(step))
    );
  });
  // Centered on its place, or as near to it as the chart allows. Says whether there was room next to the others of its
  // row.
  const rows: Record<number, [number, number][]> = {};
  const label = (style: string, at: number, atY: number, value: string): boolean => {
    const half: number = textWidth(value) / 2;
    const middle: number = Math.min(Math.max(at, half), width - half);
    rows[atY] ??= [];
    const row: [number, number][] = rows[atY];
    if (
      2 * half > width ||
      row.some(([a, b]: [number, number]): boolean => middle - half < b + 8 && middle + half > a - 8)
    )
      return false;
    row.push([middle - half, middle + half]);
    parts.push(text(style, middle, atY, 'middle', value));
    return true;
  };

  if (kind !== 'bars')
    for (const [at, value] of dates(spots, across, right - left)) label('tick', at, chartHeight - 6, value);
  if (kind === 'line') {
    // Narrow enough for one per week. The roundest versions get their label first, then the newest.
    const half: number = Math.min(4.5, Math.max(1.5, slot / 2 - 1));
    for (const mark of [...marks].sort(
      (a: Mark, b: Mark): number => detailOf(a.version) - detailOf(b.version) || b.point - a.point,
    )) {
      const at: number | undefined = spots[mark.point]?.x;
      if (at === undefined) continue;
      parts.push('<path class="chart-mark" d="M' + n(at - half) + ' 19h' + n(2 * half) + 'l' + n(-half) + ' 8z"/>');
      if (label('mark-label', at, 12, mark.version + (mark.more ? ' +' + mark.more : '')))
        parts.push(line('mark-line', at, 27, at, floor));
    }
    const path: string = spots.map(({ index, x, y }: Spot): string => (index ? 'L' : 'M') + n(x) + ' ' + n(y)).join('');
    const [start]: Spot[] = spots;
    const end: Spot | undefined = spots.at(-1);
    if (start && spots.length > 1)
      parts.push(
        '<path class="chart-area" d="' +
          path +
          'V' +
          floor +
          'H' +
          n(start.x) +
          'z"/><path class="chart-line" d="' +
          path +
          '"/>',
      );
    if (end)
      parts.push(
        '<circle class="chart-dot" cx="' + n(end.x) + '" cy="' + n(end.y) + '" r="4"/>',
        text('value', end.x + 9, end.y + 4, 'start', number.format(end.value)),
      );
    parts.push(
      '<g class="chart-cursor" visibility="hidden">' +
        line('cursor-line', 0, 27, 0, floor) +
        '<circle class="chart-dot" r="4"/></g>',
    );
  } else {
    const bar: number = Math.max(1, Math.min(24, slot - 2));
    if (kind === 'bars') {
      // Dates with the name above them, from the newest one back. Then names alone where there is still room.
      const name = (spot: Spot): boolean => label('mark-label', spot.x, chartHeight - 21, spot.label);
      const newest: Spot[] = [...spots].reverse();
      for (const spot of newest) if (label('tick', spot.x, chartHeight - 6, full.format(spot.at))) name(spot);
      for (const spot of newest) name(spot);
    }
    // From `bottom` up, with rounded corners at the top.
    const column = (style: string, { index, x }: Spot, bottom: number, height: number, corner: number): void => {
      const round: number = Math.min(corner, bar / 2, height);
      parts.push(
        '<path class="' +
          style +
          '" data-point="' +
          index +
          '" d="M' +
          n(x - bar / 2) +
          ' ' +
          n(bottom) +
          'v' +
          n(round - height) +
          'q0 ' +
          n(-round) +
          ' ' +
          n(round) +
          ' ' +
          n(-round) +
          'h' +
          n(bar - 2 * round) +
          'q' +
          n(round) +
          ' 0 ' +
          n(round) +
          ' ' +
          n(round) +
          'V' +
          n(bottom) +
          'z"/>',
      );
    };
    for (const point of spots) {
      const height: number = floor - point.y;
      if (!('parts' in point)) {
        if (height > 0) column('chart-bar', point, floor, height, 4);
        continue;
      }
      let below: number = 0;
      for (const [part, value] of point.parts.entries()) {
        if (!value) continue;
        const bottom: number = floor - (height * below) / point.value;
        const size: number = (height * value) / point.value;
        below += value;
        // A gap separates it from the part above, unless nothing would be left of it.
        const highest: boolean = below === point.value;
        column('chart-bar chart-part-' + part, point, bottom, highest ? size : Math.max(size - 2, 1), highest ? 4 : 0);
      }
    }
    const most: number = Math.max(...points.map((point: Point): number => point.value));
    const highest: Spot | undefined = spots.find((spot: Spot): boolean => spot.value === most);
    if (highest?.value) label('value', highest.x, highest.y - 6, number.format(highest.value));
  }
  return {
    svg: '<svg width="' + width + '" height="' + chartHeight + '" aria-hidden="true">' + parts.join('') + '</svg>',
    x: spots.map((spot: Spot): number => spot.x),
    y: spots.map((spot: Spot): number => spot.y),
  };
}

// Labels below the line: months, or the first day of each week where a month would say too little.
function dates(spots: Spot[], across: (at: number) => number, width: number): [at: number, label: string][] {
  const [oldest]: Spot[] = spots;
  const newest: Spot | undefined = spots.at(-1);
  if (!oldest || !newest || spots.length < 10)
    return spots.map(({ x, at }: Spot): [number, string] => [x, monthDay.format(at - 3.5 * day)]);
  const first: Date = new Date(oldest.at - 3.5 * day);
  const months: number = Math.ceil((spots.length * 7) / 30);
  const every: number = [1, 2, 3, 6, 12].find((step: number): boolean => (width / months) * step >= 60) ?? 12;
  return Array.from({ length: months + 1 }, (_: undefined, index: number): number =>
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1 + index),
  )
    .filter((at: number): boolean => new Date(at).getUTCMonth() % every === 0 && at <= newest.at)
    .map((at: number, index: number): [number, string] => [
      across(at),
      (index && new Date(at).getUTCMonth() ? month : monthYear).format(at),
    ]);
}

// The same numbers, newest first.
export function table({ columns, points }: Chart): string {
  return (
    '<table><thead><tr>' +
    columns.map((column: string): string => '<th scope="col">' + column + '</th>').join('') +
    '</tr></thead><tbody>' +
    [...points]
      .reverse()
      .map(
        (point: Point | StackedPoint): string =>
          '<tr><th scope="row">' +
          core.escapeHtml(point.label) +
          '</th>' +
          ('parts' in point
            ? [...point.parts, point.value]
                .map((number: number): string => '<td class="number">' + plain.format(number) + '</td>')
                .join('')
            : '<td>' + plain.format(point.value) + '</td><td>' + core.escapeHtml(point.detail || '—') + '</td>') +
          '</tr>',
      )
      .join('') +
    '</tbody></table>'
  );
}
