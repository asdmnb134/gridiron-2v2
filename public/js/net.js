// Client connection with server clock synchronisation.
// Normally a WebSocket to the Node server; on static hosting (GitHub Pages) or when no server
// answers, the game server code runs inside this page instead ("local" mode, play vs bots).
export class Net {
  constructor() {
    this.handlers = new Map();
    this.ws = null;
    this.local = null;    // { parties, client } when the server runs in-page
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

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.handlers.get(type).delete(fn);
  }
  emit(type, msg) { this.handlers.get(type)?.forEach((fn) => fn(msg)); }

  // ?offline forces the in-page server, ?online forces a WebSocket
  static wantsLocal() {
    const q = new URLSearchParams(location.search);
    if (q.has('offline')) return true;
    if (q.has('online')) return false;
    return location.protocol === 'file:' || location.hostname.endsWith('github.io');
  }

  connect() {
    if (Net.wantsLocal()) return this.connectLocal();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    this.ws = ws;
    let opened = false;
    // no server to talk to: fall back to the in-page server
    ws.onerror = () => { if (!opened) { ws.onclose = null; this.connectLocal(); } };
    ws.onopen = () => {
      opened = true;
      this.connected = true;
      this.emit('open', { local: false });
      let n = 0;
      const ping = () => { this.send('ping', { t: Net.localNow(), rtt: this.rtt }); };
      ping();
      // fast initial sync, then once per second
      const fast = setInterval(() => { ping(); if (++n >= 6) clearInterval(fast); }, 150);
      this.pingTimer = setInterval(ping, 1000);
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'pong') return this.onPong(msg);
      if (msg.type === 'welcome') this.id = msg.id;
      this.emit(msg.type, msg);
    };
    ws.onclose = () => {
      this.connected = false;
      clearInterval(this.pingTimer);
      this.emit('close');
    };
  }

  async connectLocal() {
    if (this.local) return;
    this.ws = null;
    const { PartyManager } = await import('../server/parties.js');
    const deliver = (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'welcome') this.id = msg.id;
      this.emit(msg.type, msg);
    };
    // the server code only uses client.ws.readyState / ws.send and client.send
    const ws = { readyState: 1, send: (raw) => queueMicrotask(() => deliver(raw)) };
    const client = {
      id: 'local', name: 'Player', ws, party: null, rtt: 0,
      send(type, data) { ws.send(JSON.stringify({ type, ...data })); },
    };
    this.local = { parties: new PartyManager(), client };
    this.offset = 0;      // same clock as the server
    this.rtt = 0;
    this.synced = true;
    this.connected = true;
    client.send('welcome', { id: client.id });
    queueMicrotask(() => this.emit('open', { local: true }));
  }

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

  send(type, data = {}) {
    if (this.local) {
      if (type === 'ping') return;
      const msg = JSON.parse(JSON.stringify({ type, ...data }));
      try { this.local.parties.handle(this.local.client, msg); } catch (e) { console.error('local server error', e); }
      return;
    }
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type, ...data }));
  }
}
