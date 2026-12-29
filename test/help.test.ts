import test from 'node:test';
import assert from 'node:assert/strict';
import { limits } from '../src/core.ts';
import { helpCards, topics } from '../src/help.ts';

test('every topic is explained once and every link has a target', () => {
  const page = helpCards().join('');
  const ids = [...page.matchAll(/ id="([^"]+)"/g)].map(match => match[1]!);
  assert.equal(new Set(ids).size, ids.length);
  for (const topic of Object.keys(topics)) assert.ok(ids.includes('help/' + topic), topic);
  const links = [...page.matchAll(/href="#([^"]+)"/g)].map(match => match[1]!);
  assert.ok(links.length > 20);
  assert.deepEqual(
    links.filter(link => !ids.includes(link)),
    [],
  );
});

test('the explanations use every limit and no number of their own', () => {
  // Each limit gets a number that is nowhere else, so that the text can only have it from there.
  let next = 200;
  const used: string[] = [];
  const replace = (value: unknown): unknown => {
    if (typeof value === 'number') {
      used.push(String(++next));
      return next;
    }
    return Object.fromEntries(Object.entries(value as object).map(([key, inner]) => [key, replace(inner)]));
  };
  const text = helpCards(replace(limits) as typeof limits)
    .join(' ')
    .replace(/<[^>]+>/g, ' ');
  const numbers = new Set(text.match(/\d+/g));
  assert.ok(used.length > 15);
  assert.deepEqual(
    used.filter(number => !numbers.has(number)),
    [],
  );
  // Not limits of the rules: priority 1 to 5, 20 topics, 30 days of downloads, 100 files or commits.
  assert.deepEqual([...numbers].filter(number => !used.includes(number)).sort(), ['1', '100', '20', '30', '5']);
});
