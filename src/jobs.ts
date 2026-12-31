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
  refresh: { args: [id: string]; answer: RefreshResult };
  history: { args: [registry: core.PackageRegistry, packageName: string]; answer: History | null };
  opened: { args: [id: string, kind: OpenedKind]; answer: core.OpenedWork };
  refreshAll: { args: [ids?: string[]]; answer: RefreshAllResult };
}
export type JobName = keyof Calls;
export type Answer<Name extends JobName> = Result<Calls[Name]['answer']>;
export type Jobs = { [Name in JobName]: (...args: Calls[Name]['args']) => Promise<Answer<Name>> };

const removed: Failed = fail('missing', 'This repository is no longer in the portfolio.');

// Everything that sends requests. The token exists only in here: it is never returned, saved or part of a message.
// Results go to the store, which tells the open pages, so the answers below only sum up what happened, except for
// `history` and `opened`. `report` hears how far a sync or a full refresh is.
export function createJobs(store: Store, fetcher: typeof fetch, exclusive: Exclusive, report: Report): Jobs {
  let token: string = '';
  let login: string = '';
  let options: RefreshOptions = {};
  const client = (value: string = token): Result<GitHubClient> =>
    value
      ? ok(createClient(value, fetcher, store.missing, report))
      : fail('disconnected', 'Connect a GitHub token first.');

  return {
    // Without a new token, only the options change. When GitHub refuses the token, the previous connection stays as it
    // was.
    async connect(newToken: string, newOptions: RefreshOptions): Promise<Result<string>> {
      const github: Result<GitHubClient> = client(newToken || token);
      if (!github.ok) return github;
      const user: Result<string> = await github.value.verify();
      if (!user.ok) return user;
      token = newToken || token;
      login = user.value;
      options = newOptions;
      return user;
    },

    sync: (): Promise<Result<SyncResult>> =>
      exclusive(async (): Promise<Result<SyncResult>> => {
        const github: Result<GitHubClient> = client();
        return github.ok ? await github.value.syncOwned(store, login, options) : github;
      }),

    // The public repositories of anyone. Never uses the token.
    importPublic: (username: string): Promise<Result<ImportResult>> =>
      exclusive(
        async (): Promise<Result<ImportResult>> =>
          await createClient('', fetcher, store.missing, report).importPublic(store, username),
      ),

    // One repository, because the user asked for it: also looks again for a package that was missing before.
    async refresh(id: string): Promise<Result<RefreshResult>> {
      const github: Result<GitHubClient> = client();
      if (!github.ok) return github;
      const saved: Result<core.Repo[]> = await store.all();
      if (!saved.ok) return saved;
      const repo: core.Repo | undefined = core.findRepo(saved.value, id);
      if (!repo) return removed;
      if (repo.id.startsWith('demo-')) return fail('invalid', 'Example data is not refreshed.');
      const read: Result<Refreshed> = await github.value.refresh(repo, { ...options, again: true });
      if (!read.ok) return read;
      const { patch, warnings }: Refreshed = read.value;
      const updated: Result<core.Repo[]> = await store.update((repos: readonly core.Repo[]): core.Repo[] => {
        // Add the metrics first, so the star threshold includes this repository's new stars.
        const next: core.Repo[] = core.applyMetrics(repos, repo, patch);
        const portfolio: core.PortfolioContext = core.portfolioContext(next);
        const current: core.Repo | undefined = core.findRepo(next, id);
        return next.map(
          (item: core.Repo): core.Repo =>
            item === current ? core.reconcileDecision(item, Date.now(), portfolio) : item,
        );
      });
      return updated.ok ? ok({ warnings }) : updated;
    },

    // The downloads of a package over time. Only a repository's page shows them, so they are not saved. Needs no token.
    history: async (registry: core.PackageRegistry, packageName: string): Promise<Result<History | null>> =>
      await createRegistries(fetcher, store.missing).history(registry, packageName),

    // When the issues or PRs of a repository were opened. Only its page shows this, so it is not saved.
    async opened(id: string, kind: OpenedKind): Promise<Result<core.OpenedWork>> {
      const github: Result<GitHubClient> = client();
      if (!github.ok) return github;
      const saved: Result<core.Repo[]> = await store.all();
      if (!saved.ok) return saved;
      const repo: core.Repo | undefined = core.findRepo(saved.value, id);
      return repo ? await github.value.opened(repo, kind) : removed;
    },

    // Every available repository, or those that `ids` names. The user asked for these, so it is like `refresh` for each
    // of them. A sync replaces the `owner/name` id of an entry added by hand, so an older id finds its repository by
    // the name.
    refreshAll: (ids?: string[]): Promise<Result<RefreshAllResult>> =>
      exclusive(async (): Promise<Result<RefreshAllResult>> => {
        const github: Result<GitHubClient> = client();
        if (!github.ok) return github;
        const included = (repo: core.Repo): boolean =>
          !repo.id.startsWith('demo-') &&
          (ids ? ids.includes(repo.id) || ids.includes(core.repoKey(repo)) : !repo.unavailable);
        const saved: Result<core.Repo[]> = await store.all();
        if (!saved.ok) return saved;
        const repos: core.Repo[] = saved.value.filter(included);
        const result: Result<BatchResult> = await github.value.refreshMany(store, repos, { ...options, again: !!ids });
        if (!result.ok) return result;
        const decided: Result<number> = await decide(store, included, report);
        return decided.ok ? ok({ total: repos.length, ...result.value }) : decided;
      }),
  };
}
