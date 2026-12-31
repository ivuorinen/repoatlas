import type { Progress, Report } from './github.ts';
import type { Jobs } from './jobs.ts';

type Name = keyof Jobs;
export type Request = { [Key in Name]: { name: Key; args: Parameters<Jobs[Key]> } }[Name];
export type Answer = { value: unknown } | { error: string };
// What the worker answers when another tab holds the lock. The page tells it apart from a failure by this text.
export const busy: string = 'Another sync or refresh is still running.';

export type Result<Key extends Name> = Awaited<ReturnType<Jobs[Key]>>;
export interface Background {
  call<Key extends Name>(name: Key, ...args: Parameters<Jobs[Key]>): Promise<Result<Key>>;
  stop(reason: string): void;
}

// The page's side of the worker: `call` runs one of the jobs there. The worker starts with the first call.
// `lost` is told when the worker stops by itself, because the GitHub token is gone with it. `report` hears how far a job is.
// A report can still arrive after the answer to its call, because the two take different ways.
export function createBackground(start: () => Worker, lost: (reason: string) => void, report: Report): Background {
  let worker: Worker | null = null;
  const open: Set<(error: Error) => void> = new Set();

  // Ends the worker at once, and with it its requests, its token and its lock. Whatever it was saving is saved completely
  // or not at all.
  function stop(reason: string): void {
    worker?.terminate();
    worker = null;
    for (const fail of open) fail(Error(reason));
    open.clear();
  }

  function call<Key extends Name>(name: Key, ...args: Parameters<Jobs[Key]>): Promise<Result<Key>> {
    return new Promise<Result<Key>>((resolve: (value: Result<Key>) => void, reject: (reason: Error) => void): void => {
      if (!worker) {
        worker = start();
        worker.onmessage = ({ data }: MessageEvent<Progress>): void => report(data);
        worker.onerror = (event: ErrorEvent): void => {
          event.preventDefault();
          // The event has no message when the browser refused to start the worker.
          const reason: string =
            'The browser stopped the background worker' +
            (event.message ? ' (' + event.message + ')' : '') +
            '. Connect to GitHub again.';
          stop(reason);
          lost(reason);
        };
      }
      // Each call has its own channel, so an answer cannot reach the wrong call.
      const { port1, port2 }: MessageChannel = new MessageChannel();
      const fail = (error: Error): void => {
        port1.close();
        reject(error);
      };
      open.add(fail);
      port1.onmessage = ({ data }: MessageEvent<Answer>): void => {
        open.delete(fail);
        if ('error' in data) {
          fail(Error(data.error));
          return;
        }
        port1.close();
        resolve(data.value as Result<Key>);
      };
      worker.postMessage({ name, args }, [port2]);
    });
  }

  return { call, stop };
}
