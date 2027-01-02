import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
