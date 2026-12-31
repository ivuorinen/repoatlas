import * as core from './core.ts';
import {
  createClient,
  decide,
  type BatchResult,
  type GitHubClient,
  type ImportResult,
  type OpenedKind,
  type Refreshed,
  type RefreshOptions,
  type Report,
  type SyncResult,
} from './github.ts';
import { createRegistries, type History } from './registries.ts';
import { fail, ok, type Failed, type Result } from './result.ts';
import type { Store } from './store.ts';

// Runs a job unless another one is running, in this tab or any other; then it is `busy`.
export type Exclusive = <Value>(run: () => Promise<Result<Value>>) => Promise<Result<Value>>;
// The answer to a refresh of one repository: what could not be read, and why.
export interface RefreshResult {
  warnings: string[];
}
export interface RefreshAllResult extends BatchResult {
  total: number;
}
// What each job is given and what it answers. The page calls them by name, through the worker.
export interface Calls {
  connect: { args: [newToken: string, newOptions: RefreshOptions]; answer: string };
  sync: { args: []; answer: SyncResult };
  importPublic: { args: [username: string]; answer: ImportResult };
  refresh: { args: [id: core.RepoId]; answer: RefreshResult };
  history: { args: [registry: core.PackageRegistry, packageName: core.PackageName]; answer: History | null };
  opened: { args: [id: core.RepoId, kind: OpenedKind]; answer: core.OpenedWork };
  refreshAll: { args: [ids?: readonly core.RepoId[]]; answer: RefreshAllResult };
}
export type JobName = keyof Calls;
export type Answer<Name extends JobName> = Result<Calls[Name]['answer']>;
export type Jobs = { [Name in JobName]: (...args: Calls[Name]['args']) => Promise<Answer<Name>> };

// A token that GitHub accepted, whose it is, and what may be read with it.
export interface Access {
  token: string;
  login: string;
  options: RefreshOptions;
}

const removed: Failed = fail('missing', 'This repository is no longer in the portfolio.');

// Everything that sends requests. The token exists only in here: it is never returned, saved or part of a message.
// Results go to the store, which tells the open pages, so the answers below only sum up what happened, except for
// `history` and `opened`. `report` hears how far a sync or a full refresh is.
export function createJobs(store: Store, fetcher: typeof fetch, exclusive: Exclusive, report: Report): Jobs {
  let access: Access | null = null;
  const disconnected: Failed = fail('disconnected', 'Connect a GitHub token first.');
  const client = (token: string): GitHubClient => createClient(token, fetcher, store.missing, report);

  return {
    // Without a new token, only the options change. When GitHub refuses the token, the previous connection stays as it
    // was.
    async connect(newToken: string, options: RefreshOptions): Promise<Result<string>> {
      const token: string = newToken || (access?.token ?? '');
      if (!token) return disconnected;
      const user: Result<string> = await client(token).verify();
      if (user.ok) access = { token, login: user.value, options };
      return user;
    },

    sync: (): Promise<Result<SyncResult>> =>
      exclusive(async (): Promise<Result<SyncResult>> => {
        if (!access) return disconnected;
        const { token, login, options }: Access = access;
        return await client(token).syncOwned(store, login, options);
      }),

    // The public repositories of anyone. Never uses the token.
    importPublic: (username: string): Promise<Result<ImportResult>> =>
      exclusive(
        async (): Promise<Result<ImportResult>> =>
          await createClient('', fetcher, store.missing, report).importPublic(store, username),
      ),

    // One repository, because the user asked for it: also looks again for a package that was missing before.
    async refresh(id: core.RepoId): Promise<Result<RefreshResult>> {
      if (!access) return disconnected;
      const { token, options }: Access = access;
      const saved: Result<core.Portfolio> = await store.all();
      if (!saved.ok) return saved;
      const repo: core.Repo | undefined = saved.value.find(id)?.data;
      if (!repo) return removed;
      if (repo.id.startsWith('demo-')) return fail('invalid', 'Example data is not refreshed.');
      const read: Result<Refreshed> = await client(token).refresh(repo, { ...options, again: true });
      if (!read.ok) return read;
      const { patch, warnings }: Refreshed = read.value;
      const updated: Result<core.Portfolio> = await store.update(
        (portfolio: core.Portfolio): Result<core.Portfolio> => {
          // Add the metrics first, so the star threshold includes this repository's new stars.
          const next: core.Portfolio = portfolio.measure(repo, patch);
          const current: core.Repository | undefined = next.find(id);
          return ok(next.reconcile(Date.now(), (item: core.Repo): boolean => item === current?.data));
        },
      );
      return updated.ok ? ok({ warnings }) : updated;
    },
    // The downloads of a package over time. Only a repository's page shows them, so they are not saved. Needs no token.
    history: async (registry: core.PackageRegistry, packageName: core.PackageName): Promise<Result<History | null>> =>
      await createRegistries(fetcher, store.missing).history(registry, packageName),

    // When the issues or PRs of a repository were opened. Only its page shows this, so it is not saved.
    async opened(id: core.RepoId, kind: OpenedKind): Promise<Result<core.OpenedWork>> {
      if (!access) return disconnected;
      const { token }: Access = access;
      const saved: Result<core.Portfolio> = await store.all();
      if (!saved.ok) return saved;
      const repository: core.Repository | undefined = saved.value.find(id);
      return repository ? await client(token).opened(repository.data, kind) : removed;
    },
    // Every available repository, or those that `ids` names. The user asked for these, so it is like `refresh` for each
    // of them. A sync replaces the `owner/name` id of an entry added by hand, so an older id finds its repository by
    // the name.
    refreshAll: (ids?: readonly core.RepoId[]): Promise<Result<RefreshAllResult>> =>
      exclusive(async (): Promise<Result<RefreshAllResult>> => {
        if (!access) return disconnected;
        const { token, options }: Access = access;
        const wanted: ReadonlySet<string> = new Set(ids);
        const included = (repo: core.Repo): boolean =>
          !repo.id.startsWith('demo-') &&
          (ids ? wanted.has(repo.id) || wanted.has(core.repoKey(repo)) : !repo.unavailable);
        const saved: Result<core.Portfolio> = await store.all();
        if (!saved.ok) return saved;
        const repos: readonly core.Repo[] = saved.value.data.filter(included);
        const read: Result<BatchResult> = await client(token).refreshMany(store, repos, { ...options, again: !!ids });
        if (!read.ok) return read;
        const decided: Result<number> = await decide(store, included, report);
        return decided.ok ? ok({ total: repos.length, ...read.value }) : decided;
      }),
  };
}
