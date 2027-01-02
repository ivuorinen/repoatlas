// How something ends that can fail for a reason outside the program, such as no network, no permission or damaged data.
// The type of a function then says that it can fail, and the compiler refuses the value until the code has looked. Only
// mistakes in the program throw. Plain objects, because the worker sends them to the page: a class or an Error would
// lose its type on the way.
// `storage` is what the browser refuses, such as a full disk. `damaged` is what it saved, but nobody can read any more.
export type FailureKind = 'busy' | 'disconnected' | 'missing' | 'invalid' | 'storage' | 'damaged' | 'other';
export type Failure =
  | { kind: FailureKind; message: string }
  // Too many requests. `until` is when they are allowed again, in milliseconds, or null when the answer did not say.
  | { kind: 'limited'; by: 'GitHub' | 'registry'; message: string; until: number | null }
  // The permission that the token lacks.
  | { kind: 'refused'; message: string; permission: string };
export type Done<Value> = { ok: true; value: Value };
export type Failed = { ok: false; failure: Failure };
export type Result<Value> = Done<Value> | Failed;

export const ok = <Value>(value: Value): Done<Value> => ({ ok: true, value });
export const fail = (kind: FailureKind, message: string): Failed => ({ ok: false, failure: { kind, message } });

// The only place that catches an error to look at it, because its type is never known: anything can be thrown. For what
// the browser throws, such as a failed request or an answer that is no JSON, and as the last resort of the worker.
export async function attempt<Value>(
  run: () => Value | Promise<Value>,
  kind: FailureKind = 'other',
  message: string = '',
): Promise<Result<Value>> {
  try {
    return ok(await run());
    // biome-ignore lint/plugin/types: this is attempt().
  } catch (error) {
    return fail(kind, message || (error instanceof Error && error.message) || 'Request failed.');
  }
}

// The same for something that returns a result itself.
export async function guard<Value>(run: () => Result<Value> | Promise<Result<Value>>): Promise<Result<Value>> {
  const tried: Result<Result<Value>> = await attempt(run);
  return tried.ok ? tried.value : tried;
}
