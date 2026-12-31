import type { Request } from './background.ts';
import type { Progress } from './github.ts';
import { createJobs, type Answer, type Exclusive, type JobName, type Jobs } from './jobs.ts';
import { fail, guard, ok, type Failed, type Result } from './result.ts';
import { openStore, type Store } from './store.ts';

// Runs the jobs outside the page, so the page stays usable. scripts/build.ts embeds this file in it.

// The browser shares locks between all tabs and frees one when its worker ends, however that happens.
const exclusive: Exclusive = async <Value>(run: () => Promise<Result<Value>>): Promise<Result<Value>> => {
  if (!navigator.locks) return await run(); // Missing on plain http:// addresses other than localhost.
  return await navigator.locks.request(
    'repoatlas.sync',
    { ifAvailable: true },
    async (lock: Lock | null): Promise<Result<Value>> =>
      lock ? await run() : fail('busy', 'Another sync or refresh is still running.'),
  );
};

// The page has created the database before it starts this worker, so a missing one was deleted meanwhile.
const store: Promise<Result<Store>> = openStore(
  (): Failed => fail('storage', 'Browser storage was cleared. Reload the page.'),
);
const jobs: Promise<Result<Jobs>> = store.then(
  (opened: Result<Store>): Result<Jobs> =>
    opened.ok
      ? ok(createJobs(opened.value, fetch, exclusive, (progress: Progress): void => self.postMessage(progress)))
      : opened,
);

async function run<Name extends JobName>({ name, args }: Request<Name>): Promise<Answer<Name>> {
  const known: Result<Jobs> = await jobs;
  return known.ok ? await known.value[name](...args) : known;
}

// A mistake in a job must not leave its call without an answer, so guard() turns that into a failure, too.
self.onmessage = async ({ data, ports: [port] }: MessageEvent<Request>): Promise<void> => {
  port?.postMessage(await guard((): Promise<Answer<JobName>> => run(data)));
};
