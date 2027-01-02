import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackground, type Background, type Request, type WorkerLike } from '../src/background.ts';
import type { Progress } from '../src/github.ts';
import type { Answer, Calls, JobName } from '../src/jobs.ts';
import { fail, ok } from '../src/result.ts';
import { failsAs, present, repoId, unwrap } from './support.ts';

// Stands in for the browser's Worker. `reply` gets each request with the port for its answer.
interface Sent {
  name: JobName;
  args: Calls[JobName]['args'];
}
type Reply = (request: Sent, answer: (value: Answer<JobName>) => void) => void;
class FakeWorker extends EventTarget {
  terminated: boolean = false;
  onmessage: WorkerLike['onmessage'] = null;
  readonly #reply: Reply;
  constructor(reply: Reply) {
    super();
    this.#reply = reply;
  }
  postMessage<Name extends JobName>(request: Request<Name>, [port]: MessagePort[]): void {
    this.#reply(request, (value: Answer<JobName>): void => port?.postMessage(value));
  }
  terminate(): void {
    this.terminated = true;
  }
  fail(message?: string): void {
    this.dispatchEvent(Object.assign(new Event('error'), message === undefined ? {} : { message }));
  }
  report(data: Progress): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
}
interface Setup extends Background {
  workers: FakeWorker[];
  lost: string[];
  reports: Progress[];
}
function setup(reply: Reply): Setup {
  const workers: FakeWorker[] = [];
  const lost: string[] = [];
  const reports: Progress[] = [];
  return {
    ...createBackground(
      (): FakeWorker => {
        const worker: FakeWorker = new FakeWorker(reply);
        workers.push(worker);
        return worker;
      },
      (reason: string): number => lost.push(reason),
      (progress: Progress): number => reports.push(progress),
    ),
    workers,
    lost,
    reports,
  };
}

test('a call starts the worker once, passes its arguments and returns the answer that belongs to it', async (): Promise<void> => {
  const seen: Sent[] = [];
  const { call, stop, workers }: Setup = setup((request: Sent, answer: (value: Answer<JobName>) => void): void => {
    seen.push(request);
    // The first call is answered last.
    setTimeout(
      (): void => answer(ok(request.name === 'connect' ? 'example' : { warnings: [] })),
      request.name === 'connect' ? 20 : 0,
    );
  });
  assert.equal(workers.length, 0);
  assert.deepEqual(await Promise.all([call('connect', 'token', { ci: true }), call('refresh', repoId('gh-1'))]), [
    ok('example'),
    ok({ warnings: [] }),
  ]);
  assert.deepEqual(seen, [
    { name: 'connect', args: ['token', { ci: true }] },
    { name: 'refresh', args: ['gh-1'] },
  ]);
  assert.equal(workers.length, 1);
  stop('Done.');
});

test('a failure in the worker is the answer of the call', async (): Promise<void> => {
  const { call, lost }: Setup = setup((_request: Sent, answer: (value: Answer<JobName>) => void): void =>
    answer(fail('other', 'The GitHub token is invalid.')),
  );
  failsAs(await call('sync'), 'other', /^The GitHub token is invalid\.$/);
  assert.deepEqual(lost, []);
});

test('reports reach the page while a call is open and do not answer it', async (): Promise<void> => {
  const { call, workers, reports }: Setup = setup((_request: Sent, answer: (value: Answer<JobName>) => void): void => {
    present(workers[0]).report({ step: 'Reading metrics', done: 1, total: 2 });
    answer(ok('example'));
  });
  assert.equal(unwrap(await call('connect', 'token', {})), 'example');
  assert.deepEqual(reports, [{ step: 'Reading metrics', done: 1, total: 2 }]);
});

test('stopping ends open calls, and the next call starts a new worker', async (): Promise<void> => {
  const { call, stop, workers, lost }: Setup = setup(
    (request: Sent, answer: (value: Answer<JobName>) => void): void => {
      if (request.name === 'refresh') answer(ok({ warnings: [] }));
    },
  );
  const open: Promise<Answer<JobName>>[] = [call('sync'), call('refreshAll')];
  stop('The GitHub connection was closed.');
  for (const answer of await Promise.all(open)) failsAs(answer, 'disconnected', /^The GitHub connection was closed\.$/);
  assert.deepEqual([present(workers[0]).terminated, lost], [true, []]);
  await call('refresh', repoId('gh-1'));
  assert.deepEqual([workers.length, present(workers[1]).terminated], [2, false]);
});

test('a worker that crashes or is blocked ends open calls and reports the lost connection', async (): Promise<void> => {
  const { call, workers, lost }: Setup = setup((): void => {});
  const crashed: Promise<Answer<'sync'>> = call('sync');
  present(workers[0]).fail('out of memory');
  failsAs(await crashed, 'disconnected', /stopped the background worker \(out of memory\)/);
  // A blocked worker sends an event without a message.
  const blocked: Promise<Answer<'sync'>> = call('sync');
  present(workers[1]).fail();
  failsAs(await blocked, 'disconnected', /stopped the background worker\. /);
  assert.equal(lost.length, 2);
  assert.deepEqual(
    workers.map((worker: FakeWorker): boolean => worker.terminated),
    [true, true],
  );
});

test('a worker that cannot be created fails the call', async (): Promise<void> => {
  const { call }: Background = createBackground(
    (): never => {
      throw Error('Workers are not allowed.');
    },
    (): never => assert.fail('There was no connection to lose.'),
    (): void => {},
  );
  failsAs(await call('sync'), 'other', /Workers are not allowed/);
});

// Never called: the compiler must know every job, its arguments and its answer.
export const refused = async ({ call }: Background): Promise<number> => {
  // @ts-expect-error
  call('refresh', 5);
  // @ts-expect-error
  call('unknown');
  // @ts-expect-error
  const wrong: number = unwrap(await call('connect', 'token', {}));
  return wrong;
};
