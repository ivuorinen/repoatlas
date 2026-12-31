import assert from 'node:assert/strict';
import type { JsonObject, JsonValue } from 'type-fest';
import {
  isObject,
  isRepoId,
  parseJson,
  Portfolio,
  Repository,
  textOf,
  type Repo,
  type RepoId,
  type RepoInput,
  type Slug,
} from '../src/core.ts';
import type { Failure, Result } from '../src/result.ts';

// The value of something that has to succeed.
export function unwrap<Value>(result: Result<Value>): Value {
  if (!result.ok) assert.fail(result.failure.kind + ': ' + result.failure.message);
  return result.value;
}

// Checks how something failed. Returns the failure for further checks.
export function failsAs<Value>(result: Result<Value>, kind: Failure['kind'], message: RegExp): Failure {
  if (result.ok) assert.fail('It did not fail.');
  assert.equal(result.failure.kind, kind);
  assert.match(result.failure.message, message);
  return result.failure;
}

// Something that has to be there.
export function present<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) assert.fail('It is missing.');
  return value;
}

// What a test says about a repository. The name has to be valid; the rest is checked like any input.
export type Fields = RepoInput & Partial<Slug>;
// The only way to a repository is the one that saved and imported data takes.
export const repository = (fields: Fields): Repository => unwrap(Repository.parse(fields));
export const portfolio = (...items: Fields[]): Portfolio => unwrap(Portfolio.parse(items));
// A change to a saved portfolio, from the list that a test wants after it. An entry that is not changed stays the same.
export const changed =
  (change: (repos: readonly Repo[]) => readonly Fields[]): ((current: Portfolio) => Result<Portfolio>) =>
  ({ data, repositories }: Portfolio): Result<Portfolio> =>
    Portfolio.of(
      change(data).map(
        (fields: Fields): Repository =>
          repositories.find((item: Repository): boolean => item.data === fields) ?? repository(fields),
      ),
    );
export function repoId(text: string): RepoId {
  if (!isRepoId(text)) assert.fail('Not an id: ' + text);
  return text;
}

// What a stub answers: anything that JSON.stringify() can write.
export type Content = object | string | number | boolean | null;
export const response = (data: Content, status: number = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers });

// A request that a stub got.
export interface Call {
  url: string;
  options: RequestInit;
}
export const authorization = ({ options }: Call): string | null => new Headers(options.headers).get('Authorization');
// The GraphQL query of a request, its name and its variables. All are empty for a request without one.
export interface Asked {
  query: string;
  operation: string;
  variables: JsonObject;
}
export function asked({ options }: Call): Asked {
  const sent: Result<JsonValue> = parseJson(typeof options.body === 'string' ? options.body : '{}');
  const { query, variables }: JsonObject = sent.ok && isObject(sent.value) ? sent.value : {};
  const text: string = textOf(query, Infinity);
  return {
    query: text,
    operation: /^query (\w+)/.exec(text)?.[1] ?? '',
    variables: isObject(variables) ? variables : {},
  };
}
