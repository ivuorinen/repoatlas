import test from 'node:test';
import assert from 'node:assert/strict';
import { markRead, merge, newest, record, type Notice, type Outcome, type Place, type Task } from '../src/notices.ts';
import type { RepoId } from '../src/core.ts';
import { present, repoId } from './support.ts';

const sync = (account: string = 'octocat'): Task => ({ job: 'sync', account });
const refresh = (...ids: string[]): Task => ({ job: 'refresh', ids: ids.map(repoId) });
const load = (user: string = 'octocat'): Task => ({ job: 'import', user });

// The list after these outcomes, one second apart. The entries get the ids n1, n2 and so on. Repositories in `gone`
// were removed. Every list is frozen, so a function that changes the one it was given fails.
function after(
  outcomes: (Outcome | 'read')[],
  { max = 100, moved = {}, gone = [] }: { max?: number; moved?: Record<string, RepoId>; gone?: string[] } = {},
): Notice[] {
  const freeze = <Value>(value: Value): Value => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  };
  let notices: Notice[] = freeze([]);
  outcomes.forEach((outcome: Outcome | 'read', index: number): void => {
    // The last one happens after the changes to the repositories.
    const current = (id: RepoId): RepoId | undefined =>
      index < outcomes.length - 1 ? id : gone.includes(id) ? undefined : (moved[id] ?? id);
    notices = freeze(
      outcome === 'read'
        ? markRead(notices)
        : record(notices, outcome, { id: 'n' + (index + 1), now: 1000 * (index + 1), max, current }),
    );
  });
  return notices;
}
const failed = (...ids: string[]): Outcome => ({
  ran: refresh(...ids),
  message: 'Not complete. No answer.',
  retry: refresh(...ids),
});
const failedSync: Outcome = { ran: sync(), message: 'The sync did not finish.', retry: sync() };
const seen = (notices: Notice[]): (string | boolean)[][] =>
  notices.map(({ id, message, read, retry }: Notice): (string | boolean)[] => [
    id,
    message,
    read,
    retry?.job === 'refresh' ? retry.ids.join() : (retry?.job ?? ''),
  ]);

test('a result is new, unread and first', (): void => {
  const list: Notice[] = after([{ message: 'One.' }, { message: 'Two.' }, { message: 'Lost.', error: true }]);
  assert.deepEqual(
    list.map((notice: Notice): (string | number | boolean)[] => [notice.message, notice.error, notice.read, notice.at]),
    [
      ['Lost.', true, false, 3000],
      ['Two.', false, false, 2000],
      ['One.', false, false, 1000],
    ],
  );
});

test('a sync takes the place of the failed one of the same account, whatever started it', (): void => {
  assert.deepEqual(seen(after([failedSync, { ran: sync('Octocat'), message: '2 added.' }])), [
    ['n1', '2 added.', false, ''],
  ]);
  assert.deepEqual(after([failedSync, { ran: sync(), message: '' }]), [], 'also one with nothing to tell');
  assert.deepEqual(after([failedSync, { ran: sync('other'), message: '' }]).length, 1);
  assert.deepEqual(
    after([failedSync, { ran: load(), message: 'Imported.' }]).length,
    2,
    'an import of the same name is something else',
  );
  const results: Notice[] = after([
    { ran: sync(), message: '1 added.' },
    { ran: sync(), message: '2 added.' },
  ]);
  assert.deepEqual(
    results.map((notice: Notice): string => notice.message),
    ['2 added.', '1 added.'],
    'results are never replaced',
  );
});

test('an import takes the place of the failed one of the same user', (): void => {
  const failure: Outcome = { ran: load(), message: 'Import failed.', retry: load() };
  assert.deepEqual(
    seen(after([failure, { ran: load('hubot'), message: 'hubot: 1 added.' }, { ran: load(), message: '3 added.' }])),
    [
      ['n1', '3 added.', false, ''],
      ['n2', 'hubot: 1 added.', false, ''],
    ],
  );
});

test('repositories leave a failed refresh when they were read, by any job', (): void => {
  assert.deepEqual(after([failed('o/a'), { ran: refresh('o/a', 'o/b'), message: '' }]), []);
  assert.deepEqual(seen(after([failed('o/a', 'o/b', 'o/c'), { ran: refresh('o/b'), message: '' }])), [
    ['n1', 'Not complete. No answer.', false, 'o/a,o/c'],
  ]);
});

test('a sync that succeeds leaves the failed metrics that it did not read', (): void => {
  const list: Notice[] = after([failed('o/a'), { ran: sync(), message: '' }, { ran: refresh(), message: '' }]);
  assert.deepEqual(seen(list), [['n1', 'Not complete. No answer.', false, 'o/a']]);
});

test('the same reason is one entry, another reason is another one, and no repository is in both', (): void => {
  assert.deepEqual(seen(after([failed('o/a'), failed('o/b')])), [['n1', 'Not complete. No answer.', false, 'o/a,o/b']]);
  assert.deepEqual(
    seen(after([failed('o/a', 'o/b', 'o/c'), { ...failed('o/b'), ran: refresh('o/a', 'o/b') }])),
    [['n1', 'Not complete. No answer.', false, 'o/c,o/b']],
    'a was read',
  );
  const denied: Outcome = {
    ran: refresh('o/a', 'o/b'),
    message: 'Not complete. No permission.',
    retry: refresh('o/b'),
  };
  assert.deepEqual(seen(after([failed('o/a', 'o/b', 'o/c'), denied])), [
    ['n2', 'Not complete. No permission.', false, 'o/b'],
    ['n1', 'Not complete. No answer.', false, 'o/c'],
  ]);
});

test('a failure that goes on stays read, and one more repository makes it news', (): void => {
  assert.equal(present(after([failedSync, 'read', failedSync])[0]).read, true);
  assert.equal(present(after([failedSync, 'read', { ...failedSync, message: 'GitHub is down.' }])[0]).read, false);
  assert.equal(present(after([failedSync, failedSync])[0]).read, false);
  assert.equal(present(after([failed('o/a', 'o/b'), 'read', failed('o/b')])[0]).read, true);
  assert.equal(present(after([failed('o/a', 'o/b'), 'read', failed('o/b', 'o/c')])[0]).read, false);
  assert.equal(present(after([failedSync, 'read', { ran: sync(), message: '1 added.' }])[0]).read, false);
});

test('an entry follows an id that changed and goes with a repository that was removed', (): void => {
  assert.deepEqual(
    after([failed('octocat/a'), { ran: refresh('gh-1'), message: '' }], { moved: { 'octocat/a': repoId('gh-1') } }),
    [],
  );
  assert.deepEqual(
    seen(
      after([failed('octocat/a', 'o/b'), { message: 'Other.' }], {
        moved: { 'octocat/a': repoId('gh-1') },
        gone: ['o/b'],
      }),
    ),
    [
      ['n2', 'Other.', false, ''],
      ['n1', 'Not complete. No answer.', false, 'gh-1'],
    ],
  );
  assert.deepEqual(
    after([failed('o/a'), failed('o/a')], { gone: ['o/a'] }),
    [],
    'a failure about nothing that is left is not told',
  );
});

test('the oldest entries make room, and the newest stays first when the clock goes back', (): void => {
  assert.deepEqual(
    after(
      Array.from({ length: 5 }, (_: undefined, index: number): Outcome => ({ message: String(index) })),
      { max: 3 },
    ).map((notice: Notice): string => notice.message),
    ['4', '3', '2'],
  );
  const place: Pick<Place, 'max' | 'current'> = { max: 3, current: (id: RepoId): RepoId => id };
  const list: Notice[] = record(
    record([], { message: 'First.' }, { ...place, id: 'a', now: 5000 }),
    { message: 'Second.' },
    { ...place, id: 'b', now: 5000 },
  );
  assert.deepEqual(
    record(list, { message: 'Third.' }, { ...place, id: 'c', now: 10 }).map((notice: Notice): string => notice.message),
    ['Third.', 'Second.', 'First.'],
  );
});

test('one or all are marked as read, and what was read stays the same object', (): void => {
  const list: Notice[] = after([{ message: 'One.' }, { message: 'Two.' }]);
  const one: Notice[] = markRead(list, 'n1');
  assert.deepEqual(
    one.map((notice: Notice): (string | boolean)[] => [notice.id, notice.read]),
    [
      ['n2', false],
      ['n1', true],
    ],
  );
  assert.equal(one[0], list[0]);
  const all: Notice[] = markRead(one);
  assert.ok(all.every((notice: Notice): boolean => notice.read));
  assert.equal(all[1], one[1]);
  assert.deepEqual(markRead(all, 'gone'), all);
});

test('several retries become one sync per account, one refresh and one import per user, in this order', (): void => {
  assert.deepEqual(
    merge([load(), refresh('o/a', 'o/b'), sync(), refresh('o/b', 'o/c'), sync('OCTOCAT'), load('hubot'), load()]),
    [sync('OCTOCAT'), refresh('o/a', 'o/b', 'o/c'), load(), load('hubot')],
  );
  assert.deepEqual(merge([]), []);
  assert.deepEqual(merge([refresh('o/a')]), [refresh('o/a')]);
});

test('the list is shown newest first in whatever order the database returns it', (): void => {
  const list: Notice[] = after([{ message: '1' }, { message: '2' }, { message: '3' }]);
  assert.deepEqual(newest([present(list[1]), present(list[2]), present(list[0])]), list);
});
