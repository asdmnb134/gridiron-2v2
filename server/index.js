import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { PartyManager } from './parties.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;

const MOUNTS = [
  ['/vendor/three/', path.join(ROOT, 'node_modules/three/')],
  ['/vendor/peerjs/', path.join(ROOT, 'node_modules/peerjs/dist/')],
  ['/shared/', path.join(ROOT, 'shared/')],
  ['/server/', path.join(ROOT, 'server/')], // lets the page run the game server itself (?offline)
  ['/', path.join(ROOT, 'public/')],
];
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.glb': 'model/gltf-binary',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (urlPath === '/') urlPath = '/index.html';
    for (const [prefix, dir] of MOUNTS) {
      if (!urlPath.startsWith(prefix)) continue;
      const file = path.resolve(dir, '.' + urlPath.slice(prefix.length - 1));
      if (!file.startsWith(dir)) break; // path traversal
      const st = await stat(file).catch(() => null);
      if (!st || !st.isFile()) continue;
      const data = await readFile(file);
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.glb' ? 'public, max-age=3600' : 'no-cache',
      });
      res.end(data);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Server error');
  }
});

const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
const parties = new PartyManager();
let nextId = 1;

wss.on('connection', (ws) => {
  const client = {
    id: 'p' + (nextId++).toString(36) + Math.random().toString(36).slice(2, 6),
    name: 'Player',
    ws,
    party: null,
    rtt: 0.05,
    send(type, data) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type, ...data }));
    },
  };
  client.send('welcome', { id: client.id });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'ping') {
      if (typeof msg.rtt === 'number' && msg.rtt >= 0 && msg.rtt < 2) client.rtt = msg.rtt;
      client.send('pong', { t: msg.t, s: performance.now() / 1000 });
      return;
    }
    try { parties.handle(client, msg); } catch (e) { console.error('handler error', e); }
  });
  ws.on('close', () => parties.disconnect(client));
  ws.on('error', () => {});
});

server.listen(PORT, () => {
  console.log(`Gridiron 2v2 server running at http://localhost:${PORT}`);
  if (process.env.ALLOW_PARTIAL) console.log('ALLOW_PARTIAL is set: matches may start without all four positions filled (testing only).');
});
