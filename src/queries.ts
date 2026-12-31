import type { initGraphQLTada, ResultOf } from 'gql.tada';
import type { introspection } from './graphql-env.d.ts';

type Tada = ReturnType<
  typeof initGraphQLTada<{
    introspection: introspection;
    disableMasking: true;
    scalars: { DateTime: string; URI: string; BigInt: string };
  }>
>;
// Types only: at run time a document is its query string, so gql.tada never ships. This is the one claim that the
// compiler cannot check.
// biome-ignore-start lint/plugin/types: gql.tada reads the types from the text. Written by hand they would repeat it.
// type-coverage:ignore-next-line
const graphql: Tada = ((source: string, fragments: string[] = []): string =>
  [source, ...fragments].join('\n')) as unknown as Tada;

// No defaultBranchRef here: it needs Contents, and it adds about 2 s to a page of 100 repositories.
const meta = graphql(`fragment Meta on Repository {
  fullDatabaseId name owner { login } isArchived visibility isFork isTemplate mirrorUrl pushedAt forkCount description
  primaryLanguage { name } licenseInfo { spdxId } repositoryTopics(first: 20) { nodes { topic { name } } }
}`);
const item =
  `totalCount pageInfo { hasNextPage endCursor } nodes { authorAssociation author { __typename login } }` as const;
// 20 releases per page: 50 or more exceeds GitHub's resource limit on repositories with many assets.
const release =
  `totalCount pageInfo { hasNextPage endCursor } nodes { tagName publishedAt isPrerelease releaseAssets(first: 100) { totalCount nodes { downloadCount } } }` as const;

export const viewer = graphql(`query Viewer { viewer { login } }`);
export const owned = graphql(
  `query Owned($after: String) {
  viewer { repositories(first: 50, after: $after, affiliations: [OWNER], ownerAffiliations: [OWNER], orderBy: { field: NAME, direction: ASC }) {
    pageInfo { hasNextPage endCursor } nodes { ...Meta } } }
}`,
  [meta],
);
export const lookup = graphql(
  `query Lookup($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ...Meta } }`,
  [meta],
);
// Never read `stargazers` or `vulnerabilityAlerts` here: both return an empty list instead of an error without
// permission.
export const metrics = graphql(
  `query Metrics($owner: String!, $name: String!, $detect: Boolean!) {
  meta: repository(owner: $owner, name: $name) { ...Meta stargazerCount viewerHasStarred watchers { totalCount } parent { nameWithOwner } }
  issues: repository(owner: $owner, name: $name) { issues(states: OPEN, first: 100) { ${item} } }
  pulls: repository(owner: $owner, name: $name) { pullRequests(states: OPEN, first: 100) { ${item} } }
  commits: repository(owner: $owner, name: $name) { isEmpty defaultBranchRef { name target { ... on Commit { history(first: 100) { nodes { committedDate author { name user { login } } } } } } } }
  releases: repository(owner: $owner, name: $name) {
    latestRelease { tagName publishedAt tag { compare(headRef: "HEAD") { aheadBy } } }
    releases(first: 20, orderBy: { field: CREATED_AT, direction: DESC }) { ${release} } }
  files: repository(owner: $owner, name: $name) @include(if: $detect) {
    npm: object(expression: "HEAD:package.json") { ... on Blob { text } } composer: object(expression: "HEAD:composer.json") { ... on Blob { text } } }
}`,
  [meta],
);
export const issuesPage = graphql(
  `query Issues($owner: String!, $name: String!, $after: String!) { repository(owner: $owner, name: $name) { page: issues(states: OPEN, first: 100, after: $after) { ${item} } } }`,
);
export const pullsPage = graphql(
  `query Pulls($owner: String!, $name: String!, $after: String!) { repository(owner: $owner, name: $name) { page: pullRequests(states: OPEN, first: 100, after: $after) { ${item} } } }`,
);
export const releasesPage = graphql(
  `query Releases($owner: String!, $name: String!, $after: String!) { repository(owner: $owner, name: $name) { page: releases(first: 20, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) { ${release} } } }`,
);
// Open and closed ones, newest first. The id tells whether the name still belongs to the same repository.
const dated =
  `totalCount pageInfo { hasNextPage endCursor } nodes { createdAt authorAssociation author { __typename login } }` as const;
export const issuesOpened = graphql(
  `query IssuesOpened($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) { fullDatabaseId page: issues(first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) { ${dated} } } }`,
);
export const pullsOpened = graphql(
  `query PullsOpened($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) { fullDatabaseId page: pullRequests(first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) { ${dated} } } }`,
);
// biome-ignore-end lint/plugin/types: the types below are written.

export type Metrics = ResultOf<typeof metrics>;
// The answer of one alias of the metrics query.
export type Group<Key extends keyof Metrics> = NonNullable<Metrics[Key]>;
export type Owned = ResultOf<typeof owned>;
export type Lookup = ResultOf<typeof lookup>;
export type Viewer = ResultOf<typeof viewer>;
export type Opened = ResultOf<typeof issuesOpened> | ResultOf<typeof pullsOpened>;
