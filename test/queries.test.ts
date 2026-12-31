import test from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '@octokit/graphql-schema';
import * as queries from '../src/queries.ts';

// At run time a document is its query string; the types say otherwise.
const documents: [string, string][] = Object.entries(queries as unknown as Record<string, string>);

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
  const source: string = queries.metrics as unknown as string;
  const errors: ReturnType<typeof validate> = validate(source.replace('stargazerCount', 'stargazersCount'));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /stargazersCount/);
});
