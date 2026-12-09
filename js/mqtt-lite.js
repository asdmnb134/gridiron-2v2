// Minimal MQTT 3.1.1 client over WebSocket: connect, subscribe and publish (QoS 0 only).
// Enough to use a free public broker as a message relay, with no library and no account.
const enc = new TextEncoder(), dec = new TextDecoder();

function varLen(n) {
  const out = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; out.push(b); } while (n > 0);
  return out;
}
function str(s) { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; }
function packet(type, body) { return new Uint8Array([type, ...varLen(body.length), ...body]); }

export class MqttClient {
  // url: wss://host:port/path. Resolves once the broker accepted the connection.
  static connect(url, { clientId, keepalive = 30, timeout = 6000 } = {}) {
    return new Promise((resolve, reject) => {
      const c = new MqttClient();
      let ws;
      try { ws = new WebSocket(url, 'mqtt'); } catch (e) { reject(e); return; }
      ws.binaryType = 'arraybuffer';
      c.ws = ws;
      const timer = setTimeout(() => { reject(new Error(`broker timeout: ${url}`)); ws.close(); }, timeout);
      ws.onopen = () => {
        const flags = 0x02; // clean session
        ws.send(packet(0x10, [...str('MQTT'), 4, flags, keepalive >> 8, keepalive & 255, ...str(clientId)]));
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error(`broker unreachable: ${url}`)); };
      ws.onclose = () => { clearTimeout(timer); c.closed = true; c.onclose?.(); };
      ws.onmessage = (ev) => c.feed(new Uint8Array(ev.data), (ok) => {
        clearTimeout(timer);
        if (!ok) { reject(new Error('broker refused')); ws.close(); return; }
        c.ping = setInterval(() => c.raw(new Uint8Array([0xc0, 0])), keepalive * 500);
        resolve(c);
      });
    });
  }

  constructor() { this.buf = new Uint8Array(0); this.nextId = 1; this.onmessage = null; this.onclose = null; this.closed = false; }

  raw(bytes) { if (this.ws.readyState === 1) this.ws.send(bytes); }

  // incoming bytes may hold several packets, or part of one
  feed(chunk, onConnack) {
    const b = new Uint8Array(this.buf.length + chunk.length);
    b.set(this.buf); b.set(chunk, this.buf.length);
    let i = 0;
    while (i < b.length) {
      let len = 0, mul = 1, j = i + 1, byte;
      do { if (j >= b.length) { this.buf = b.slice(i); return; } byte = b[j++]; len += (byte & 127) * mul; mul *= 128; } while (byte & 128);
      if (j + len > b.length) break;
      const type = b[i] >> 4, body = b.subarray(j, j + len);
      if (type === 2) onConnack?.(body[1] === 0);
      else if (type === 3) {
        const tl = (body[0] << 8) | body[1];
        const qos = (b[i] >> 1) & 3;
        const start = 2 + tl + (qos ? 2 : 0);
        this.onmessage?.(dec.decode(body.subarray(2, 2 + tl)), dec.decode(body.subarray(start)));
      }
      i = j + len;
    }
    this.buf = b.slice(i);
  }

  subscribe(topic) {
    const id = this.nextId++ & 0xffff;
    this.raw(packet(0x82, [id >> 8, id & 255, ...str(topic), 0]));
  }

  publish(topic, message) {
    this.raw(packet(0x30, [...str(topic), ...enc.encode(message)]));
  }

  close() {
    clearInterval(this.ping);
    try { this.raw(new Uint8Array([0xe0, 0])); this.ws.close(); } catch { /* already closed */ }
  }
}
