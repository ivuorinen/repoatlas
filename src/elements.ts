import { draw, openedChart, releasesChart, table, weeksChart, type Chart, type Drawing } from './chart.ts';
import * as core from './core.ts';
import type { Progress } from './github.ts';
import { helpCards, helpLink, topics, type Topic } from './help.ts';
import type { Notice } from './notices.ts';
import type { History } from './registries.ts';

// The parts of the page that show data, as custom elements. They know neither the store nor the worker: app.ts gives them
// data and handles the clicks. They have no shadow DOM, because the page's one stylesheet should apply to them, too.

const esc = core.escapeHtml;
const icon = (name: string) => '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';

const parse = (html: string) => {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.firstElementChild!;
};

// The texts from which an element's children were made.
const made = new WeakMap<Element, string[]>();

// Gives `parent` one child per text and replaces only the children whose text is new, so that a live update leaves focus,
// selected text and open lists in all others alone. A replaced part gives focus to the same control in its successor.
function patch(parent: Element, texts: string[]) {
  const controls = 'a, button, input, select, [tabindex]';
  const before = made.get(parent) ?? [];
  made.set(parent, texts);
  texts.forEach((html, index) => {
    const old = parent.children[index];
    if (!old) parent.append(parse(html));
    else if (before[index] !== html) {
      const focused = [...old.querySelectorAll(controls)].indexOf(document.activeElement!);
      const element = parse(html);
      old.replaceWith(element);
      if (focused >= 0) element.querySelectorAll<HTMLElement>(controls)[focused]?.focus({ preventScroll: true });
    }
  });
  while (parent.children.length > texts.length) parent.lastElementChild!.remove();
}

// Movements follow Animate.css 4.1.1 (MIT, copyright 2020 Daniel Eden; later versions have another license), but take 300 ms.
// Opens or closes an element between nothing and its own size. `away` says where it comes from or goes to, when it also moves.
// The height is measured here, because only Chromium can animate to `auto` in CSS. An element that is still moving turns round.
function fold(element: HTMLElement, open: boolean, away: Keyframe = {}): Animation {
  const [moving] = element.getAnimations();
  if (moving) {
    moving.reverse();
    return moving;
  }
  const shut = {
    opacity: 0,
    height: 0,
    paddingBlock: 0,
    marginBlock: 0,
    borderBlockWidth: 0,
    overflow: 'clip',
    ...away,
  };
  const full = { height: element.offsetHeight + 'px', overflow: 'clip' };
  return element.animate(open ? [shut, full] : [full, shut], {
    duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300,
    easing: 'ease',
  });
}

// Shows or hides an element that moves what is below it. `hidden` has the new state at once, so calling this again changes
// nothing. On its way out, the element is also `inert`: still drawn, but it cannot be clicked, focused or read out.
export function reveal(element: HTMLElement, shown: boolean) {
  if (element.hidden !== shown) return;
  element.hidden = !shown;
  element.inert = !shown;
  fold(element, shown).onfinish = () => {
    element.inert = false;
  };
}

const typeNames: Record<core.RepoType, [one: string, icon: string, many: string]> = {
  public: ['Public', 'globe', 'Public'],
  private: ['Private', 'lock', 'Private'],
  internal: ['Internal', 'building', 'Internal'],
  source: ['Source', 'repo', 'Sources'],
  fork: ['Fork', 'fork', 'Forks'],
  template: ['Template', 'template', 'Templates'],
  mirror: ['Mirror', 'mirror', 'Mirrors'],
  archived: ['Archived', 'archive', 'Archived'],
};

// A plain repository gets no badge for being one.
function badges(repo: core.Repo, full = false) {
  return core
    .typesOf(repo)
    .filter(type => type !== 'source')
    .map(type => {
      const text = full && type === 'fork' && repo.forkParent ? 'Fork of ' + repo.forkParent : typeNames[type][0];
      return '<span class="badge badge-' + type + '">' + icon(typeNames[type][1]) + esc(text) + '</span>';
    })
    .join('');
}

function pill(repo: core.Repo) {
  let label = 'Not assessed';
  let style = 'neutral';
  if (core.isArchived(repo)) label = 'Archived';
  else if (repo.security === 'blocked') {
    label = 'Risk';
    style = 'bad';
  } else if (repo.security === 'attention' || (repo.dependabotOpen ?? 0) > 0) {
    label = 'Security';
    style = 'warn';
  } else if (repo.lifecycle === 'legacy' || repo.lifecycle === 'maintenance') {
    label = repo.lifecycle === 'legacy' ? 'Legacy' : 'Maintenance';
    style = 'warn';
  } else if (core.isArchiveCandidate(repo)) {
    label = 'Archive review';
    style = 'warn';
  } else if (repo.security === 'good') {
    label = 'Monitored';
    style = 'good';
  }
  return '<span class="pill status-' + style + '"><i class="pill-dot"></i>' + label + '</span>';
}

// The decision select, shared by the list row and the repository page; changes are handled by `[data-decision]` listeners.
function decisionSelect(repo: core.Repo) {
  // A repository that a running sync has just added has no decision yet; the sync decides at its end.
  const options =
    (repo.decision ? '' : '<option value="" selected disabled>Not decided yet</option>') +
    core.decisions
      .map(value => '<option' + (value === repo.decision ? ' selected' : '') + '>' + value + '</option>')
      .join('') +
    '<option value="auto">Use automatic recommendation</option>';
  return (
    '<select class="decision-select' +
    (repo.decision ? ' decision-' + repo.decision : '') +
    '" data-decision="' +
    esc(repo.id) +
    '" aria-label="Decision: ' +
    esc(core.repoKey(repo)) +
    '"' +
    (core.isArchived(repo) ? ' disabled' : '') +
    '>' +
    options +
    '</select>'
  );
}

// One text per table cell.
function cells(repo: core.Repo): string[] {
  const slug = core.repoKey(repo);
  const initials = repo.name.slice(0, 2).toUpperCase();
  const registry = { none: '—', npm: 'NPM', packagist: 'Packagist' }[repo.registry];
  const decisionSource = !repo.decision ? '—' : repo.decisionSource === 'automatic' ? 'Recommended' : 'Manual';
  const release = repo.significantRelease || repo.lastRelease || '—';
  const latest =
    repo.significantRelease && repo.lastRelease && repo.significantRelease !== repo.lastRelease
      ? ' · latest ' + repo.lastRelease
      : '';
  const security = repo.dependabotOpen == null ? '' : ' · ' + core.formatNumber(repo.dependabotOpen) + ' alerts';
  const url = 'https://github.com/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name);
  // A number stays on one line with its word.
  const work = (issues: number | null, prs: number | null) =>
    core.formatNumber(issues) + '&nbsp;issues · ' + core.formatNumber(prs) + '&nbsp;PRs';
  return [
    '<td><div class="repo-name"><span class="repo-avatar">' +
      esc(initials) +
      '</span><div><a class="repo-link" href="#repo/' +
      esc(encodeURIComponent(repo.id)) +
      '"><strong>' +
      esc(repo.name) +
      '</strong></a><small>' +
      esc(repo.owner) +
      badges(repo) +
      '</small></div></div></td>',
    '<td>' +
      decisionSelect(repo) +
      '<div class="metrics-sub" title="' +
      esc(repo.decisionReason) +
      '">' +
      decisionSource +
      '</div></td>',
    '<td><div class="metrics-main">' +
      core.formatNumber(repo.registryDownloads) +
      '</div><div class="metrics-sub">' +
      registry +
      '</div></td>',
    '<td><div class="metrics-main">' +
      core.formatNumber(repo.dependents) +
      '</div><div class="metrics-sub">' +
      core.formatNumber(repo.internalUsers) +
      ' internal</div></td>',
    '<td><div class="metrics-main">' +
      esc(release) +
      '</div><div class="metrics-sub">' +
      core.formatNumber(repo.releaseDownloads) +
      ' downloads' +
      esc(latest) +
      '</div></td>',
    '<td><div class="metrics-main">' + work(repo.openIssues, repo.openPrs) + '</div></td>',
    '<td><div class="metrics-main">' +
      work(repo.internalIssues, repo.internalPrs) +
      '</div><div class="metrics-sub">Automated: ' +
      work(repo.botIssues, repo.botPrs) +
      '</div></td>',
    '<td>' + pill(repo) + '<div class="metrics-sub">' + esc(security.replace(/^ · /, '')) + '</div></td>',
    '<td><div class="metrics-main">' +
      core.formatAge(core.activityDate(repo)) +
      '</div><div class="metrics-sub">Priority ' +
      repo.priority +
      '</div></td>',
    '<td><div class="row-actions"><button class="row-action" data-open="' +
      esc(repo.id) +
      '" aria-label="Edit ' +
      esc(slug) +
      '">' +
      icon('edit') +
      '</button>' +
      '<a class="row-action" href="' +
      esc(url) +
      '" target="_blank" rel="noopener noreferrer" aria-label="Open on GitHub">' +
      icon('external') +
      '</a></div></td>',
  ];
}

function when(value: string) {
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return '—';
  return (
    '<time datetime="' +
    esc(value) +
    '" title="' +
    esc(new Date(date).toISOString().slice(0, 10)) +
    '">' +
    esc(core.formatAge(value)) +
    '</time>'
  );
}

type Link = { href: string; text: string };

// Names with their values. Each name leads to its explanation, so one without an explanation does not compile.
const facts = (items: [topic: Topic, html: string][]) =>
  items
    .map(([topic, html]) => '<div><dt>' + helpLink(topic, topics[topic]) + '</dt><dd>' + html + '</dd></div>')
    .join('');

// One text for the bar at the top and one per card. `back` leads to the list the page was opened from.
function pageParts(repo: core.Repo, back: Link): string[] {
  const number = (value: number | null) => esc(core.formatNumber(value));
  const githubUrl = 'https://github.com/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name);
  const packageUrl = core.packageUrl(repo);
  const registry = { none: '', npm: 'npm', packagist: 'Packagist' }[repo.registry];
  const labels =
    badges(repo, true) +
    (repo.unavailable ? '<span class="badge badge-unavailable">' + icon('info') + 'Unavailable</span>' : '');
  const topicList = repo.topics.length
    ? repo.topics.map(topic => '<span class="topic">' + esc(topic) + '</span>').join('')
    : '—';
  const outside = core.outsideStars(repo);
  const stars =
    outside != null
      ? number(outside) + ' from others · ' + number(repo.stars) + ' total'
      : repo.stars != null
        ? number(repo.stars) + ' total'
        : '—';
  const ci =
    { passing: 'Passing', failing: 'Failing', none: 'No runs', unknown: 'Not checked' }[repo.ciStatus] +
    (repo.ciRefreshed ? ' · checked ' + when(repo.ciRefreshed) : '');
  const alerts =
    repo.dependabotOpen == null
      ? '—'
      : number(repo.dependabotOpen) + ' open · ' + number(repo.severeAlerts) + ' high or critical';
  const packageState =
    repo.packageDeprecated == null
      ? '—'
      : repo.packageDeprecated
        ? (repo.registry === 'packagist' ? 'Abandoned' : 'Deprecated') +
          (repo.packageDeprecationNote ? ': ' + esc(repo.packageDeprecationNote) : '')
        : 'Active';
  const release = repo.lastRelease
    ? esc(repo.lastRelease) + (repo.lastReleaseDate ? ' · ' + when(repo.lastReleaseDate) : '')
    : '—';
  const metrics = facts([
    ['registry-downloads', repo.registry === 'none' ? '—' : number(repo.registryDownloads) + ' · ' + registry],
    ['package-status', packageState],
    ['dependents', number(repo.dependents)],
    ['registry-dependents', number(repo.registryDependents)],
    ['image-downloads', number(repo.imageDownloads)],
    ['internal-users', number(repo.internalUsers)],
    ['stars', stars],
    ['watchers', number(repo.watchers)],
    ['forks', number(repo.forks)],
    ['external-issues', number(repo.openIssues)],
    ['external-prs', number(repo.openPrs)],
    ['internal-issues', number(repo.internalIssues)],
    ['internal-prs', number(repo.internalPrs)],
    ['automated-issues', number(repo.botIssues)],
    ['automated-prs', number(repo.botPrs)],
    ['dependabot-alerts', alerts],
    ['ci', ci],
    ['last-human-commit', when(repo.lastCommit)],
    ['last-change', when(repo.lastChange)],
    ['last-push', when(repo.lastPush)],
    ['latest-release', release],
    ['commits-since-release', number(repo.commitsSinceRelease)],
    ['significant-release', esc(repo.significantRelease || '—')],
    ['metrics-refreshed', when(repo.refreshed)],
    ['dependabot-refreshed', when(repo.securityRefreshed)],
  ]);
  const [source, reason] = !repo.decision
    ? ['Not decided yet', 'The next finished sync recommends a decision.']
    : [
        repo.decisionSource === 'automatic' ? 'Recommended automatically' : 'Selected manually',
        repo.decisionReason || 'Existing decision retained.',
      ];
  const history = [...(repo.decisionHistory ?? [])]
    .reverse()
    .map(
      entry =>
        '<li>' +
        when(entry.at) +
        ' <b>' +
        esc(entry.decision) +
        '</b> · ' +
        (entry.source === 'automatic' ? 'recommended' : 'manual') +
        ' · ' +
        esc(entry.reason) +
        '</li>',
    )
    .join('');
  const link = (href: string, text: string) =>
    '<a class="button button-small" href="' +
    esc(href) +
    '" target="_blank" rel="noopener noreferrer">' +
    icon('external') +
    esc(text) +
    '</a>';
  return [
    '<div class="repo-page-bar"><a class="back-link" href="' +
      esc(back.href) +
      '">← ' +
      esc(back.text) +
      '</a><div class="repo-page-actions">' +
      '<button class="button button-small" data-open="' +
      esc(repo.id) +
      '">' +
      icon('edit') +
      'Edit</button>' +
      '<button class="button button-small" data-refresh="' +
      esc(repo.id) +
      '"' +
      (repo.id.startsWith('demo-') ? ' hidden' : '') +
      '>' +
      icon('refresh') +
      'Refresh metrics</button>' +
      link(githubUrl, 'Open on GitHub') +
      (packageUrl ? link(packageUrl, 'Open on ' + registry) : '') +
      '</div></div>',
    '<article class="repo-card"><h2 id="repoPageTitle" tabindex="-1">About ' +
      esc(repo.name) +
      '</h2>' +
      '<p class="repo-description">' +
      esc(repo.description || 'No description.') +
      '</p>' +
      (labels ? '<div class="repo-labels">' + labels + '</div>' : '') +
      '<dl class="repo-facts">' +
      facts([
        ['topics', topicList],
        ['license', esc(repo.license || '—')],
        ['default-branch', esc(repo.defaultBranch || '—')],
        ['package', repo.registry !== 'none' && repo.packageName ? esc(registry + ' · ' + repo.packageName) : '—'],
      ]) +
      '</dl></article>',
    '<article class="repo-card"><h2>Decision</h2><div class="repo-decision">' +
      decisionSelect(repo) +
      '<p><b>' +
      esc(source) +
      '.</b> ' +
      esc(reason) +
      ' ' +
      helpLink('recommendations', 'How decisions are recommended') +
      '</p></div>' +
      '<h3>Earlier decisions</h3>' +
      (history
        ? '<p class="repo-hint">Each date is when that decision was replaced.</p><ol class="repo-history">' +
          history +
          '</ol>'
        : '<p class="repo-hint">No earlier decisions.</p>') +
      '</article>',
    '<article class="repo-card"><h2>Metrics</h2><dl class="repo-metrics">' + metrics + '</dl></article>',
    '<article class="repo-card"><h2>Notes</h2><h3>Lifecycle rationale</h3><p class="repo-text">' +
      esc(repo.lifecycleNote || '—') +
      '</p>' +
      '<h3>Notes</h3><p class="repo-text">' +
      esc(repo.notes || '—') +
      '</p></article>',
  ];
}

// Contains a normal table, because Safari has no custom elements based on <tr>.
export class RepoList extends HTMLElement {
  #rows = new Map<string, { repo: core.Repo; row: Element }>();
  #hour = 0;

  // Shows these repositories in this order. The same object as last time means that nothing in it changed (core.keepUnchanged),
  // so its row is not even compared.
  show(repos: readonly core.Repo[]) {
    // The rows contain ages, which grow without any change to the data.
    const hour = Math.floor(Date.now() / 3600000);
    const older = hour !== this.#hour;
    this.#hour = hour;
    const body = this.querySelector('tbody')!;
    const focused = document.activeElement;
    const wanted = new Set(repos.map(repo => repo.id));
    for (const [id, { row }] of this.#rows)
      if (!wanted.has(id)) {
        row.remove();
        this.#rows.delete(id);
      }
    repos.forEach((repo, index) => {
      let entry = this.#rows.get(repo.id);
      if (!entry) {
        const texts = cells(repo);
        entry = { repo, row: parse('<tr data-row="' + esc(repo.id) + '">' + texts.join('') + '</tr>') };
        made.set(entry.row, texts);
        this.#rows.set(repo.id, entry);
      } else if (entry.repo !== repo || older) {
        patch(entry.row, cells(repo));
        entry.repo = repo;
      }
      // When one row moved down, take it out of the way instead of moving every row it passed. Its own turn comes later.
      if (body.children[index + 1] === entry.row) body.append(body.children[index]!);
      if (body.children[index] !== entry.row) body.insertBefore(entry.row, body.children[index] ?? null);
    });
    // Moving a row takes the focus away from it.
    if (focused instanceof HTMLElement && focused.isConnected && document.activeElement !== focused)
      focused.focus({ preventScroll: true });
  }
}

// What the charts of a repository's page show. Without a value there is no such chart.
type Opened = core.OpenedWork | 'loading' | 'offline' | Error;
export interface PageCharts {
  history?: History | null | 'loading' | Error; // null: the registry does not know the package.
  issues?: Opened;
  pulls?: Opened;
}
const openedKinds = [
  ['issues', 'Issues opened per week', ['issue', 'issues']],
  ['pulls', 'PRs opened per week', ['PR', 'PRs']],
] as const;
// The chart, or a text that says why there is none.
function openedContent(read: Opened, unit: [string, string]) {
  const many = unit[1];
  if (read === 'offline') return 'Connect to GitHub to see when ' + many + ' were opened.';
  if (read === 'loading') return 'Reading when ' + many + ' were opened…';
  if (read instanceof Error) return read;
  if (read.weeks.length) return openedChart(read.weeks, unit);
  if (read.cut) return 'Too many ' + many + ' were opened to count a full week.';
  return 'No ' + many + ' were opened in the last ' + core.limits.chartWeeks + ' full weeks.';
}

export class RepoPage extends HTMLElement {
  show(repo: core.Repo | null, back: Link, { history, ...opened }: PageCharts = {}) {
    const parts = repo ? pageParts(repo, back) : [];
    const files = repo?.releases.some(release => release.downloads);
    const card = (name: string) =>
      '<article class="repo-card"><data-chart class="' + name + '"></data-chart></article>';
    parts.splice(
      3,
      0,
      // The other two can appear while the page is open. After these, they do not take their places.
      ...openedKinds.flatMap(([kind]) => (opened[kind] ? [card('of-' + kind)] : [])),
      ...(history !== undefined ? [card('of-weeks')] : []),
      ...(files ? [card('of-releases')] : []),
    );
    patch(this, parts);
    if (!repo) return;
    if (history !== undefined) {
      const registry = repo.registry === 'npm' ? 'npm' : 'Packagist';
      this.querySelector<DataChart>('.of-weeks')!.show(
        'Downloads per week',
        registry + ' package ' + repo.packageName + ', full weeks from Monday to Sunday (UTC)',
        history === 'loading'
          ? 'Reading the download history…'
          : history === null
            ? registry + ' does not know this package.'
            : history instanceof Error
              ? history
              : history.weeks.length
                ? weeksChart(history)
                : 'There is no full week of downloads yet.',
      );
    }
    if (files)
      this.querySelector<DataChart>('.of-releases')!.show(
        'Downloads per release',
        'Files attached to the newest GitHub releases, counted from publication until the last refresh',
        releasesChart(repo.releases),
      );
    for (const [kind, title, unit] of openedKinds) {
      const read = opened[kind];
      if (!read) continue;
      const cut = typeof read === 'object' && 'cut' in read && read.cut;
      this.querySelector<DataChart>('.of-' + kind)!.show(
        title,
        'Full weeks from Monday to Sunday (UTC), with those closed by now' +
          (cut
            ? '. Earlier weeks are missing: only the newest ' + core.formatNumber(core.limits.listItems) + ' were read'
            : ''),
        openedContent(read, [...unit]),
      );
    }
  }
}

// Numbers over time. The pointer, a finger or the arrow keys read single points, and a table has the same numbers.
export class DataChart extends HTMLElement {
  #shown = '';
  #chart: Chart | null = null;
  #drawing: Drawing | null = null;
  #width = 0;
  #point = 0;
  #resize = new ResizeObserver(() => {
    if (this.clientWidth !== this.#width) this.#draw();
  });

  constructor() {
    super();
    for (const type of ['pointermove', 'pointerdown', 'pointerleave'] as const)
      this.addEventListener(type, event => this.#follow(event));
    this.addEventListener('focusin', event => {
      if (event.target === this.#plot) this.#read(this.#point);
    });
    this.addEventListener('focusout', () => this.#read(null));
    this.addEventListener('keydown', event => {
      if (event.target !== this.#plot) return;
      if (event.key === 'Escape') {
        this.#read(null);
        return;
      }
      const end = this.#chart!.points.length - 1;
      const next = {
        ArrowLeft: this.#point - 1,
        ArrowDown: this.#point - 1,
        ArrowRight: this.#point + 1,
        ArrowUp: this.#point + 1,
        Home: 0,
        End: end,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      this.#read(Math.min(Math.max(next, 0), end));
    });
  }
  connectedCallback() {
    this.#resize.observe(this);
  }
  disconnectedCallback() {
    this.#resize.disconnect();
  }
  get #plot() {
    return this.querySelector<HTMLElement>('.chart-plot');
  }

  // A text says why there is no chart. After an error the user can try again, which the page hears as a `retry` event.
  show(title: string, hint: string, content: Chart | string | Error) {
    const failed = content instanceof Error;
    const shown = JSON.stringify([title, hint, failed ? content.message : content]);
    if (shown === this.#shown) return;
    this.#shown = shown;
    this.#chart = failed || typeof content === 'string' ? null : content;
    const marks = this.#chart?.marks.length
      ? ' <span class="chart-key"><svg width="9" height="8" aria-hidden="true"><path class="chart-mark" d="M0 0h9l-4.5 8z"/></svg> Release</span>'
      : '';
    const parts = (this.#chart?.parts ?? [])
      .map(
        (name, index) =>
          ' <span class="chart-key"><svg width="9" height="9" aria-hidden="true"><rect class="chart-part-' +
          index +
          '" width="9" height="9" rx="2"/></svg> ' +
          esc(name) +
          '</span>',
      )
      .join('');
    patch(this, [
      '<div><h2 tabindex="-1">' + esc(title) + '</h2><p class="repo-hint">' + esc(hint) + marks + parts + '</p></div>',
      ...(this.#chart
        ? [
            '<div class="chart-plot" tabindex="0" role="slider" aria-label="' +
              esc(title) +
              '" aria-valuemin="1"><div class="chart-canvas"></div><div class="chart-readout" hidden><b></b><span></span><span></span></div></div>',
            '<details class="chart-table"><summary>Show as a table</summary>' + table(this.#chart) + '</details>',
          ]
        : [
            '<div class="chart-message"><p role="status">' +
              esc(failed ? 'This could not be read: ' + content.message : content) +
              '</p>' +
              (failed ? '<button class="button button-small">' + icon('refresh') + 'Try again</button>' : '') +
              '</div>',
          ]),
    ]);
    const retry = this.querySelector('button');
    if (retry)
      retry.onclick = () => {
        this.querySelector('h2')!.focus(); // The button is about to go away.
        this.dispatchEvent(new Event('retry', { bubbles: true }));
      };
    if (!this.#chart) return;
    this.#point = this.#chart.points.length - 1;
    this.#plot!.setAttribute('aria-valuemax', String(this.#chart.points.length));
    this.#draw();
  }

  #draw() {
    this.#width = this.clientWidth;
    if (!this.#chart || !this.#width) return;
    this.#drawing = draw(this.#chart, this.#width);
    this.querySelector('.chart-canvas')!.innerHTML = this.#drawing.svg;
    this.#read(document.activeElement === this.#plot ? this.#point : null);
  }

  #follow(event: PointerEvent) {
    const plot = this.#plot;
    if (!this.#drawing || !plot) return;
    if (event.type === 'pointerleave' || !plot.contains(event.target as Node)) {
      if (document.activeElement !== plot) this.#read(null);
      return;
    }
    const at = event.clientX - plot.getBoundingClientRect().left;
    const distance = (index: number) => Math.abs(this.#drawing!.x[index]! - at);
    this.#read(
      this.#drawing.x.reduce((nearest, _, index) => (distance(index) < distance(nearest) ? index : nearest), 0),
    );
  }

  // Shows one point next to the chart and tells screen readers about it, or shows none.
  #read(point: number | null) {
    const plot = this.#plot;
    if (!plot || !this.#chart || !this.#drawing) return;
    if (point !== null) this.#point = point;
    const { label, value, detail } = this.#chart.points[this.#point]!;
    const total = value.toLocaleString('en-US') + ' ' + this.#chart.unit[value === 1 ? 0 : 1];
    const more = !detail ? '' : this.#chart.kind === 'line' ? 'Released ' + detail : detail;
    plot.setAttribute('aria-valuenow', String(this.#point + 1));
    plot.setAttribute('aria-valuetext', label + ': ' + total + (more && '. ' + more));
    const x = this.#drawing.x[this.#point]!;
    const cursor = plot.querySelector('.chart-cursor');
    cursor?.setAttribute('visibility', point === null ? 'hidden' : 'visible');
    cursor?.querySelector('line')?.setAttribute('transform', 'translate(' + x + ')');
    cursor
      ?.querySelector('circle')
      ?.setAttribute('transform', 'translate(' + x + ' ' + this.#drawing.y[this.#point] + ')');
    plot
      .querySelectorAll('.chart-bar')
      .forEach(bar =>
        bar.classList.toggle('active', point !== null && bar.getAttribute('data-point') === String(point)),
      );
    const readout = plot.querySelector<HTMLElement>('.chart-readout')!;
    readout.hidden = point === null;
    [total, label, more].forEach((text, index) => {
      readout.children[index]!.textContent = text;
    });
    // Beside the point, on the side with room. Measured from the left edge, because the box gets narrower near the right one.
    readout.style.left = '0';
    const right = x + 12 + readout.offsetWidth <= this.#width;
    readout.style.left = Math.max(0, right ? x + 12 : x - 12 - readout.offsetWidth) + 'px';
  }
}

// The figures at the top of a view, one card each.
export class SummaryCards extends HTMLElement {
  show(figures: core.Figure[]) {
    patch(
      this,
      figures.map(
        ({ label, icon: name, tone, value, note }) =>
          '<article class="summary-card"><div class="summary-head">' +
          label +
          ' <span class="summary-icon ' +
          tone +
          '">' +
          icon(name) +
          '</span></div>' +
          '<div class="summary-num">' +
          value +
          '</div><div class="summary-foot">' +
          note +
          '</div></article>',
      ),
    );
  }
}

// Messages at the edge of the window. Errors stay until they are closed; the others leave after five seconds.
export class ToastList extends HTMLElement {
  // `closed` runs when the user closes the message, not when it leaves by itself.
  show(message: string, error: boolean, closed = () => {}) {
    this.place();
    const items = this.#current();
    // A repeated message replaces the first one. With four on the screen, the oldest makes room, errors last.
    const old =
      items.find(item => item.querySelector('p')!.textContent === message) ??
      (items.length < 4 ? null : (items.find(item => !item.classList.contains('error')) ?? items[0]));
    if (old) this.#dismiss(old);
    const item = parse(
      '<div class="toast' +
        (error ? ' error" role="alert' : '') +
        '">' +
        icon(error ? 'alert' : 'info') +
        '<p>' +
        esc(message) +
        '</p>' +
        '<button type="button" class="toast-close" aria-label="Dismiss">×</button></div>',
    ) as HTMLElement;
    item.querySelector('button')!.onclick = () => {
      const items = this.#current();
      const index = items.indexOf(item);
      this.#dismiss(item);
      (items[index + 1] ?? items[index - 1])?.querySelector('button')?.focus();
      closed();
    };
    this.append(item);
    // Not a CSS animation: that would run again whenever the list moves.
    fold(item, true, ToastList.#right);
    if (error) return;
    const leave = () => {
      if (!item.inert && this.matches(':hover, :focus-within')) setTimeout(leave, 1000);
      else this.#dismiss(item);
    };
    setTimeout(leave, 5000);
  }

  // fadeInRight and fadeOutRight.
  static readonly #right = { transform: 'translateX(100%)' };

  // Those that are not on their way out.
  #current() {
    return [...this.children].filter((item): item is HTMLElement => item instanceof HTMLElement && !item.inert);
  }

  // More than one of the button, the timer and a new message can ask for the same one.
  #dismiss(item: HTMLElement) {
    if (item.inert) return;
    item.inert = true;
    fold(item, false, ToastList.#right).onfinish = () => item.remove();
  }

  // Everything outside an open dialog is inactive, so the messages have to be inside it. The connection dialog can open on
  // top of the editor and comes after it in the page. The open list of notifications would cover them, and a click on one
  // would close it.
  place() {
    const home = [...document.querySelectorAll('dialog[open], :popover-open')].at(-1) ?? document.body;
    if (this.parentElement !== home) home.append(this);
  }
}

// How far the running job is. Only the step is announced to screen readers, not every count.
export class SyncProgress extends HTMLElement {
  show(progress: Progress | null) {
    const step = this.querySelector('[role=status]')!;
    const bar = this.querySelector('progress')!;
    this.classList.toggle('running', !!progress);
    if (step.textContent !== (progress?.step ?? '')) step.textContent = progress?.step ?? '';
    this.querySelector('span')!.textContent = progress?.total ? progress.done + ' of ' + progress.total : '';
    if (progress?.total) {
      bar.max = progress.total;
      bar.value = progress.done;
    } else bar.removeAttribute('value'); // Without a value, the bar shows that something is running.
  }
}

// One checkbox for each type of repository in the list, with how many there are. What is not checked is hidden.
export class TypeFilter extends HTMLElement {
  readonly off = new Set<core.RepoType>();

  constructor() {
    super();
    // These run before the page's own listeners, which then find the new state in `off`.
    this.addEventListener('change', event => {
      const box = event.target;
      if (!(box instanceof HTMLInputElement)) return;
      if (box.checked) this.off.delete(box.value as core.RepoType);
      else this.off.add(box.value as core.RepoType);
    });
    this.addEventListener('click', event => {
      if (!(event.target instanceof HTMLButtonElement)) return;
      this.off.clear();
      this.querySelector('input')!.focus(); // The button is about to go away.
      this.dispatchEvent(new Event('change'));
    });
  }

  // `repos` is the whole list of the current view.
  show(repos: readonly core.Repo[]) {
    const counts = new Map<core.RepoType, number>();
    for (const type of repos.flatMap(core.typesOf)) counts.set(type, (counts.get(type) ?? 0) + 1);
    // An unchecked one stays also when there is nothing left to hide, or it could not be checked again.
    const types = core.repoTypes.filter(type => type !== 'archived' && (counts.has(type) || this.off.has(type)));
    patch(this, [
      ...types.map(
        type =>
          '<label class="type"><input type="checkbox" value="' +
          type +
          '">' +
          icon(typeNames[type][1]) +
          typeNames[type][2] +
          ' <span>' +
          (counts.get(type) ?? 0) +
          '</span></label>',
      ),
      ...(this.off.size ? ['<button type="button" class="type-all">Show all types</button>'] : []),
    ]);
    this.querySelectorAll('input').forEach(box => {
      box.checked = !this.off.has(box.value as core.RepoType);
    });
  }
}

customElements.define('summary-cards', SummaryCards);
customElements.define('type-filter', TypeFilter);
customElements.define('sync-progress', SyncProgress);
customElements.define('toast-list', ToastList);

export class NoticeList extends HTMLElement {
  #entries = new Map<string, HTMLElement>();

  // Shows these notifications in this order; `about` gives the text of one. There is one element per id and not per position,
  // because new ones come first: a button with the focus would then belong to another notification.
  show(notices: readonly Notice[], about: (notice: Notice) => string) {
    const list = this.querySelector('ul')!;
    const focused = this.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const before = [...list.children];
    const from = before.findIndex(entry => entry.contains(focused));
    const wanted = new Set(notices.map(notice => notice.id));
    for (const [id, entry] of this.#entries)
      if (!wanted.has(id)) {
        entry.remove();
        this.#entries.delete(id);
      }
    notices.forEach((notice, index) => {
      const entry = this.#entries.get(notice.id) ?? document.createElement('li');
      this.#entries.set(notice.id, entry);
      entry.className = notice.read ? 'notice' : 'notice unread';
      const at = new Date(notice.at);
      patch(entry, [
        icon(notice.error ? 'alert' : 'info'),
        '<p>' + esc(about(notice)) + '</p>',
        '<time datetime="' +
          at.toISOString() +
          '">' +
          at.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) +
          '</time>',
        '<div class="notice-actions">' +
          (notice.retry
            ? '<button type="button" class="button button-quiet button-small" data-action="retry:' +
              esc(notice.id) +
              '">' +
              icon('refresh') +
              'Retry</button>'
            : '') +
          (notice.read
            ? ''
            : '<button type="button" class="button button-quiet button-small" data-read="' +
              esc(notice.id) +
              '">Mark as read</button>') +
          '</div>',
      ]);
      if (list.children[index] !== entry) list.insertBefore(entry, list.children[index] ?? null);
    });
    this.querySelector<HTMLElement>('#readAll')!.hidden = notices.every(notice => notice.read);
    this.querySelector<HTMLElement>('#retryAll')!.hidden = !notices.some(notice => notice.retry);
    this.querySelector<HTMLElement>('.notices-empty')!.hidden = !!notices.length;
    // Nothing here had the focus, or patch() has already given it to the same button.
    if (!focused || (!focused.isConnected && this.contains(document.activeElement))) return;
    // A button that is still there lost the focus when its entry moved. One that is gone passes it on to the same button of
    // the next entry, so that several can be marked in a row.
    const next =
      focused.isConnected && !focused.hidden
        ? focused
        : before
            .slice(from + 1)
            .flatMap(entry => [...entry.querySelectorAll('button')])
            .find(button => button.isConnected && button.textContent === focused.textContent);
    if (document.activeElement !== next) (next ?? this.querySelector('h2')!).focus({ preventScroll: next === focused });
  }
}
customElements.define('notice-list', NoticeList);

export class HelpPage extends HTMLElement {
  // Shows the part an address names, or the top.
  show(id: string) {
    patch(this, helpCards());
    const target = id.startsWith('help/') ? document.getElementById(id) : null;
    if (target) target.focus();
    else scrollTo(0, 0);
  }
}

customElements.define('help-page', HelpPage);
customElements.define('data-chart', DataChart);
customElements.define('repo-list', RepoList);
customElements.define('repo-page', RepoPage);
