import test from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '@octokit/graphql-schema';
import * as queries from '../src/queries.ts';
import { present } from './support.ts';

// At run time a document is its query string; the types say otherwise.
const documents: [string, string][] = Object.entries(queries).map(
  ([name, document]: [string, (typeof queries)[keyof typeof queries]]): [string, string] => [name, String(document)],
);

test('every query is valid against the published GitHub schema', (): void => {
  assert.equal(documents.length, 9);
  for (const [name, source] of documents)
    assert.deepEqual(
      validate(source).map((error: ReturnType<typeof validate>[number]): string => error.message),
      [],
      name,
    );
});

// tsc accepts a misspelled field in a query, so this is the check that catches one.
test('schema validation catches a misspelled field', (): void => {
  const source: string = String(queries.metrics);
  const errors: ReturnType<typeof validate> = validate(source.replace('stargazerCount', 'stargazersCount'));
  assert.equal(errors.length, 1);
  assert.match(present(errors[0]).message, /stargazersCount/);
});
