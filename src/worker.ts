import { busy, type Answer, type Request } from './background.ts';
import { createJobs, type Exclusive } from './jobs.ts';
import { openStore } from './store.ts';

// Runs the jobs outside the page, so the page stays usable. scripts/build.ts embeds this file in it.

// The browser shares locks between all tabs and frees one when its worker ends, however that happens.
const exclusive: Exclusive = async run => {
  if (!navigator.locks) return await run(); // Missing on plain http:// addresses other than localhost.
  return await navigator.locks.request('repoatlas.sync', { ifAvailable: true }, async lock => {
    if (!lock) throw Error(busy);
    return await run();
  });
};

// The page has created the database before it starts this worker, so a missing one was deleted meanwhile.
const jobs = openStore(() => {
  throw Error('Browser storage was cleared. Reload the page.');
}).then(store => createJobs(store, fetch, exclusive, progress => self.postMessage(progress)));
jobs.catch(() => {}); // Each call below reports it.

self.onmessage = async ({ data: { name, args }, ports: [port] }: MessageEvent<Request>) => {
  let answer: Answer;
  try {
    const run = (await jobs)[name] as (...args: unknown[]) => Promise<unknown>;
    answer = { value: await run(...args) };
  } catch (error) {
    answer = { error: (error as Error).message || 'The request failed.' };
  }
  port!.postMessage(answer);
};
