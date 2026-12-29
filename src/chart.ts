import * as core from './core.ts';
import type { History } from './registries.ts';

// Draws downloads over time as SVG text. No DOM, so tests can read it. The colors come from the style sheet, because the
// page's policy blocks style attributes.

// `label` names the point, `detail` says more about it: the versions of a week, or the date of a release.
export interface Point {
  label: string;
  at: number;
  value: number;
  detail: string;
}
export interface Chart {
  kind: 'line' | 'bars';
  columns: [string, string, string]; // Of the table with the same numbers.
  points: Point[];
  marks: { point: number; version: string; more: number }[]; // Releases above the line, one per week.
}
// Where the points are, for reading them with the pointer or the keyboard.
export interface Drawing {
  svg: string;
  x: number[];
  y: number[];
}

const day = 86400000;
const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
const full = format({ dateStyle: 'medium' });
const month = format({ month: 'short' });
const monthYear = format({ month: 'short', year: 'numeric' });
const monthDay = format({ month: 'short', day: 'numeric' });
const plain = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

// 0 for 2.0.0, 1 for 2.1.0 and 2 for anything else: the rounder a version, the more it says about the project.
const detailOf = (version: string) =>
  /^\D*\d+(\.0)*$/.test(version) ? 0 : /^\D*\d+\.\d+(\.0)*$/.test(version) ? 1 : 2;

// The total of each week, with the versions that came out in it.
export function weeksChart({ weeks, versions }: History): Chart {
  const start = Date.parse(weeks[0]?.start ?? '');
  const marks = new Map<number, string[]>();
  for (const { name, date } of versions) {
    const point = Math.floor((Date.parse(date) - start) / (7 * day));
    marks.set(point, [...(marks.get(point) ?? []), name]);
  }
  return {
    kind: 'line',
    columns: ['Week', 'Downloads', 'Released'],
    points: weeks.map((week, index) => {
      const from = Date.parse(week.start);
      return {
        label: full.formatRange(from, from + 6 * day),
        at: from + 3.5 * day,
        value: week.downloads,
        detail: (marks.get(index) ?? []).join(', '),
      };
    }),
    marks: [...marks].map(([point, names]) => ({
      point,
      more: names.length - 1,
      version: names.reduce((best, name) => (detailOf(name) <= detailOf(best) ? name : best)),
    })),
  };
}

// What the files of each release have been downloaded so far, oldest release first.
export function releasesChart(releases: readonly core.Release[]): Chart {
  return {
    kind: 'bars',
    columns: ['Release', 'Downloads', 'Published'],
    marks: [],
    points: [...releases].reverse().map(release => ({
      label: release.tag,
      at: Date.parse(release.date),
      value: release.downloads,
      detail: full.format(Date.parse(release.date)) + (release.prerelease ? ' · pre-release' : ''),
    })),
  };
}

// Round numbers from 0 to at least `max`, in about three steps. Downloads are whole numbers, so steps are too.
function scale(max: number): number[] {
  const rough = Math.max(max, 1) / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map(factor => factor * power).find(value => value >= rough)!);
  return Array.from({ length: Math.ceil(Math.max(max, 1) / step) + 1 }, (_, index) => index * step);
}

export const chartHeight = 240;
// At least what the 11 px of the style sheet need: capitals and other scripts are up to as wide as they are high.
const textWidth = (text: string) =>
  [...text].reduce((width, character) => width + (/[\da-z.,+ -]/.test(character) ? 7 : 11), 0);

export function draw({ kind, points, marks }: Chart, width: number): Drawing {
  const steps = scale(Math.max(0, ...points.map(point => point.value)));
  const top = steps.at(-1)!;
  const number = top >= 10000 ? compact : plain;
  const last = points.at(-1);
  const left = Math.max(...steps.map(step => textWidth(number.format(step)))) + 10;
  // Room for the last number, or enough for the date of the last bar to stay below it. Dates are about 90 wide.
  const right =
    width -
    (kind === 'line'
      ? textWidth(number.format(last?.value ?? 0)) + 14
      : Math.max(4, 28 - (width - left) / points.length / 2));
  // Room above for the marks with their labels, or for the number on the highest bar. Room below for the dates, and for the
  // names of the releases above them.
  const [ceiling, floor] = kind === 'line' ? [36, chartHeight - 24] : [20, chartHeight - 38];
  const y = points.map(point => floor - ((floor - ceiling) * point.value) / top);
  const slot = (right - left) / Math.max(points.length, 1);
  const from = (points[0]?.at ?? 0) - 3.5 * day;
  const across = (at: number) => left + ((right - left) * (at - from)) / (points.length * 7 * day);
  const x = points.map((point, index) => (kind === 'line' ? across(point.at) : left + slot * (index + 0.5)));
  const n = (value: number) => String(Math.round(value * 10) / 10);
  const text = (style: string, atX: number, atY: number, anchor: string, value: string) =>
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
  const line = (style: string, x1: number, y1: number, x2: number, y2: number) =>
    '<line class="chart-' + style + '" x1="' + n(x1) + '" y1="' + n(y1) + '" x2="' + n(x2) + '" y2="' + n(y2) + '"/>';

  const parts = steps.map(step => {
    const at = floor - ((floor - ceiling) * step) / top;
    return (
      line(step ? 'grid' : 'axis', left, at, right, at) + text('tick', left - 8, at + 4, 'end', number.format(step))
    );
  });
  // Centered on its place, or as near to it as the chart allows. Says whether there was room next to the others of its row.
  const rows: Record<number, [number, number][]> = {};
  const label = (style: string, at: number, atY: number, value: string) => {
    const half = textWidth(value) / 2;
    const middle = Math.min(Math.max(at, half), width - half);
    rows[atY] ??= [];
    const row = rows[atY];
    if (2 * half > width || row.some(([a, b]) => middle - half < b + 8 && middle + half > a - 8)) return false;
    row.push([middle - half, middle + half]);
    parts.push(text(style, middle, atY, 'middle', value));
    return true;
  };

  if (kind === 'line') {
    for (const [at, value] of dates(points, x, across, right - left)) label('tick', at, chartHeight - 6, value);
    // Narrow enough for one per week. The roundest versions get their label first, then the newest.
    const half = Math.min(4.5, Math.max(1.5, slot / 2 - 1));
    for (const mark of [...marks].sort((a, b) => detailOf(a.version) - detailOf(b.version) || b.point - a.point)) {
      const at = x[mark.point]!;
      parts.push('<path class="chart-mark" d="M' + n(at - half) + ' 19h' + n(2 * half) + 'l' + n(-half) + ' 8z"/>');
      if (label('mark-label', at, 12, mark.version + (mark.more ? ' +' + mark.more : '')))
        parts.push(line('mark-line', at, 27, at, floor));
    }
    const path = points.map((_, index) => (index ? 'L' : 'M') + n(x[index]!) + ' ' + n(y[index]!)).join('');
    if (points.length > 1)
      parts.push(
        '<path class="chart-area" d="' +
          path +
          'V' +
          floor +
          'H' +
          n(x[0]!) +
          'z"/><path class="chart-line" d="' +
          path +
          '"/>',
      );
    if (last)
      parts.push(
        '<circle class="chart-dot" cx="' + n(x.at(-1)!) + '" cy="' + n(y.at(-1)!) + '" r="4"/>',
        text('value', x.at(-1)! + 9, y.at(-1)! + 4, 'start', number.format(last.value)),
      );
    parts.push(
      '<g class="chart-cursor" visibility="hidden">' +
        line('cursor-line', 0, 27, 0, floor) +
        '<circle class="chart-dot" r="4"/></g>',
    );
  } else {
    const bar = Math.max(1, Math.min(24, slot - 2));
    // Dates with the name above them, from the newest one back. Then names alone where there is still room.
    const name = (index: number) => label('mark-label', x[index]!, chartHeight - 21, points[index]!.label);
    for (let index = points.length - 1; index >= 0; index--)
      if (label('tick', x[index]!, chartHeight - 6, full.format(points[index]!.at))) name(index);
    for (let index = points.length - 1; index >= 0; index--) name(index);
    points.forEach((_, index) => {
      const height = floor - y[index]!;
      const round = Math.min(4, bar / 2, height);
      if (height > 0)
        parts.push(
          '<path class="chart-bar" data-point="' +
            index +
            '" d="M' +
            n(x[index]! - bar / 2) +
            ' ' +
            floor +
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
            floor +
            'z"/>',
        );
    });
    const highest = points.reduce((best, point, index) => (point.value > points[best]!.value ? index : best), 0);
    if (points[highest]?.value) label('value', x[highest]!, y[highest]! - 6, number.format(points[highest].value));
  }
  return {
    svg: '<svg width="' + width + '" height="' + chartHeight + '" aria-hidden="true">' + parts.join('') + '</svg>',
    x,
    y,
  };
}

// Labels below the line: months, or the first day of each week where a month would say too little.
function dates(
  points: Point[],
  x: number[],
  across: (at: number) => number,
  width: number,
): [at: number, label: string][] {
  if (points.length < 10) return points.map((point, index) => [x[index]!, monthDay.format(point.at - 3.5 * day)]);
  const first = new Date(points[0]!.at - 3.5 * day);
  const months = Math.ceil((points.length * 7) / 30);
  const every = [1, 2, 3, 6, 12].find(step => (width / months) * step >= 60) ?? 12;
  return Array.from({ length: months + 1 }, (_, index) =>
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1 + index),
  )
    .filter(at => new Date(at).getUTCMonth() % every === 0 && at <= points.at(-1)!.at)
    .map((at, index) => [across(at), (index && new Date(at).getUTCMonth() ? month : monthYear).format(at)]);
}

// The same numbers, newest first.
export function table({ columns, points }: Chart): string {
  return (
    '<table><thead><tr>' +
    columns.map(column => '<th scope="col">' + column + '</th>').join('') +
    '</tr></thead><tbody>' +
    [...points]
      .reverse()
      .map(
        point =>
          '<tr><th scope="row">' +
          core.escapeHtml(point.label) +
          '</th><td>' +
          plain.format(point.value) +
          '</td><td>' +
          core.escapeHtml(point.detail || '—') +
          '</td></tr>',
      )
      .join('') +
    '</tbody></table>'
  );
}
