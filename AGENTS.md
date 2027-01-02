# AGENTS.md

This file provides guidance to AI coding agents, including Claude Code (claude.ai/code), when working with code in this repository.

## Commands

Node.js 24 or newer (CI runs 24 and 26), which runs the TypeScript sources directly. All packages are development tools; there are no production dependencies.

```sh
mise install                                 # install Node.js, rumdl, arbitre and prek (mise.toml); optional
npm ci --ignore-scripts                      # install the development tools; none of them needs its install script
npm run build                                # regenerate dist/index.html from src/
npm run types                                # generate the GraphQL types, type-check and measure the type coverage
npm run format                               # format with Biome and apply its safe fixes; fails when a finding is left
npm run lint                                 # check the format and the rules of Biome
npm run check                                # lint, types, then fail if dist/index.html is stale, then all tests (what CI runs)
npm test                                     # all tests (node --test)
node --test test/core.test.ts                # one test file
node --test --test-name-pattern="paginates"  # tests whose name matches
```

`mise run lint` checks the tracked Markdown files with rumdl and the CI workflow with arbitre. CI runs it, too. `mise run lint-fix` runs both and `npm run format` with their safe fixes, and fails when something is left to fix by hand. It leaves out files that Git does not track yet; `npm run format` alone includes them.

`prek.toml` lists what a commit has to pass: `mise run lint-fix`, `npm run types` and a current `dist/index.html`. Install the hook once per clone with `prek install --hook-command 'mise exec -- prek'`, because `npm ci --ignore-scripts` installs none. A commit whose files were fixed stops, so that you can stage the fix. CI does not run prek: it runs the same checks itself.

- prek puts changes that are not staged aside while it runs. When one of them overlaps a fix, prek takes all fixes back and says "Hook changes conflicted with the saved unstaged changes". Nothing is lost: run `mise run lint-fix` yourself, stage the result and commit again.
- `npm run types` also reads the files in `src/`, `test/` and `scripts/` that Git does not track yet, because the compiler looks for its files itself. Keep an unfinished one elsewhere, or it stops the commit.

Every variable, parameter, result and field has a written type, and the type is true:

- `types.grit` is the Biome plugin that refuses a declaration without a type, `unknown`, and a `catch` that names its error. Biome itself refuses `any` and `!`. `type-coverage` ends `npm run types` and refuses every `as` that the compiler cannot prove, and everything with a name whose type is `any`; its share must stay exactly 100 %. No tool sees an `any` that a library returns straight into a declared type, such as from `Object.fromEntries` or `JSON.parse` with a reviver, a type argument that only claims something, such as `querySelector<HTMLInputElement>`, or a type predicate that is wrong. Check these by hand. `as const` is fine.
- A variable that holds a function needs no type, because the function has its own. Give a long object type a name, and use the name that exists. Take a type from a package that has it (`type-fest`, `@npm/types`, `@octokit/openapi-types`), before you write one.
- What comes from outside, such as an answer, a file or a saved entry, is a `JsonValue`: `src/json.d.ts` says so for `JSON.parse`, `Response.json` and IndexedDB. It gets its real type from a check (`isObject`, `textOf`, `oneOf` and others in `src/core.ts`), never from an `as`. The answers of GraphQL are the exception: `follows` in `src/github.ts` trusts GitHub’s schema for the form of `data`, and the code checks what can be null.
- Something that can fail for a reason outside the program returns a `Result` (`src/result.ts`) and does not throw. `attempt` turns what the browser throws into one, and `guard` does the same for a function that returns a `Result` itself. Look at `failure.kind`, never at the text of the message.
- Only the documents in `src/queries.ts` are exempt, because `gql.tada` derives their types from the queries, and the one `as` there, which gives a text that type. `test/types.test.ts` lists what the plugin refuses, and names every place where a comment turns a check of the types off: a new one fails there.
- What makes no sense together must not compile. Give such fields one type per case, as `PackageFields`, `DecisionFields`, `Notice` and `Chart` do, instead of a field that is only sometimes right. Text that has to have a form (`RepoId`, `PackageName`, `Timestamp`) gets its type only from its check. `impossible` in `test/types.test.ts` has one `@ts-expect-error` for each combination that must stay impossible; add one with every new case.

Biome checks and formats TypeScript, CSS, HTML and JSON; `biome.jsonc` says why a rule is off. Turn a finding off there or with a `biome-ignore` comment only with a reason. After changing a version in `mise.toml`, run `mise lock` and commit `mise.lock`, too; `mise lock --bump node` moves Node.js to its newest releases.

## Generated output is committed

`dist/index.html` is the published artifact and is committed. After any change under `src/`, run `npm run build` and commit the regenerated file with the source change; `npm run check` fails otherwise.

## Architecture

A browser-only single-page app with no server. Portfolio data lives in IndexedDB (`src/store.ts`). All requests run in a Web Worker, which alone holds the GitHub token, in memory; the token is never saved, broadcast, or sent to npm, Packagist, deps.dev or raw.githubusercontent.com (tests enforce this).

The page and the worker each have their own connection to the database. The worker saves results there, `BroadcastChannel` tells every tab, and the page reads and renders again. Job answers only sum up what happened and name what failed, except for `history` and `opened`, whose numbers are shown once and not saved.

Fourteen modules, layered strictly:

- `src/result.ts`: `Result`, `Failure` and the only `catch` that looks at an error. No imports. Failures are plain objects, because the worker sends them to the page.
- `src/core.ts`: pure data logic, the stored types and the checks for JSON. It imports types only, and it has no DOM. The classes `Repository` and `Portfolio`, decision recommendation and reconciliation, view filtering and sorting, the figures of each view, the groups of open and opened work, weeks, formatting. `groupOf` alone decides whether an issue or a PR is internal, external or automated. `limits` holds every number the rules use.
- `src/notices.ts`: what the list of notifications contains: when a result replaces a failure, which failures share an entry, and what a retry runs. Pure, and it imports types only. A rollback to an older build has to keep this file and `src/store.ts`, because browsers refuse an older database version.
- `src/queries.ts`: the GraphQL documents. `gql.tada` derives their result types from the query text; it is imported with `import type` only, so nothing of it ships.
- `src/registries.ts`: `createRegistries(fetcher, missing, again)` returns `{ known, manifests, detect, history }` for the npm registry and downloads API, Packagist, deps.dev, and the `package.json` and `composer.json` of public repositories on raw.githubusercontent.com. It never receives the token and sends no cookies and no redirects.
- `src/store.ts`: `openStore(first)`, the only module that touches IndexedDB. `first` supplies the content of a new database and runs inside the transaction that creates it. A saved repository that is damaged fails the list with its id, and nothing is written over it, except by a backup. A damaged notification is left out and stays in the database as it is, because it must not keep the app from recording the next. The database has version 3; never lower the number, because browsers refuse to open a newer database with an older version. A new object store needs the next version and a step for `oldVersion`. `oldRepos` and `oldAccounts` read the `repoatlas.*` keys of `localStorage` that earlier versions wrote; nothing writes them.
- `src/github.ts`: `createClient(token, fetcher, missing, report)` returns `{ verify, refresh, refreshMany, syncOwned, importPublic, opened }`. `report` hears how far a job is. `fetcher` is injected so tests stub `fetch`. `send()` is the only function that sends the token, and only to `https://api.github.com`.
- `src/jobs.ts`: `createJobs(store, fetcher, exclusive, report)` returns `{ connect, sync, importPublic, refresh, history, opened, refreshAll }` and keeps the token. `importPublic` and `history` work without one and never use it. A new background job belongs here. No DOM and no worker API, so that it runs in Node.js tests.
- `src/worker.ts`: runs the jobs in the worker; `exclusive` is a Web Lock, so one sync, import by username or full refresh runs at a time across all tabs. `src/background.ts`: the page's side, `createBackground(start, lost, report)` returns `{ call, stop }`. `call` takes its names and types from `Calls` in `src/jobs.ts`. Disconnecting terminates the worker, which ends its requests, its lock and the token.
- `src/help.ts`: the text of the Help page. `topics` names every field that has an explanation; the compiler refuses a topic without one.
- `src/chart.ts`: turns numbers over time into SVG and table text. No DOM, so that tests can read the drawing.
- `src/elements.ts`: the custom elements that show data. They know neither the store nor the worker: `app.ts` calls their `show(...)` and handles their clicks. No shadow DOM, and no customized built-in elements, which Safari does not support.
- `src/app.ts`: state, dialogs, actions, the auto-sync timer. It sends no requests itself. `$(id, HTMLInputElement)` and `part(root, selector, type)` check the element type at run time; do not cast instead. `report(ran, message, …)` is the only way to tell how a job ended: it shows the message and records it, and an empty message still ends an earlier failure, so call it for a success with nothing to say, too. Give it the `failure` of a job: one that never started, because another tab is busy, is shown and not recorded. Use `toast` only for what needs no record, such as a short confirmation. What is wrong with a field is said by `complain(id, message)`, which uses the browser’s own message at the field and puts the focus there. Failed refreshes with the same text share an entry, and a repeated failure with the same text stays read, so the text must not contain the time or the names of repositories; `about` adds the names when it is shown. Only an import that used up GitHub’s limit says a time, because that is when to try again. Start every action that takes time with `during(name, run)`: it marks the buttons with that `data-action` as busy and `aria-disabled`, which keeps their focus, and refuses a second start. An action that takes the lock also belongs in `exclusive`.

Tests do not cover `app.ts` and `elements.ts`, so check changes to them in a browser.

### GitHub requests

- The `metrics` query reads the repository once per alias, and each alias needs one token permission. A missing permission nulls the whole object around a non-null field, so merging aliases would let one missing permission blank the others. `refresh` stores each group completely or not at all; an error whose path starts with the alias fails that group only.
- GraphQL answers most failures with HTTP 200 and an `errors` list. Always check `errors` before using `data`, which can be partial.
- Lists follow `endCursor`, or the `Link` header on REST, until the last page or throw. A partial list must never become a count. `opened` is the one that stops earlier, because it reads the newest first: `openedWeeks` then counts only the weeks that were read completely and sets `cut` when others are missing.
- Three requests stay on REST on purpose. **Dependabot alerts:** without permission, GraphQL reports zero alerts and no error, which would read as "resolved"; REST answers 403. The endpoint rejects a `page` parameter. **CI:** GraphQL's status rollup covers only the newest commit, and check runs need a permission that fine-grained tokens cannot have. **The public repositories of a username:** GraphQL has no anonymous access. REST allows 60 requests an hour without a token, so `importPublic` reads only this list from it, and the package files from raw.githubusercontent.com.
- `viewerHasStarred` supplies the connected user's own star. Do not list stargazers: GitHub requires write access to Contents for that.
- The compiler accepts a misspelled GraphQL field. `test/queries.test.ts` validates every document `src/queries.ts` exports against GitHub's schema; update its expected count when adding one.

### Saving

- Every change goes through `store.update(change)`, or `store.notices.update(change)` for the notifications: one transaction that reads the current list, calls `change` and writes what differs. `change` gets a `Portfolio` and returns the next one, or a failure, and then nothing is written. An entry that did not change stays the same object, and the list on the page draws only the others. Only the import of a backup uses `store.replace(portfolio)`, which does not read the old list and so works when that is damaged. `change` must be synchronous and must work from what it is given, never from what was read earlier, because another tab or the worker may have saved meanwhile.
- After a request, add the result with `portfolio.measure(read, metrics)`. It looks the entry up again (`find`: by id, then by name, because the first refresh replaces an `owner/name` id) and drops what no longer applies.
- The editor saves only the fields the user changed.
- `syncOwned` saves in steps: the list, each repository's metrics as they arrive, then the decisions. The list is read completely before the first step. `importPublic` does the same with the packages instead of the metrics. It sees only public repositories, so it must never mark one as missing.
- Rendering replaces only the elements that changed, so that live updates keep focus and selection. `patch(parent, texts)` in `src/elements.ts` does that for a list of texts with one element each. Do not assign `innerHTML` to the list or the repository page. An element that draws its own content, such as `<data-chart>`, needs a text there that stays the same. A list whose order changes, such as the repositories and the notifications, keeps one element per id instead of per position, or the focus would pass to another entry.

### Addresses that answered 404

`read` in `src/registries.ts` remembers a 404 in the store and does not request that address again. Never remember any other failure.

| Address | Requested again |
| --- | --- |
| npm package, Packagist package | Only by **Refresh metrics** on that repository (`again`) |
| npm download count, deps.dev dependents | After 7 days: both answer 404 for new packages or releases |
| `package.json`, `composer.json` of a public repository | After 7 days: a repository can get one later |
| Download history | Always: it is not remembered |
| Repository marked `unavailable` | Never by itself; it returns through the list of owned repositories |

### Build

`scripts/build.ts` bundles `src/worker.ts`, then `src/app.ts` with the worker's text in place of `WORKER_SOURCE`, using esbuild. The page starts the worker from a `blob:` address. The build then inlines the result and `src/styles.css` into `src/index.html`, and writes a CSP with SHA-256 hashes of both.

- Node.js runs the sources by removing the types, so only syntax that can be erased is allowed (no `enum`, no parameter properties), and relative imports carry the `.ts` extension. `tsconfig.json` enforces both.
- JS must not contain `</script`, CSS must not contain `</style`.
- The template must contain `{{CSP}}`, `/*{{STYLE}}*/` and `/*{{SCRIPT}}*/` exactly once each. The last two are comments so that Biome can read the template.
- The CSP allows network access only to `https://api.github.com`, `https://api.npmjs.org`, `https://registry.npmjs.org`, `https://packagist.org`, `https://api.deps.dev`, `https://raw.githubusercontent.com` and `'self'`, the address the page came from, workers only from `blob:` (`test/build.test.ts` pins both), no `style` attributes in HTML text, and images only from `data:`, which includes the page's icon. The app itself never requests `'self'`: it is there so that Chrome DevTools can look for its workspace file on localhost. A new endpoint or external asset needs a policy change in `build.ts`.
- `src/graphql-env.d.ts` is generated by `npm run types` and not committed.

### Data model invariants

- `Repository.parse` is the only way to a repository, and `Portfolio.parse` and `Portfolio.of` to a portfolio, which refuses duplicates. Their constructors are private and their fields read-only: `with(changes)`, `decide`, `reconcile` and `measure` return new objects, and a new owner or name needs `parse`. `repository.data` holds the plain fields, the type `Repo`. It is what is saved, exported and shown, because the database and messages drop methods.
- `normalize` behind them is an allowlist: every load, import, change and sync result passes through it, and unknown fields are discarded. A new persisted field must be added there and in `RepoFields`, or in `NumericField` when it is a number. Strings are truncated. `releases` keeps the newest 100 with their downloads, for the chart.
- Repository identity is `gh-<githubId>` when known, otherwise `owner/name`; example data uses `demo-*`. Renames keep decisions and notes through `githubId`; a recreated repository with a reused name does not inherit them.
- Repositories GitHub reports missing are marked `unavailable: true`, not deleted. Only an explicit `NOT_FOUND` does that; permission errors and incomplete pagination must never remove entries. Lists of more than 1,000 items throw, and the previous metric is kept rather than storing a partial count.
- Without a registry there is no package: `registry: 'none'` has no name and no numbers, and a registry without a valid name becomes `none`, so that the next refresh looks for the package. Without a decision there is no source, reason or basis.
- Decisions: `recommendDecision` maps recorded signals to KEEP / MAINTAIN / FOCUS / ARCHIVE. `Repository.reconcile` keeps an existing decision unless a major change is detected against the stored `decisionBasis` snapshot. Both, and `Repository.decide`, need a `context`: `starThreshold` (the portfolio-relative star threshold) and `settled` (every active repository's outside stars are known). `portfolio.decide` and `portfolio.reconcile` fill it in, so use these. The starred state is recorded in a basis and compared against it only while `settled`, because the threshold still moves while stars are being read. A basis field missing from an older decision stays `null` and is filled silently, so a major-change rule only compares against values that were recorded. Commit dates filled into an older basis also record `upkeepAt`, and the inactivity rule measures "was it under a year" from that moment instead of the decision's `at`. `decisionSource` is `automatic` or `manual`; history keeps the last 10 entries.
- `src/help.ts` describes the rules, fields, types, statuses and views for users and must change together with the code. It takes every number from `limits`, never from the text. `test/help.test.ts` checks the numbers and links, not whether a sentence is still true. The README only sums the rules up.
- `normalize` translates the original Finnish example strings to English only when they are unchanged; user-edited notes are preserved.

### Motion

- Movements follow Animate.css, but only its tag `v4.1.1`, which is MIT; its `main` branch has another license. They last 300 ms, and there is no dependency on it. Nothing moves with `prefers-reduced-motion: reduce`.
- What moves the page below it: `reveal(element, shown)` in `src/elements.ts`, called after its content is set, because it measures the height. What replaces something else: plain `hidden`, and the element in the `fadeIn` list of `src/styles.css`. `render()` runs on every live update, so neither may start again when nothing changed.
- `hidden` is the only record of whether something is shown. While an element closes, it is also `inert`: still drawn, but out of reach. Code that looks through elements has to skip `inert` ones.
- Never put `transform`, `filter` or `will-change` on a dialog or on `<notice-list>`: the messages inside it would then be placed in it, not in the window.
- What draws attention by moving must stop within five seconds, as the ring of the key button does (WCAG 2.2.2).

## Tests

`node:test` with `node:assert/strict`. Time-dependent functions in `core` take a `now` parameter (defaulting to `Date.now()`); tests pass a fixed timestamp. `test/store.test.ts`, `test/sync.test.ts` and `test/jobs.test.ts` use a real store on `fake-indexeddb`; close every store you open, because its channel keeps Node.js running. GitHub and registry responses are stubbed by passing a `fetcher` that returns `new Response(JSON.stringify(data), { status, headers })`. Fixtures use the `Metrics` type derived from the query, so they cannot drift from what GitHub returns. `test/support.ts` has what the tests share: `unwrap` for a `Result` that has to succeed, `failsAs` for one that has to fail, `present` instead of `!`, `response` for an answer, and `repository`, `portfolio` and `changed` for data, which goes through the same check as saved data, also when it is wrong on purpose. Stubs must refuse what GitHub refuses: a stub that accepted any URL hid a broken Dependabot request. `test/build.test.ts` reads the committed `dist/index.html` and verifies its CSP hashes.

## Conventions

- Interface text and documentation are in English unless a translation is explicitly requested.
- Titles of pull requests follow [Conventional Commits](https://www.conventionalcommits.org/), because release-please reads them from `main`: `fix:` and `feat:` lead to a release, `chore:`, `docs:` and titles without a prefix do not. Merging its release pull request tags the version and publishes `dist/` on GitHub Pages; nothing else publishes. Do not edit the version or `CHANGELOG.md` by hand.
- GitHub Actions are pinned by commit SHA. `arbitre update --apply` moves them to their latest releases.
