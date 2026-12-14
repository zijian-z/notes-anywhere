import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.argv[2]) throw new Error('Usage: node scripts/build-web.mjs <assets-dir>');
const output = resolve(process.argv[2]);
const root = fileURLToPath(new URL('..', import.meta.url));
const extension = join(root, 'extension');
const scripts = ['vendor/diff-match-patch.js', 'vendor/markdown-it.js', 'content/anchor.js', 'content/annotate.js'];

await mkdir(output, { recursive: true });
const bundle = await Promise.all(scripts.map(path => readFile(join(extension, path), 'utf8')));
await writeFile(join(output, 'annotate.js'), bundle.join('\n;\n'));
await cp(join(extension, 'content/web.js'), join(output, 'web.js'));
await cp(join(extension, 'content/content.css'), join(output, 'annotate.css'));
await cp(join(extension, 'dashboard'), join(output, 'dashboard'), { recursive: true });
await cp(join(extension, 'content/web.js'), join(output, 'dashboard/web.js'));
const dashboard = join(output, 'dashboard/index.html');
const html = await readFile(dashboard, 'utf8');
await writeFile(dashboard, html.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-notes-anywhere>')
  .replace('<script type="module"', '<script src="web.js"></script>\n<script type="module"')
  .replace('<title>', '<meta name="robots" content="noindex">\n  <title>'));
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) await cp(join(root, name), join(output, name));
