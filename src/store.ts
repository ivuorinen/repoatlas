import type { JsonObject, JsonValue } from 'type-fest';
import * as core from './core.ts';
import type { Notice, NoticeText, Task } from './notices.ts';
import { attempt, fail, ok, type Failed, type Result } from './result.ts';

// IndexedDB answers through events. These turn one request, and one whole transaction, into a promise. A failure of the
// browser, such as a full disk, is of the kind `storage`.
type Settle<Value> = (result: Result<Value>) => void;
const refused = (error: DOMException | null): Failed => fail('storage', error?.message || 'The change was cancelled.');
const answered = <Value>(request: IDBRequest<Value>): Promise<Result<Value>> =>
  new Promise<Result<Value>>((settle: Settle<Value>): void => {
    request.onsuccess = (): void => settle(ok(request.result));
    request.onerror = (): void => settle(refused(request.error));
  });
const committed = (transaction: IDBTransaction): Promise<Result<void>> =>
  new Promise<Result<void>>((settle: Settle<void>): void => {
    transaction.oncomplete = (): void => settle(ok(undefined));
    transaction.onabort = (): void => settle(refused(transaction.error));
  });
// The browser can also refuse a request at once, for example after another tab closed the database to upgrade it.
async function ask<Value>(run: () => IDBRequest<Value>): Promise<Result<Value>> {
  const request: Result<IDBRequest<Value>> = await attempt(run, 'storage');
  return request.ok ? await answered(request.value) : request;
}

// Versions before IndexedDB saved to localStorage. These two only read it: with the old data in place, such a version
// still works. null means that nothing was saved. Damaged data is a failure, so that it does not pass for an empty
// portfolio.
export function oldRepos(storage: Pick<Storage, 'getItem'>): Result<core.Portfolio | null> {
  const saved: string | null = storage.getItem('repoatlas.portfolio.v1');
  if (saved === null) return ok(null);
  const data: Result<JsonValue> = core.parseJson(saved);
  return data.ok ? core.Portfolio.parse(data.value) : data;
}
// The accounts are only a preference, so damaged ones count as none.
export function oldAccounts(storage: Pick<Storage, 'getItem'>): string[] {
  const data: Result<JsonValue> = core.parseJson(storage.getItem('repoatlas.sync.accounts.v1') ?? '[]');
  return data.ok ? core.textsOf(data.value).map((account: string): string => account.toLowerCase()) : [];
}

// A saved notification.
function parseTask(value: JsonValue | undefined): Task | null {
  if (!core.isObject(value)) return null;
  const { job, account, user, ids }: JsonObject = value;
  if (job === 'sync' && typeof account === 'string') return { job, account };
  if (job === 'import' && typeof user === 'string') return { job, user };
  return job === 'refresh' ? { job, ids: core.textsOf(ids).filter(core.isRepoId) } : null;
}
function parseNotice(value: JsonValue): Result<Notice> {
  if (!core.isObject(value)) return fail('invalid', 'Invalid notification.');
  const { id, at, message, error, read, retry }: core.Unchecked<Notice> = value;
  // Not every number is a time that a date can show.
  if (
    typeof id !== 'string' ||
    typeof at !== 'number' ||
    Number.isNaN(new Date(at).getTime()) ||
    typeof message !== 'string'
  )
    return fail('invalid', 'Invalid notification.');
  const task: Task | null = parseTask(retry);
  const base: NoticeText = { id, at, message, read: read === true };
  return ok(task ? { ...base, error: true, retry: task } : { ...base, error: error === true, retry: null });
}

// A Map kept in the database. `get` has only the addresses that answered 404, where one that cannot be read counts as
// not there.
export interface Keyed<Value> {
  get(key: string): Promise<Value | undefined>;
  keys(): Promise<Result<string[]>>;
  set(key: string, value: Value): Promise<Result<void>>;
  delete(key: string): Promise<Result<void>>;
}
// A list kept in the database, as a whole: the portfolio, or the notifications. `update` is the only way to change one.
// `replace` is for a backup: it writes a whole new list without looking at the saved one, so it also works when that is
// damaged.
export interface List<Whole> {
  all(): Promise<Result<Whole>>;
  update(change: (current: Whole) => Result<Whole>): Promise<Result<Whole>>;
  replace(next: Whole): Promise<Result<Whole>>;
}
export interface Store extends List<core.Portfolio> {
  notices: List<readonly Notice[]>;
  onChange(run: () => void): void;
  missing: Keyed<number>;
  accounts: Keyed<true>;
  dismissed: Keyed<true>;
  close(): void;
}
// How a list is saved: `parse` checks one saved entry, `data` gives what is saved of one, and `join` and `split` turn
// the entries into the whole list and back. A damaged entry fails the whole list, because leaving it out would look
// like a loss, and it may still be rescued. `optional` leaves it out instead, and in the database as it is.
interface Form<Item, Whole> {
  readonly optional: boolean;
  parse(saved: JsonValue): Result<Item>;
  data(item: Item): { readonly id: string };
  join(items: readonly Item[]): Result<Whole>;
  split(whole: Whole): readonly Item[];
}
const portfolioForm: Form<core.Repository, core.Portfolio> = {
  optional: false,
  parse: core.Repository.parse,
  data: ({ data }: core.Repository): core.Repo => data,
  join: core.Portfolio.of,
  split: ({ repositories }: core.Portfolio): readonly core.Repository[] => repositories,
};
// One notification that cannot be read must not keep the app from recording the next.
const noticesForm: Form<Notice, readonly Notice[]> = {
  optional: true,
  parse: parseNotice,
  data: (notice: Notice): Notice => notice,
  join: ok,
  split: (notices: readonly Notice[]): readonly Notice[] => notices,
};
// An entry of a list, its id and the text it is saved as.
interface Entry<Item> {
  id: string;
  text: string;
  item: Item;
}
// What a new database starts with.
export interface Contents {
  portfolio: core.Portfolio;
  accounts: string[];
}

// Everything saved in this browser. The page, every other tab and the worker each open their own store on the same
// database. `first` supplies the contents of a new database. It runs inside the transaction that creates it, so once or
// not at all, even when two tabs start together. If it fails, no database is created and the next start tries again.
// Version 2 added `dismissed`, version 3 `notices`. A build that asks for an older version cannot open the database any
// more, so never lower the number.
export async function openStore(first: () => Result<Contents>): Promise<Result<Store>> {
  // The browser reports only "aborted" then; this says what went wrong.
  const reasons: Failed[] = [];
  const opened: Result<IDBDatabase> = await ask((): IDBOpenDBRequest => {
    const opening: IDBOpenDBRequest = indexedDB.open('repoatlas', 3);
    opening.onupgradeneeded = ({ oldVersion }: IDBVersionChangeEvent): void => {
      if (oldVersion < 2) opening.result.createObjectStore('dismissed');
      if (oldVersion < 3) opening.result.createObjectStore('notices', { keyPath: 'id' });
      if (oldVersion) return;
      const repos: IDBObjectStore = opening.result.createObjectStore('repos', { keyPath: 'id' });
      const accounts: IDBObjectStore = opening.result.createObjectStore('syncAccounts');
      opening.result.createObjectStore('missing');
      const contents: Result<Contents> = first();
      if (!contents.ok) {
        reasons.push(contents);
        opening.transaction?.abort();
        return;
      }
      for (const repo of contents.value.portfolio.data) repos.put(repo);
      for (const account of contents.value.accounts) accounts.put(true, account);
    };
    return opening;
  });
  if (!opened.ok) return reasons[0] ?? opened;
  const db: IDBDatabase = opened.value;
  // Lets a later version upgrade the database while this tab is still open. Without it, that upgrade would wait for
  // this tab to close.
  db.onversionchange = (): void => db.close();

  // Tells the other stores that something changed, not what: they read the current state themselves. A StorageEvent
  // cannot do this, because it only covers localStorage. The channel never delivers a message to its own sender.
  const channel: BroadcastChannel = new BroadcastChannel('repoatlas');

  // A Map kept in the database: `missing` holds addresses that answered 404 and when, `accounts` the logins that sync
  // automatically, `dismissed` the introductions that the user closed. `check` gives a saved value its type.
  const keyed = <Value>(
    name: string,
    check: (value: JsonValue | undefined) => Value | undefined,
    tell: boolean = false,
  ): Keyed<Value> => {
    const write = async (run: (records: IDBObjectStore) => void): Promise<Result<void>> => {
      const begun: Result<IDBTransaction> = await attempt((): IDBTransaction => {
        const transaction: IDBTransaction = db.transaction(name, 'readwrite');
        run(transaction.objectStore(name));
        return transaction;
      }, 'storage');
      const saved: Result<void> = begun.ok ? await committed(begun.value) : begun;
      if (saved.ok && tell) channel.postMessage('changed');
      return saved;
    };
    return {
      async get(key: string): Promise<Value | undefined> {
        const saved: Result<JsonValue | undefined> = await ask(
          (): IDBRequest<JsonValue | undefined> => db.transaction(name).objectStore(name).get(key),
        );
        return saved.ok ? check(saved.value) : undefined;
      },
      async keys(): Promise<Result<string[]>> {
        const saved: Result<IDBValidKey[]> = await ask(
          (): IDBRequest<IDBValidKey[]> => db.transaction(name).objectStore(name).getAllKeys(),
        );
        return saved.ok ? ok(saved.value.map(String)) : saved;
      },
      set: (key: string, value: Value): Promise<Result<void>> =>
        write((records: IDBObjectStore): IDBRequest<IDBValidKey> => records.put(value, key)),
      delete: (key: string): Promise<Result<void>> =>
        write((records: IDBObjectStore): IDBRequest<undefined> => records.delete(key)),
    };
  };

  // Reading and writing in one transaction means that no other tab or worker can save in between, so nobody overwrites
  // anyone. `change` returns the new list, with new objects for the entries it changes, or a failure. It cannot wait
  // for anything: the transaction would close meanwhile. Everything is worked out before the first write, so a failure
  // saves nothing.
  const listed = <Item, Whole>(name: string, form: Form<Item, Whole>): List<Whole> => {
    // The entries as last read or written. One whose text is still the same keeps its object and is not checked again,
    // so a different object means a real change.
    let known: Map<string, Entry<Item>> = new Map();
    const remember = (entries: Entry<Item>[]): Item[] => {
      known = new Map(entries.map((entry: Entry<Item>): [string, Entry<Item>] => [entry.id, entry]));
      return entries.map(({ item }: Entry<Item>): Item => item);
    };
    const entryOf = (item: Item): Entry<Item> => {
      const data: { readonly id: string } = form.data(item);
      return { id: data.id, text: JSON.stringify(data), item };
    };
    function readEntry(value: JsonValue): Result<Entry<Item>> {
      if (!core.isObject(value) || typeof value.id !== 'string')
        return fail('damaged', 'A saved entry has no valid id.');
      const id: string = value.id;
      const text: string = JSON.stringify(value);
      const old: Entry<Item> | undefined = known.get(id);
      if (old?.text === text) return ok(old);
      const item: Result<Item> = form.parse(value);
      return item.ok
        ? ok({ id, text, item: item.value })
        : fail('damaged', 'The saved entry ' + id + ' is damaged. ' + item.failure.message);
    }
    function read(saved: JsonValue[]): Result<Whole> {
      const entries: Entry<Item>[] = [];
      for (const value of saved) {
        const entry: Result<Entry<Item>> = readEntry(value);
        if (entry.ok) entries.push(entry.value);
        else if (!form.optional) return entry;
      }
      const whole: Result<Whole> = form.join(remember(entries));
      return whole.ok ? whole : fail('damaged', 'The saved list is damaged. ' + whole.failure.message);
    }
    const begin = (): Promise<Result<IDBTransaction>> =>
      attempt((): IDBTransaction => db.transaction(name, 'readwrite'), 'storage');
    // Makes all changes of `run`, or none when one of them is refused, and waits until they are saved.
    async function finish(transaction: IDBTransaction, run: () => void): Promise<Result<void>> {
      const done: Promise<Result<void>> = committed(transaction);
      const written: Result<void> = await attempt(run, 'storage');
      if (!written.ok) transaction.abort();
      const saved: Result<void> = await done;
      return written.ok ? saved : written;
    }
    return {
      async all(): Promise<Result<Whole>> {
        const saved: Result<JsonValue[]> = await ask(
          (): IDBRequest<JsonValue[]> => db.transaction(name).objectStore(name).getAll(),
        );
        return saved.ok ? read(saved.value) : saved;
      },
      async update(change: (current: Whole) => Result<Whole>): Promise<Result<Whole>> {
        const begun: Result<IDBTransaction> = await begin();
        if (!begun.ok) return begun;
        const records: IDBObjectStore = begun.value.objectStore(name);
        const saved: Result<JsonValue[]> = await answered(records.getAll());
        const before: Result<Whole> = saved.ok ? read(saved.value) : saved;
        if (!before.ok) return before;
        const left: Map<string, Entry<Item>> = new Map(known);
        const after: Result<Whole> = change(before.value);
        if (!after.ok) return after;
        const changed: Item[] = [];
        const entries: Entry<Item>[] = form.split(after.value).map((item: Item): Entry<Item> => {
          const { id }: { readonly id: string } = form.data(item);
          const old: Entry<Item> | undefined = left.get(id);
          left.delete(id);
          if (old?.item === item) return old;
          const entry: Entry<Item> = entryOf(item);
          if (old?.text === entry.text) return old;
          changed.push(item);
          return entry;
        });
        const written: Result<void> = await finish(begun.value, (): void => {
          for (const item of changed) records.put(form.data(item));
          for (const id of left.keys()) records.delete(id);
        });
        if (!written.ok) return written;
        if (changed.length || left.size) channel.postMessage('changed');
        return form.join(remember(entries));
      },
      async replace(next: Whole): Promise<Result<Whole>> {
        const begun: Result<IDBTransaction> = await begin();
        if (!begun.ok) return begun;
        const records: IDBObjectStore = begun.value.objectStore(name);
        const entries: Entry<Item>[] = form.split(next).map(entryOf);
        const written: Result<void> = await finish(begun.value, (): void => {
          records.clear();
          for (const { item } of entries) records.put(form.data(item));
        });
        if (!written.ok) return written;
        channel.postMessage('changed');
        remember(entries);
        return ok(next);
      },
    };
  };

  const mark = (value: JsonValue | undefined): true | undefined => (value === true ? value : undefined);
  return ok({
    ...listed('repos', portfolioForm),
    notices: listed('notices', noticesForm),
    // Runs after a change made anywhere else: another tab, or the worker.
    onChange(run: () => void): void {
      channel.onmessage = run;
    },
    missing: keyed<number>('missing', (at: JsonValue | undefined): number | undefined =>
      typeof at === 'number' ? at : undefined,
    ),
    accounts: keyed<true>('syncAccounts', mark, true),
    dismissed: keyed<true>('dismissed', mark, true),
    // An open channel keeps a Node.js test running.
    close(): void {
      db.close();
      channel.close();
    },
  });
}
