import { busy, type Answer, type Request } from './background.ts';
import { createJobs, type Exclusive, type Jobs } from './jobs.ts';
import { openStore, type Store } from './store.ts';
import type { Progress } from './github.ts';

// Runs the jobs outside the page, so the page stays usable. scripts/build.ts embeds this file in it.

// The browser shares locks between all tabs and frees one when its worker ends, however that happens.
const exclusive: Exclusive = async <Result>(run: () => Promise<Result>): Promise<Result> => {
  if (!navigator.locks) return await run(); // Missing on plain http:// addresses other than localhost.
  return await navigator.locks.request(
    'repoatlas.sync',
    { ifAvailable: true },
    async (lock: Lock | null): Promise<Result> => {
      if (!lock) throw Error(busy);
      return await run();
    },
  );
};

// The page has created the database before it starts this worker, so a missing one was deleted meanwhile.
const jobs: Promise<Jobs> = openStore((): never => {
  throw Error('Browser storage was cleared. Reload the page.');
}).then(
  (store: Store): Jobs => createJobs(store, fetch, exclusive, (progress: Progress): void => self.postMessage(progress)),
);
jobs.catch((): void => {}); // Each call below reports it.

self.onmessage = async ({ data: { name, args }, ports: [port] }: MessageEvent<Request>): Promise<void> => {
  let answer: Answer;
  try {
    const run: (...args: unknown[]) => Promise<unknown> = (await jobs)[name] as (
      ...args: unknown[]
    ) => Promise<unknown>;
    answer = { value: await run(...args) };
  } catch (error) {
    answer = { error: (error as Error).message || 'The request failed.' };
  }
  port!.postMessage(answer);
};
