import type { Progress, Report } from './github.ts';
import type { Answer, Calls, JobName } from './jobs.ts';
import { fail, guard, type Failed } from './result.ts';

// One call, as the worker gets it.
export type Request<Name extends JobName = JobName> = {
  [Key in Name]: { name: Key; args: Calls[Key]['args'] };
}[Name];

// The parts of the browser's Worker that are used here. src/worker.ts sends how far a job is.
export interface WorkerLike extends EventTarget {
  onmessage: ((event: MessageEvent<Progress>) => void) | null;
  postMessage<Name extends JobName>(request: Request<Name>, ports: MessagePort[]): void;
  terminate(): void;
}
export interface Background {
  call<Name extends JobName>(name: Name, ...args: Calls[Name]['args']): Promise<Answer<Name>>;
  stop(reason: string): void;
}

// The page's side of the worker: `call` runs one of the jobs there. The worker starts with the first call. `lost` is
// told when the worker stops by itself, because the GitHub token is gone with it. `report` hears how far a job is. A
// report can still arrive after the answer to its call, because the two take different ways.
export function createBackground(start: () => WorkerLike, lost: (reason: string) => void, report: Report): Background {
  let worker: WorkerLike | null = null;
  const open: Set<(failed: Failed) => void> = new Set();

  // Ends the worker at once, and with it its requests, its token and its lock. Whatever it was saving is saved
  // completely or not at all.
  function stop(reason: string): void {
    worker?.terminate();
    worker = null;
    for (const end of open) end(fail('disconnected', reason));
    open.clear();
  }

  function started(): WorkerLike {
    if (worker) return worker;
    const created: WorkerLike = start();
    created.onmessage = ({ data }: MessageEvent<Progress>): void => report(data);
    created.addEventListener('error', (event: Event): void => {
      event.preventDefault();
      // The event has no message when the browser refused to start the worker.
      const message: string = 'message' in event ? String(event.message) : '';
      const reason: string =
        'The browser stopped the background worker' +
        (message ? ' (' + message + ')' : '') +
        '. Connect to GitHub again.';
      stop(reason);
      lost(reason);
    });
    worker = created;
    return created;
  }

  const call = <Name extends JobName>(name: Name, ...args: Calls[Name]['args']): Promise<Answer<Name>> =>
    guard(
      (): Promise<Answer<Name>> =>
        new Promise<Answer<Name>>((resolve: (answer: Answer<Name>) => void): void => {
          const running: WorkerLike = started();
          // Each call has its own channel, so an answer cannot reach the wrong call.
          const { port1, port2 }: MessageChannel = new MessageChannel();
          const end = (answer: Answer<Name>): void => {
            open.delete(end);
            port1.close();
            resolve(answer);
          };
          open.add(end);
          port1.onmessage = ({ data }: MessageEvent<Answer<Name>>): void => end(data);
          const request: Request<Name> = { name, args };
          running.postMessage(request, [port2]);
        }),
    );

  return { call, stop };
}
