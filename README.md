# Repoatlas

Repoatlas is a separate tool for monitoring GitHub repositories and recording portfolio decisions. It complements the obsidian-gh-projects integration.

## Usage

The site provides an overview, a maintenance view, an archive review, a view for archived repositories, and a Help page. Archived repositories appear only in their own view. Each view starts with figures about its own repositories. An introduction says which repositories a view contains, until you close it; the Help page keeps the text. Search, a status filter, a checkbox for each repository type, and sorting help narrow a view. Set priority and record lifecycle rationale and notes in the repository editor.

There are three ways to add repositories:

- **With a GitHub token:** connect it and choose **Import repositories** to import all repositories owned by the authenticated user and visible to that token, and to read their metrics.
- **By username, without a token:** open the GitHub connection and enter the name of a user or an organization. This imports the public repositories with their types, stars, and npm or Packagist packages. Issues, PRs, releases, and activity need a token. Import again to update them.
- **One at a time:** add a repository by its GitHub identifier. Without a token it is saved with the details you enter.

Select a repository's name to open its page: everything recorded about it, including type, topics, license, package links, the decision with its earlier ones, and every metric with when it was last read. For an npm or Packagist package, a chart shows the downloads of each full week over the last year and a half, with a mark for each release. For GitHub releases with attached files, another one shows the downloads of each of the newest 100. Two more charts show how many issues and PRs were opened in each of the last 78 full weeks by the people of the repository, by others, and by bots. They need a token, are read when the page opens, and are not saved. The page has its own address, which can be bookmarked and survives reloads and renames. Going back returns to the list with its search, filters, and sort unchanged.

The bell in the top bar shows how many notifications are unread and opens the list of the last 100, newest first. It has the results of syncs, full refreshes and imports by username, what failed, and lost connections. Mark one or all of them as read, or close a notification on the screen, which marks it as read, too. One that disappears by itself stays unread. The list is kept after a reload and is the same in every tab.

The page follows the system light or dark appearance.

Automatic recommendations assign KEEP, MAINTAIN, FOCUS, or ARCHIVE to repositories without a decision. Decisions can be changed directly in the list. Select **Use automatic recommendation** to replace a manual choice. The editor shows the reason for the current decision and the previous decision when it changes.

## Synchronization and recommendations

After the first import, automatic sync runs every 30 minutes while the page is open, visible, and connected. Reconnect after reloading the page. While you are connected, something is running, or the editor has unsaved changes, the browser asks before the page reloads or closes (not in Safari on iOS). To sync at any other time, choose **Sync now** in the connection dialog, where you can also turn automatic sync off. A sync covers only repositories owned by the connected user. A fine-grained token may limit which repositories are visible.

Sync refreshes repository metadata and type (visibility, fork, template, mirror, license, topics) for every repository, and up to 50 repositories' metrics per pass, oldest first. Stars appear after a repository's first metric refresh, because they are read together with whether you starred it yourself. Metrics are eligible for another refresh after six hours. GitHub rate limits or missing permissions can leave metrics incomplete. A later sync retries remaining repositories, and a notification names the permissions the token is missing. Use the editor, the repository's page or the top bar to refresh metrics on demand.

A notification about something that failed has a **Retry** button, and **Retry all failed** repeats everything that failed, one job after the other: the sync, the refresh, then the imports. A refresh is repeated only for the repositories that failed. When the same succeeds later, whether by a retry, a button, or automatic sync, the failure leaves the list. A sync that failed can only be repeated while its own account is connected. After a reload, a retry of a sync or a refresh asks for the token first; press **Retry** again after connecting.

You can keep working during a sync; a bar shows how far it is. Each result is saved and shown as it arrives, also in other tabs, and your own changes are kept: if you remove or rename a repository, or give it another package, results that no longer apply are dropped. If a sync stops halfway, what it has saved stays. Only one sync, import from GitHub, or full refresh runs at a time across all tabs.

Recommendations use what is recorded about a repository: whether it is archived, its security, open work from other people, usage, activity, and CI. The **Help** page in the app lists the rules in order with all their limits, explains every field, and says what replaces an existing decision. The field names on a repository's page and the question marks in the editor lead to the matching explanation.

An existing decision, automatic or manual, stays through routine changes. Only a major change, such as a new critical alert, an archived repository, or usage that collapses or multiplies, leads to a new recommendation. Recommendations never archive or modify a GitHub repository.

During a sync, missing repositories are checked individually and removed from the normal views when GitHub reports them as not found or the repository identifier has been replaced. GitHub gives the same answer for inaccessible private repositories. Such entries remain in **Unavailable repositories** with their notes and decisions for recovery. Later syncs do not ask for them one by one; they return automatically when the same repository appears in the list of your repositories again. Permission errors and incomplete list requests preserve existing entries, and an import by username never removes any. A renamed repository keeps its notes and decision.

The initial examples are fictional. Clear them from the banner before building your own portfolio.

GitHub provides repository metadata and type (visibility, fork, template, mirror), stars, watchers, license, topics, open issues and PRs, release asset download counts, the release GitHub marks as latest, and the number of commits on the default branch since that release. Open issues and PRs are counted in three groups: external ones, internal ones from the people of the repository, and automated ones from bots such as Dependabot and Renovate. The list shows the external ones in one column and the other two in the next, and can be sorted by each group. Only external work and automated PRs influence recommendations. Activity is the last commit by a person on the default branch; upkeep is the last commit of any kind there, including merged bot PRs. Significant releases, dependents, internal users, and container image downloads are recorded manually. For container images hosted on GitHub Packages, enter the all-time total shown on the package page: no GitHub API returns that count. Image downloads count as evidence of use for the archive rule, but not in the usage-change rules, because an all-time total only grows.

Package registries provide usage for published repositories:

- **npm:** the npm registry provides the latest version and its deprecation, and the npm downloads API provides downloads over the last 30 days. deps.dev provides the number of packages that depend directly on the latest version, so the count drops after each release. deps.dev has announced that this request stops working on May 20, 2027; after that date a deps.dev warning on every refresh is expected and the other npm values keep updating.
- **Packagist:** downloads over the last 30 days, dependents, and whether the package is abandoned.

While a repository's registry is **No registry**, each refresh and each import by username looks for `package.json` and `composer.json` at the root of its default branch. A package is recorded only when the registry lists it with a repository link pointing to this GitHub repository, so a package with the same name published from somewhere else is never attributed to it. A private `package.json` is skipped. When both registries match, the one with more downloads over the last 30 days is used. A detected or manually chosen registry is never changed automatically; choose **No registry** again to detect anew. That removes the package's name and its numbers, because without a registry there is no package. A registry can be saved only with a name that is valid there. Registry-reported dependents are stored separately from the dependents you enter. The latest release is shown separately when a significant release has been recorded.

A package the registry does not know, for example because it was never published, is not requested again by a sync, an import, or a refresh of all repositories. If you publish it later, refresh that repository from its page, where the top bar's refresh button does the same as **Refresh metrics**. Missing npm download counts and deps.dev dependents are requested again after a week, because new packages and releases have none at first. So are the `package.json` and `composer.json` files that an import by username did not find. Only the answer "not found" is remembered, never a permission, rate limit, or network error.

The chart of weekly downloads is not saved. It is read when you open the repository's page, and kept until you reload the app.

GitHub author associations of OWNER, MEMBER, and COLLABORATOR are treated as internal. Other values are counted as external. This is an estimate based on the association reported by GitHub, which is the one of today, not the one from when the issue or PR was opened. Each list of open issues or PRs is limited to 1,000 items. When that limit is exceeded, the previous metric is retained and a warning is shown. The same applies to release downloads when one release has more than 100 files. The charts of opened issues and PRs read at most the newest 1,000 of each and leave out the weeks before those. Values that could not be read keep their previous state, and the warning says why.

## GitHub token and privacy

Open the GitHub connection using the key button, which has an amber border while no token is set, and enter a fine-grained personal access token. Select the repositories to monitor and grant these permissions. All of them are read-only; the app never needs write access.

| Permission | Used for | Needed |
| --- | --- | --- |
| Metadata: read | Repository list, type, stars, watchers, forks, topics | Yes; every fine-grained token includes it |
| Issues: read | Open issues, and when issues were opened | Yes |
| Pull requests: read | Open PRs, and when PRs were opened | Yes |
| Contents: read | Default branch, commits, releases, and registry detection from `package.json` and `composer.json` | Yes |
| Dependabot alerts: read | Dependabot alerts, which must also be enabled on GitHub | Only for the Dependabot option |
| Actions: read | CI status | Only for the CI option |

When a permission is missing, only the values that depend on it stay unchanged, and the warning names the permission. GitHub offers no Dependabot alerts for archived repositories, so they are skipped.

The token is held only in memory, by the background worker that sends the page's requests. It is never saved and never shared with other tabs. It is sent directly to api.github.com. Disconnecting ends the worker, which stops its requests and removes the token; reloading or closing the page does the same. Do not put the token in source code or share it in chat. It is never included in requests to npm, Packagist, deps.dev, or raw.githubusercontent.com, which also send no cookies and refuse redirects. An import by username never uses a token. The page's security policy allows network requests only to api.github.com, api.npmjs.org, registry.npmjs.org, packagist.org, api.deps.dev, raw.githubusercontent.com, and the address the page itself was opened from. The app sends nothing to that address; browser developer tools use it.

Portfolio data is saved in the browser's IndexedDB. It is not synchronized between browsers and may contain private repository names and notes. Use **Export JSON**, above the list, for backups and **Import JSON** to transfer data. Import replaces the current portfolio after confirmation.

Next to the portfolio, the app keeps the addresses of packages and files that were not found, which introductions you closed, and the last 100 notifications, which can name private repositories and accounts but never contain the token. These stay in this browser and are not part of the export. If the browser blocks storage for the page, nothing can be saved, and the page says so.

Earlier versions saved the portfolio in localStorage. It is copied on the first visit, and the old copy is left unchanged.

## Source and build

Node.js 24 or newer is required. The published page contains no third-party code. The packages in `package.json` are development tools: TypeScript, gql.tada, and type-coverage check the types, type-fest, @npm/types, and @octokit/openapi-types describe JSON and the answers of the registries and GitHub, GitHub's published GraphQL schema checks the queries, fake-indexeddb stands in for the browser's database in the tests, esbuild bundles the scripts, and Biome formats and checks the files.

| Path | Purpose |
| --- | --- |
| `src/index.html` | HTML template |
| `src/styles.css` | Styles |
| `src/core.ts` | Data model, filtering, and metric handling |
| `src/result.ts` | How something succeeds or fails |
| `src/json.d.ts` | The type of everything that is read from outside |
| `src/help.ts` | The explanations on the Help page |
| `src/elements.ts` | The parts of the page that show data, as custom elements |
| `src/chart.ts` | The charts |
| `src/queries.ts` | GitHub GraphQL queries |
| `src/github.ts` | GitHub requests, repository sync, and import by username |
| `src/registries.ts` | Requests to npm, Packagist, and deps.dev, and for the package files of public repositories |
| `src/store.ts` | The database in the browser, and the copy from localStorage |
| `src/jobs.ts` | Connecting, syncing, and refreshing; the only place that keeps the token |
| `src/worker.ts` | Runs the jobs in a background worker |
| `src/background.ts` | The page's connection to the worker |
| `src/app.ts` | User interface: state, dialogs, and actions |
| `scripts/build.ts` | Deterministic HTML build and CSP hashes |
| `test/` | Node.js tests |
| `dist/index.html` | The generated page, with everything in one file |

~~~sh
npm ci --ignore-scripts
npm run build
npm run check
~~~

Edit files in src, run `npm run format` and the build, and commit the generated dist/index.html as well. The check verifies the format, that every declaration has a written type, the types themselves, that no value has an unproven one, that the generated file matches its source, and runs the tests. GitHub Actions runs the check and `mise run lint` on pushes to main and pull requests.

With [mise](https://mise.jdx.dev), `mise install` installs Node.js and the linters that `mise.toml` names, and `mise run lint` checks the documentation and the CI workflow. `mise run lint-fix` formats all tracked files and applies the safe fixes. To run it with the type check before every commit, install the Git hook: `prek install --hook-command 'mise exec -- prek'`.

Keep user interface text and documentation in English unless a translation is explicitly requested.

## Hosting

`dist/index.html` is the whole app in one file. Any static web host can serve it. The newest release runs at <https://ivuorinen.net/repoatlas/>.

## License

[MIT](LICENSE)
