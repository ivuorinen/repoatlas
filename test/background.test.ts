import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackground, type Answer, type Request } from '../src/background.ts';
import type { Progress } from '../src/github.ts';

// Stands in for the browser's Worker. `reply` gets each request with the port for its answer.
function setup(reply: (request: Request, answer: (value: Answer) => void) => void) {
  const workers: { terminated: boolean; fail: (message?: string) => void; report: (progress: Progress) => void }[] = [];
  const lost: string[] = [];
  const reports: Progress[] = [];
  const start = () => {
    const worker = {
      terminated: false,
      onerror: null as ((event: object) => void) | null,
      onmessage: null as ((event: object) => void) | null,
      postMessage(request: Request, [port]: [MessagePort]) {
        reply(request, value => {
          port.postMessage(value);
        });
      },
      terminate() {
        worker.terminated = true;
      },
      fail(message?: string) {
        worker.onerror!({ message, preventDefault() {} });
      },
      report(data: Progress) {
        worker.onmessage!({ data });
      },
    };
    workers.push(worker);
    return worker as unknown as Worker;
  };
  return {
    ...createBackground(
      start,
      reason => lost.push(reason),
      progress => reports.push(progress),
    ),
    workers,
    lost,
    reports,
  };
}

test('a call starts the worker once, passes its arguments and returns the answer that belongs to it', async () => {
  const seen: Request[] = [];
  const { call, stop, workers } = setup((request, answer) => {
    seen.push(request);
    // The first call is answered last.
    setTimeout(
      () => answer({ value: request.name === 'connect' ? 'example' : { ok: true, warnings: [] } }),
      request.name === 'connect' ? 20 : 0,
    );
  });
  assert.equal(workers.length, 0);
  assert.deepEqual(await Promise.all([call('connect', 'token', { ci: true }), call('refresh', 'gh-1')]), [
    'example',
    { ok: true, warnings: [] },
  ]);
  assert.deepEqual(seen, [
    { name: 'connect', args: ['token', { ci: true }] },
    { name: 'refresh', args: ['gh-1'] },
  ]);
  assert.equal(workers.length, 1);
  stop('Done.');
});

test('an error in the worker becomes an error of the call', async () => {
  const { call, lost } = setup((_request, answer) => answer({ error: 'The GitHub token is invalid.' }));
  await assert.rejects(call('sync'), { message: 'The GitHub token is invalid.' });
  assert.deepEqual(lost, []);
});

test('reports reach the page while a call is open and do not answer it', async () => {
  const { call, workers, reports } = setup((_request, answer) => {
    workers[0]!.report({ step: 'Reading metrics', done: 1, total: 2 });
    answer({ value: 'done' });
  });
  assert.equal(await call('sync'), 'done');
  assert.deepEqual(reports, [{ step: 'Reading metrics', done: 1, total: 2 }]);
});

test('stopping ends open calls, and the next call starts a new worker', async () => {
  const { call, stop, workers, lost } = setup((request, answer) => {
    if (request.name === 'refresh') answer({ value: { ok: true, warnings: [] } });
  });
  const open = [call('sync'), call('refreshAll')];
  stop('The GitHub connection was closed.');
  for (const waiting of open) await assert.rejects(waiting, { message: 'The GitHub connection was closed.' });
  assert.deepEqual([workers[0]!.terminated, lost], [true, []]);
  await call('refresh', 'gh-1');
  assert.deepEqual([workers.length, workers[1]!.terminated], [2, false]);
});

test('a worker that crashes or is blocked ends open calls and reports the lost connection', async () => {
  const { call, workers, lost } = setup(() => {});
  const crashed = call('sync');
  workers[0]!.fail('out of memory');
  await assert.rejects(crashed, /stopped the background worker \(out of memory\)/);
  // A blocked worker sends an event without a message.
  const blocked = call('sync');
  workers[1]!.fail();
  await assert.rejects(blocked, /stopped the background worker\. /);
  assert.equal(lost.length, 2);
  assert.deepEqual(
    workers.map(worker => worker.terminated),
    [true, true],
  );
});

test('a worker that cannot be created fails the call', async () => {
  const { call } = createBackground(
    () => {
      throw Error('Workers are not allowed.');
    },
    () => assert.fail('There was no connection to lose.'),
    () => {},
  );
  await assert.rejects(call('sync'), /Workers are not allowed/);
});

// Never called: the compiler must know every job, its arguments and its answer.
export const refused = async ({ call }: ReturnType<typeof createBackground>) => {
  // @ts-expect-error
  call('refresh', 5);
  // @ts-expect-error
  call('unknown');
  // @ts-expect-error
  const wrong: number = await call('connect', 'token', {});
  return wrong;
};
