import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { build, type BuildOptions, type OutputFile } from 'esbuild';

const root: string = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): Promise<string> => readFile(resolve(root, path), 'utf8');

// absWorkingDir keeps the output independent of where the build is started; --check compares bytes.
async function bundle(entry: string, options: BuildOptions): Promise<string> {
  const { outputFiles: [file] = [] }: { outputFiles?: OutputFile[] } = await build({
    ...options,
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    target: 'esnext',
    charset: 'utf8',
    write: false,
  });
  if (!file) throw Error('esbuild wrote nothing for ' + entry);
  return file.text;
}
const [template, style, worker]: [string, string, string] = await Promise.all([
  read('src/index.html'),
  read('src/styles.css'),
  bundle('src/worker.ts', { format: 'iife' }),
]);
// The page starts the worker from this text, so that everything stays in one file.
const script: string = await bundle('src/app.ts', { format: 'esm', define: { WORKER_SOURCE: JSON.stringify(worker) } });
if (/<\/script/i.test(script) || /<\/style/i.test(style)) throw Error('Unsafe inline asset delimiter.');
const hash = (value: string): string => 'sha256-' + createHash('sha256').update(value, 'utf8').digest('base64');
const policy: string = [
  "default-src 'none'",
  "script-src '" + hash(script) + "'",
  "style-src '" + hash(style) + "'",
  // 'self' is for Chrome DevTools, which asks a localhost server for /.well-known/appspecific/com.chrome.devtools.json.
  // Not http://localhost:*, because the published page has this policy too and would reach every local port.
  "connect-src 'self' https://api.github.com https://api.npmjs.org https://registry.npmjs.org https://packagist.org https://api.deps.dev https://raw.githubusercontent.com",
  'img-src data:',
  'worker-src blob:',
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');
for (const marker of ['{{CSP}}', '/*{{STYLE}}*/', '/*{{SCRIPT}}*/']) {
  if (template.split(marker).length !== 2) throw Error('Expected exactly one ' + marker);
}
// The formatter puts space around the two comments. It has to go, because the hashes cover everything inside the
// elements.
const output: string = template
  .replace('{{CSP}}', (): string => policy)
  .replace(/\s*\/\*\{\{STYLE\}\}\*\/\s*/, (): string => style)
  .replace(/\s*\/\*\{\{SCRIPT\}\}\*\/\s*/, (): string => script);
const target: string = resolve(root, 'dist/index.html');
if (process.argv.includes('--check')) {
  if ((await readFile(target, 'utf8')) !== output) {
    console.error('dist/index.html is out of date. Run npm run build.');
    process.exitCode = 1;
  } else console.log('Generated HTML is up to date.');
} else {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, output);
  console.log('Built dist/index.html.');
}
