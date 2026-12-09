import { FIELD, YD, RULES, BALL, PLAYER, FORMATION, TEAM_DIR, SLOT_TEAM, TEAM_INFO, NET } from '../shared/constants.js?v=mxfga0cs';
import { stepBall } from '../shared/ballistics.js?v=mxfga0cs';
import { BotBrain } from './bots.js?v=mxfga0cs';
import { catchShape, distPointSeg, resolveCatch, NEAR } from '../shared/catching.js?v=mxfga0cs';

// Player state flags (sent by clients, bitmask)
export const F = { SPRINT: 1, CATCH: 2, DIVE: 4, AIR: 8, CHARGE: 16, DOWN: 32, THROW: 64 };

const now = () => performance.now() / 1000;
// The match tick timer. A browser-hosted match swaps in a Web Worker timer, which keeps ticking
// while the host's tab is in the background (plain timers there slow to once a second).
export const timers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
};
const other = (t) => (t === 'A' ? 'B' : 'A');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TICK = 1 / 60;


export class Match {
  constructor(party, roster) {
    this.party = party;
    this.players = new Map();
    for (const { client, slot, bot } of roster) {
      const pl = {
        id: client.id, client, name: client.name, slot, team: SLOT_TEAM[slot],
        p: [0, 0, 0], v: [0, 0, 0], yaw: 0, flags: 0, ap: 0, pw: 0,
        lastState: 0, bot: !!bot,
      };
      this.players.set(client.id, pl);
    }
    for (const pl of this.players.values()) if (pl.bot) pl.brain = new BotBrain(this, pl);
    this.score = { A: 0, B: 0 };
    this.clock = RULES.gameClock;
    this.overtime = false;
    this.possession = 'A';
    this.down = 1;
    this.los = this.ownYardLine('A', RULES.startYardLine);
    this.firstDownX = this.computeFirstDown();
    this.playId = 0;
    this.phase = 'init';
    this.ball = { state: 'held', holder: null, p: [0, 1, 0], v: [0, 0, 0], t0: 0, simT: 0, deflected: false, ignore: new Map(), thrower: null, seq: 0 };
    this.over = false;
    this.lastResult = null;
    this.stats = { A: { yards: 0, completions: 0, attempts: 0, ints: 0, sacks: 0 }, B: { yards: 0, completions: 0, attempts: 0, ints: 0, sacks: 0 } };
  }

  // ---------- helpers ----------
  dir(team = this.possession) { return TEAM_DIR[team]; }
  ownYardLine(team, yards) { return -TEAM_DIR[team] * (FIELD.goalLine - yards * YD); }
  computeFirstDown() {
    const d = this.dir();
    const target = this.los + d * RULES.firstDownYards * YD;
    return d > 0 ? Math.min(target, FIELD.goalLine) : Math.max(target, -FIELD.goalLine);
  }
  roleOf(pl) {
    const qbSide = pl.slot === 'QB' || pl.slot === 'PR';
    if (pl.team === this.possession) return qbSide ? 'QB' : 'WR';
    return qbSide ? 'PR' : 'CB';
  }
  byRole(role) { for (const pl of this.players.values()) if (this.roleOf(pl) === role) return pl; return null; }

  // ---------- lifecycle ----------
  start() {
    this.startedAt = now();
    this.lastTick = now();
    this.timer = timers.setInterval(() => this.tick(), TICK * 1000);
    this.lastSnap = 0;
    this.party.broadcast('matchStart', {
      roster: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, slot: p.slot, team: p.team, bot: p.bot })),
      teams: TEAM_INFO,
    });
    this.setupPlay();
  }

  stop() { timers.clearInterval(this.timer); clearTimeout(this.returnTimer); this.timer = null; }

  // ---------- network input ----------
  handle(client, msg) {
    const pl = this.players.get(client.id);
    if (!pl) return;
    switch (msg.type) {
      case 'st': return this.onState(pl, msg);
      case 'snap': return this.onSnapRequest(pl);
      case 'throw': return this.onThrow(pl, msg);
    }
  }

  // A player who left mid-match is taken over by the AI.
  replaceWithBot(id, botClient) {
    const pl = this.players.get(id);
    if (!pl) return;
    pl.bot = true;
    pl.client = botClient;
    pl.name = botClient.name;
    pl.brain = new BotBrain(this, pl);
    this.party.broadcast('botTakeover', { id, name: pl.name });
  }

  onState(pl, m) {
    if (pl.bot) return;
    if (m.pid !== this.playId) return; // stale state from a previous play
    if (!Array.isArray(m.p) || m.p.length !== 3 || !m.p.every(Number.isFinite)) return;
    const t = now();
    const dt = Math.max(0.016, t - (pl.lastState || t));
    // movement sanity: cap implied speed (generous for jitter / dives)
    const dx = m.p[0] - pl.p[0], dz = m.p[2] - pl.p[2];
    const d = Math.hypot(dx, dz);
    const maxD = (PLAYER.sprint * 1.6 + 2) * Math.min(dt, 0.5) + 0.5;
    let x = m.p[0], z = m.p[2];
    if (d > maxD && pl.lastState) { x = pl.p[0] + dx / d * maxD; z = pl.p[2] + dz / d * maxD; }
    const [cx, cz] = this.constrain(pl, x, z);
    pl.p[0] = cx; pl.p[1] = clamp(+m.p[1] || 0, 0, 2); pl.p[2] = cz;
    if (Array.isArray(m.v) && m.v.length === 3 && m.v.every(Number.isFinite)) pl.v = m.v.map((v) => clamp(v, -20, 20));
    pl.yaw = Number.isFinite(m.yaw) ? m.yaw : pl.yaw;
    pl.flags = (m.f | 0) & 127;
    pl.ap = Number.isFinite(m.ap) ? clamp(m.ap, -1.5, 1.5) : 0;
    pl.pw = Number.isFinite(m.pw) ? clamp(m.pw, 0, 1) : 0;
    pl.lastState = t;
  }

  // Server-side copy of the movement rules the clients enforce locally.
  constrain(pl, x, z) {
    const lim = FIELD.halfLength + 6;
    x = clamp(x, -lim, lim);
    z = clamp(z, -FIELD.halfWidth - 6, FIELD.halfWidth + 6);
    const d = this.dir();
    const role = this.roleOf(pl);
    const offense = role === 'QB' || role === 'WR';
    if (this.phase === 'presnap') {
      if (offense && (x - this.los) * d > -0.3) x = this.los - d * 0.3;
      if (!offense && (x - this.los) * d < 0.3) x = this.los + d * 0.3;
    } else if (this.phase === 'live' && role === 'PR' && now() - this.snapTime < RULES.rushDelay) {
      if ((x - this.los) * d < 0.3) x = this.los + d * 0.3;
    }
    return [x, z];
  }

  onSnapRequest(pl) {
    if (this.phase !== 'presnap' || this.roleOf(pl) !== 'QB') return;
    if (now() - this.phaseStart < RULES.presnapMin) return;
    this.snap();
  }

  onThrow(pl, m) {
    const b = this.ball;
    if (this.phase !== 'live' || b.state !== 'held' || b.holder !== pl.id) return;
    if (this.roleOf(pl) !== 'QB' || this.passThrown || this.qbCrossed) return;
    if (!Array.isArray(m.o) || !Array.isArray(m.v) || m.o.length !== 3 || m.v.length !== 3) return;
    if (![...m.o, ...m.v].every(Number.isFinite)) return;
    const sp = Math.hypot(...m.v);
    const v = sp > BALL.maxSpeed * 1.02 ? m.v.map((c) => c * BALL.maxSpeed / sp) : m.v.slice();
    this.doThrow(pl, m.o.slice(), v);
  }

  doThrow(pl, o, v) {
    const b = this.ball;
    const off = Math.hypot(o[0] - pl.p[0], o[2] - pl.p[2]);
    if (off > 2.0 || o[1] < 0.2 || o[1] > 3.5) o = [pl.p[0], pl.p[1] + 1.9, pl.p[2]];
    this.passThrown = true;
    this.stats[pl.team].attempts++;
    const lag = pl.bot ? 0 : Math.min((pl.client.rtt || 0) / 2, 0.08);
    const t0 = now() - lag;
    Object.assign(b, { state: 'air', holder: null, p: o.slice(), v: v.slice(), origin: o, vel0: v, t0, simT: 0, deflected: false, thrower: pl.id, seq: b.seq + 1 });
    b.ignore = new Map([[pl.id, Infinity]]);
    this.party.broadcast('throw', { o, v, t0, by: pl.id, pid: this.playId, seq: b.seq });
  }

  // ---------- play flow ----------
  setupPlay() {
    this.playId++;
    this.phase = 'presnap';
    this.phaseStart = now();
    this.passThrown = false;
    this.qbCrossed = false;
    this.snapTime = Infinity;
    const d = this.dir();
    const spawns = {};
    const flip = this.playId % 2 === 0 ? 1 : -1; // alternate the receiver's side
    for (const pl of this.players.values()) {
      const role = this.roleOf(pl);
      const fm = FORMATION[role];
      const x = this.los + d * fm.f;
      const z = clamp(fm.s * flip * d, -FIELD.halfWidth + 2, FIELD.halfWidth - 2);
      const offense = role === 'QB' || role === 'WR';
      const yaw = (offense ? d : -d) > 0 ? Math.PI / 2 : -Math.PI / 2;
      pl.p = [x, 0, z]; pl.v = [0, 0, 0]; pl.yaw = yaw; pl.flags = 0; pl.lastState = 0;
      pl.brain?.reset();
      spawns[pl.id] = { p: [x, 0, z], yaw, role };
    }
    const qb = this.byRole('QB') ?? [...this.players.values()].find((p) => p.team === this.possession);
    Object.assign(this.ball, { state: 'held', holder: qb?.id ?? null, deflected: false, thrower: null });
    this.lastResult = null;
    this.party.broadcast('play', { pid: this.playId, spawns });
    this.sendGameState();
  }

  snap() {
    this.phase = 'live';
    this.snapTime = now();
    this.party.broadcast('ev', { kind: 'snap', pid: this.playId });
    this.sendGameState();
  }

  tick() {
    const t = now();
    const dt = Math.min(0.1, t - this.lastTick);
    this.lastTick = t;
    for (const pl of this.players.values()) if (pl.brain) pl.brain.update(dt, t);
    if (this.phase === 'presnap' && t - this.phaseStart > RULES.autoSnap) this.snap();
    if (this.phase === 'live') {
      this.clock = Math.max(0, this.clock - dt);
      if (this.ball.state === 'air') this.updateBallFlight(t);
      if (this.phase === 'live' && this.ball.state === 'held') this.updateCarrier();
    }
    if (this.phase === 'dead' && t >= this.nextPlayAt) {
      if (this.isGameOver()) this.finish(); else this.setupPlay();
    }
    if (t - this.lastSnap >= 1 / NET.snapHz) { this.lastSnap = t; this.sendSnapshot(t); }
  }

  sendSnapshot(t) {
    const r = (v) => Math.round(v * 1000) / 1000;
    const pl = [...this.players.values()].map((p) => [p.id, r(p.p[0]), r(p.p[1]), r(p.p[2]), r(p.v[0]), r(p.v[1]), r(p.v[2]), r(p.yaw), p.flags, r(p.ap), r(p.pw)]);
    this.party.broadcast('snap', { t, pl });
  }

  sendGameState() {
    const roles = {};
    for (const p of this.players.values()) roles[p.id] = this.roleOf(p);
    this.party.broadcast('gs', {
      gs: {
        t: now(), pid: this.playId, phase: this.phase, possession: this.possession, down: this.down,
        los: this.los, firstDownX: this.firstDownX, score: this.score, clock: this.clock,
        overtime: this.overtime, roles, holder: this.ball.state === 'held' ? this.ball.holder : null,
        ballState: this.ball.state, snapTime: this.snapTime, phaseStart: this.phaseStart,
        passThrown: this.passThrown, result: this.lastResult, over: this.over, stats: this.stats,
      },
    });
  }

  // ---------- ball in the air ----------
  // Reach capsule, using where a human player is now (their last state is ~half an RTT old),
  // so it lines up with the timing ring the client predicts.
  catchShapeOf(pl) {
    const lag = pl.bot ? 0 : Math.min((pl.client.rtt || 0) / 2 + 1 / 60, 0.12);
    const p = [pl.p[0] + pl.v[0] * lag, Math.max(0, pl.p[1] + pl.v[1] * lag), pl.p[2] + pl.v[2] * lag];
    return catchShape(p, pl.yaw, pl.flags);
  }

  updateBallFlight(t) {
    const b = this.ball;
    const target = t - b.t0;
    while (b.simT + BALL.step <= target && this.ball.state === 'air' && this.phase === 'live') {
      stepBall(b.p, b.v);
      b.simT += BALL.step;
      if (this.checkContact(t)) return;
      if (b.p[1] <= BALL.radius) {
        b.p[1] = BALL.radius;
        b.state = 'ground';
        this.party.broadcast('ev', { kind: 'ground', p: b.p });
        this.endPlay({ type: 'incomplete', text: b.deflected ? 'Pass broken up' : 'Incomplete pass' });
        return;
      }
    }
  }

  // The ball reached somebody's catch zone: compare everyone nearby and decide right away.
  checkContact(t) {
    const b = this.ball;
    const cands = [];
    for (const pl of this.players.values()) {
      const ig = b.ignore.get(pl.id);
      if (ig !== undefined && t < ig) continue;
      const shape = this.catchShapeOf(pl);
      if (!shape) continue;
      const d = distPointSeg(b.p, shape.a, shape.b);
      if (d < shape.r + NEAR) cands.push({ pl, shape, d, score: d / shape.r, inReach: d < shape.r });
    }
    if (!cands.some((c) => c.inReach)) return false;
    return this.resolveCatch(t, cands);
  }

  resolveCatch(t, cands) {
    const b = this.ball;
    const best = (list) => list.filter((c) => c.inReach).sort((a, b2) => a.score - b2.score)[0];
    const off = best(cands.filter((c) => c.pl.team === this.possession));
    const def = best(cands.filter((c) => c.pl.team !== this.possession));
    const pressure = !def && cands.some((c) => c.pl.team !== this.possession);
    const out = resolveCatch(off || null, def || null, pressure);
    const contested = !!(off && def);
    if (out === 'catch') return this.completeCatch(off.pl, false, contested);
    if (out === 'int') return this.completeCatch(def.pl, true, contested);
    if (out === 'swat') return this.deflect(def.pl, t, 'swat');
    if (out === 'drop') return this.deflect(off.pl, t, 'drop');
    // 'pass': the defender missed it, the ball keeps flying on its path
    for (const c of cands) if (c.inReach && c.pl.team !== this.possession) b.ignore.set(c.pl.id, Infinity);
    return false;
  }

  completeCatch(pl, interception, contested = false) {
    const b = this.ball;
    const oob = Math.abs(pl.p[2]) > FIELD.halfWidth || Math.abs(pl.p[0]) > FIELD.halfLength;
    if (oob) {
      this.party.broadcast('ev', { kind: 'oobCatch', by: pl.id });
      this.endPlay({ type: 'incomplete', text: 'Out of bounds: incomplete' });
      return true;
    }
    b.state = 'held';
    b.holder = pl.id;
    if (interception) this.stats[pl.team].ints++;
    else this.stats[pl.team].completions++;
    this.party.broadcast('ev', { kind: interception ? 'int' : 'catch', by: pl.id, contested, p: b.p });
    this.sendGameState();
    return true;
  }

  deflect(pl, t, kind) {
    const b = this.ball;
    const sp = Math.hypot(...b.v);
    b.origin = b.p.slice();
    b.v = [b.v[0] * 0.28 + (Math.random() - 0.5) * 3, Math.abs(b.v[1]) * 0.25 + 2 + Math.random() * 2, b.v[2] * 0.28 + (Math.random() - 0.5) * 3];
    b.vel0 = b.v.slice();
    b.t0 = t - 0; b.simT = 0;
    b.deflected = true;
    b.seq++;              // a tipped ball is a new catch chance: presses reset
    b.ignore = new Map([[pl.id, t + 0.35]]);
    if (b.thrower) b.ignore.set(b.thrower, t + 0.2); // tipped balls can be caught by anyone afterwards
    this.party.broadcast('ev', { kind: 'deflect', by: pl.id, how: kind, o: b.origin, v: b.v, t0: b.t0, speed: sp, seq: b.seq });
    return true;
  }

  // ---------- ball carrier ----------
  updateCarrier() {
    const h = this.players.get(this.ball.holder);
    if (!h) return;
    const team = h.team;
    const d = TEAM_DIR[team];
    const role = this.roleOf(h);
    const x = h.p[0], z = h.p[2];

    if (role === 'QB' && !this.passThrown && !this.qbCrossed && (x - this.los) * this.dir() > 0.3) {
      this.qbCrossed = true;
      this.party.broadcast('ev', { kind: 'qbCrossed' });
      this.sendGameState();
    }
    if (x * d > FIELD.goalLine) return this.touchdown(h);
    if (Math.abs(z) > FIELD.halfWidth || Math.abs(x) > FIELD.halfLength) {
      return this.carrierDown(h, x, { type: 'oob', text: 'Out of bounds' });
    }
    if ((h.flags & F.DOWN) && !(h.flags & F.DIVE)) {
      return this.carrierDown(h, x, { type: 'down', text: 'Down by contact with the ground' });
    }
    for (const o of this.players.values()) {
      if (o.team === team || ((o.flags & F.DOWN) && !(o.flags & F.DIVE))) continue;
      const dx = x - o.p[0], dz = z - o.p[2];
      let hit = Math.hypot(dx, dz) < RULES.tackleRadius && Math.abs(h.p[1] - o.p[1]) < 1.4;
      if (!hit && (o.flags & F.DIVE)) {
        const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw);
        hit = distPointSeg([x, 0, z], [o.p[0], 0, o.p[2]], [o.p[0] + fx * RULES.diveTackleReach, 0, o.p[2] + fz * RULES.diveTackleReach]) < 0.7;
      }
      if (hit) {
        const sack = role === 'QB' && !this.passThrown && (x - this.los) * this.dir() < 0;
        if (sack) this.stats[o.team].sacks++;
        this.party.broadcast('ev', { kind: 'tackle', on: h.id, by: o.id, sack });
        return this.carrierDown(h, x, { type: 'tackle', text: sack ? 'SACK!' : `Tackled by ${o.name}`, by: o.id, sack });
      }
    }
  }

  carrierDown(h, x, result) {
    const d = TEAM_DIR[h.team];
    if (x * d < -FIELD.goalLine) {
      // downed in own end zone
      if (h.team === this.possession) return this.safety(h);
      return this.endPlay({ ...result, type: 'touchback', text: 'Touchback', team: h.team });
    }
    this.endPlay({ ...result, spot: x, team: h.team });
  }

  touchdown(h) {
    this.score[h.team] += RULES.tdPoints;
    this.party.broadcast('ev', { kind: 'td', by: h.id, team: h.team });
    this.endPlay({ type: 'td', team: h.team, text: `TOUCHDOWN ${TEAM_INFO[h.team].name.toUpperCase()}!`, by: h.id });
  }

  safety(h) {
    const scoring = other(h.team);
    this.score[scoring] += RULES.safetyPoints;
    this.party.broadcast('ev', { kind: 'safety', team: scoring });
    this.endPlay({ type: 'safety', team: scoring, text: 'SAFETY!' });
  }

  endPlay(result) {
    if (this.phase !== 'live') return;
    this.phase = 'dead';
    this.nextPlayAt = now() + RULES.playOverPause + (result.type === 'td' ? 1.5 : 0);
    const prevPossession = this.possession;
    const d = this.dir();
    let msg = result.text;
    const flip = (team, los) => {
      if (this.players.size && ![...this.players.values()].some((p) => p.team === team)) team = this.possession; // partial test mode
      this.possession = team;
      this.los = los;
      this.down = 1;
      this.firstDownX = this.computeFirstDown();
    };
    const clampLos = (x) => clamp(x, -FIELD.goalLine + YD, FIELD.goalLine - YD);

    switch (result.type) {
      case 'td':
      case 'safety':
        flip(other(result.type === 'td' ? result.team : other(result.team)), 0);
        this.los = this.ownYardLine(this.possession, RULES.startYardLine);
        this.firstDownX = this.computeFirstDown();
        break;
      case 'touchback':
        flip(result.team, this.ownYardLine(result.team, 20));
        break;
      case 'incomplete':
        this.down++;
        break;
      default: {
        if (result.team !== prevPossession) {
          flip(result.team, clampLos(result.spot));
          msg += ' · Interception return';
          break;
        }
        const spot = clampLos(result.spot);
        this.stats[prevPossession].yards += Math.round((spot - this.los) * d / YD);
        this.los = spot;
        if ((spot - this.firstDownX) * d >= -0.05) {
          this.down = 1;
          this.firstDownX = this.computeFirstDown();
          msg += ' · FIRST DOWN';
        } else this.down++;
      }
    }
    if (this.down > 4) {
      flip(other(this.possession), this.los);
      msg += ' · Turnover on downs';
    }
    if (result.type === 'td' || result.type === 'safety') {
      if (this.overtime) this.over = true;
    }
    if (this.score.A >= RULES.mercy || this.score.B >= RULES.mercy) this.over = true;
    this.lastResult = { ...result, text: msg, possessionChanged: this.possession !== prevPossession };
    this.party.broadcast('ev', { kind: 'dead', result: this.lastResult });
    this.sendGameState();
  }

  isGameOver() {
    if (this.over) return true;
    if (this.clock <= 0) {
      if (this.score.A === this.score.B) {
        if (!this.overtime) {
          this.overtime = true;
          this.party.broadcast('ev', { kind: 'overtime' });
        }
        return false;
      }
      this.over = true;
      return true;
    }
    return false;
  }

  finish() {
    this.phase = 'over';
    this.over = true;
    const winner = this.score.A === this.score.B ? null : this.score.A > this.score.B ? 'A' : 'B';
    this.party.broadcast('ev', { kind: 'gameOver', winner, score: this.score });
    this.sendGameState();
    timers.clearInterval(this.timer);
    // keep sending nothing more; the party leader returns everyone to the lobby
    this.returnTimer = setTimeout(() => this.party.match === this && this.party.endMatch(''), 30000);
  }
}
