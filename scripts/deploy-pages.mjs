// Builds dist/ and force-pushes it to the gh-pages branch, which GitHub Pages serves.
// Run: npm run deploy:pages
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, cwd = ROOT) => execSync(cmd, { cwd, stdio: 'inherit' });
const remote = execSync('git remote get-url origin', { cwd: ROOT }).toString().trim();
const rev = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();

run('node scripts/build-pages.mjs');
const dist = path.join(ROOT, 'dist');
run('git init -q -b gh-pages', dist);
run('git add -A', dist);
run(`git commit -q -m "Deploy ${rev}"`, dist);
run(`git push -f "${remote}" gh-pages`, dist);
console.log('Deployed. GitHub Pages updates in about a minute.');
