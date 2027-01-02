import * as core from './core.ts';
import { createBackground, type Background } from './background.ts';
import {
  HelpPage,
  NoticeList,
  type Opened,
  type PageCharts,
  part,
  parts,
  RepoList,
  RepoPage,
  reveal,
  SummaryCards,
  SyncProgress,
  ToastList,
  TypeFilter,
} from './elements.ts';
import type { OpenedKind, Reading, RefreshOptions, Progress } from './github.ts';
import { topics, viewTexts, type Topic } from './help.ts';
import type { Answer, Calls } from './jobs.ts';
import {
  markRead,
  merge,
  newest,
  record,
  type Notice,
  type Place,
  type Task,
  type ImportTask,
  type Told,
} from './notices.ts';
import { fail, guard, ok, type Done, type Failed, type Failure, type Result } from './result.ts';
import { oldAccounts, oldRepos, openStore, type Contents, type Store } from './store.ts';

const syncInterval: number = core.limits.syncMinutes * 60000;
// The element with this id.
function $(id: string): HTMLElement;
function $<T extends HTMLElement>(id: string, type: new () => T): T;
function $(id: string, type: new () => HTMLElement = HTMLElement): HTMLElement {
  return part(document, '#' + id, type);
}
// A form field whose kind does not matter: all three have a string value.
function field(id: string): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  const element: HTMLElement = $(id);
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  )
    return element;
  throw Error('The page has no matching field: ' + id);
}
// Changes a text only when it differs: setting the same text again makes screen readers repeat a status and clears a
// selection.
function text(id: string, value: string): void {
  if ($(id).textContent !== value) $(id).textContent = value;
}
type EditableFields = readonly [
  'decision',
  'priority',
  'lifecycle',
  'security',
  'registry',
  'packageName',
  'dependents',
  'internalUsers',
  'registryDownloads',
  'releaseDownloads',
  'imageDownloads',
  'openIssues',
  'openPrs',
  'lastPush',
  'significantRelease',
  'lifecycleNote',
  'notes',
];
type EditableField = EditableFields[number];
const editable: EditableFields = [
  'decision',
  'priority',
  'lifecycle',
  'security',
  'registry',
  'packageName',
  'dependents',
  'internalUsers',
  'registryDownloads',
  'releaseDownloads',
  'imageDownloads',
  'openIssues',
  'openPrs',
  'lastPush',
  'significantRelease',
  'lifecycleNote',
  'notes',
];
// Where the editor's fields are explained.
const explained: Record<EditableField, Topic> = {
  decision: 'decision',
  priority: 'priority',
  lifecycle: 'lifecycle',
  security: 'security-status',
  registry: 'package',
  packageName: 'package',
  dependents: 'dependents',
  internalUsers: 'internal-users',
  registryDownloads: 'registry-downloads',
  releaseDownloads: 'release-downloads',
  imageDownloads: 'image-downloads',
  openIssues: 'external-issues',
  openPrs: 'external-prs',
  lastPush: 'last-push',
  significantRelease: 'significant-release',
  lifecycleNote: 'notes',
  notes: 'notes',
};
// `box` is the title of the box above the list.
type ViewTexts = readonly [
  eyebrow: string,
  title: string,
  subtitle: string,
  heading: string,
  hint: string,
  box: string,
];
const views: Readonly<Record<core.View, ViewTexts>> = {
  overview: [
    'Repoatlas / overview',
    'Repository portfolio',
    'A view of project health, usage, and upcoming decisions.',
    'All repositories',
    'Filter the portfolio and change decisions directly in the list.',
    '',
  ],
  maintenance: [
    'Repoatlas / maintenance',
    'Needs maintenance',
    'Projects with security concerns, maintenance needs, or stale updates.',
    'Repositories needing maintenance',
    'Sort work by priority, or by external, internal or automated work.',
    'Maintenance review',
  ],
  archive: [
    'Repoatlas / lifecycle',
    'Archive review',
    'Review continued usage and record the reasons for the decision.',
    'Repositories under archive review',
    'Review users and dependencies before deciding.',
    'Lifecycle review',
  ],
  archived: [
    'Repoatlas / archived',
    'Archived repositories',
    'Archived on GitHub, or marked as archived here.',
    'Archived',
    'These are not part of the other views.',
    'Kept for reference',
  ],
  unavailable: [
    'Repoatlas / recovery',
    'Unavailable repositories',
    'These entries are no longer visible to the connected token or have been removed.',
    'Retained for recovery',
    'Notes and decisions are retained. Accessible repositories return automatically on the next sync.',
    'Recovery',
  ],
};

// What a new portfolio starts with.
function examples(): Result<core.Portfolio> {
  return core.Portfolio.parse([
    {
      id: 'demo-1',
      owner: 'acme-labs',
      name: 'design-tokens',
      visibility: 'public',
      decision: 'KEEP',
      priority: 4,
      lifecycle: 'active',
      security: 'good',
      registry: 'npm',
      packageName: '@acme/design-tokens',
      registryDownloads: 28460,
      dependents: 17,
      releaseDownloads: 864,
      internalUsers: 8,
      openIssues: 3,
      openPrs: 2,
      internalIssues: 6,
      internalPrs: 1,
      botIssues: 1,
      botPrs: 4,
      significantRelease: 'v3.2 · 2026-02',
      lastRelease: 'v3.4.1',
      lastPush: '2026-11-27',
      language: 'TypeScript',
      notes: 'Example data: widely used internally.',
    },
    {
      id: 'demo-2',
      owner: 'acme-labs',
      name: 'legacy-client',
      visibility: 'private',
      decision: 'MAINTAIN',
      priority: 2,
      lifecycle: 'legacy',
      security: 'attention',
      registry: 'npm',
      packageName: 'legacy-client',
      registryDownloads: 1420,
      dependents: 4,
      releaseDownloads: 136,
      internalUsers: 2,
      openIssues: 8,
      openPrs: 1,
      internalIssues: 2,
      internalPrs: 0,
      botIssues: 1,
      botPrs: 3,
      significantRelease: 'v1.8 · 2024-06',
      lastRelease: 'v1.8.2',
      lastPush: '2025-12-10',
      language: 'JavaScript',
      notes: 'Example data: a replacement is in use.',
      lifecycleNote: 'A replacement library is available',
    },
    {
      id: 'demo-3',
      owner: 'acme-labs',
      name: 'old-build-tools',
      visibility: 'public',
      fork: true,
      forkParent: 'build-guild/build-tools',
      decision: 'ARCHIVE',
      priority: 1,
      lifecycle: 'archive-review',
      security: 'unknown',
      registry: 'none',
      dependents: 0,
      releaseDownloads: 0,
      internalUsers: 0,
      openIssues: 0,
      openPrs: 0,
      internalIssues: 0,
      internalPrs: 0,
      botIssues: 0,
      botPrs: 0,
      significantRelease: 'v0.9 · 2023-08',
      lastRelease: 'v0.9.4',
      lastPush: '2024-04-04',
      language: 'Go',
      notes: 'Example data: check dependencies before archiving.',
    },
  ]);
}

const clock = (at: number): string => new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
let portfolio: core.Portfolio = core.Portfolio.empty; // The saved repositories as last read.
let notices: readonly Notice[] = []; // The saved notifications as last read, newest first.
let view: core.View = 'overview'; // The list that is shown, or was before a repository's page opened.
let login: string = ''; // The connected GitHub user, or '' when there is no connection.
let options: RefreshOptions = {};
let autoSyncPreference: boolean = true;
let lastSyncAt: number = 0;
let syncMessage: string = ''; // What the sync banner says, or '' to hide it.
let syncAccounts: Set<string> = new Set();
// The views whose introduction the user closed. It only grows, so a reading that started earlier cannot bring one back.
const dismissed: Set<string> = new Set();
let shownPage: string = '';
const opened: Promise<Result<Store>> = guard(
  (): Promise<Result<Store>> =>
    openStore((): Result<Contents> => {
      const saved: Result<core.Portfolio | null> = oldRepos(localStorage);
      // Damaged data is not replaced by the examples. start() reports it.
      const first: Result<core.Portfolio> = saved.ok
        ? saved.value
          ? ok(saved.value)
          : examples()
        : ok(core.Portfolio.empty);
      return first.ok ? ok({ portfolio: first.value, accounts: oldAccounts(localStorage) }) : first;
    }),
).then(
  (store: Result<Store>): Result<Store> =>
    store.ok ? store : fail('other', 'Browser storage is unavailable. Allow it for this page, then reload.'),
);
// Runs something with the store. Says why when there is none, or when it fails.
async function stored<Value>(run: (store: Store) => Promise<Result<Value>>): Promise<Result<Value>> {
  const store: Result<Store> = await opened;
  return store.ok ? await guard((): Promise<Result<Value>> => run(store.value)) : store;
}

// Reads everything that is saved. What can be read is used, also when another part cannot; then the first failure is
// returned.
const load = (): Promise<Result<void>> =>
  stored(async (store: Store): Promise<Result<void>> => {
    const accounts: Result<string[]> = await store.accounts.keys();
    if (accounts.ok) syncAccounts = new Set(accounts.value);
    const closed: Result<string[]> = await store.dismissed.keys();
    if (closed.ok) for (const name of closed.value) dismissed.add(name);
    const told: Result<readonly Notice[]> = await store.notices.all();
    if (told.ok) notices = newest(told.value);
    const saved: Result<core.Portfolio> = await store.all();
    if (saved.ok) portfolio = saved.value;
    type Part = Result<string[] | readonly Notice[] | core.Portfolio>;
    const all: Part[] = [saved, told, closed, accounts];
    return all.find((read: Part): read is Failed => !read.ok) ?? ok(undefined);
  });

// Shows what another tab or a job saved. A frame gathers a burst of changes into one update, and a hidden tab gets no
// frames, so it catches up when it becomes visible again.
let reloading: boolean = false;
function reload(): void {
  if (reloading) return;
  reloading = true;
  requestAnimationFrame(async (): Promise<void> => {
    reloading = false;
    const read: Result<void> = await load();
    render();
    if (!read.ok)
      text('storageStatus', 'The latest changes could not be read. Reload the page. ' + read.failure.message);
  });
}

async function start(): Promise<void> {
  const decided: Result<core.Portfolio> = await stored((store: Store): Promise<Result<core.Portfolio>> => {
    store.onChange(reload);
    // Time alone can change a decision.
    return store.update((saved: core.Portfolio): Result<core.Portfolio> => ok(saved.reconcile()));
  });
  const read: Result<void> = await load();
  render();
  const restore: string = ' Import a backup to continue.';
  if (!decided.ok) text('storageStatus', decided.failure.message + (decided.failure.kind === 'damaged' ? restore : ''));
  else if (!read.ok) text('storageStatus', read.failure.message);
  // Repeated on every visit until there is a portfolio again, because the damaged data is still there to be rescued.
  else if (!portfolio.data.length && !oldRepos(localStorage).ok)
    text('storageStatus', 'The portfolio saved earlier could not be read and was left unchanged.' + restore);
}

const toasts: ToastList = $('toast', ToastList);
const toast = (message: string, error: boolean = false): void => toasts.show(message, error);
function openDialog(id: string): void {
  $(id, HTMLDialogElement).showModal();
  toasts.place();
}
document
  .querySelectorAll('dialog')
  .forEach((dialog: HTMLDialogElement): void => dialog.addEventListener('close', (): void => toasts.place()));
const noticeList: NoticeList = $('notices', NoticeList);
// Only the open list is kept up to date, because render() runs on every live update.
noticeList.addEventListener('beforetoggle', (): void => {
  noticeList.show(notices, about);
  showRunning();
});
noticeList.addEventListener('toggle', (): void => toasts.place());

// What a notification says. The repositories that failed are named by what is saved now, so one that was removed is not
// named.
function about({ message, retry }: Pick<Notice, 'message' | 'retry'>): string {
  const names: string[] =
    retry?.job === 'refresh'
      ? retry.ids.flatMap((id: core.RepoId): core.Repo | never[] => portfolio.find(id)?.data ?? []).map(core.repoKey)
      : [];
  if (!names.length) return message;
  return (
    names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '') + ': ' + message
  );
}

type Telling = Told & { quiet?: boolean; failure?: Failure };
const unsaved = ({ failure }: Failed): void =>
  text('storageStatus', 'The notification could not be saved. ' + failure.message);
// The only way to tell how a job ended: shows the message and keeps it in the list of notifications, whose rules are in
// notices.ts. `quiet` keeps it off the screen. Without a message there is nothing to tell, but an earlier failure still
// ends. `failure` is why the job failed. A list that cannot be saved is reported here, so that no job fails because of
// it.
async function report(
  ran: Task | null,
  message: string,
  { quiet = false, failure, ...outcome }: Telling = {},
): Promise<void> {
  // The job did not start, because another tab is busy. That is no failure and ends none.
  if (failure?.kind === 'busy') {
    if (!quiet) toast(failure.message, true);
    return;
  }
  const saved: Result<readonly Notice[]> = await stored(async (store: Store): Promise<Result<readonly Notice[]>> => {
    const known: Result<core.Portfolio> = await store.all();
    if (known.ok) portfolio = known.value;
    const place: Place = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2),
      now: Date.now(),
      max: core.limits.notices,
      // While the list cannot be read, nobody knows which repositories are gone, so none is.
      current: (old: core.RepoId): core.RepoId | undefined => (known.ok ? portfolio.find(old)?.data.id : old),
    };
    return await store.notices.update(
      (list: readonly Notice[]): Result<readonly Notice[]> => ok(record(list, { ran, message, ...outcome }, place)),
    );
  });
  if (saved.ok) notices = saved.value;
  else unsaved(saved);
  render();
  const id: string | undefined = saved.ok
    ? saved.value.find((notice: Notice): boolean => notice.message === message)?.id
    : undefined;
  if (message && !quiet)
    toasts.show(about({ message, retry: outcome.retry ?? null }), !!outcome.retry || !!outcome.error, (): void => {
      if (id) readNotices(id);
    });
}

// How the metrics of one or more repositories were read. `done` is said when nothing failed.
async function reportMetrics({ asked, failed, reason }: Reading, done: string = ''): Promise<void> {
  await report(
    { job: 'refresh', ids: asked },
    failed.length ? 'Metrics could not be read completely. ' + reason : done,
    { retry: failed.length ? { job: 'refresh', ids: failed } : null },
  );
}
// None of them were read. Without a connection, disconnected() has already said why.
async function metricsFailed(ids: readonly core.RepoId[], failure: Failure): Promise<void> {
  if (!login) return;
  const task: Task = { job: 'refresh', ids };
  await report(task, 'Metrics could not be read completely. ' + failure.message, { retry: task, failure });
}

// Marks one notification as read, or all of them.
async function readNotices(id?: string): Promise<void> {
  const saved: Result<readonly Notice[]> = await stored(
    (store: Store): Promise<Result<readonly Notice[]>> =>
      store.notices.update((list: readonly Notice[]): Result<readonly Notice[]> => ok(markRead(list, id))),
  );
  if (saved.ok) notices = saved.value;
  else unsaved(saved);
  render();
}

// Shows what was saved, or says why it was not. Returns whether it was.
function settle(saved: Result<core.Portfolio>): boolean {
  if (saved.ok) {
    portfolio = saved.value;
    text('storageStatus', 'Saved in this browser · ' + clock(Date.now()));
  } else {
    const { kind, message }: Failure = saved.failure;
    // The browser's own failures. Ours already say what to do.
    if (kind === 'storage') text('storageStatus', 'Save failed. Export the portfolio to JSON.');
    toast(kind === 'storage' ? 'Browser storage failed: ' + message : message, true);
  }
  render();
  return saved.ok;
}
// `change` gets the portfolio as it is now, which can be newer than `portfolio` when another tab is open.
type Change = (current: core.Portfolio) => Result<core.Portfolio>;
const save = async (change: Change): Promise<boolean> =>
  settle(await stored((store: Store): Promise<Result<core.Portfolio>> => store.update(change)));

// What this page is running now, by the data-action of the button that shows it. A single refresh is `refresh:{id}`.
const running: Set<string> = new Set();
// These work on the whole portfolio through the connection, so one at a time. A retry, `retry:{id}` or `retryAll`, runs
// them.
const exclusive = (action: string): boolean =>
  ['connect', 'sync', 'refreshAll', 'importPublic'].includes(action) || action.startsWith('retry');
const blocked = (action: string): boolean => running.has(action) || (exclusive(action) && [...running].some(exclusive));

// Runs an action and shows it on its button. Does nothing when it, or one it would collide with, is already running.
async function during<T>(action: string, run: () => Promise<T>): Promise<T | undefined> {
  if (blocked(action)) return;
  running.add(action);
  showRunning();
  try {
    return await run();
  } finally {
    running.delete(action);
    showRunning();
    if (exclusive(action)) $('progress', SyncProgress).show(null);
  }
}

// Uses aria-disabled, because `disabled` takes the focus away from the button that was just pressed. The clicks are
// refused by during().
function showRunning(): void {
  parts(document, '[data-action], [data-refresh]', HTMLElement).forEach((button: HTMLElement): void => {
    const action: string = button.dataset.action ?? 'refresh:' + button.dataset.refresh;
    button.setAttribute('aria-busy', String(running.has(action)));
    button.setAttribute('aria-disabled', String(blocked(action)));
  });
}

declare const WORKER_SOURCE: string; // src/worker.ts, inserted by scripts/build.ts.
const workerUrl: string = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
// Requests run in the worker, which alone keeps the token. What it saves reaches this page like the changes of another
// tab.
const { call, stop }: Background = createBackground(
  (): Worker => new Worker(workerUrl),
  (reason: string): void => disconnected(reason, true),
  (progress: Progress): void => {
    if (blocked('sync')) $('progress', SyncProgress).show(progress);
  },
);

function disconnected(message: string, error: boolean = false): void {
  login = '';
  options = {};
  autoSyncPreference = true;
  lastSyncAt = 0;
  syncMessage = '';
  render();
  if (error) report(null, message, { error });
  else toast(message);
}

async function setAutoSync(account: string, on: boolean): Promise<void> {
  if (on) syncAccounts.add(account);
  else syncAccounts.delete(account);
  const saved: Result<void> = await stored(
    ({ accounts }: Store): Promise<Result<void>> => (on ? accounts.set(account, true) : accounts.delete(account)),
  );
  if (!saved.ok) toast('Automatic sync preferences could not be saved in this browser.', true);
}

// The repository page lives at #repo/{id}; the id is the stored one (gh-123, owner/name or demo-*), so it survives
// renames.
function routeId(): string {
  if (!location.hash.startsWith('#repo/')) return '';
  try {
    return decodeURIComponent(location.hash.slice(6));
  } catch {
    return '';
  }
}

// Views live at #view/{name}. Any other address shows the overview.
const routeView = (): core.View => core.oneOf(core.views, location.hash.replace(/^#view\//, '')) ?? 'overview';
const viewHash = (): string => (view === 'overview' ? '#' : '#view/' + view);

// Goes back to the list from an address that shows nothing any more, and keeps that address out of Back.
function leavePage(): void {
  history.replaceState(null, '', viewHash());
}

// What the charts of the opened pages show, until the page is reloaded. A failed one is read again when the user asks
// for it or connects to GitHub.
type Read<Name extends 'history' | 'opened'> = Answer<Name> | 'loading';
type Readings = { [Name in 'history' | 'opened']: Map<string, Read<Name>> };
const readings: Readings = { history: new Map(), opened: new Map() };
function forgetFailures(): void {
  for (const known of [readings.history, readings.opened])
    for (const [key, answer] of known) if (answer !== 'loading' && !answer.ok) known.delete(key);
}
function reading<Name extends 'history' | 'opened'>(name: Name, ...args: Calls[Name]['args']): Read<Name> {
  const known: Map<string, Read<Name>> = readings[name];
  const key: string = args.join(':');
  const answered: Read<Name> | undefined = known.get(key);
  if (answered) return answered;
  known.set(key, 'loading');
  call(name, ...args).then((answer: Answer<Name>): void => {
    known.set(key, answer);
    render();
  });
  return 'loading';
}
function readingsOf(repo: core.Repo): PageCharts {
  const { id, unavailable }: core.Repo = repo;
  if (id.startsWith('demo-')) return {};
  // What was read stays when the connection is closed. A failure does not: only a new connection can help then.
  const work = (kind: OpenedKind): Opened => {
    const known: Read<'opened'> | undefined = readings.opened.get(id + ':' + kind);
    return login || known === 'loading' || known?.ok ? reading('opened', id, kind) : 'offline';
  };
  return {
    ...(repo.registry === 'none' ? {} : { history: reading('history', repo.registry, repo.packageName) }),
    ...(unavailable ? {} : { issues: work('issues'), pulls: work('pulls') }),
  };
}

// The top bar is one line. When the menu does not fit, its texts become tooltips. When that is not enough, the app's
// name goes, too, and then the counts. Measured, because it depends on the counts and on the browser's font.
const bar: HTMLElement = part(document, '.topbar', HTMLElement);
const menu: Element = part(bar, '.nav-list', Element);
const barEnd: Element = part(bar, '.top-actions', Element);
let fittedMenu: string | null = '';
function fitBar(): void {
  fittedMenu = menu.textContent;
  const edge: number = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
  for (const fit of ['full', 'icons', 'logo', 'tight']) {
    bar.dataset.fit = fit;
    menu
      .querySelectorAll('.nav-label')
      .forEach((label: Element): boolean => label.classList.toggle('tip', fit !== 'full'));
    if (barEnd.getBoundingClientRect().right < edge + 1) return;
  }
}
new ResizeObserver(fitBar).observe(bar);

function render(): void {
  const repos: readonly core.Repo[] = portfolio.data;
  const inView = (name: core.View): core.Repo[] => repos.filter((repo: core.Repo): boolean => core.inView(repo, name));
  const active: core.Repo[] = inView('overview');
  const unavailable: number = inView('unavailable').length;
  const routed: boolean = location.hash.startsWith('#repo/');
  const help: boolean = /^#help(\/|$)/.test(location.hash);
  if (!routed && !help) view = routeView();
  if (view === 'unavailable' && !unavailable) {
    view = 'overview';
    if (!routed && !help) leavePage();
  }
  const meta: ViewTexts = views[view];
  const current: core.Repo | null | undefined = routed ? portfolio.find(routeId())?.data : null;
  if (routed && !current) {
    toast('Repository not found.', true);
    leavePage();
  }
  const [eyebrow = '', title = '', subtitle = '']: readonly string[] = current
    ? ['Repoatlas / repository', current.name, current.owner + '/' + current.name]
    : help
      ? ['Repoatlas / help', 'Help', 'What every field means, and how decisions are recommended.']
      : meta;
  text('eyebrow', eyebrow);
  text('pageTitle', title);
  text('pageSubtitle', subtitle);
  document.title = title + ' — Repoatlas';
  text('listHeading', meta[3]);
  text('listHint', meta[4]);
  parts(bar, '[data-view]', HTMLElement).forEach((link: HTMLElement): void => {
    const active: boolean = !current && link.dataset.view === (help ? 'help' : view);
    if (active === link.hasAttribute('aria-current')) return;
    if (!active) {
      link.removeAttribute('aria-current');
      return;
    }
    link.setAttribute('aria-current', 'page');
  });
  $('summary', SummaryCards).show(core.figures(repos, view));
  text('countAll', String(active.length));
  text('countMaintenance', String(inView('maintenance').length));
  text('countArchive', String(inView('archive').length));
  text('countArchived', String(inView('archived').length));
  text('countUnavailable', String(unavailable));
  $('unavailableNav').hidden = !unavailable;
  if (menu.textContent !== fittedMenu) fitBar(); // The counts change its width.
  const connection: HTMLElement = $('connectionButton');
  connection.classList.toggle('disconnected', !login);
  part(connection, '.tip', Element).textContent = login ? 'GitHub connection' : 'Connect to GitHub';
  // It does what the page is about. showRunning() below finds it by its action.
  const refresh: HTMLElement = $('refreshAll');
  refresh.dataset.action = current ? 'refresh:' + current.id : 'refreshAll';
  part(refresh, '.tip', Element).textContent = current ? 'Refresh this repository' : 'Refresh all repositories';
  const unread: number = notices.filter((notice: Notice): boolean => !notice.read).length;
  text('noticesTip', 'Notifications' + (unread ? ', ' + unread + ' unread' : ''));
  text('noticesCount', String(unread));
  $('noticesCount').hidden = !unread;
  if (noticeList.matches(':popover-open')) noticeList.show(notices, about);
  if (syncMessage) {
    // Without one, the banner keeps its texts while it closes.
    text('syncDetail', syncMessage);
    text('syncLabel', syncAccounts.has(login.toLowerCase()) ? 'Sync now' : 'Import repositories');
  }
  $('demoImport').hidden = !!login; // The sync banner offers the import then.
  // Last, because their height depends on what is in them.
  reveal($('syncBanner'), !!login && !!syncMessage);
  reveal(
    $('demoBanner'),
    repos.some((repo: core.Repo): boolean => repo.id.startsWith('demo-')),
  );
  $('emptyImport').hidden = !!login || !!repos.length;
  $('viewIntro').hidden = view === 'overview' || dismissed.has(view);
  if (view !== 'overview') {
    text('introTitle', meta[5]);
    text('introText', viewTexts()[view]);
  }
  text(
    'connectionStatus',
    login
      ? 'GitHub connection · ' + login + (lastSyncAt ? ' · last sync ' + clock(lastSyncAt) : '')
      : 'Not connected to GitHub.',
  );
  const selected: core.Repo[] = core.selectRepos(repos, {
    view,
    query: field('searchInput').value,
    decision: core.oneOf(core.decisions, field('decisionFilter').value) ?? null,
    status: core.oneOf(core.statuses, field('healthFilter').value) ?? null,
    sort: core.oneOf(core.sorts, field('sortSelect').value) ?? 'priority',
    hiddenTypes: $('typeFilter', TypeFilter).off,
  });
  $('typeFilter', TypeFilter).show(inView(view));
  $('repoList', RepoList).show(selected);
  $('repoList').hidden = !selected.length;
  $('emptyState').hidden = !!selected.length;
  text('emptyTitle', repos.length ? 'No matching repositories' : 'Portfolio is empty');
  text(
    'emptyText',
    repos.length
      ? 'Change the filters or add a repository.'
      : 'Import your GitHub repositories, or add them one by one.',
  );
  $('listView').hidden = !!current || help;
  $('helpPage').hidden = !help;
  $('repoPage').hidden = !current;
  $('repoPage', RepoPage).show(
    current ?? null,
    { href: viewHash(), text: view === 'overview' ? 'All repositories' : meta[1] },
    current ? readingsOf(current) : {},
  );
  showRunning();
  // Move focus only when a page opens, not when the open page shows a change.
  const page: string = current || help ? location.hash : '';
  if (page !== shownPage) {
    if (current) $('repoPageTitle').focus();
    else if (help) $('helpPage', HelpPage).show(page.slice(1));
  }
  shownPage = page;
}
window.addEventListener('hashchange', render);
$('repoPage').addEventListener('retry', (): void => {
  forgetFailures();
  render();
});

// Explanations open in another tab, so that nothing typed is lost.
for (const key of editable) {
  const link: HTMLAnchorElement = document.createElement('a');
  Object.assign(link, {
    href: '#help/' + explained[key],
    target: '_blank',
    className: 'explain',
    textContent: '?',
    title: 'Explanation, in a new tab',
    ariaLabel: 'Explanation of ' + topics[explained[key]] + ', in a new tab',
  });
  part(document, 'label[for=' + key + ']', Element).after(link);
}

// Says at a field what is wrong with it and puts the focus there, as the browser itself does for a required one. The
// next input or click takes it back, which also is before the browser looks at the fields of a form again.
function complain(id: string, message: string): void {
  const wrong: ReturnType<typeof field> = field(id);
  wrong.setCustomValidity(message);
  wrong.reportValidity();
  for (const type of ['input', 'click'])
    document.addEventListener(type, (): void => wrong.setCustomValidity(''), { once: true });
}

// The editor's fields as text. `shown` is what it was opened with: a field that still has that text was not edited.
const formValues = (): Record<string, string> =>
  Object.fromEntries(['repoSlug', ...editable].map((key: string): [string, string] => [key, field(key).value]));
let shown: Record<string, string> = formValues();

// Leaving the page ends the connection and what is running, and drops what the editor has not saved. The browser words
// the question itself. It asks only when the user has used the page, and never in Safari on iOS.
window.addEventListener('beforeunload', (event: BeforeUnloadEvent): void => {
  const form: Record<string, string> = formValues();
  const edited: boolean =
    $('repoDialog', HTMLDialogElement).open &&
    Object.keys(form).some((key: string): boolean => form[key] !== shown[key]);
  if (login || running.size || edited) event.preventDefault();
});

function openEditor(repo?: core.Repo): void {
  $('repoForm', HTMLFormElement).reset();
  field('repoId').value = repo?.id || '';
  field('repoSlug').value = repo ? repo.owner + '/' + repo.name : '';
  $('dialogTitle').textContent = repo ? 'Edit repository' : 'Add repository';
  $('dialogSubtitle').textContent = repo
    ? repo.owner + '/' + repo.name
    : 'Set a decision and add the details to track.';
  const defaults: Partial<Record<(typeof editable)[number], string | number>> = {
    decision: '',
    priority: 3,
    lifecycle: 'active',
    security: 'unknown',
    registry: 'none',
  };
  for (const key of editable) {
    const value: string | number =
      key === 'decision' && repo?.decisionSource === 'automatic' ? '' : (repo?.[key] ?? defaults[key] ?? '');
    field(key).value = key === 'lastPush' ? String(value).slice(0, 10) : String(value);
  }
  shown = formValues();
  updatePackage();
  field('decision').disabled = !!repo && core.isArchived(repo);
  const previous: core.DecisionEntry | undefined = repo?.decisionHistory.at(-1);
  $('decisionExplanation').textContent = repo
    ? (repo.decision
        ? repo.decision + ' · ' + (repo.decisionReason || 'Existing decision retained.')
        : 'Not decided yet.') + (previous ? ' Previous: ' + previous.decision + '.' : '')
    : 'A recommendation is calculated from available signals. You can override it.';
  $('deleteRepo').hidden = !repo;
  $('refreshOne').hidden = !repo || repo.id.startsWith('demo-');
  $('refreshOne').dataset.refresh = repo?.id ?? '';
  showRunning();
  openDialog('repoDialog');
  $('repoSlug').focus();
}

// Without a registry there is no package to name or count. What was typed stays, for when a registry is chosen again.
function updatePackage(): void {
  const registry: string = field('registry').value;
  $('packageName', HTMLInputElement).placeholder = registry === 'packagist' ? 'vendor/package' : '@scope/package';
  field('packageName').disabled = field('registryDownloads').disabled = registry === 'none';
}
$('registry').addEventListener('change', updatePackage);

$('repoForm').addEventListener('submit', async (event: SubmitEvent): Promise<void> => {
  event.preventDefault();
  const slug: core.Slug | null = core.parseRepo(field('repoSlug').value);
  if (!slug) {
    complain('repoSlug', 'Enter a valid GitHub identifier in owner/repository format.');
    return;
  }
  const id: string = field('repoId').value;
  const form: Record<string, string> = formValues();
  const edited = (key: string): boolean => !field(key).disabled && form[key] !== shown[key];
  // The name of a package means nothing without its registry, so both are saved when one was edited.
  const paired: readonly EditableField[] =
    edited('registry') || edited('packageName') ? ['registry', 'packageName'] : [];
  let wrong: string = ''; // The field that keeps this from being saved.
  const refuse = (key: string, message: string): Failed => {
    wrong = key;
    return fail('invalid', message);
  };
  // Everything is worked out from `current`, because a sync or another tab may have changed the entry since the editor
  // opened.
  const change: Change = (current: core.Portfolio): Result<core.Portfolio> => {
    const old: core.Repository | undefined = id ? current.find(id) : undefined;
    if (id && !old) return fail('missing', 'This repository is no longer in the portfolio.');
    // An untouched name is not a request for another repository, even when a sync saved a rename meanwhile.
    const { owner, name }: core.Slug = old && !edited('repoSlug') ? old.data : slug;
    const key: string = core.repoKey({ owner, name });
    const same: core.Repo | null = old && core.repoKey(old.data) === key ? old.data : null;
    if (!same && current.data.some((repo: core.Repo): boolean => core.repoKey(repo) === key))
      return refuse('repoSlug', 'This repository is already in the portfolio.');
    const values: Record<string, string | undefined> = Object.fromEntries(
      editable
        .filter(
          (field: EditableField): boolean => field !== 'decision' && (!same || edited(field) || paired.includes(field)),
        )
        .map((field: EditableField): [EditableField, string | undefined] => [field, form[field]]),
    );
    const read: Result<core.Repository> = core.Repository.parse({
      ...same,
      ...values,
      owner,
      name,
      id: same ? same.id : key,
    });
    if (!read.ok) return read;
    let updated: core.Repository = read.value;
    const { registry, packageName }: core.Repo = updated.data;
    // A registry is only saved with a valid package name.
    if (registry !== (values.registry ?? same?.registry))
      return refuse(
        'packageName',
        form.registry === 'packagist'
          ? 'Enter a valid Packagist package name, such as vendor/package.'
          : 'Enter a valid npm package name, such as @scope/package.',
      );
    // Values read from the previous package must not be attributed to a different one.
    if (same && (registry !== same.registry || packageName !== same.packageName))
      updated = updated.with({
        registryDownloads: edited('registryDownloads') ? updated.data.registryDownloads : null,
        registryDependents: null,
        packageDeprecated: null,
        packageDeprecationNote: '',
      });
    const next: Result<core.Portfolio> = old ? current.replace(old, updated) : current.add(updated);
    if (!next.ok) return next;
    const choice: core.Decision | null = core.oneOf(core.decisions, form.decision) ?? null;
    const decided: core.Portfolio = (same ? edited('decision') : choice)
      ? next.value.decide(updated, choice)
      : next.value;
    return ok(decided.reconcile(Date.now(), (repo: core.Repo): boolean => repo.id === updated.data.id));
  };
  const saved: Result<core.Portfolio> = await stored(
    (store: Store): Promise<Result<core.Portfolio>> => store.update(change),
  );
  if (!saved.ok && wrong) {
    complain(wrong, saved.failure.message);
    return;
  }
  if (!settle(saved)) return;
  $('repoDialog', HTMLDialogElement).close();
  toast('Portfolio details saved.' + (id || login ? '' : ' Connect a GitHub token to read its metrics.'));
  const added: core.Repository | undefined = id ? undefined : portfolio.find(core.repoKey(slug));
  if (added && login) refreshOne(added.data.id);
});

const refreshOne = (id: core.RepoId): Promise<void> =>
  during('refresh:' + id, async (): Promise<void> => {
    const read: Answer<'refresh'> = await call('refresh', id);
    if (!read.ok) {
      await metricsFailed([id], read.failure);
      return;
    }
    const { warnings }: Calls['refresh']['answer'] = read.value;
    await reportMetrics({ asked: [id], failed: warnings.length ? [id] : [], reason: warnings.join(' · ') });
    if (!warnings.length) toast('Metrics refreshed.');
  });

// The result of a sync leaves the banner by itself, but not from under the pointer or the keyboard focus.
function showSynced(message: string): void {
  syncMessage = message;
  const leave = (): void => {
    if (syncMessage !== message) return;
    if ($('syncBanner').matches(':hover, :has(:focus-visible)')) {
      setTimeout(leave, 1000);
      return;
    }
    syncMessage = '';
    render();
  };
  setTimeout(leave, 8000);
}

async function sync(automatic: boolean): Promise<void> {
  if (!login) return;
  const user: string = login;
  const account: string = user.toLowerCase();
  const task: Task = { job: 'sync', account };
  // The banner moves the page, so a sync that starts by itself later on does not open it. The progress bar shows that
  // one.
  if (!automatic || !lastSyncAt) syncMessage = 'Synchronizing repositories…';
  render();
  const synced: Answer<'sync'> = await call('sync');
  if (!synced.ok) {
    const { failure }: Failed = synced;
    const reason: string = ' did not finish. ' + failure.message + ' What was already saved is kept.';
    syncMessage = 'The sync' + reason;
    // Without a connection, disconnected() has already said why.
    if (login) await report(task, 'The sync of ' + user + reason, { retry: task, quiet: automatic, failure });
    render();
    return;
  }
  lastSyncAt = Date.now();
  if (!automatic) await setAutoSync(account, autoSyncPreference);
  const { summary: s, warnings, metrics }: Calls['sync']['answer'] = synced.value;
  let message: string =
    s.added +
    ' added · ' +
    s.unavailable +
    ' unavailable · ' +
    s.restored +
    ' restored · ' +
    s.decisionsChanged +
    ' decisions changed.';
  if (warnings.length) message += ' ' + warnings.length + ' verification warning(s). ' + warnings[0];
  if (syncMessage) showSynced('Last sync: ' + clock(lastSyncAt) + ' · ' + message);
  // The list compares the texts, so the time is only in the banner.
  const news: number | boolean =
    !automatic || s.added || s.unavailable || s.restored || s.decisionsChanged || warnings.length;
  await report(task, news ? 'Sync of ' + user + ': ' + message : '', { retry: warnings.length ? task : null });
  await reportMetrics(metrics);
}

$('syncButton').onclick = $('syncNow').onclick = (): Promise<void> =>
  during('sync', (): Promise<void> => {
    $('connectionDialog', HTMLDialogElement).close();
    return sync(false);
  });
$('closeSync').onclick = (): void => {
  syncMessage = '';
  render();
  $('connectionButton').focus(); // Its dialog can start a sync, too.
};
// Only closing it moves the page. When the view changes, the list is replaced as well, so render() shows or hides it at
// once.
$('closeIntro').onclick = async (): Promise<void> => {
  const closed: core.View = view;
  dismissed.add(closed);
  reveal($('viewIntro'), false);
  $('listHeading').focus();
  const saved: Result<void> = await stored((store: Store): Promise<Result<void>> => store.dismissed.set(closed, true));
  if (!saved.ok) toast('This could not be saved in this browser, so the introduction returns after a reload.', true);
};
function maybeAutoSync(): void {
  if (
    login &&
    syncAccounts.has(login.toLowerCase()) &&
    document.visibilityState === 'visible' &&
    Date.now() - lastSyncAt >= syncInterval
  )
    during('sync', (): Promise<void> => sync(true));
}
setInterval(maybeAutoSync, syncInterval);
document.addEventListener('visibilitychange', maybeAutoSync);

async function refreshAll(): Promise<void> {
  if (login && syncAccounts.has(login.toLowerCase())) {
    await sync(true);
    if (!login) return; // Disconnected meanwhile.
  }
  const ids: core.RepoId[] = portfolio.data
    .filter((repo: core.Repo): boolean => !repo.unavailable && !repo.id.startsWith('demo-'))
    .map((repo: core.Repo): core.RepoId => repo.id);
  if (!ids.length) {
    toast('Add your repositories before refreshing.');
    return;
  }
  if (connected()) await readMetrics(ids);
}
// Reads the metrics of all available repositories, or only of those that failed before. `ids` are the ones it is about.
async function readMetrics(ids: readonly core.RepoId[], again: boolean = false): Promise<void> {
  const read: Answer<'refreshAll'> = await call('refreshAll', again ? ids : undefined);
  if (!read.ok) {
    await metricsFailed(ids, read.failure);
    return;
  }
  const { total, updated, ...reading }: Calls['refreshAll']['answer'] = read.value;
  await reportMetrics(reading, total ? 'Refresh complete · ' + updated + '/' + total + ' updated.' : '');
  if (!total) toast('Nothing to refresh: these repositories are no longer in the portfolio.', true);
}
$('refreshAll').addEventListener('click', (): void => {
  const repo: core.Repo | undefined = portfolio.find(routeId())?.data;
  if (!repo) during('refreshAll', refreshAll);
  else if (repo.id.startsWith('demo-')) toast('Example data is not refreshed.');
  else if (connected()) refreshOne(repo.id);
});

$('refreshOne').addEventListener('click', async (): Promise<void> => {
  const id: string = field('repoId').value;
  if (!core.isRepoId(id) || !connected()) return;
  await refreshOne(id);
  const repo: core.Repo | undefined = portfolio.find(field('repoId').value)?.data;
  // Detection may have filled the registry and package name. What the user has typed stays.
  if (repo)
    for (const key of [
      'registry',
      'packageName',
      'registryDownloads',
      'releaseDownloads',
      'openIssues',
      'openPrs',
      'lastPush',
    ] as const) {
      if (field(key).value !== shown[key]) continue;
      const value: string = String(repo[key] ?? '');
      field(key).value = shown[key] = key === 'lastPush' ? value.slice(0, 10) : value;
    }
  updatePackage();
});

function openConnection(detail: string): void {
  field('githubToken').value = '';
  $('includeSecurity', HTMLInputElement).checked = !!options.security;
  $('includeCi', HTMLInputElement).checked = !!options.ci;
  $('autoSync', HTMLInputElement).checked = login ? syncAccounts.has(login.toLowerCase()) : true;
  $('connectionDetail').textContent = detail;
  $('disconnect').hidden = $('syncNow').hidden = !login;
  $('withoutToken').hidden = !!login;
  openDialog('connectionDialog');
}
$('demoImport').onclick = $('emptyImport').onclick = (): void => {
  openConnection('Not connected.');
  $('publicUser').focus();
};
$('publicForm').addEventListener('submit', (event: SubmitEvent): void => {
  event.preventDefault();
  const name: string | null = core.parseUser(field('publicUser').value);
  if (!name) {
    complain('publicUser', 'Enter a GitHub username, such as octocat.');
    return;
  }
  during('importPublic', (): Promise<void> => {
    $('connectionDialog', HTMLDialogElement).close();
    return importPublic(name);
  });
});
async function importPublic(name: string): Promise<void> {
  const task: Task = { job: 'import', user: name };
  const store: Result<Store> = await opened; // The worker does not create the database.
  const imported: Answer<'importPublic'> = store.ok ? await call('importPublic', name) : store;
  if (!imported.ok) {
    const { failure }: Failed = imported;
    await report(task, 'The import of ' + name + ' failed. ' + failure.message, { retry: task, failure });
    return;
  }
  const { added, refreshed, packages, unchecked, limited }: Calls['importPublic']['answer'] = imported.value;
  let message: string =
    added || refreshed
      ? name + ': ' + added + ' added · ' + refreshed + ' updated · ' + packages + ' new packages found.'
      : name + ' has no public repositories.';
  if (limited)
    message +=
      ' A rate limit stopped the search for packages. Import again later to check the remaining ' +
      unchecked +
      ' repositories.';
  else if (unchecked)
    message += ' Packages of ' + unchecked + ' repositories could not be read. Import again to retry.';
  await report(task, message, { retry: unchecked ? task : null });
}
// GitHub's GraphQL API has no anonymous access, so every refresh a user starts needs a token first.
function connected(why: string = 'Connect a GitHub token to refresh metrics.'): boolean {
  if (!login) openConnection(why);
  return !!login;
}

// Repeats what failed, one job after the other, like from the buttons that started it. What becomes of the
// notifications is up to report(), as for every job.
async function retry(failed: readonly Notice[]): Promise<void> {
  const tasks: Task[] = merge(failed.flatMap((notice: Notice): Task | never[] => notice.retry ?? []));
  if (
    tasks.some((task: Task): task is Exclude<Task, ImportTask> => task.job !== 'import') &&
    !connected('Connect a GitHub token to retry.')
  )
    return;
  const user: string = login;
  for (const task of tasks) {
    if (login !== user) return; // The connection ended meanwhile, and disconnected() has said so.
    if (task.job === 'import') await importPublic(task.user);
    else if (task.job === 'refresh') await readMetrics(task.ids, true);
    // With another token, this would import the repositories of the wrong account.
    else if (task.account !== user.toLowerCase())
      toast('Connect with a token of ' + task.account + ' to retry its sync.', true);
    else await sync(false);
  }
}
$('connectionButton').addEventListener('click', (): void =>
  openConnection(login ? 'Connected as ' + login + '.' : 'Not connected.'),
);
$('closeConnection').onclick = (): void => $('connectionDialog', HTMLDialogElement).close();
$('connectionDialog').addEventListener('close', (): void => {
  field('githubToken').value = '';
});
$('connectionForm').addEventListener('submit', async (event: SubmitEvent): Promise<void> => {
  event.preventDefault();
  const token: string = field('githubToken').value.trim();
  if (!token && !login) {
    complain('githubToken', 'Enter a GitHub token.');
    return;
  }
  const open: boolean | undefined = await during('connect', async (): Promise<boolean> => {
    const chosen: RefreshOptions = {
      security: $('includeSecurity', HTMLInputElement).checked,
      ci: $('includeCi', HTMLInputElement).checked,
    };
    const store: Result<Store> = await opened; // The worker does not create the database.
    const connection: Answer<'connect'> = store.ok ? await call('connect', token, chosen) : store;
    if (!connection.ok) {
      $('connectionDetail').textContent = connection.failure.message;
      render();
      return false;
    }
    const user: string = connection.value;
    login = user;
    options = chosen;
    forgetFailures();
    autoSyncPreference = $('autoSync', HTMLInputElement).checked;
    lastSyncAt = 0;
    if (!autoSyncPreference) await setAutoSync(user.toLowerCase(), false);
    syncMessage = syncAccounts.has(user.toLowerCase())
      ? ''
      : 'Import all repositories owned by ' + user + ' that are visible to this token.';
    $('connectionDialog', HTMLDialogElement).close();
    toast('GitHub connection opened: ' + user + '.');
    render();
    return true;
  });
  if (open && autoSyncPreference && syncAccounts.has(login.toLowerCase()))
    during('sync', (): Promise<void> => sync(true));
});
$('disconnect').onclick = (): void => {
  stop('The GitHub connection was closed.');
  $('connectionDialog', HTMLDialogElement).close();
  disconnected('GitHub connection closed.');
};

// Delegated from <main> so the list rows and the repository page share the same handlers.
const main: HTMLElement = part(document, 'main', HTMLElement);
function closest({ target }: Event, selector: string): HTMLElement | null {
  const found: Element | null = target instanceof Element ? target.closest(selector) : null;
  return found instanceof HTMLElement ? found : null;
}
main.addEventListener('change', async (event: Event): Promise<void> => {
  const select: EventTarget | null = event.target;
  if (!(select instanceof HTMLSelectElement) || !select.dataset.decision) return;
  const id: string = select.dataset.decision;
  const choice: core.Decision | null = core.oneOf(core.decisions, select.value) ?? null;
  if (!choice && select.value !== 'auto') return;
  const saved: boolean = await save((current: core.Portfolio): Result<core.Portfolio> => {
    const repository: core.Repository | undefined = current.find(id);
    if (!repository || core.isArchived(repository.data))
      return fail('missing', 'This repository was removed or archived meanwhile.');
    return ok(current.decide(repository, choice));
  });
  // Not saved, or the recommendation is the decision it already had: the list still shows what was picked.
  select.value = portfolio.find(id)?.data.decision ?? '';
  if (saved) toast('Decision saved.');
});
main.addEventListener('click', (event: PointerEvent): void => {
  const open: HTMLElement | null = closest(event, '[data-open]');
  if (open) {
    openEditor(portfolio.find(open.dataset.open ?? '')?.data);
    return;
  }
  const refresh: HTMLElement | null = closest(event, '[data-refresh]');
  const id: string = refresh?.dataset.refresh ?? '';
  if (core.isRepoId(id) && connected()) refreshOne(id);
});
noticeList.addEventListener('click', (event: PointerEvent): void => {
  const read: HTMLElement | null = closest(event, '[data-read]');
  if (read) readNotices(read.dataset.read);
  const again: Notice | undefined = notices.find(
    (notice: Notice): boolean => 'retry:' + notice.id === closest(event, '[data-action]')?.dataset.action,
  );
  if (again) during('retry:' + again.id, (): Promise<void> => retry([again]));
});
$('retryAll').onclick = (): Promise<void> => during('retryAll', (): Promise<void> => retry(notices));
$('readAll').onclick = (): Promise<void> => readNotices();
for (const id of ['searchInput', 'decisionFilter', 'healthFilter', 'sortSelect', 'typeFilter']) {
  $(id).addEventListener(id === 'searchInput' ? 'input' : 'change', render);
}
$('addButton').onclick = $('emptyAdd').onclick = (): void => openEditor();
// Escape hides a tooltip that covers something, until the pointer or the focus reaches a button again.
document.addEventListener('keydown', (event: KeyboardEvent): void => {
  if (event.key === 'Escape') bar.classList.add('tips-off');
});
for (const type of ['pointerover', 'focusin']) bar.addEventListener(type, (): void => bar.classList.remove('tips-off'));
$('closeDialog').onclick = $('cancelDialog').onclick = (): void => $('repoDialog', HTMLDialogElement).close();
$('deleteRepo').onclick = async (): Promise<void> => {
  const repo: core.Repo | undefined = portfolio.find(field('repoId').value)?.data;
  if (repo && confirm('Remove ' + core.repoKey(repo) + ' from the portfolio?')) {
    // Leave the removed repository's page without a "not found" toast, and keep it out of Back.
    if (portfolio.find(routeId())?.data === repo) leavePage();
    $('repoDialog', HTMLDialogElement).close();
    const removed: boolean = await save((current: core.Portfolio): Result<core.Portfolio> => {
      const entry: core.Repo | undefined = current.find(repo.id)?.data;
      return ok(current.filter((item: core.Repo): boolean => item !== entry));
    });
    if (removed) toast('Repository removed from the portfolio.');
  }
};
$('clearDemo').onclick = async (): Promise<void> => {
  if (
    await save(
      (current: core.Portfolio): Result<core.Portfolio> =>
        ok(current.filter((repo: core.Repo): boolean => !repo.id.startsWith('demo-'))),
    )
  )
    toast('Example data cleared.');
};

$('exportButton').onclick = (): void => {
  const content: string = JSON.stringify(
    { schemaVersion: 1, exportedAt: new Date().toISOString(), repositories: portfolio.data },
    null,
    2,
  );
  const url: string = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const link: HTMLAnchorElement = document.createElement('a');
  link.href = url;
  link.download = 'repoatlas-' + new Date().toISOString().slice(0, 10) + '.json';
  link.click();
  setTimeout((): void => URL.revokeObjectURL(url), 1000);
  toast('Portfolio exported to JSON.');
};
$('importButton').onclick = (): void => {
  if (!blocked('importJson')) $('importFile').click();
};
$('importFile').addEventListener(
  'change',
  (): Promise<void> =>
    during('importJson', async (): Promise<void> => {
      const input: HTMLInputElement = $('importFile', HTMLInputElement);
      const file: File | undefined = input.files?.[0];
      input.value = '';
      if (!file) return;
      const incoming: Result<core.Portfolio> = await guard(
        async (): Promise<Result<core.Portfolio>> =>
          file.size > 50 * 1024 * 1024
            ? fail('invalid', 'The file is too large.')
            : core.Portfolio.parseBackup(await file.text()),
      );
      if (!incoming.ok) {
        toast('Import failed: ' + incoming.failure.message, true);
        return;
      }
      const { value }: Done<core.Portfolio> = incoming;
      const [before, after]: number[] = [portfolio.data.length, value.data.length];
      if (!confirm('Replace the current ' + before + ' repositories with ' + after + ' repositories?')) return;
      const saved: Result<core.Portfolio> = await stored(
        (store: Store): Promise<Result<core.Portfolio>> => store.replace(value),
      );
      if (settle(saved)) toast('Portfolio imported.');
    }),
);

// Takes the cards' place until the saved repositories are read, so that the list does not jump.
$('summary', SummaryCards).show(core.figures([], routeView()));
start();
