import * as core from './core.ts';

// What every field means and how decisions are recommended, as HTML. No DOM, so tests can read it.
// The numbers come from core.limits. A rule that changes in core.ts must change here, too.

export type Topic =
  | 'registry-downloads'
  | 'package-status'
  | 'release-downloads'
  | 'dependents'
  | 'registry-dependents'
  | 'internal-users'
  | 'image-downloads'
  | 'stars'
  | 'watchers'
  | 'forks'
  | 'external-issues'
  | 'external-prs'
  | 'internal-issues'
  | 'internal-prs'
  | 'automated-issues'
  | 'automated-prs'
  | 'dependabot-alerts'
  | 'ci'
  | 'security-status'
  | 'last-human-commit'
  | 'last-change'
  | 'last-push'
  | 'latest-release'
  | 'commits-since-release'
  | 'significant-release'
  | 'package'
  | 'topics'
  | 'license'
  | 'default-branch'
  | 'decision'
  | 'priority'
  | 'lifecycle'
  | 'notes'
  | 'metrics-refreshed'
  | 'dependabot-refreshed';
// The explained topics and what the page calls them. The address of one is #help/{key}.
export const topics: Readonly<Record<Topic, string>> = {
  'registry-downloads': 'Registry downloads (30 days)',
  'package-status': 'Package status',
  'release-downloads': 'Release downloads',
  dependents: 'Dependents (entered)',
  'registry-dependents': 'Dependents (registry-reported)',
  'internal-users': 'Internal users',
  'image-downloads': 'Container image downloads (all-time)',
  stars: 'Stars',
  watchers: 'Watchers',
  forks: 'Forks',
  'external-issues': 'External issues',
  'external-prs': 'External PRs',
  'internal-issues': 'Internal issues',
  'internal-prs': 'Internal PRs',
  'automated-issues': 'Automated issues',
  'automated-prs': 'Automated PRs',
  'dependabot-alerts': 'Dependabot alerts',
  ci: 'CI on the default branch',
  'security-status': 'Security status',
  'last-human-commit': 'Last human commit',
  'last-change': 'Last change (any author)',
  'last-push': 'Last push (any branch)',
  'latest-release': 'Latest release',
  'commits-since-release': 'Commits since release',
  'significant-release': 'Significant release',
  package: 'Package',
  topics: 'Topics',
  license: 'License',
  'default-branch': 'Default branch',
  decision: 'Decision',
  priority: 'Priority',
  lifecycle: 'Lifecycle status',
  notes: 'Lifecycle rationale and notes',
  'metrics-refreshed': 'Metrics refreshed',
  'dependabot-refreshed': 'Dependabot refreshed',
};
type Part =
  | 'recommendations'
  | 'changes'
  | 'usage'
  | 'work'
  | 'activity'
  | 'repository'
  | 'entries'
  | 'types'
  | 'status'
  | 'views'
  | 'updates';

export const helpLink = (topic: Topic | Part, text: string): string => '<a href="#help/' + topic + '">' + text + '</a>';

const texts = (n: core.Limits): Record<Topic, string> => ({
  'registry-downloads':
    'Downloads of the npm or Packagist package over the last 30 days. There are none without a registry. Automatic builds count, too. The repository’s page shows them week by week, with its releases.',
  'package-status':
    'Whether the publisher has marked the npm package as deprecated or the Packagist package as abandoned, with their message or the replacement they name.',
  'release-downloads':
    'Downloads of all files attached to all GitHub releases together. The source code archives that GitHub adds are not counted. When a release has more than 100 files, the previous value stays. The repository’s page shows the newest 100 releases one by one.',
  dependents: 'Projects that use this one, as far as you know. Only you enter this number.',
  'registry-dependents':
    'For npm, the packages that directly depend on the latest version, counted by deps.dev. The count starts from zero with every release. For Packagist, the packages that depend on this one.',
  'internal-users': 'People or teams of your own that use this repository. Only you enter this number.',
  'image-downloads':
    'The total shown on the package page on GitHub. Only you enter it, because GitHub offers no way to read it.',
  stars:
    'Stars from others and in total. Your own star does not count when you are the connected user. Until that is checked, only the total is shown. Above ' +
    core.formatNumber(n.ownStarMatters) +
    ' stars, yours is not taken off. A repository is among the most-starred when its stars from others reach the ' +
    n.starPercentile +
    'th percentile of your active repositories, and at least ' +
    core.formatNumber(n.minStars) +
    '.',
  watchers: 'People who are notified of all activity in the repository.',
  forks: 'Copies of the repository on GitHub.',
  'external-issues':
    'Open issues from people outside the repository. GitHub tells whether an author is an owner, member or collaborator; their issues are ' +
    helpLink('internal-issues', 'internal') +
    ', and those of bots are ' +
    helpLink('automated-issues', 'automated') +
    '.',
  'external-prs':
    'Open pull requests from people outside the repository, counted like ' +
    helpLink('external-issues', 'external issues') +
    '.',
  'internal-issues':
    'Open issues from owners, members and collaborators of the repository. They change no recommendation. GitHub tells what someone is today, not what they were when they opened it.',
  'internal-prs':
    'Open pull requests from owners, members and collaborators, counted like ' +
    helpLink('internal-issues', 'internal issues') +
    '.',
  'automated-issues': 'Open issues from bots, such as the dashboard that Renovate keeps.',
  'automated-prs':
    'Open pull requests from bots, such as Dependabot and Renovate. From ' +
    core.formatNumber(n.botPrs) +
    ' on, the repository needs maintenance.',
  'dependabot-alerts':
    'Open alerts about vulnerable dependencies, and how many of them are high or critical. Read only when you select it in the connection dialog. GitHub has none for archived repositories.',
  ci: 'The latest finished run of each workflow on the default branch, started by a push, a schedule or by hand. <b>Failing</b> means that at least one of them failed. <b>No runs</b> means that none succeeded or failed. Read only when you select it in the connection dialog.',
  'security-status': 'Your own assessment. <b>Action required</b> and <b>Blocked / risk</b> lead to FOCUS.',
  'last-human-commit':
    'The newest commit on the default branch that was not made by a bot. This is the repository’s activity: after ' +
    core.formatNumber(n.staleDays) +
    ' days without one, it counts as not updated. When the last 100 commits are all from bots, the date of the oldest of them is shown.',
  'last-change':
    'The newest commit on the default branch by anyone, also by bots. A repository whose dependencies are kept up to date is not recommended for archiving because of inactivity.',
  'last-push': 'The newest push to any branch. It stands in for the two dates above until commits have been read.',
  'latest-release': 'The release that GitHub marks as the latest.',
  'commits-since-release': 'Commits on the default branch that are not part of the latest release.',
  'significant-release':
    'The last release that mattered to users. Only you enter it. The list shows it instead of the latest release.',
  package:
    'The package on npm or Packagist. While there is none, a refresh looks for it in <code>package.json</code> and <code>composer.json</code>, and accepts it only when the registry links back to this repository. A name that the registry does not know is asked for again only when you refresh this repository by itself. When you choose <b>No registry</b>, the name and the numbers of the package are removed. When you choose another package, its numbers are missing until a refresh reads them.',
  topics: 'The topics set on GitHub, at most 20.',
  license: 'The license that GitHub recognizes in the repository.',
  'default-branch': 'The branch that commits, releases and CI are compared with.',
  decision:
    'KEEP, MAINTAIN, FOCUS or ARCHIVE. See ' +
    helpLink('recommendations', 'how it is recommended') +
    ' and ' +
    helpLink('changes', 'when it changes') +
    '. The page keeps the last ' +
    core.formatNumber(n.decisionHistory) +
    ' earlier decisions.',
  priority: 'From 1 to 5. The list is sorted by it unless you choose otherwise. It has no effect on recommendations.',
  lifecycle:
    'Where the repository is in its life, as you see it. <b>Maintenance</b>, <b>Legacy</b> and <b>Archive review</b> lead to MAINTAIN. <b>Archived</b> moves the repository to the Archived view, but does not archive it on GitHub.',
  notes: 'Your own texts. They are saved only in this browser, and the search finds them.',
  'metrics-refreshed':
    'When these values were last read. A value that could not be read then keeps its previous state.',
  'dependabot-refreshed': 'When the alerts were last read.',
});

type Group = [id: Part, title: string, topics: Topic[]];
const groups: Group[] = [
  [
    'usage',
    'Usage',
    [
      'registry-downloads',
      'package-status',
      'release-downloads',
      'dependents',
      'registry-dependents',
      'internal-users',
      'image-downloads',
      'stars',
      'watchers',
      'forks',
    ],
  ],
  [
    'work',
    'Open work and health',
    [
      'external-issues',
      'external-prs',
      'internal-issues',
      'internal-prs',
      'automated-issues',
      'automated-prs',
      'dependabot-alerts',
      'ci',
      'security-status',
    ],
  ],
  [
    'activity',
    'Activity and releases',
    ['last-human-commit', 'last-change', 'last-push', 'latest-release', 'commits-since-release', 'significant-release'],
  ],
  [
    'repository',
    'The repository',
    ['package', 'topics', 'license', 'default-branch', 'metrics-refreshed', 'dependabot-refreshed'],
  ],
  ['entries', 'Your entries', ['decision', 'priority', 'lifecycle', 'notes']],
];

export type ExplainedView = 'maintenance' | 'archive' | 'archived' | 'unavailable';
// Which repositories a view has: for this page, and for the introduction at the top of the view. Plain text.
export const viewTexts = (n: core.Limits = core.limits): Record<ExplainedView, string> => ({
  maintenance:
    'Repositories with the security status Action required or Blocked, open Dependabot alerts, failing CI, the lifecycle Maintenance or Legacy, the decision FOCUS, no human commit for more than ' +
    core.formatNumber(n.staleDays) +
    ' days, or at least ' +
    core.formatNumber(n.botPrs) +
    ' automated PRs.',
  archive: 'Repositories with the decision ARCHIVE or the lifecycle Archive review.',
  archived: 'Repositories archived on GitHub or here. They are in no other view.',
  unavailable:
    'GitHub no longer finds these repositories: they were deleted, or the token cannot see them any more. Their notes and decisions are kept, and they return when a sync finds them again.',
});

const list = (items: string[], tag: string = 'ul'): string =>
  '<' + tag + '>' + items.map((item: string): string => '<li>' + item + '</li>').join('') + '</' + tag + '>';
type Term = [term: string, text: string];
const terms = (items: Term[]): string =>
  '<dl>' +
  items.map(([term, text]: Term): string => '<div><dt>' + term + '</dt><dd>' + text + '</dd></div>').join('') +
  '</dl>';
const card = (id: Part, title: string, body: string): string =>
  '<article class="repo-card"><h2 id="help/' + id + '" tabindex="-1">' + title + '</h2>' + body + '</article>';

// One text per card of the page.
export function helpCards(n: core.Limits = core.limits): string[] {
  const number: (value: number | null) => string = core.formatNumber;
  const about: Record<Topic, string> = texts(n);
  const views: Record<ExplainedView, string> = viewTexts(n);
  const before: Readonly<Record<core.UsageField, number>> = n.usageBeforeDrop;
  const grown: Readonly<Record<core.UsageField, number>> = n.usageGrown;
  return [
    '<nav class="repo-card" aria-label="On this page">' +
      list([
        helpLink('recommendations', 'How decisions are recommended'),
        helpLink('changes', 'When a decision changes'),
        ...groups.map(([id, title]: Group): string => helpLink(id, title)),
        helpLink('types', 'Types'),
        helpLink('status', 'Status'),
        helpLink('views', 'Views and filters'),
        helpLink('updates', 'When values are updated'),
      ]) +
      '</nav>',
    card(
      'recommendations',
      'How decisions are recommended',
      terms([
        ['KEEP', 'It works and needs nothing special.'],
        ['MAINTAIN', 'It needs regular care.'],
        ['FOCUS', 'It needs work now.'],
        ['ARCHIVE', 'Consider archiving it. The app never changes anything on GitHub.'],
      ]) +
        '<p>The first rule that applies wins:</p>' +
        list(
          [
            '<b>ARCHIVE</b> when the repository is archived, on GitHub or here.',
            '<b>FOCUS</b> when its ' +
              helpLink('security-status', 'security status') +
              ' is Action required or Blocked, or a ' +
              helpLink('dependabot-alerts', 'Dependabot alert') +
              ' is high or critical.',
            '<b>FOCUS</b> when at least ' +
              number(n.backlog) +
              ' ' +
              helpLink('external-issues', 'external issues') +
              ' and ' +
              helpLink('external-prs', 'PRs') +
              ' are open.',
            '<b>ARCHIVE</b> when its ' +
              helpLink('package-status', 'package') +
              ' is deprecated or abandoned, and no external issues or PRs are open.',
            '<b>ARCHIVE</b> when nobody uses it, no external issues or PRs are open, and its ' +
              helpLink('last-change', 'last change') +
              ' is at least ' +
              number(n.unusedDays) +
              ' days ago. Nobody uses it when there are no registry downloads, dependents, internal users or image downloads, and it is not among the ' +
              helpLink('stars', 'most-starred') +
              '. What only you can enter counts as none until you enter it, and the reason says so. The same goes for dependents that the registry has not reported. Everything else must have been read.',
            '<b>MAINTAIN</b> when any of these is true: its ' +
              helpLink('lifecycle', 'lifecycle') +
              ' is Maintenance, Legacy or Archive review; its ' +
              helpLink('last-human-commit', 'last human commit') +
              ' is more than ' +
              number(n.staleDays) +
              ' days ago; external issues or PRs are open; at least ' +
              number(n.botPrs) +
              ' ' +
              helpLink('automated-prs', 'automated PRs') +
              ' are open; ' +
              helpLink('ci', 'CI') +
              ' is failing.',
            '<b>KEEP</b> when none of the above applies.',
          ],
          'ol',
        ),
    ),
    card(
      'changes',
      'When a decision changes',
      '<p>A decision stays through everyday changes, also when a new recommendation would be different. Only a major change since the decision was made replaces it, <b>also one you made yourself</b>:</p>' +
        list([
          'The repository was archived, or is no longer archived.',
          'Its security status became Blocked, a high or critical alert appeared, or either was resolved.',
          'Its open external issues and PRs grew to at least ' +
            number(n.backlogGrowth) +
            ' times as many, and to ' +
            number(n.backlogGrown) +
            ' or more.',
          'Its package was deprecated or abandoned.',
          'It is now among the ' +
            helpLink('stars', 'most-starred') +
            '. This is judged once the stars of all active repositories are known.',
          'Its usage fell by at least ' +
            number(n.usageDropPercent) +
            '%, and its last human commit is at least ' +
            number(n.staleDays) +
            ' days ago. This applies from ' +
            number(before.registryDownloads) +
            ' registry downloads, ' +
            number(before.dependents) +
            ' entered dependents or ' +
            number(before.internalUsers) +
            ' internal users.',
          'Its usage grew to at least ' +
            number(n.usageGrowth) +
            ' times as much, and to at least ' +
            number(grown.registryDownloads) +
            ' registry downloads, ' +
            number(grown.dependents) +
            ' entered dependents or ' +
            number(grown.internalUsers) +
            ' internal users.',
          'It has now gone ' +
            number(n.unusedDays) +
            ' days without a change, and ARCHIVE is what would be recommended now.',
        ]) +
        '<p>A recommendation made before the external and automated issues and PRs were counted is made again once they are. Values that were unknown when a decision was made become its starting point when they first arrive; they are not a change.</p>' +
        '<p>To follow the recommendations again after choosing yourself, select <b>Use automatic recommendation</b>.</p>',
    ),
    ...groups.map(([id, title, members]: Group): string =>
      card(
        id,
        title,
        '<dl>' +
          members
            .map(
              (topic: Topic): string =>
                '<div id="help/' +
                topic +
                '" tabindex="-1"><dt>' +
                topics[topic] +
                '</dt><dd>' +
                about[topic] +
                '</dd></div>',
            )
            .join('') +
          '</dl>',
      ),
    ),
    card(
      'types',
      'Types',
      terms([
        [
          'Public, Private, Internal',
          'Who can see the repository on GitHub. Internal ones are visible to everyone in an enterprise.',
        ],
        ['Source', 'Not a fork, template or mirror. It has no badge.'],
        ['Fork', 'A copy of another repository, which its page names.'],
        ['Template', 'Others can start new repositories from it.'],
        ['Mirror', 'Copied automatically from somewhere else.'],
        ['Archived', 'Read-only on GitHub, or marked as archived here.'],
      ]),
    ),
    card(
      'status',
      'Status',
      '<p>The list shows the first status that applies:</p>' +
        terms([
          ['Archived', 'Archived on GitHub or here.'],
          ['Risk', 'You set the security status to Blocked / risk.'],
          ['Security', 'You set it to Action required, or Dependabot alerts are open.'],
          ['Legacy, Maintenance', 'The lifecycle status you chose.'],
          ['Archive review', 'Its lifecycle status is Archive review, or its decision is ARCHIVE.'],
          ['Monitored', 'You set the security status to No known actions.'],
          ['Not assessed', 'None of the above.'],
        ]),
    ),
    card(
      'views',
      'Views and filters',
      terms([
        ['Overview', 'Every repository that is neither archived nor unavailable.'],
        ['Needs maintenance', views.maintenance],
        ['Archive review', views.archive],
        ['Archived', views.archived],
        ['Unavailable', views.unavailable],
        [
          'Figures at the top',
          'They count all repositories of the view, whatever the filters. <b>Still in use</b> counts those with downloads of a package or container image, dependents or internal users. A dash means that nothing has been read yet.',
        ],
        [
          'Checkboxes',
          'Clearing one hides that type. A private fork is hidden when either Private or Forks is cleared.',
        ],
        ['Search', 'Looks in names, packages, languages and your own texts.'],
        ['Security', 'This status filter also shows repositories whose security you have not assessed.'],
      ]),
    ),
    card(
      'updates',
      'When values are updated',
      '<p>With automatic sync, the app reads your repositories every ' +
        number(n.syncMinutes) +
        ' minutes while the page is open and visible. Each sync reads the list of all your repositories, and the other values of up to ' +
        number(n.metricsPerSync) +
        ' of them, those that have waited longest first. A repository’s values are read again after ' +
        number(n.metricsHours) +
        ' hours at the earliest. A refresh that you start does not wait. On a repository’s page, the button in the top bar refreshes only that repository. What you entered in a field that the app reads itself is replaced.</p><p>Without a token, importing by username reads the types, stars and packages of public repositories. Import again to update them. The other values need a token.</p><p>Lists of more than ' +
        number(n.listItems) +
        ' issues, PRs or releases are not counted; the previous value stays.</p><p>The charts per week on a repository’s page are read when you open it. They show up to ' +
        number(n.chartWeeks) +
        ' full weeks, from Monday to Sunday (UTC). The ones of opened issues and PRs need a token and include what is closed by now. When more than ' +
        number(n.listItems) +
        ' were opened in that time, the earlier weeks are left out.</p><p>The bell in the top bar opens the last ' +
        number(n.notices) +
        ' notifications about syncs, refreshes and imports. <b>Retry</b> repeats what failed, and a refresh only for the repositories that failed. A failure leaves the list when the same succeeds later.</p>',
    ),
  ];
}
