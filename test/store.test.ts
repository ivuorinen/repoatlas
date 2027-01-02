import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from 'type-fest';
import { oldAccounts, oldRepos, openStore, type Contents, type Store } from '../src/store.ts';
import { normalizeRepo, type Repo } from '../src/core.ts';
import type { Notice } from '../src/notices.ts';
import { fail, ok, type Done, type Failed, type Result } from '../src/result.ts';
import { failsAs, present, unwrap, type Content, type Fields } from './support.ts';

const repo = (name: string, githubId: number | null = null, extra: Fields = {}): Repo =>
  normalizeRepo({ owner: 'example', name, githubId, ...extra });
const seed =
  (...repos: Repo[]): (() => Done<Contents>) =>
  (): Done<Contents> =>
    ok({ repos, accounts: ['example'] });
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
const open = async (first: () => Result<Contents>): Promise<Store> => {
  const store: Store = unwrap(await openStore(first));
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
  const first = (): Done<Contents> => {
    runs++;
    return seed(repo('a', 1), repo('b'))();
  };
  const [, two]: [Store, Store] = await Promise.all([open(first), open(first)]);
  assert.equal(runs, 1);
  assert.deepEqual(ids(unwrap(await two.all())), ['example/b', 'gh-1']);
  assert.deepEqual(unwrap(await two.accounts.keys()), ['example']);
});

test('when the first contents cannot be read, no database is created and the reason is kept', async (): Promise<void> => {
  failsAs(await openStore((): Failed => fail('invalid', 'Old data is damaged.')), 'invalid', /^Old data is damaged\.$/);
  const store: Store = await open(seed(repo('a', 1)));
  assert.deepEqual(ids(unwrap(await store.all())), ['gh-1']);
});

test('parallel updates from two tabs are all kept', async (): Promise<void> => {
  const first: () => Done<Contents> = seed(repo('a', 1, { stars: 0 }));
  const [one, two]: [Store, Store] = await Promise.all([open(first), open(first)]);
  const count = (repos: readonly Repo[]): Repo[] =>
    repos.map((item: Repo): Repo => ({ ...item, stars: present(item.stars) + 1 }));
  await Promise.all(
    Array.from(
      { length: 100 },
      (_: undefined, index: number): Promise<Result<Repo[]>> => (index % 2 ? one : two).update(count),
    ),
  );
  assert.equal(unwrap(await one.all())[0]?.stars, 100);
});

test('a failure or an error inside a change saves nothing', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a', 1), repo('b', 2)));
  failsAs(await store.update((): Failed => fail('invalid', 'Not this one.')), 'invalid', /^Not this one\.$/);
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
  assert.deepEqual(ids(unwrap(await store.all())), ['gh-1', 'gh-2']);
});

test('an entry that gets a new id leaves no old record', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a')));
  const after: Repo[] = unwrap(
    await store.update(([item]: readonly Repo[]): Repo[] => [{ ...present(item), githubId: 1, notes: 'Kept' }]),
  );
  assert.deepEqual(ids(after), ['gh-1']);
  assert.deepEqual(
    unwrap(await store.all()).map((item: Repo): string[] => [item.id, item.notes]),
    [['gh-1', 'Kept']],
  );
});

test('duplicates are refused and written records are normalized', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a', 1)));
  failsAs(
    await store.update((repos: readonly Repo[]): Repo[] => [...repos, repo('A')]),
    'invalid',
    /Duplicate repository/,
  );
  unwrap(
    await store.update((repos: readonly Repo[]): Repo[] =>
      repos.map((item: Repo): Repo & { unknown: string } => ({ ...item, priority: 99, unknown: 'x' })),
    ),
  );
  const saved: Repo = present(unwrap(await store.all())[0]);
  assert.equal(saved.priority, 3);
  assert.equal(Object.hasOwn(saved, 'unknown'), false);
});

test('an entry read again keeps its object unless its content changed, also when another tab changed it', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed(repo('a', 1), repo('b', 2))), open(seed())]);
  const before: Repo[] = unwrap(await one.all());
  const changed: Repo[] = unwrap(
    await two.update((repos: readonly Repo[]): Repo[] => [
      ...repos.map((item: Repo): Repo => (item.id === 'gh-2' ? { ...item, openIssues: 3 } : item)),
      repo('c', 3),
    ]),
  );
  const after: Repo[] = unwrap(await one.all());
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.deepEqual(after, changed);
});

// Writes past the store, as a browser extension or a damaged disk could.
const damage = (list: string, entry: object): Promise<void> =>
  new Promise((resolve: () => void): void => {
    const opening: IDBOpenDBRequest = indexedDB.open('repoatlas', 3);
    opening.onsuccess = (): void => {
      const transaction: IDBTransaction = opening.result.transaction(list, 'readwrite');
      transaction.objectStore(list).put(entry);
      transaction.oncomplete = (): void => {
        opening.result.close();
        resolve();
      };
    };
  });
const kept = (list: string): Promise<JsonValue[]> =>
  new Promise((resolve: (entries: JsonValue[]) => void): void => {
    const opening: IDBOpenDBRequest = indexedDB.open('repoatlas', 3);
    opening.onsuccess = (): void => {
      const reading: IDBRequest<JsonValue[]> = opening.result.transaction(list).objectStore(list).getAll();
      reading.onsuccess = (): void => {
        opening.result.close();
        resolve(reading.result);
      };
    };
  });
test('a damaged saved repository is named, and neither left out nor overwritten', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a', 1)));
  await damage('repos', { id: 'gh-9', owner: 5 });
  const before: JsonValue[] = await kept('repos');
  failsAs(await store.all(), 'damaged', /^The saved entry gh-9 is damaged\. /);
  let ran: boolean = false;
  failsAs(
    await store.update((): Repo[] => {
      ran = true;
      return [];
    }),
    'damaged',
    /^The saved entry gh-9 is damaged\. /,
  );
  assert.equal(ran, false);
  assert.deepEqual(await kept('repos'), before);
  assert.deepEqual(unwrap(await store.notices.all()), [], 'the notifications are another list');
});
test('an entry saved under another id than its own moves to the right one with the next change', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a', 1)));
  await damage('repos', { ...repo('b'), id: 'gh-77' });
  assert.deepEqual(ids(unwrap(await store.all())), ['gh-1', 'example/b']);
  unwrap(await store.update((repos: readonly Repo[]): Repo[] => [...repos]));
  assert.deepEqual(ids(unwrap(await store.all())), ['example/b', 'gh-1']);
  unwrap(
    await store.update((repos: readonly Repo[]): Repo[] => repos.filter((item: Repo): boolean => !!item.githubId)),
  );
  assert.deepEqual(ids(unwrap(await store.all())), ['gh-1']);
  await damage('repos', { ...repo('b'), id: 5 });
  failsAs(await store.all(), 'damaged', /^A saved entry has no valid id\.$/);
});
test('a backup replaces everything, also a list with a damaged entry', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed(repo('a', 1), repo('b', 2))), open(seed())]);
  let told: number = 0;
  two.onChange((): number => told++);
  await damage('repos', { id: 5, owner: 5 });
  const backup: Repo[] = [repo('b', 2, { notes: 'From the backup' }), repo('c')];
  assert.deepEqual(unwrap(await one.replace(backup)), backup);
  assert.deepEqual(ids(unwrap(await two.all())), ['example/c', 'gh-2']);
  await settle();
  assert.equal(told, 1);
});
test('a damaged saved notification is named and does not hide the repositories', async (): Promise<void> => {
  const store: Store = await open(seed(repo('a', 1)));
  unwrap(await store.notices.update((): Notice[] => [notice('n1')]));
  await damage('notices', { id: 'n2', at: 'yesterday' });
  failsAs(await store.notices.all(), 'damaged', /^The saved entry n2 is damaged\. Invalid notification\.$/);
  assert.deepEqual(ids(unwrap(await store.all())), ['gh-1']);
  // Another form of retry than this version knows is dropped, not refused.
  await damage('notices', { ...notice('n2'), retry: { job: 'unknown' } });
  assert.deepEqual(unwrap(await store.notices.all()), [notice('n1'), notice('n2')]);
});

test('other tabs are told about a change, and only when something changed', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed(repo('a', 1))), open(seed())]);
  const heard: string[] = [];
  one.onChange((): number => heard.push('one'));
  two.onChange((): number => heard.push('two'));
  unwrap(await one.update((repos: readonly Repo[]): Repo[] => [...repos]));
  unwrap(await one.update((repos: readonly Repo[]): Repo[] => repos.map((item: Repo): Repo => ({ ...item }))));
  await one
    .update((): never => {
      throw Error('No.');
    })
    .catch((): void => {});
  await settle();
  assert.deepEqual(heard, []);
  unwrap(
    await one.update((repos: readonly Repo[]): Repo[] => repos.map((item: Repo): Repo => ({ ...item, notes: 'New' }))),
  );
  unwrap(await two.update((): never[] => []));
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
  assert.deepEqual(unwrap(await store.accounts.keys()), ['another']);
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
        unwrap(await store.all()).map((item: Repo): string[] => [item.id, item.notes]),
        [
          ['example/b', ''],
          ['gh-1', 'Mine'],
        ],
      );
      assert.deepEqual(unwrap(await store.accounts.keys()), ['example']);
      assert.equal(await store.missing.get('https://example.org/a'), 5);
      assert.deepEqual(unwrap(await store.dismissed.keys()), version > 1 ? ['archive'] : []);
      assert.deepEqual(unwrap(await store.notices.all()), []);
      unwrap(await store.notices.update((): Notice[] => [notice('n1')]));
      assert.deepEqual(unwrap(await store.notices.all()), [notice('n1')]);
    },
  );

test('two tabs that record at the same time both keep their notification', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed()), open(seed())]);
  await Promise.all(
    Array.from(
      { length: 20 },
      (_: undefined, index: number): Promise<Result<Notice[]>> =>
        (index % 2 ? one : two).notices.update((notices: readonly Notice[]): Notice[] => [
          ...notices,
          notice('n' + index),
        ]),
    ),
  );
  assert.equal(unwrap(await one.notices.all()).length, 20);
});

test('notifications are saved as they are, and the other tabs are told once and only about a change', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed(repo('a', 1))), open(seed())]);
  let told: number = 0;
  two.onChange((): number => told++);
  const failed: Notice = notice('n1', { error: true, retry: { job: 'refresh', ids: ['gh-1'] } });
  unwrap(await one.notices.update((): Notice[] => [failed, notice('n2')]));
  await settle();
  assert.equal(told, 1);
  assert.deepEqual(unwrap(await two.notices.all()), [failed, notice('n2')]);
  unwrap(
    await one.notices.update((notices: readonly Notice[]): Notice[] =>
      notices.map((item: Notice): Notice => ({ ...item })),
    ),
  );
  failsAs(await one.notices.update((): Failed => fail('invalid', 'No.')), 'invalid', /^No\.$/);
  await settle();
  assert.equal(told, 1);
  unwrap(
    await one.notices.update((notices: readonly Notice[]): Notice[] =>
      notices.filter((item: Notice): boolean => item.id !== 'n1'),
    ),
  );
  await settle();
  assert.equal(told, 2);
  assert.deepEqual(unwrap(await two.notices.all()), [notice('n2')]);
  assert.deepEqual(ids(unwrap(await two.all())), ['gh-1'], 'the repositories are another list');
});

test('what was dismissed is kept, and the other tabs are told', async (): Promise<void> => {
  const [one, two]: [Store, Store] = await Promise.all([open(seed()), open(seed())]);
  let told: number = 0;
  two.onChange((): number => told++);
  await one.dismissed.set('archive', true);
  await settle();
  assert.equal(told, 1);
  assert.deepEqual(unwrap(await two.dismissed.keys()), ['archive']);
});

test('the localStorage data of earlier versions is read, and damaged data is not mistaken for an empty portfolio', (): void => {
  const storage = (values: Record<string, string>): Pick<Storage, 'getItem'> => ({
    getItem: (key: string): string | null => values[key] ?? null,
  });
  const saved = (value: Content): Pick<Storage, 'getItem'> =>
    storage({ 'repoatlas.portfolio.v1': typeof value === 'string' ? value : JSON.stringify(value) });
  assert.equal(unwrap(oldRepos(storage({}))), null);
  assert.deepEqual(unwrap(oldRepos(saved([]))), []);
  const old: Repo[] = [repo('a', 1, { notes: 'Mine', decision: 'FOCUS' }), repo('b')];
  assert.deepEqual(unwrap(oldRepos(saved(old))), old);
  for (const damaged of ['{not json', {}, [{ owner: 'example' }], [old[0], old[0]]])
    failsAs(oldRepos(saved(damaged)), 'invalid', /./);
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
