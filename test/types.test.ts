import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Chart, Point, StackedChart, StackedPoint } from '../src/chart.ts';
import {
  Portfolio,
  recommendDecision,
  Repository,
  validPackageName,
  type DecisionFields,
  type PackageFields,
  type PackageName,
  type Priority,
  type Repo,
  type RepoId,
  type Sort,
  type Status,
  type Timestamp,
  type View,
} from '../src/core.ts';
import type { Access, Jobs } from '../src/jobs.ts';
import type { Notice, Outcome, Task } from '../src/notices.ts';
import type { Store } from '../src/store.ts';

const root: string = fileURLToPath(new URL('..', import.meta.url));

const directory: string = mkdtempSync(join(tmpdir(), 'repoatlas-types-'));
after((): void => rmSync(directory, { recursive: true }));

// The numbers of the lines in which Biome misses a type, with the rules of this project.
function untyped(lines: readonly string[]): number[] {
  const file: string = join(directory, 'sample.ts');
  writeFileSync(file, lines.join('\n') + '\n');
  const biome: SpawnSyncReturns<string> = spawnSync(
    join(root, 'node_modules/.bin/biome'),
    ['lint', '--only=plugin', '--reporter=github', '--max-diagnostics=none', '--config-path=' + root, file],
    { encoding: 'utf8' },
  );
  assert.ifError(biome.error);
  return [...biome.stdout.matchAll(/^::error title=plugin,.*?\bline=(\d+)/gm)].map((match: RegExpExecArray): number =>
    Number(match[1]),
  );
}

test('Biome refuses every declaration without a written type', (): void => {
  const lines: string[] = [
    'const a = 1;',
    'let b;',
    'const { c } = { c: 1 };',
    'function d(): void { const e = 1; }',
    'function f(g): void {}',
    'function h(i = 1): void {}',
    'function h2(...i): void {}',
    'function j() {}',
    'export default function () {}',
    'const k = (): void => {}, l = 1;',
    'const m = () => {};',
    'const n = function () {};',
    'const o = (p): void => {};',
    'const q: Q = { r() {} };',
    'const s: Q = { get t() { return 1; } };',
    'class U { v = 1; }',
    'class W { x() {} }',
    'class Y { get z() { return 1; } }',
    'class A { static #b = 1; }',
    'call(c => c);',
    'call(({ d }): void => {});',
    'for (let i = 0; i < 1; i++);',
    'class C { constructor(a) {} }',
    'class D { set e(a) {} }',
  ];
  assert.deepEqual(
    [...new Set(untyped(lines))].sort((a: number, b: number): number => a - b),
    lines.map((_: string, index: number): number => index + 1),
  );
});

test('Biome accepts declarations with written types, and what cannot have one', (): void => {
  const lines: string[] = [
    'const a: number = 1;',
    'let b: number | undefined;',
    'const { c }: { c: number } = { c: 1 };',
    'function d(e: number, f: number = 1, ...g: number[]): void {}',
    'export default function (): void {}',
    // The function has all its types, so the variable needs none.
    'const h = (i: number): number => i;',
    'const j = function (): void {};',
    'const k: Q = { l(): void {}, get m(): number { return 1; } };',
    'class N { o: number = 1; #p?: string; constructor(q: number) {} set r(value: number) {} s(): void {} }',
    'call((t: number): number => t);',
    'for (let i: number = 0; i < 1; i++);',
    // The language allows no type here.
    'for (const u of list) call(u);',
    'for (const [v, w] of list) call(v, w);',
    'for (const x in list) call(x);',
    'const last = 1;', // Shows that Biome read the file.
  ];
  assert.deepEqual(untyped(lines), [lines.length]);
});

// A comment can turn every one of these checks off, so each place that does is named here. `@ts-expect-error` is not
// among them: the compiler refuses one that is not needed.
test('nothing else turns a check of the types off', (): void => {
  const off: RegExp =
    /biome-ignore(?:-all|-start)?\s+lint(?:\/plugin[^:]*)?:|type-coverage:(?:ignore)|@ts-(?:ignore|nocheck)/g;
  const found: [string, number][] = globSync('{src,test,scripts}/**/*.ts', { cwd: root })
    .sort()
    .map((file: string): [string, number] => [file, readFileSync(join(root, file), 'utf8').match(off)?.length ?? 0]);
  assert.deepEqual(
    found.filter(([, count]: [string, number]): boolean => count > 0),
    [
      ['src/queries.ts', 2],
      ['src/result.ts', 1],
    ],
  );
});

test('Biome refuses types that say nothing, and caught errors, which have none', (): void => {
  const lines: string[] = [
    'let a: unknown;',
    'let b: Record<string, unknown[]>;',
    'function c(d: unknown): void {}',
    'type E = { f: unknown };',
    'let g: H = i as unknown as H;',
    'try { j(); } catch (k) {}',
    'try { j(); } catch { l(); } finally {}', // Nothing is caught here.
    'const last = 1;',
  ];
  assert.deepEqual(untyped(lines), [1, 2, 3, 4, 5, 6, 8]);
});

const accept = <Type>(_value: Type): void => {};
// Never called: none of this may compile. `npm run types` fails when a line with @ts-expect-error has no error any
// more. The lines without one show that the rest of each value is right.
export function impossible(
  { repo, repository, name, at }: { repo: Repo; repository: Repository; name: PackageName; at: Timestamp },
  { task, store, jobs }: { task: Task; store: Store; jobs: Jobs },
  { point, stack }: { point: Point; stack: StackedChart },
): void {
  // Only parse() makes a repository or a portfolio, and nothing edits one in place.
  // @ts-expect-error
  new Repository(repo);
  // @ts-expect-error
  new Portfolio([repository]);
  // @ts-expect-error
  repository.data = repo;
  // @ts-expect-error
  repo.notes = 'New';
  // @ts-expect-error
  repo.topics.push('new');
  // A name can be wrong, so it needs parse(), too.
  repository.with({ notes: 'New' });
  // @ts-expect-error
  repository.with({ name: 'new' });
  // Neither can an id change on its own: another entry may have it.
  // @ts-expect-error
  repository.with({ id: repo.id });
  // @ts-expect-error
  repository.with({ githubId: 2 });
  // @ts-expect-error
  store.replace([repo]);

  // Text becomes an id, a package name or a date only by its check, and a list of values has no others.
  accept<[PackageName, Timestamp]>([name, at]);
  // @ts-expect-error
  accept<RepoId>('gh-1');
  // @ts-expect-error
  accept<PackageName>('left-pad');
  // @ts-expect-error
  accept<Timestamp>('2026-01-01');
  // @ts-expect-error
  jobs.history('npm', 'left-pad');
  jobs.history('npm', name);
  // @ts-expect-error
  validPackageName('none', 'left-pad');
  // @ts-expect-error
  accept<View>('all');
  // @ts-expect-error
  accept<Sort>('stars');
  // @ts-expect-error
  accept<Status>('new');
  // @ts-expect-error
  accept<Priority>(6);

  // Without a registry there is no package.
  const none: PackageFields = {
    registry: 'none',
    packageName: '',
    registryDownloads: null,
    registryDependents: null,
    packageDeprecated: null,
    packageDeprecationNote: '',
  };
  accept<PackageFields>({ ...none });
  accept<PackageFields>({ ...none, registry: 'npm', packageName: name, registryDownloads: 5 });
  // @ts-expect-error
  accept<PackageFields>({ ...none, packageName: name });
  // @ts-expect-error
  accept<PackageFields>({ ...none, registryDownloads: 5 });
  // @ts-expect-error
  accept<PackageFields>({ ...none, registryDependents: 5 });
  // @ts-expect-error
  accept<PackageFields>({ ...none, packageDeprecated: true });
  // @ts-expect-error
  accept<PackageFields>({ ...none, packageDeprecationNote: 'Use another one' });
  // @ts-expect-error
  accept<PackageFields>({ ...none, registry: 'npm' });

  // Without a decision there is nobody who made it, and no reason. One that was made says who did.
  const undecided: DecisionFields = { decision: null, decisionSource: '', decisionReason: '', decisionBasis: null };
  accept<DecisionFields>({ ...undecided });
  accept<DecisionFields>({ ...undecided, decision: 'KEEP', decisionSource: 'manual' });
  // @ts-expect-error
  accept<DecisionFields>({ ...undecided, decisionSource: 'manual' });
  // @ts-expect-error
  accept<DecisionFields>({ ...undecided, decisionReason: 'Selected manually.' });
  // @ts-expect-error
  accept<DecisionFields>({ ...undecided, decision: 'KEEP' });
  // Nobody can forget what a decision needs to know about the portfolio.
  recommendDecision(repo, 0, { starThreshold: 2, settled: false });
  // @ts-expect-error
  recommendDecision(repo, 0);

  // What can be tried again has failed.
  accept<Notice>({ id: 'n1', at: 0, message: 'Failed.', read: false, error: true, retry: task });
  // @ts-expect-error
  accept<Notice>({ id: 'n1', at: 0, message: 'Failed.', read: false, error: false, retry: task });
  accept<Outcome>({ message: 'Failed.', retry: task });
  // @ts-expect-error
  accept<Outcome>({ message: 'Failed.', retry: task, error: false });

  // A stack has parts, and so has each of its points.
  accept<Chart>({ ...stack, kind: 'stack' });
  accept<StackedPoint>({ ...point, parts: [1, 2] });
  // @ts-expect-error
  accept<StackedPoint>(point);
  // @ts-expect-error
  accept<StackedPoint>({ ...point, parts: [] });
  // @ts-expect-error
  accept<Chart>({ kind: 'stack', unit: stack.unit, columns: [], marks: [], points: stack.points });

  // A token that GitHub accepted belongs to somebody.
  accept<Access>({ token: 'token', login: 'example', options: {} });
  // @ts-expect-error
  accept<Access>({ token: 'token', options: {} });
}
