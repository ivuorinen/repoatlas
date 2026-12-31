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
import type { Store } from './store.ts';

// Runs a job unless another one is running, in this tab or any other; then it throws.
export type Exclusive = <Result>(run: () => Promise<Result>) => Promise<Result>;
// The answer to a refresh of one repository. `ok` means that something was read.
export interface RefreshResult {
  ok: boolean;
  warnings: string[];
}
export interface RefreshAllResult extends BatchResult {
  total: number;
}
export interface Jobs {
  connect(newToken: string, newOptions: RefreshOptions): Promise<string>;
  sync(): Promise<SyncResult>;
  importPublic(username: string): Promise<ImportResult>;
  refresh(id: string): Promise<RefreshResult>;
  history(registry: core.PackageRegistry, packageName: string): Promise<History | null>;
  opened(id: string, kind: OpenedKind): Promise<core.OpenedWork>;
  refreshAll(ids?: string[]): Promise<RefreshAllResult>;
}

// Everything that sends requests. The token exists only in here: it is never returned, saved or part of a message.
// Results go to the store, which tells the open pages, so the answers below only sum up what happened, except for `history` and `opened`.
// `report` hears how far a sync or a full refresh is.
export function createJobs(store: Store, fetcher: typeof fetch, exclusive: Exclusive, report: Report): Jobs {
  let token: string = '';
  let login: string = '';
  let options: RefreshOptions = {};
  const client = (value: string = token): GitHubClient => {
    if (!value) throw Error('Connect a GitHub token first.');
    return createClient(value, fetcher, store.missing, report);
  };

  return {
    // Without a new token, only the options change. When GitHub refuses the token, the previous connection stays as it was.
    async connect(newToken: string, newOptions: RefreshOptions): Promise<string> {
      const user: string = await client(newToken || token).verify();
      token = newToken || token;
      login = user;
      options = newOptions;
      return user;
    },

    sync: (): Promise<SyncResult> =>
      exclusive(async (): Promise<SyncResult> => await client().syncOwned(store, login, options)),

    // The public repositories of anyone. Never uses the token.
    importPublic: (username: string): Promise<ImportResult> =>
      exclusive(
        async (): Promise<ImportResult> =>
          await createClient('', fetcher, store.missing, report).importPublic(store, username),
      ),

    // One repository, because the user asked for it: also looks again for a package that was missing before.
    async refresh(id: string): Promise<RefreshResult> {
      const github: GitHubClient = client();
      const repo: core.Repo | undefined = core.findRepo(await store.all(), id);
      if (!repo) return { ok: false, warnings: ['This repository is no longer in the portfolio.'] };
      if (repo.id.startsWith('demo-')) return { ok: false, warnings: ['Example data is not refreshed.'] };
      const { patch, warnings }: Refreshed = await github.refresh(repo, { ...options, again: true });
      await store.update((repos: readonly core.Repo[]): core.Repo[] => {
        // Add the metrics first, so the star threshold includes this repository's new stars.
        const next: core.Repo[] = core.applyMetrics(repos, repo, patch);
        const portfolio: core.PortfolioContext = core.portfolioContext(next);
        const current: core.Repo | undefined = core.findRepo(next, id);
        return next.map(
          (item: core.Repo): core.Repo =>
            item === current ? core.reconcileDecision(item, Date.now(), portfolio) : item,
        );
      });
      return { ok: Object.keys(patch).length > 0, warnings };
    },

    // The downloads of a package over time. Only a repository's page shows them, so they are not saved. Needs no token.
    history: async (registry: core.PackageRegistry, packageName: string): Promise<History | null> =>
      await createRegistries(fetcher, store.missing).history(registry, packageName),

    // When the issues or PRs of a repository were opened. Only its page shows this, so it is not saved.
    async opened(id: string, kind: OpenedKind): Promise<core.OpenedWork> {
      const github: GitHubClient = client();
      const repo: core.Repo | undefined = core.findRepo(await store.all(), id);
      if (!repo) throw Error('This repository is no longer in the portfolio.');
      return await github.opened(repo, kind);
    },

    // Every available repository, or those that `ids` names. The user asked for these, so it is like `refresh` for each of them.
    // A sync replaces the `owner/name` id of an entry added by hand, so an older id finds its repository by the name.
    refreshAll: (ids?: string[]): Promise<RefreshAllResult> =>
      exclusive(async (): Promise<RefreshAllResult> => {
        const github: GitHubClient = client();
        const included = (repo: core.Repo): boolean =>
          !repo.id.startsWith('demo-') &&
          (ids ? ids.includes(repo.id) || ids.includes(core.repoKey(repo)) : !repo.unavailable);
        const repos: core.Repo[] = (await store.all()).filter(included);
        const result: BatchResult = await github.refreshMany(store, repos, { ...options, again: !!ids });
        await decide(store, included, report);
        return { total: repos.length, ...result };
      }),
  };
}
