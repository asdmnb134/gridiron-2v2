// Builds the static site for GitHub Pages into dist/.
// The page runs the game server in the browser there (see public/js/net.js), so it also ships
// shared/ and the server's game modules, plus the parts of three.js the client imports.
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist');
const THREE = path.join(ROOT, 'node_modules/three');

await rm(OUT, { recursive: true, force: true });
await cp(path.join(ROOT, 'public'), OUT, { recursive: true, filter: (src) => !src.includes(`${path.sep}dev`) });
await cp(path.join(ROOT, 'shared'), path.join(OUT, 'shared'), { recursive: true });
for (const f of ['parties.js', 'match.js', 'bots.js']) {
  await cp(path.join(ROOT, 'server', f), path.join(OUT, 'server', f));
}

// three.js: the module build plus every addon the client imports, with their relative imports
const importsOf = (src) => [...src.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] || m[2]);
async function* jsFiles(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* jsFiles(p);
    else if (e.name.endsWith('.js')) yield p;
  }
}
const queue = ['build/three.module.js'];
for await (const f of jsFiles(path.join(ROOT, 'public/js'))) {
  for (const spec of importsOf(await readFile(f, 'utf8'))) {
    if (spec.startsWith('three/addons/')) queue.push('examples/jsm/' + spec.slice('three/addons/'.length));
  }
}
const done = new Set();
while (queue.length) {
  const rel = queue.pop();
  if (done.has(rel)) continue;
  done.add(rel);
  const src = await readFile(path.join(THREE, rel), 'utf8');
  await mkdir(path.dirname(path.join(OUT, 'vendor/three', rel)), { recursive: true });
  await writeFile(path.join(OUT, 'vendor/three', rel), src);
  for (const spec of importsOf(src)) {
    if (spec.startsWith('.')) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
  }
}
await mkdir(path.join(OUT, 'vendor/peerjs'), { recursive: true });
await cp(path.join(ROOT, 'node_modules/peerjs/dist/peerjs.min.js'), path.join(OUT, 'vendor/peerjs/peerjs.min.js'));
// version every relative code URL so a deploy never mixes freshly fetched and cached files
const REV = Date.now().toString(36);
// relative specifiers in static imports (`from './x.js'`, `import './x.js'`) and dynamic import('./x.js')
const tag = (src) => src.replace(
  /((?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)['"])(\.{1,2}\/[^'"?]+\.js)(['"])/gm,
  (_, pre, spec, post) => `${pre}${spec}?v=${REV}${post}`,
);
for (const dir of ['js', 'server', 'shared']) {
  for await (const f of jsFiles(path.join(OUT, dir))) await writeFile(f, tag(await readFile(f, 'utf8')));
}
const html = path.join(OUT, 'index.html');
await writeFile(html, (await readFile(html, 'utf8'))
  .replace('src="js/main.js"', `src="js/main.js?v=${REV}"`)
  .replace('href="css/style.css"', `href="css/style.css?v=${REV}"`));
await writeFile(path.join(OUT, '.nojekyll'), '');
console.log(`dist/ built: ${done.size} three.js files vendored`);
