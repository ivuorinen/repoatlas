import type { Progress, Report } from './github.ts';
import type { Jobs } from './jobs.ts';

type Name = keyof Jobs;
export type Request = { [Key in Name]: { name: Key; args: Parameters<Jobs[Key]> } }[Name];
export type Answer = { value: unknown } | { error: string };
// What the worker answers when another tab holds the lock. The page tells it apart from a failure by this text.
export const busy = 'Another sync or refresh is still running.';

// The page's side of the worker: `call` runs one of the jobs there. The worker starts with the first call.
// `lost` is told when the worker stops by itself, because the GitHub token is gone with it. `report` hears how far a job is.
// A report can still arrive after the answer to its call, because the two take different ways.
export function createBackground(start: () => Worker, lost: (reason: string) => void, report: Report) {
  let worker: Worker | null = null;
  const open = new Set<(error: Error) => void>();

  // Ends the worker at once, and with it its requests, its token and its lock. Whatever it was saving is saved completely
  // or not at all.
  function stop(reason: string) {
    worker?.terminate();
    worker = null;
    for (const fail of open) fail(Error(reason));
    open.clear();
  }

  function call<Key extends Name>(name: Key, ...args: Parameters<Jobs[Key]>) {
    return new Promise<Awaited<ReturnType<Jobs[Key]>>>((resolve, reject) => {
      if (!worker) {
        worker = start();
        worker.onmessage = ({ data }: MessageEvent<Progress>) => report(data);
        worker.onerror = event => {
          event.preventDefault();
          // The event has no message when the browser refused to start the worker.
          const reason =
            'The browser stopped the background worker' +
            (event.message ? ' (' + event.message + ')' : '') +
            '. Connect to GitHub again.';
          stop(reason);
          lost(reason);
        };
      }
      // Each call has its own channel, so an answer cannot reach the wrong call.
      const { port1, port2 } = new MessageChannel();
      const fail = (error: Error) => {
        port1.close();
        reject(error);
      };
      open.add(fail);
      port1.onmessage = ({ data }: MessageEvent<Answer>) => {
        open.delete(fail);
        if ('error' in data) return fail(Error(data.error));
        port1.close();
        resolve(data.value as Awaited<ReturnType<Jobs[Key]>>);
      };
      worker.postMessage({ name, args }, [port2]);
    });
  }

  return { call, stop };
}
