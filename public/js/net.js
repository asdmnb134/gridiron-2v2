// Client connection with server clock synchronisation. Two modes:
//  'ws'  : WebSocket to the Node server (npm start). Public matchmaking, parties, everything.
//  'p2p' : static hosting (GitHub Pages). The game server code runs inside the page.
//          "Create Party" makes this browser the host; friends join with the party code over
//          WebRTC (PeerJS: its public broker only introduces the peers, game data goes
//          browser to browser). "Play vs Bots" stays entirely offline.
const PEER_PREFIX = 'gridiron2v2-';
const PEER_SCRIPT = 'vendor/peerjs/peerjs.min.js';
const TIMEOUT = 12000;
const CONNECT_TIMEOUT = 20000; // reaching the host can take a while when it goes through a relay

// ---- how browsers find a route to each other (WebRTC ICE) ----
// STUN servers tell each browser its public address so they can connect directly. That works
// on many home networks, but not when a router or firewall blocks it (school / work Wi-Fi,
// phone hotspots, some ISPs). Then the data has to go through a relay (TURN server).
// The old free PeerJS relays are gone, so fill in ONE of these to enable a relay (see README):
//   meteredApp + meteredKey: a free Metered.ca TURN app (its "API key" is meant for the browser)
//   servers: static TURN servers, e.g. [{ urls: 'turns:relay.example.com:443', username: '…', credential: '…' }]
export const TURN = { meteredApp: '', meteredKey: '', servers: [] };
const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
let iceCache = null;
async function iceServers() {
  if (iceCache) return iceCache;
  let relay = TURN.servers || [];
  if (TURN.meteredApp && TURN.meteredKey) {
    try {
      const url = `https://${TURN.meteredApp}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(TURN.meteredKey)}`;
      const r = await withTimeout(fetch(url), 8000, 'relay lookup timed out');
      if (r.ok) relay = relay.concat(await r.json());
    } catch (e) { console.warn('TURN credentials unavailable', e); }
  }
  iceCache = { list: STUN.concat(relay), hasRelay: relay.length > 0 };
  return iceCache;
}
const peerOptions = (ice) => ({ debug: 1, config: { iceServers: ice.list } });

let peerLib = null;
function loadPeerJS() {
  if (window.Peer) return Promise.resolve(window.Peer);
  peerLib ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PEER_SCRIPT;
    s.onload = () => (window.Peer ? resolve(window.Peer) : reject(new Error('PeerJS failed to load')));
    s.onerror = () => { peerLib = null; reject(new Error('PeerJS failed to load')); };
    document.head.appendChild(s);
  });
  return peerLib;
}

function withTimeout(promise, ms, msg) {
  let timer;
  return Promise.race([promise, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(msg)), ms); })])
    .finally(() => clearTimeout(timer));
}

// Timers in a Web Worker are not slowed down when the tab is hidden, so a hosted match keeps
// its 60 Hz tick while the host looks at another tab.
function useWorkerTimers(timers) {
  let worker;
  try {
    const src = 'const t=new Map();onmessage=(e)=>{const[op,id,ms]=e.data;if(op===1)t.set(id,setInterval(()=>postMessage(id),ms));else{clearInterval(t.get(id));t.delete(id);}};';
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  } catch { return; } // keep the normal timers
  const fns = new Map();
  let next = 1;
  worker.onmessage = (e) => fns.get(e.data)?.();
  timers.setInterval = (fn, ms) => { const id = next++; fns.set(id, fn); worker.postMessage([1, id, ms]); return id; };
  timers.clearInterval = (id) => { if (!fns.delete(id)) return; worker.postMessage([0, id]); };
}

export class Net {
  constructor() {
    this.handlers = new Map();
    this.mode = Net.wantsP2P() ? 'p2p' : 'ws';
    this.ws = null;
    this.local = null;    // in-page server: { parties, client }
    this.host = null;     // while hosting online: { peer, clients: Set }
    this.remote = null;   // while joined to someone else's party: { peer, conn, inParty }
    this.busy = false;    // a create/join is in progress
    this.id = null;
    this.offset = 0;      // serverTime - localTime (seconds)
    this.rtt = 0.05;
    this.synced = false;
    this.connected = false;
    this.pingTimer = null;
    this.samples = [];
  }

  static localNow() { return performance.now() / 1000; }
  serverNow() { return Net.localNow() + this.offset; }

  // ?p2p (or ?offline) forces the in-page server, ?online forces a WebSocket
  static wantsP2P() {
    const q = new URLSearchParams(location.search);
    if (q.has('p2p') || q.has('offline')) return true;
    if (q.has('online')) return false;
    return location.protocol === 'file:' || location.hostname.endsWith('github.io');
  }

  get hosting() { return !!this.host; }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.handlers.get(type).delete(fn);
  }
  emit(type, msg) { this.handlers.get(type)?.forEach((fn) => fn(msg)); }

  connect() {
    if (this.mode === 'p2p') return this.connectLocal();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    this.ws = ws;
    let opened = false;
    // no server to talk to: fall back to peer-to-peer mode
    ws.onerror = () => { if (!opened) { ws.onclose = null; this.ws = null; this.mode = 'p2p'; this.connectLocal(); } };
    ws.onopen = () => {
      opened = true;
      this.connected = true;
      this.emit('open', { mode: 'ws' });
      this.startPings();
    };
    ws.onmessage = (ev) => this.receive(ev.data);
    ws.onclose = () => {
      this.connected = false;
      this.stopPings();
      this.emit('close');
    };
  }

  // ---- incoming messages (WebSocket or remote host) ----
  receive(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'pong') return this.onPong(msg);
    if (msg.type === 'welcome') this.id = msg.id;
    if (this.remote) {
      if (msg.type === 'party') this.remote.inParty = !!msg.party;
      // refused by the host (full, in a match...) before getting in: back to offline
      if (msg.type === 'error' && !this.remote.inParty) { this.emit('error', msg); this.dropRemote(); return; }
    }
    this.emit(msg.type, msg);
  }

  // ---- clock sync ----
  startPings() {
    this.stopPings();
    this.samples = [];
    this.synced = false;
    let n = 0;
    const ping = () => this.send('ping', { t: Net.localNow(), rtt: this.rtt });
    ping();
    // fast initial sync, then once per second
    this.fastTimer = setInterval(() => { ping(); if (++n >= 6) clearInterval(this.fastTimer); }, 150);
    this.pingTimer = setInterval(ping, 1000);
  }
  stopPings() { clearInterval(this.pingTimer); clearInterval(this.fastTimer); }

  onPong(msg) {
    const t = Net.localNow();
    const rtt = t - msg.t;
    const offset = msg.s + rtt / 2 - t;
    this.samples.push({ rtt, offset });
    if (this.samples.length > 10) this.samples.shift();
    // use the lowest-rtt samples for the offset (least queuing noise)
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
    const off = best.reduce((s, x) => s + x.offset, 0) / best.length;
    this.offset = this.synced ? this.offset + (off - this.offset) * 0.3 : off;
    this.rtt = this.rtt * 0.7 + rtt * 0.3;
    this.synced = true;
  }

  // ---- in-page server ----
  async connectLocal() {
    if (this.local) return;
    const [{ PartyManager }, { timers }] = await Promise.all([import('../server/parties.js'), import('../server/match.js')]);
    useWorkerTimers(timers);
    const deliver = (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'welcome') this.id = msg.id;
      this.emit(msg.type, msg);
    };
    // the server code only uses client.ws.readyState / ws.send and client.send
    const ws = { readyState: 1, send: (raw) => queueMicrotask(() => deliver(raw)) };
    const client = {
      id: 'host', name: 'Player', ws, party: null, rtt: 0,
      send(type, data) { ws.send(JSON.stringify({ type, ...data })); },
    };
    this.local = { parties: new PartyManager(), client };
    this.useLocalClock();
    this.connected = true;
    client.send('welcome', { id: client.id });
    queueMicrotask(() => this.emit('open', { mode: 'p2p' }));
  }

  useLocalClock() {
    this.stopPings();
    this.offset = 0;      // same clock as the in-page server
    this.rtt = 0;
    this.synced = true;
    this.id = this.local?.client.id ?? this.id;
  }

  toLocal(type, data) {
    const msg = JSON.parse(JSON.stringify({ type, ...data }));
    try { this.local.parties.handle(this.local.client, msg); } catch (e) { console.error('local server error', e); }
  }

  // ---- hosting: friends' browsers become clients of this page's server ----
  async createOnline(name) {
    if (this.busy) return;
    this.busy = true;
    this.leaveAll();
    const parties = this.local.parties;
    try {
      const Peer = await withTimeout(loadPeerJS(), TIMEOUT, 'Could not load the online library.');
      let peer, code;
      for (let attempt = 0; attempt < 3 && !peer; attempt++) {
        code = parties.newCode();
        const p = new Peer(PEER_PREFIX + code, peerOptions(await iceServers()));
        try {
          await withTimeout(new Promise((res, rej) => { p.once('open', res); p.once('error', rej); }), TIMEOUT, 'The online service did not answer.');
          peer = p;
        } catch (e) {
          p.destroy();
          if (e?.type !== 'unavailable-id') throw e;
        }
      }
      if (!peer) throw new Error('Could not get a party code.');
      this.host = { peer, clients: new Set() };
      peer.on('connection', (conn) => this.acceptPeer(conn));
      peer.on('disconnected', () => { if (this.host?.peer === peer && !peer.destroyed) peer.reconnect(); });
      peer.on('error', (e) => console.warn('peer error', e?.type, e));
      const keep = parties.newCode;
      parties.newCode = () => code;
      this.toLocal('hello', { name });
      this.toLocal('createParty');
      parties.newCode = keep;
    } catch (e) {
      console.warn('hosting failed', e);
      this.emit('error', { msg: `Couldn't go online (${e?.type || e?.message || 'unknown error'}). Playing offline vs bots instead.` });
      this.toLocal('hello', { name });
      this.toLocal('createParty');
    } finally {
      this.busy = false;
    }
  }

  acceptPeer(conn) {
    const host = this.host;
    if (!host) return conn.close();
    const client = {
      id: 'p' + Math.random().toString(36).slice(2, 9),
      name: 'Player',
      party: null,
      rtt: 0.05,
      ws: {
        get readyState() { return conn.open ? 1 : 3; },
        send(raw) { try { conn.send(raw); } catch { /* channel closing */ } },
      },
      send(type, data) { this.ws.send(JSON.stringify({ type, ...data })); },
    };
    const parties = this.local.parties;
    conn.on('open', () => { host.clients.add(conn); client.send('welcome', { id: client.id }); });
    conn.on('data', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'ping') {
        if (typeof msg.rtt === 'number' && msg.rtt >= 0 && msg.rtt < 2) client.rtt = msg.rtt;
        client.send('pong', { t: msg.t, s: Net.localNow() });
        return;
      }
      // guests can only act inside this host's party
      if (['createParty', 'findParty', 'addBot', 'removeBot', 'fillBots', 'startMatch'].includes(msg.type)) return;
      if (msg.type === 'joinParty' && client.party == null && msg.code !== this.local.client.party?.code) {
        return client.send('error', { msg: 'That party is not hosted here anymore.' });
      }
      try { parties.handle(client, msg); } catch (e) { console.error('host handler error', e); }
    });
    const gone = () => { host.clients.delete(conn); parties.disconnect(client); };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  stopHosting() {
    if (!this.host) return;
    const { peer, clients } = this.host;
    this.host = null;
    for (const c of clients) try { c.close(); } catch { /* already closed */ }
    peer.destroy();
  }

  // ---- joining a friend's party ----
  async joinOnline(code, name) {
    if (this.busy) return;
    code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code === this.local?.client.party?.code) return;
    this.busy = true;
    this.leaveAll();
    let peer;
    try {
      const Peer = await withTimeout(loadPeerJS(), TIMEOUT, 'Could not load the online library.');
      const ice = await iceServers();
      peer = new Peer(peerOptions(ice));
      await withTimeout(new Promise((res, rej) => { peer.once('open', res); peer.once('error', rej); }), TIMEOUT, 'The online service did not answer.');
      const conn = peer.connect(PEER_PREFIX + code, { reliable: true, serialization: 'raw' });
      // The broker answers fast when the code doesn't exist (peer-unavailable). Anything else
      // that fails or times out means the two computers found no route to each other.
      const blocked = new Error(ice.hasRelay
        ? 'Could not connect to the host. A firewall may be blocking the game: try another network.'
        : 'Found the party, but your two networks block direct connections (common on school or work Wi-Fi). Online play needs a relay server for this.');
      let watch;
      await withTimeout(new Promise((res, rej) => {
        conn.once('open', res);
        conn.once('error', () => rej(blocked));
        peer.once('error', rej);
        // fail fast once the browser has given up on every route
        watch = setInterval(() => { if (conn.peerConnection?.iceConnectionState === 'failed') rej(blocked); }, 250);
      }), CONNECT_TIMEOUT, blocked.message).finally(() => clearInterval(watch));
      this.remote = { peer, conn, inParty: false };
      conn.on('data', (raw) => this.receive(raw));
      conn.on('close', () => {
        if (this.remote?.conn !== conn) return;
        const wasIn = this.remote.inParty;
        this.dropRemote();
        if (wasIn) this.emit('error', { msg: 'Lost the connection to the party host.' });
      });
      peer.on('disconnected', () => { /* the data channel keeps working without the broker */ });
      this.startPings();
      this.send('hello', { name });
      this.send('joinParty', { code });
    } catch (e) {
      peer?.destroy();
      const msg = e?.type === 'peer-unavailable' ? `No party found with code ${code}.` : (e?.message || `Couldn't reach party ${code}.`);
      this.emit('error', { msg });
    } finally {
      this.busy = false;
    }
  }

  dropRemote() {
    if (!this.remote) return;
    const { peer, conn } = this.remote;
    this.remote = null;
    try { conn.close(); } catch { /* closed */ }
    peer.destroy();
    this.useLocalClock();
    this.emit('party', { party: null });
  }

  // leave whatever party this page is in (hosted, joined or offline)
  leaveAll() {
    if (this.remote) { this.send('leaveParty'); this.dropRemote(); }
    this.stopHosting();
    if (this.local?.client.party) this.toLocal('leaveParty');
  }

  send(type, data = {}) {
    if (this.mode === 'ws') {
      if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type, ...data }));
      return;
    }
    if (this.remote) {
      if (type === 'leaveParty') {
        try { this.remote.conn.send(JSON.stringify({ type })); } catch { /* closing */ }
        return this.dropRemote();
      }
      try { this.remote.conn.send(JSON.stringify({ type, ...data })); } catch { /* closing */ }
      return;
    }
    if (!this.local || type === 'ping') return;
    const name = this.local.client.name;
    switch (type) {
      case 'createParty':
        if (!data.offline) return this.createOnline(name);
        this.leaveAll();
        return this.toLocal('createParty');
      case 'joinParty': return this.joinOnline(data.code, name);
      case 'findParty': return this.createOnline(name);
      case 'leaveParty': this.stopHosting(); return this.toLocal('leaveParty');
      default: return this.toLocal(type, data);
    }
  }
}
