// Fallback route between host and guests when WebRTC can't connect them directly (strict
// school / work / mobile networks). Messages go through free public MQTT brokers over a normal
// secure WebSocket (port 443-style traffic that almost every network allows). No account needed.
// The host listens on every broker it can reach; a guest knocks on all of them and uses the
// first one where the host answers.
import { MqttClient } from './mqtt-lite.js?v=mxfga0cs';

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const ROOT = 'gridiron2v2/v1/';
const IDLE_MS = 20000; // no message for this long: the other side is gone
const rid = () => Math.random().toString(36).slice(2, 10);
const GID = /^[a-z0-9]{6,12}$/;

// A message pipe with the same small surface for WebRTC and relay connections.
export class Link {
  constructor(send, close, { idle = 0 } = {}) {
    this.open = true;
    this.ondata = null;
    this.onclose = null;
    this.queue = [];
    this._send = send;
    this._close = close;
    this.lastRx = performance.now();
    if (idle) this.watch = setInterval(() => { if (performance.now() - this.lastRx > idle) this.ended(); }, 2000);
  }
  send(raw) { if (this.open) try { this._send(raw); } catch { /* closing */ } }
  receive(raw) {
    this.lastRx = performance.now();
    if (this.ondata) this.ondata(raw); else this.queue.push(raw);
  }
  setOnData(fn) { this.ondata = fn; for (const raw of this.queue.splice(0)) fn(raw); }
  close() { if (!this.open) return; try { this._close?.(); } catch { /* closed */ } this.ended(); }
  ended() {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.watch);
    this.cleanup?.();
    this.onclose?.();
  }
}

// Wrap a PeerJS DataConnection.
export function peerLink(conn) {
  const link = new Link((raw) => conn.send(raw), () => conn.close());
  conn.on('data', (raw) => link.receive(raw));
  conn.on('close', () => link.ended());
  conn.on('error', () => link.ended());
  return link;
}

const connectBroker = (url) => MqttClient.connect(url, { clientId: 'g2v2' + rid(), keepalive: 60 });

// ---- host side: resolves to { brokers, close() } or null when no broker is reachable ----
export async function hostRelay(code, onGuest) {
  const inbox = `${ROOT}${code}/h`;
  const conns = [];
  const guests = new Map(); // key broker#gid -> link
  await Promise.all(BROKERS.map(async (url, bi) => {
    let m;
    try { m = await connectBroker(url); } catch (e) { console.warn('relay:', e.message); return; }
    conns.push(m);
    m.subscribe(inbox);
    m.onmessage = (_topic, payload) => {
      const bar = payload.indexOf('|');
      const gid = payload.slice(0, bar), raw = payload.slice(bar + 1);
      if (bar < 1 || !GID.test(gid)) return;
      const out = `${ROOT}${code}/g/${gid}`;
      const key = bi + '#' + gid;
      let link = guests.get(key);
      if (raw === '__knock') { m.publish(out, '__ack'); return; }
      if (raw === '__open') {
        if (link) return;
        link = new Link((r) => m.publish(out, r), () => m.publish(out, '__bye'), { idle: IDLE_MS });
        link.cleanup = () => guests.delete(key);
        guests.set(key, link);
        onGuest(link);
        return;
      }
      if (!link) return;
      if (raw === '__bye') { guests.delete(key); link.ended(); return; }
      link.receive(raw);
    };
    m.onclose = () => { for (const [k, l] of guests) if (k.startsWith(bi + '#')) l.ended(); };
  }));
  if (!conns.length) return null;
  return {
    brokers: conns.length,
    close() {
      for (const l of [...guests.values()]) l.close();
      guests.clear();
      for (const m of conns) m.close();
    },
  };
}

// ---- guest side ----
// Knock on every broker. Resolves to { accept(): Link } once the host answers somewhere;
// rejects with code 'no-host' (brokers reached, nobody answered) or 'no-broker'.
export function findRelay(code, timeout = 6000) {
  const gid = rid();
  const inbox = `${ROOT}${code}/g/${gid}`;
  const outbox = `${ROOT}${code}/h`;
  const conns = [];
  let settled = false, cancelled = false, reached = 0, failed = 0;
  const timers = [];
  const cleanup = (keep) => { timers.forEach(clearInterval); for (const m of conns) if (m !== keep) m.close(); };
  let cancel = () => { cancelled = true; cleanup(null); };
  const promise = new Promise((resolve, reject) => {
    const fail = (codeName) => {
      if (settled) return;
      settled = true;
      cleanup(null);
      const e = new Error(codeName === 'no-host' ? 'Nobody is hosting that code.' : 'Relay servers unreachable.');
      e.code = codeName;
      reject(e);
    };
    const giveUp = setTimeout(() => fail(reached ? 'no-host' : 'no-broker'), timeout);
    cancel = () => { cancelled = true; clearTimeout(giveUp); settled = true; cleanup(null); };
    BROKERS.forEach(async (url) => {
      let m;
      try { m = await connectBroker(url); } catch { if (++failed === BROKERS.length) { clearTimeout(giveUp); fail('no-broker'); } return; }
      if (settled || cancelled) { m.close(); return; }
      conns.push(m);
      reached++;
      m.subscribe(inbox);
      const knock = () => m.publish(outbox, `${gid}|__knock`);
      knock();
      timers.push(setInterval(knock, 1000));
      m.onmessage = (_t, raw) => {
        if (raw !== '__ack' || settled) return;
        settled = true;
        clearTimeout(giveUp);
        cleanup(m);
        resolve({
          accept() {
            const link = new Link((r) => m.publish(outbox, `${gid}|${r}`), () => { m.publish(outbox, `${gid}|__bye`); setTimeout(() => m.close(), 200); }, { idle: IDLE_MS });
            m.onmessage = (_t2, r) => { if (r === '__bye') { link.ended(); m.close(); } else if (r !== '__ack') link.receive(r); };
            m.onclose = () => link.ended();
            m.publish(outbox, `${gid}|__open`);
            return link;
          },
          cancel() { m.close(); },
        });
      };
    });
  });
  return { promise, cancel: () => cancel() };
}
