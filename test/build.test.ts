import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

test('generated HTML contains matching CSP hashes and no template markers', async () => {
  const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.match(html, /<html lang="en">/);
  assert.doesNotMatch(html, /\{\{(?:CSP|STYLE|SCRIPT)\}\}/);
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1];
  const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(style && script);
  for (const source of [style, script]) {
    const hash = createHash('sha256').update(source).digest('base64');
    assert.ok(html.includes("'sha256-" + hash + "'"));
  }
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('the security policy allows exactly the address the page came from, the six public hosts and the embedded worker', async () => {
  const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)![1]!;
  const connect = policy
    .split('; ')
    .find(directive => directive.startsWith('connect-src '))!
    .split(' ')
    .slice(1);
  assert.deepEqual(connect, [
    "'self'",
    'https://api.github.com',
    'https://api.npmjs.org',
    'https://registry.npmjs.org',
    'https://packagist.org',
    'https://api.deps.dev',
    'https://raw.githubusercontent.com',
  ]);
  assert.deepEqual(
    policy.split('; ').filter(directive => directive.startsWith('worker-src')),
    ['worker-src blob:'],
  );
  // Without an icon in the page, browsers ask for /favicon.ico, which the policy refuses.
  assert.match(html, /<link\s+rel="icon"\s+href="data:image\/svg\+xml,/);
});
