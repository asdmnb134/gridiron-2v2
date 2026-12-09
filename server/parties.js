import { POSITIONS } from '../shared/constants.js?v=mxfga0cs';
import { Match } from './match.js?v=mxfga0cs';
import { BOT_NAMES } from './bots.js?v=mxfga0cs';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALLOW_PARTIAL = typeof process !== 'undefined' && !!process.env?.ALLOW_PARTIAL;

function cleanName(n) {
  const s = String(n ?? '').replace(/[^\w \-.]/g, '').trim().slice(0, 16);
  return s || 'Player';
}

class Party {
  constructor(manager, code, isPublic) {
    this.manager = manager;
    this.code = code;
    this.isPublic = isPublic;
    this.members = new Map(); // id -> { client, ready }
    this.bots = new Map();    // id -> { id, name }  (AI players occupying slots)
    this.slots = Object.fromEntries(POSITIONS.map((p) => [p, null]));
    this.leaderId = null;
    this.match = null;
    this.notice = '';
  }

  get full() { return this.members.size + this.bots.size >= 4; }
  get inMatch() { return !!this.match; }

  add(client) {
    this.members.set(client.id, { client, ready: false });
    client.party = this;
    if (!this.leaderId) this.leaderId = client.id;
    // auto-assign to the first free slot
    const free = POSITIONS.find((p) => !this.slots[p]);
    if (free) this.slots[free] = client.id;
    this.notice = '';
    this.broadcastState();
  }

  remove(client) {
    if (!this.members.has(client.id)) return;
    this.members.delete(client.id);
    client.party = null;
    if (this.leaderId === client.id) this.leaderId = this.members.keys().next().value ?? null;
    const slot = this.slotOf(client.id);
    if (this.match && this.members.size > 0 && slot) {
      // keep the match going: an AI takes over the empty position
      const bot = { id: client.id, name: `${client.name} (bot)` };
      this.bots.set(bot.id, bot);
      this.match.replaceWithBot(client.id, this.botClient(bot));
      this.notice = `${client.name} left. A bot took over the ${slot}.`;
    } else {
      for (const p of POSITIONS) if (this.slots[p] === client.id) this.slots[p] = null;
      if (this.match) {
        this.match.stop();
        this.match = null;
        this.notice = `${client.name} left. The match was ended.`;
        for (const m of this.members.values()) m.ready = false;
      }
    }
    if (this.members.size === 0) {
      this.match?.stop();
      this.match = null;
      this.manager.removeParty(this);
    }
    else this.broadcastState();
  }

  slotOf(id) { return POSITIONS.find((p) => this.slots[p] === id) ?? null; }

  pickSlot(client, pos) {
    if (this.match || !POSITIONS.includes(pos)) return;
    const holder = this.slots[pos];
    if (holder && holder !== client.id) return client.send('error', { msg: 'That position is taken.' });
    for (const p of POSITIONS) if (this.slots[p] === client.id) this.slots[p] = null;
    this.slots[pos] = client.id;
    this.members.get(client.id).ready = false;
    this.broadcastState();
  }

  botClient(bot) { return { id: bot.id, name: bot.name, rtt: 0, bot: true, send() {} }; }

  addBot(client, pos) {
    if (this.match) return;
    if (client.id !== this.leaderId) return client.send('error', { msg: 'Only the party leader can add bots.' });
    if (!POSITIONS.includes(pos) || this.slots[pos]) return;
    const used = new Set([...this.bots.values()].map((b) => b.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) ?? 'Bot';
    const id = 'bot_' + Math.random().toString(36).slice(2, 8);
    this.bots.set(id, { id, name });
    this.slots[pos] = id;
    this.broadcastState();
  }

  removeBot(client, pos) {
    if (this.match) return;
    if (client.id !== this.leaderId) return client.send('error', { msg: 'Only the party leader can remove bots.' });
    const id = this.slots[pos];
    if (!id || !this.bots.has(id)) return;
    this.bots.delete(id);
    this.slots[pos] = null;
    this.broadcastState();
  }

  fillBots(client) {
    if (this.match) return;
    if (client.id !== this.leaderId) return client.send('error', { msg: 'Only the party leader can add bots.' });
    for (const p of POSITIONS) if (!this.slots[p]) this.addBot(client, p);
  }

  leaveSlot(client) {
    if (this.match) return;
    for (const p of POSITIONS) if (this.slots[p] === client.id) this.slots[p] = null;
    this.members.get(client.id).ready = false;
    this.broadcastState();
  }

  setReady(client, ready) {
    if (this.match) return;
    if (!this.slotOf(client.id)) return client.send('error', { msg: 'Pick a position first.' });
    this.members.get(client.id).ready = !!ready;
    this.broadcastState();
  }

  canStart() {
    const filled = POSITIONS.filter((p) => this.slots[p]);
    const allReady = filled.every((p) => this.bots.has(this.slots[p]) || this.members.get(this.slots[p])?.ready);
    if (ALLOW_PARTIAL) return filled.length >= 1 && allReady;
    return filled.length === 4 && allReady;
  }

  start(client) {
    if (client.id !== this.leaderId) return client.send('error', { msg: 'Only the party leader can start the match.' });
    if (this.match) return;
    if (!this.canStart()) return client.send('error', { msg: 'All four positions must be filled and ready.' });
    const roster = POSITIONS.filter((p) => this.slots[p]).map((p) => {
      const id = this.slots[p];
      if (this.bots.has(id)) return { client: this.botClient(this.bots.get(id)), slot: p, bot: true };
      return { client: this.members.get(id).client, slot: p };
    });
    this.notice = '';
    this.match = new Match(this, roster);
    this.broadcastState();
    this.match.start();
  }

  endMatch(reason = '') {
    if (!this.match) return;
    this.match.stop();
    this.match = null;
    this.notice = reason;
    for (const m of this.members.values()) m.ready = false;
    this.broadcastState();
  }

  broadcast(type, data) {
    const s = JSON.stringify({ type, ...data });
    for (const m of this.members.values()) if (m.client.ws.readyState === 1) m.client.ws.send(s);
  }

  serialize() {
    const bots = [...this.bots.values()].map((b) => ({ id: b.id, name: b.name, ready: true, slot: this.slotOf(b.id), bot: true }));
    return {
      code: this.code,
      isPublic: this.isPublic,
      leaderId: this.leaderId,
      slots: this.slots,
      inMatch: !!this.match,
      canStart: this.canStart(),
      allowPartial: ALLOW_PARTIAL,
      notice: this.notice,
      members: [...this.members.values()].map((m) => ({
        id: m.client.id, name: m.client.name, ready: m.ready, slot: this.slotOf(m.client.id),
      })).concat(bots),
    };
  }

  broadcastState() { this.broadcast('party', { party: this.serialize() }); }
}

export class PartyManager {
  constructor() { this.parties = new Map(); }

  newCode() {
    let code;
    do {
      code = Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    } while (this.parties.has(code));
    return code;
  }

  createParty(isPublic) {
    const p = new Party(this, this.newCode(), isPublic);
    this.parties.set(p.code, p);
    return p;
  }

  removeParty(p) { this.parties.delete(p.code); }

  disconnect(client) { client.party?.remove(client); }

  handle(client, msg) {
    const party = client.party;
    switch (msg.type) {
      case 'hello':
        client.name = cleanName(msg.name);
        if (party) party.broadcastState();
        return;
      case 'createParty': {
        party?.remove(client);
        this.createParty(false).add(client);
        return;
      }
      case 'joinParty': {
        const code = String(msg.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const target = this.parties.get(code);
        if (!target) return client.send('error', { msg: `No party found with code ${code || '(empty)'}.` });
        if (target === party) return;
        if (target.full) return client.send('error', { msg: 'That party is full.' });
        if (target.inMatch) return client.send('error', { msg: 'That party is already in a match.' });
        party?.remove(client);
        target.add(client);
        return;
      }
      case 'findParty': {
        party?.remove(client);
        const open = [...this.parties.values()]
          .filter((p) => p.isPublic && !p.full && !p.inMatch)
          .sort((a, b) => b.members.size - a.members.size)[0];
        (open ?? this.createParty(true)).add(client);
        return;
      }
      case 'leaveParty':
        party?.remove(client);
        client.send('party', { party: null });
        return;
    }
    if (!party) return;
    switch (msg.type) {
      case 'pickSlot': return party.pickSlot(client, msg.pos);
      case 'leaveSlot': return party.leaveSlot(client);
      case 'addBot': return party.addBot(client, msg.pos);
      case 'removeBot': return party.removeBot(client, msg.pos);
      case 'fillBots': return party.fillBots(client);
      case 'ready': return party.setReady(client, msg.ready);
      case 'startMatch': return party.start(client);
      case 'backToLobby':
        if (party.match?.over) party.endMatch('');
        return;
      default:
        party.match?.handle(client, msg);
    }
  }
}
