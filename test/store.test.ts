import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { oldAccounts, oldRepos, openStore, type Contents, type Store } from '../src/store.ts';
import { normalizeRepo, type Repo } from '../src/core.ts';
import type { Notice } from '../src/notices.ts';

const repo = (name: string, githubId: number | null = null, extra: object = {}): Repo =>
  normalizeRepo({ owner: 'example', name, githubId, ...extra });
const seed =
  (...repos: Repo[]): (() => Contents) =>
  (): Contents => ({ repos, accounts: ['example'] });
const notice = (id: string, extra: Partial<Notice> = {}): Notice => ({
  id,
  at: 1,
  message: 'Done.',
  error: false,
  read: false,
  retry: null,
  ...extra,
});
const ids = (repos: Repo[]): string[] => repos.map((item: Repo): string => item.id);
// Messages to other connections are delivered later, not during postMessage.
const settle = (): Promise<void> => new Promise((resolve: () => void): NodeJS.Timeout => setTimeout(resolve, 20));

const opened: Store[] = [];
const open = async (first: () => Contents): Promise<Store> => {
  const store: Store = await openStore(first);
  opened.push(store);
  return store;
};
beforeEach((): void => {
  globalThis.indexedDB = new IDBFactory();
});
// Also after a failed test: a store left open keeps Node.js running, so the failure would show up as a hang.
afterEach((): void => {
  for (const store of opened.splice(0)) store.close();
});

test('two tabs that open together create the database once', async (): Promise<void> => {
  let runs: number = 0;
  const first = (): Contents => {
    runs++;
    return seed(repo('a', 1), repo('b'))();
  };
  const [, two]: [Store, Store] = await Promise.all([open(first), open(first)]);
  assert.equal(runs, 1);
  assert.deepEqual(ids(await two.all()), ['example/b', 'gh-1']);
  assert.deepEqual(await two.accounts.keys(), ['example']);
});

test('when the first contents cannot be read, no database is created and the reason is kept', async (): Promise<void> => {
  await assert.rejects(
    open((): never => {
      throw Error('Old data is damaged.');
    }),
    /Old data is damaged/,
  );
  const store: Store = await open(seed(repo('a', 1)));
  assert.deepEqual(ids(await store.all()), ['gh-1']);
});

test('parallel updates from two tabs are all kept', async (): Promise<void> => {
  const first: () => Contents = seed(repo('a', 1, { stars: 0 }));
  const [one, two]: [Store, Store] = await Promise.all([open(first), open(first)]);
  const count = (repos: readonly Repo[]): Repo[] =>
    repos.map((item: Repo): Repo => ({ ...item, stars: item.stars! + 1 }));
  await Promise.all(
    Array.from(
      { length: 100 },
      (_: undefined, index: number): Promise<Repo[]> => (index % 2 ? one : two).update(count),
    ),
  );
  assert.equal((await one.all())[0]!.stars, 100);
});

test('an error inside a change saves nothing', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a', 1), repo('b', 2)));
  await assert.rejects(
    store.update((): never => {
      throw Error('No.');
    }),
    /No\./,
  );
  await assert.rejects(
    store.update((): Repo[] => [repo('c', 3), { ...repo('d', 4), name: 'not valid!' }]),
    /Invalid GitHub identifier/,
  );
  assert.deepEqual(ids(await store.all()), ['gh-1', 'gh-2']);
});

test('an entry that gets a new id leaves no old record', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a')));
  const after: Repo[] = await store.update(([item]: readonly Repo[]): Repo[] => [
    { ...item!, githubId: 1, notes: 'Kept' },
  ]);
  assert.deepEqual(ids(after), ['gh-1']);
  assert.deepEqual(
    (await store.all()).map((item: Repo): string[] => [item.id, item.notes]),
    [['gh-1', 'Kept']],
  );
});

test('duplicates are refused and written records are normalized', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a', 1)));
  await assert.rejects(
    store.update((repos: readonly Repo[]): Repo[] => [...repos, repo('A')]),
    /Duplicate repository/,
  );
  await store.update((repos: readonly Repo[]): Repo[] =>
    repos.map((item: Repo): Repo & { unknown: string } => ({ ...item, priority: 99, unknown: 'x' })),
  );
  const [saved]: Repo[] = await store.all();
  assert.equal(saved!.priority, 3);
  assert.equal(Object.hasOwn(saved!, 'unknown'), false);
});

test('other tabs are told about a change, and only when something changed', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed(repo('a', 1))), open(seed())]);
  const heard: string[] = [];
  one.onChange((): number => heard.push('one'));
  two.onChange((): number => heard.push('two'));
  await one.update((repos: readonly Repo[]): Repo[] => [...repos]);
  await one.update((repos: readonly Repo[]): Repo[] => repos.map((item: Repo): Repo => ({ ...item })));
  await one
    .update((): never => {
      throw Error('No.');
    })
    .catch((): void => {});
  await settle();
  assert.deepEqual(heard, []);
  await one.update((repos: readonly Repo[]): Repo[] => repos.map((item: Repo): Repo => ({ ...item, notes: 'New' })));
  await two.update((): never[] => []);
  await settle();
  assert.deepEqual(heard, ['two', 'one']);
  await one.missing.set('https://example.org/a', 5);
  await one.accounts.set('another', true);
  await settle();
  assert.deepEqual(heard, ['two', 'one', 'two']);
});

test('missing addresses and sync accounts are kept by key', async (): Promise<void> => {
  const store: Store = await open(seed());
  assert.equal(await store.missing.get('https://example.org/a'), undefined);
  await store.missing.set('https://example.org/a', 5);
  assert.equal(await store.missing.get('https://example.org/a'), 5);
  await store.missing.delete('https://example.org/a');
  assert.equal(await store.missing.get('https://example.org/a'), undefined);
  await store.accounts.set('another', true);
  await store.accounts.delete('example');
  assert.deepEqual(await store.accounts.keys(), ['another']);
});

// The database as an earlier version created it, with a connection that stays open like the one of another tab.
const openOld = (version: number, repos: Repo[]): Promise<IDBDatabase> =>
  new Promise<IDBDatabase>((resolve: (database: IDBDatabase) => void, reject: (reason: Error | null) => void): void => {
    const opening: IDBOpenDBRequest = indexedDB.open('repoatlas', version);
    opening.onupgradeneeded = (): void => {
      const records: IDBObjectStore = opening.result.createObjectStore('repos', { keyPath: 'id' });
      for (const item of repos) records.put(item);
      opening.result.createObjectStore('syncAccounts').put(true, 'example');
      opening.result.createObjectStore('missing').put(5, 'https://example.org/a');
      if (version > 1) opening.result.createObjectStore('dismissed').put(true, 'archive');
    };
    opening.onsuccess = (): void => {
      opening.result.onversionchange = (): void => opening.result.close();
      resolve(opening.result);
    };
    opening.onerror = (): void => reject(opening.error);
  });

for (const version of [1, 2])
  test(
    'a database of version ' + version + ' keeps everything, also while another tab has it open',
    async (): Promise<void> => {
      const repos: Repo[] = [repo('a', 1, { notes: 'Mine' }), repo('b')];
      const old: IDBDatabase = await openOld(version, repos);
      const store: Store = await open((): never => {
        throw Error('Not a new database.');
      });
      assert.throws((): IDBTransaction => old.transaction('repos'), { name: 'InvalidStateError' });
      assert.deepEqual(
        (await store.all()).map((item: Repo): string[] => [item.id, item.notes]),
        [
          ['example/b', ''],
          ['gh-1', 'Mine'],
        ],
      );
      assert.deepEqual(await store.accounts.keys(), ['example']);
      assert.equal(await store.missing.get('https://example.org/a'), 5);
      assert.deepEqual(await store.dismissed.keys(), version > 1 ? ['archive'] : []);
      assert.deepEqual(await store.notices.all(), []);
      await store.notices.update((): Notice[] => [notice('n1')]);
      assert.deepEqual(await store.notices.all(), [notice('n1')]);
    },
  );

test('two tabs that record at the same time both keep their notification', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed()), open(seed())]);
  await Promise.all(
    Array.from(
      { length: 20 },
      (_: undefined, index: number): Promise<Notice[]> =>
        (index % 2 ? one : two).notices.update((notices: readonly Notice[]): Notice[] => [
          ...notices,
          notice('n' + index),
        ]),
    ),
  );
  assert.equal((await one.notices.all()).length, 20);
});

test('notifications are saved as they are, and the other tabs are told once and only about a change', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed(repo('a', 1))), open(seed())]);
  let told: number = 0;
  two.onChange((): number => told++);
  const failed: Notice = notice('n1', { error: true, retry: { job: 'refresh', ids: ['gh-1'] } });
  await one.notices.update((): Notice[] => [failed, notice('n2')]);
  await settle();
  assert.equal(told, 1);
  assert.deepEqual(await two.notices.all(), [failed, notice('n2')]);
  await one.notices.update((notices: readonly Notice[]): Notice[] =>
    notices.map((item: Notice): Notice => ({ ...item })),
  );
  await one.notices
    .update((): never => {
      throw Error('No.');
    })
    .catch((): void => {});
  await settle();
  assert.equal(told, 1);
  await one.notices.update((notices: readonly Notice[]): Notice[] =>
    notices.filter((item: Notice): boolean => item.id !== 'n1'),
  );
  await settle();
  assert.equal(told, 2);
  assert.deepEqual(await two.notices.all(), [notice('n2')]);
  assert.deepEqual(ids(await two.all()), ['gh-1'], 'the repositories are another list');
});

test('what was dismissed is kept, and the other tabs are told', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed()), open(seed())]);
  let told: number = 0;
  two.onChange((): number => told++);
  await one.dismissed.set('archive', true);
  await settle();
  assert.equal(told, 1);
  assert.deepEqual(await two.dismissed.keys(), ['archive']);
});

test('the localStorage data of earlier versions is read, and damaged data is not mistaken for an empty portfolio', (): void => {
  const storage = (values: Record<string, string>): Pick<Storage, 'getItem'> => ({
    getItem: (key: string): string | null => values[key] ?? null,
  });
  const saved = (value: unknown): Pick<Storage, 'getItem'> =>
    storage({ 'repoatlas.portfolio.v1': typeof value === 'string' ? value : JSON.stringify(value) });
  assert.equal(oldRepos(storage({})), null);
  assert.deepEqual(oldRepos(saved([])), []);
  const old: Repo[] = [repo('a', 1, { notes: 'Mine', decision: 'FOCUS' }), repo('b')];
  assert.deepEqual(oldRepos(saved(old)), old);
  for (const damaged of ['{not json', {}, [{ owner: 'example' }], [old[0], old[0]]])
    assert.throws((): Repo[] | null => oldRepos(saved(damaged)));
  assert.deepEqual(oldAccounts(storage({ 'repoatlas.sync.accounts.v1': '["Example",5,"other"]' })), [
    'example',
    'other',
  ]);
  for (const accounts of ['{not json', '{}', 'null'])
    assert.deepEqual(oldAccounts(storage({ 'repoatlas.sync.accounts.v1': accounts })), []);
  assert.deepEqual(oldAccounts(storage({})), []);
});

// Never called: the compiler must refuse a change that waits, because its transaction would close meanwhile.
export const refused = (store: Store): void => {
  // @ts-expect-error
  store.update(async (repos: Repo[]): Promise<Repo[]> => repos);
  // @ts-expect-error
  store.notices.update(async (notices: Notice[]): Promise<Notice[]> => notices);
};
