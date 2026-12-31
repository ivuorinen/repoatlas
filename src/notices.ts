import type { RepoId } from './core.ts';

// What the list of notifications contains. Pure, and it imports types only: a build that has to go back to an older app still
// needs this file next to store.ts, because the database keeps what it describes.

// What a job was asked to do, which is also what a retry asks for. `ids` are repositories whose metrics are read.
export interface SyncTask {
  job: 'sync';
  account: string;
}
export interface RefreshTask {
  job: 'refresh';
  ids: readonly RepoId[];
}
export interface ImportTask {
  job: 'import';
  user: string;
}
export type Task = SyncTask | RefreshTask | ImportTask;
export interface NoticeText {
  id: string;
  at: number;
  message: string;
  read: boolean;
}
// What can be tried again has failed. A failure without a retry cannot be repeated.
type Ending = { error: true; retry: Task } | { error: boolean; retry: null };
export type Notice = Readonly<NoticeText & Ending>;

// How a task ended. `ran` is missing when the message is about nothing that could fail again, and `message` is empty
// when there is nothing to say: that still ends an earlier failure. `retry` makes it a failure; `error` marks one that
// cannot be repeated.
export type Told = { retry: Task; error?: never } | { retry?: null; error?: boolean };
export type Outcome = Told & { ran?: Task | null; message: string };

// `id` is for a new entry. `current` turns the id of a repository into the one it has now, or undefined when it was
// removed.
export interface Place {
  id: string;
  now: number;
  max: number;
  current: (id: RepoId) => RepoId | undefined;
}

const unique = <Item>(items: Item[]): Item[] => [...new Set(items)];
const idsOf = (task: Task | null | undefined): readonly RepoId[] => (task?.job === 'refresh' ? task.ids : []);
// Names of accounts are not case-sensitive.
const key = (task: Task): string =>
  task.job === 'refresh' ? task.job : (task.job + ' ' + (task.job === 'sync' ? task.account : task.user)).toLowerCase();

export function newest(notices: readonly Notice[]): Notice[] {
  return [...notices].sort((a: Notice, b: Notice): number => b.at - a.at);
}

// Adds how a task ended. A sync or an import takes the place of its own earlier failure. Repositories that were just
// read leave every failed refresh, and those that failed now join the one with the same message, so each is in one of
// them at most. It does not matter who started the task: a button, a retry or the timer.
export function record(notices: readonly Notice[], outcome: Outcome, { id, now, max, current }: Place): Notice[] {
  const { ran, message }: Outcome = outcome;
  const follow = (task: Task): Task =>
    task.job === 'refresh'
      ? { ...task, ids: unique(task.ids.flatMap((old: RepoId): RepoId | never[] => current(old) ?? [])) }
      : task;
  const again: Task | null = outcome.retry ? follow(outcome.retry) : null;
  const done: Set<RepoId> = new Set(ran ? idsOf(follow(ran)) : []);
  // Nothing is left to repeat when the user removed the repositories meanwhile, and nothing to tell either.
  const told: boolean = !!message && (again?.job !== 'refresh' || again.ids.length > 0);
  const before: Notice[] = notices.map(
    (notice: Notice): Notice => (notice.retry ? { ...notice, retry: follow(notice.retry) } : notice),
  );
  const old: Notice | undefined = before.find(
    ({ retry, message: said }: Notice): boolean =>
      !!retry && !!ran && key(retry) === key(ran) && (ran.job !== 'refresh' || (told && !!again && said === message)),
  );
  const next: Notice[] = before.flatMap((notice: Notice): Notice[] => {
    if (notice === old) return [];
    if (notice.retry?.job !== 'refresh') return [notice];
    const ids: RepoId[] = notice.retry.ids.filter((item: RepoId): boolean => !done.has(item));
    return ids.length ? [{ ...notice, error: true, retry: { ...notice.retry, ids } }] : [];
  });
  if (told) {
    const known: readonly RepoId[] = idsOf(old?.retry);
    const text: NoticeText = {
      id: old?.id ?? id,
      // Later than all others, also when the clock was set back or two results arrive together.
      at: Math.max(now, ...notices.map((notice: Notice): number => notice.at + 1)),
      message,
      // A failure that goes on is no news.
      read:
        !!old?.read && old.message === message && idsOf(again).every((item: RepoId): boolean => known.includes(item)),
    };
    const left: RepoId[] = known.filter((item: RepoId): boolean => !done.has(item));
    if (again)
      next.push({
        ...text,
        error: true,
        retry: again.job === 'refresh' ? { ...again, ids: unique([...left, ...again.ids]) } : again,
      });
    else next.push({ ...text, error: !outcome.retry && !!outcome.error, retry: null });
  }
  return newest(next).slice(0, max);
}

// Marks one as read, or all of them.
export function markRead(notices: readonly Notice[], id?: string): Notice[] {
  return notices.map(
    (notice: Notice): Notice =>
      notice.read || (id !== undefined && notice.id !== id) ? notice : { ...notice, read: true },
  );
}

// What several retries have to do: each sync and import once, and one refresh for all repositories. The syncs come
// first, because they can add, rename or lose repositories.
export function merge(tasks: readonly Task[]): Task[] {
  const once: Map<string, SyncTask | ImportTask> = new Map(
    tasks
      .filter((task: Task): task is SyncTask | ImportTask => task.job !== 'refresh')
      .map((task: SyncTask | ImportTask): [string, SyncTask | ImportTask] => [key(task), task]),
  );
  const ids: RepoId[] = unique(tasks.flatMap(idsOf));
  const all: Task[] = [...once.values(), ...(ids.length ? [{ job: 'refresh' as const, ids }] : [])];
  const order: Task['job'][] = ['sync', 'refresh', 'import'];
  return all.sort((a: Task, b: Task): number => order.indexOf(a.job) - order.indexOf(b.job));
}
