// Rebuilds the web-optimized assets in public/assets from the original source assets.
// Originals are never modified. Usage: npm run assets
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Minimal zip reader (central directory lookup, stored or deflated entries).
function extractFromZip(zipPath, entryName, outPath) {
  const buf = readFileSync(zipPath);
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip file: ' + zipPath);
  let p = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    if (name === entryName) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      writeFileSync(outPath, method === 0 ? data : inflateRawSync(data));
      return;
    }
    p += 46 + nlen + xlen + clen;
  }
  throw new Error(entryName + ' not found in ' + zipPath);
}

const tmp = mkdtempSync(join(tmpdir(), 'gridiron-'));
const run = (cmd) => { console.log('>', cmd); execSync(cmd, { stdio: 'inherit' }); };
const gt = 'npx gltf-transform';
try {
  // Player: 4K PNG textures -> 1K WebP (26 MB -> ~4 MB)
  run(`${gt} resize professional-football-player.glb ${tmp}/p1.glb --width 1024 --height 1024`);
  run(`${gt} webp ${tmp}/p1.glb ${tmp}/p2.glb --quality 85`);
  run(`${gt} dedup ${tmp}/p2.glb public/assets/player.glb`);
  // Ball (CC0, HighPSI Studios)
  extractFromZip('american-football-free-game-ready-3-lods/source/HPS_AmericanFootball_Pack.zip', 'HPS_AmericanFootball.glb', join(tmp, 'HPS_AmericanFootball.glb'));
  run(`${gt} resize ${tmp}/HPS_AmericanFootball.glb ${tmp}/b1.glb --width 1024 --height 1024`);
  run(`${gt} webp ${tmp}/b1.glb ${tmp}/b2.glb --quality 85`);
  run(`${gt} prune ${tmp}/b2.glb public/assets/ball.glb`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
