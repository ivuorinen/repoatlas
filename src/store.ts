import * as core from './core.ts';
import type { Notice } from './notices.ts';

// IndexedDB answers through events. These two turn one request, and one whole transaction, into a promise.
const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
const committed = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? Error('The change was cancelled.'));
  });

// Versions before IndexedDB saved to localStorage. These two only read it: with the old data in place, such a version still works.
// null means that nothing was saved. Damaged data throws, so that it is reported instead of passing for an empty portfolio.
export function oldRepos(storage: Pick<Storage, 'getItem'>): core.Repo[] | null {
  const saved = storage.getItem('repoatlas.portfolio.v1');
  return saved === null ? null : core.normalizePortfolio(JSON.parse(saved));
}
// The accounts are only a preference, so damaged ones count as none.
export function oldAccounts(storage: Pick<Storage, 'getItem'>): string[] {
  try {
    const accounts: unknown = JSON.parse(storage.getItem('repoatlas.sync.accounts.v1') ?? '[]');
    return Array.isArray(accounts)
      ? accounts.filter(account => typeof account === 'string').map(account => account.toLowerCase())
      : [];
  } catch {
    return [];
  }
}

export type Store = Awaited<ReturnType<typeof openStore>>;

// Everything saved in this browser. The page, every other tab and the worker each open their own store on the same database.
// `first` supplies the contents of a new database. It runs inside the transaction that creates it, so once or not at all,
// even when two tabs start together. If it throws, no database is created and the next start tries again.
// Version 2 added `dismissed`, version 3 `notices`. A build that asks for an older version cannot open the database any more, so
// never lower the number.
export async function openStore(first: () => { repos: core.Repo[]; accounts: string[] }) {
  const opening = indexedDB.open('repoatlas', 3);
  let failure: unknown;
  opening.onupgradeneeded = ({ oldVersion }) => {
    if (oldVersion < 2) opening.result.createObjectStore('dismissed');
    if (oldVersion < 3) opening.result.createObjectStore('notices', { keyPath: 'id' });
    if (oldVersion) return;
    try {
      const repos = opening.result.createObjectStore('repos', { keyPath: 'id' });
      const accounts = opening.result.createObjectStore('syncAccounts');
      opening.result.createObjectStore('missing');
      const contents = first();
      for (const repo of contents.repos) repos.put(repo);
      for (const account of contents.accounts) accounts.put(true, account);
    } catch (error) {
      failure = error;
      opening.transaction!.abort();
    }
  };
  // The browser reports only "aborted"; the reason above says what went wrong.
  const db = await result(opening).catch(error => {
    throw failure ?? error;
  });
  // Lets a later version upgrade the database while this tab is still open. Without it, that upgrade would wait for this tab to close.
  db.onversionchange = () => db.close();

  // Tells the other stores that something changed, not what: they read the current state themselves. A StorageEvent
  // cannot do this, because it only covers localStorage. The channel never delivers a message to its own sender.
  const channel = new BroadcastChannel('repoatlas');

  // A Map kept in the database: `missing` holds addresses that answered 404 and when, `accounts` the logins that sync automatically,
  // `dismissed` the introductions that the user closed.
  const keyed = <Value>(name: string, tell = false) => {
    const write = async (run: (records: IDBObjectStore) => void) => {
      const transaction = db.transaction(name, 'readwrite');
      run(transaction.objectStore(name));
      await committed(transaction);
      if (tell) channel.postMessage('changed');
    };
    return {
      get: (key: string): Promise<Value | undefined> => result(db.transaction(name).objectStore(name).get(key)),
      keys: async () => (await result(db.transaction(name).objectStore(name).getAllKeys())) as string[],
      set: (key: string, value: Value) => write(records => records.put(value, key)),
      delete: (key: string) => write(records => records.delete(key)),
    };
  };

  // A list kept in the database: the repositories, and the notifications. `update` is the only way to change one. Reading and
  // writing in one transaction means that no other tab or worker can save in between, so nobody overwrites anyone. `change`
  // returns the new list, with new objects for the entries it changes. It cannot wait for anything: the transaction would
  // close meanwhile. If it throws, nothing is saved. `clean` runs on what is new, and `check` on the whole list.
  const listed = <Item extends { id: string }>(
    name: string,
    clean = (item: Item) => item,
    check = (_items: Item[]) => {},
  ) => ({
    all: (): Promise<Item[]> => result(db.transaction(name).objectStore(name).getAll()),
    async update(change: (items: readonly Item[]) => Item[]): Promise<Item[]> {
      const transaction = db.transaction(name, 'readwrite');
      const done = committed(transaction);
      done.catch(() => {}); // Awaited below; when an earlier step fails, that error is the one to report.
      const records = transaction.objectStore(name);
      const before: Item[] = await result(records.getAll());
      let after: Item[];
      let changed = false;
      try {
        const left = new Map(before.map(item => [item.id, item]));
        after = change(before).map(item => (left.get(item.id) === item ? item : clean(item)));
        check(after);
        for (const item of after) {
          const old = left.get(item.id);
          left.delete(item.id);
          if (old === item || JSON.stringify(old) === JSON.stringify(item)) continue;
          records.put(item);
          changed = true;
        }
        for (const id of left.keys()) {
          records.delete(id);
          changed = true;
        }
      } catch (error) {
        transaction.abort();
        throw error;
      }
      await done;
      if (changed) channel.postMessage('changed');
      return after;
    },
  });

  return {
    ...listed<core.Repo>('repos', core.normalizeRepo, core.assertUnique),
    notices: listed<Notice>('notices'),
    // Runs after a change made anywhere else: another tab, or the worker.
    onChange(run: () => void) {
      channel.onmessage = run;
    },
    missing: keyed<number>('missing'),
    accounts: keyed<true>('syncAccounts', true),
    dismissed: keyed<true>('dismissed', true),
    // An open channel keeps a Node.js test running.
    close() {
      db.close();
      channel.close();
    },
  };
}
