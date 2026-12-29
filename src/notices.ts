// What the list of notifications contains. Pure and without imports: a build that has to go back to an older app still needs
// this file next to store.ts, because the database keeps what it describes.

// What a job was asked to do, which is also what a retry asks for. `ids` are repositories whose metrics are read.
export type Task =
  { job: 'sync'; account: string } | { job: 'refresh'; ids: string[] } | { job: 'import'; user: string };
export interface Notice {
  id: string;
  at: number;
  message: string;
  error: boolean;
  read: boolean;
  retry: Task | null;
}

// How a task ended. `ran` is missing when the message is about nothing that could fail again, and `message` is empty when there
// is nothing to say: that still ends an earlier failure. `retry` makes it a failure; `error` marks one that cannot be repeated.
export interface Outcome {
  ran?: Task;
  message: string;
  retry?: Task | null;
  error?: boolean;
}

// `id` is for a new entry. `current` turns the id of a repository into the one it has now, or undefined when it was removed.
export interface Place {
  id: string;
  now: number;
  max: number;
  current: (id: string) => string | undefined;
}

const unique = <Item>(items: Item[]) => [...new Set(items)];
const idsOf = (task: Task | null | undefined) => (task?.job === 'refresh' ? task.ids : []);
// Names of accounts are not case-sensitive.
const key = (task: Task) =>
  task.job === 'refresh' ? task.job : (task.job + ' ' + (task.job === 'sync' ? task.account : task.user)).toLowerCase();

export function newest(notices: readonly Notice[]): Notice[] {
  return [...notices].sort((a, b) => b.at - a.at);
}

// Adds how a task ended. A sync or an import takes the place of its own earlier failure. Repositories that were just read leave
// every failed refresh, and those that failed now join the one with the same message, so each is in one of them at most.
// It does not matter who started the task: a button, a retry or the timer.
export function record(
  notices: readonly Notice[],
  { ran, message, retry = null, error = !!retry }: Outcome,
  { id, now, max, current }: Place,
): Notice[] {
  const follow = <Kind extends Task | null | undefined>(task: Kind): Kind =>
    task?.job === 'refresh' ? { ...task, ids: unique(task.ids.flatMap(old => current(old) ?? [])) } : task;
  const again = follow(retry);
  const done = new Set(idsOf(follow(ran)));
  // Nothing is left to repeat when the user removed the repositories meanwhile, and nothing to tell either.
  const told = !!message && (again?.job !== 'refresh' || again.ids.length > 0);
  const before = notices.map(notice => ({ ...notice, retry: follow(notice.retry) }));
  const old = before.find(
    notice =>
      notice.retry &&
      ran &&
      key(notice.retry) === key(ran) &&
      (ran.job !== 'refresh' || (told && again && notice.message === message)),
  );
  const next = before.flatMap(notice => {
    if (notice === old) return [];
    if (notice.retry?.job !== 'refresh') return [notice];
    const ids = notice.retry.ids.filter(item => !done.has(item));
    return ids.length ? [{ ...notice, retry: { ...notice.retry, ids } }] : [];
  });
  if (told) {
    const known = idsOf(old?.retry);
    next.push({
      id: old?.id ?? id,
      // Later than all others, also when the clock was set back or two results arrive together.
      at: Math.max(now, ...notices.map(notice => notice.at + 1)),
      message,
      error,
      // A failure that goes on is no news.
      read: !!old?.read && old.message === message && idsOf(again).every(item => known.includes(item)),
      retry:
        again?.job === 'refresh'
          ? { ...again, ids: unique([...known.filter(item => !done.has(item)), ...again.ids]) }
          : again,
    });
  }
  return newest(next).slice(0, max);
}

// Marks one as read, or all of them.
export function markRead(notices: readonly Notice[], id?: string): Notice[] {
  return notices.map(notice =>
    notice.read || (id !== undefined && notice.id !== id) ? notice : { ...notice, read: true },
  );
}

// What several retries have to do: each sync and import once, and one refresh for all repositories. The syncs come first,
// because they can add, rename or lose repositories.
export function merge(tasks: readonly Task[]): Task[] {
  const once = new Map(tasks.filter(task => task.job !== 'refresh').map(task => [key(task), task]));
  const ids = unique(tasks.flatMap(idsOf));
  const all: Task[] = [...once.values(), ...(ids.length ? [{ job: 'refresh' as const, ids }] : [])];
  const order = ['sync', 'refresh', 'import'];
  return all.sort((a, b) => order.indexOf(a.job) - order.indexOf(b.job));
}
