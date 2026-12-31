import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.ts';
import { helpCards, topics } from '../src/help.ts';

test('every topic is explained once and every link has a target', (): void => {
  const page: string = helpCards().join('');
  const ids: string[] = [...page.matchAll(/ id="([^"]+)"/g)].map(([, name = '']: RegExpExecArray): string => name);
  assert.equal(new Set(ids).size, ids.length);
  for (const topic of Object.keys(topics)) assert.ok(ids.includes('help/' + topic), topic);
  const links: string[] = [...page.matchAll(/href="#([^"]+)"/g)].map(([, name = '']: RegExpExecArray): string => name);
  assert.ok(links.length > 20);
  assert.deepEqual(
    links.filter((link: string): boolean => !ids.includes(link)),
    [],
  );
});

test('the explanations use every limit and no number of their own', (): void => {
  // Each limit gets a number that is nowhere else, so that the text can only have it from there.
  let next: number = 200;
  const used: string[] = [];
  const replaced: core.Limits = structuredClone(core.limits);
  type Numbers = { [key: string]: number | Numbers };
  const replace = (values: Numbers): void => {
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== 'number') {
        replace(value);
        continue;
      }
      values[key] = ++next;
      used.push(String(next));
    }
  };
  replace(replaced);
  const text: string = helpCards(replaced)
    .join(' ')
    .replace(/<[^>]+>/g, ' ');
  const numbers: Set<string> = new Set(text.match(/\d+/g));
  assert.ok(used.length > 15);
  assert.deepEqual(
    used.filter((number: string): boolean => !numbers.has(number)),
    [],
  );
  // Not limits of the rules: priority 1 to 5, 20 topics, 30 days of downloads, 100 files or commits.
  assert.deepEqual([...numbers].filter((number: string): boolean => !used.includes(number)).sort(), [
    '1',
    '100',
    '20',
    '30',
    '5',
  ]);
});
