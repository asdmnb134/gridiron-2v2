import { PLAYER, FIELD, RULES, BALL, TEAM_DIR, YD } from '../shared/constants.js?v=mxfga0cs';
import { stepBall, solveThrow } from '../shared/ballistics.js?v=mxfga0cs';

// Server-side AI players. A bot drives its own player record exactly like a
// network client would (position, velocity, yaw, flags); the match rules treat it the same.
const F = { SPRINT: 1, CATCH: 2, DIVE: 4, AIR: 8, CHARGE: 16, DOWN: 32 };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Routes in (forward, outward) meters relative to the receiver's alignment.
const ROUTES = {
  go: [[30, 0.5]],
  slant: [[3.5, 0], [20, -11]],
  out: [[11, 0], [11, 9]],
  post: [[11, 0], [32, -10]],
  curl: [[12, 0], [9.5, -1.5]],
  corner: [[11, 0], [26, 9]],
  dig: [[13, 0], [13, -14]],
  comeback: [[16, 0], [13, 4]],
};
const ROUTE_NAMES = Object.keys(ROUTES);

export class BotBrain {
  constructor(match, pl) {
    this.m = match;
    this.pl = pl;
    this.reset();
  }

  reset() {
    this.route = null;
    this.wp = 0;
    this.start = null;
    this.vy = 0;
    this.diveT = -1;
    this.downT = 0;
    this.snapDelay = rand(1.6, 3.2);
    this.throwAt = rand(1.7, 2.8);
    this.dropDir = 0;
    this.thrown = false;
    this.reaction = rand(0.12, 0.3);
    this.coverLag = [0, 0];
    this.speedSkill = rand(0.9, 0.97);
  }

  // ---------- helpers ----------
  role(pl = this.pl) { return this.m.roleOf(pl); }
  others() { return [...this.m.players.values()].filter((p) => p !== this.pl); }
  byRole(r) { return this.m.byRole(r); }
  dist(a, b) { return Math.hypot(a.p[0] - b.p[0], a.p[2] - b.p[2]); }

  // where (and when) a ball in flight comes down to catch height
  ballLanding(h = 1.4) {
    const b = this.m.ball;
    const p = b.p.slice(), v = b.v.slice();
    for (let i = 0; i < 900; i++) {
      stepBall(p, v);
      if (v[1] < 0 && p[1] <= h) return { p, t: (i + 1) * BALL.step };
    }
    return { p, t: 7 };
  }

  moveToward(x, z, speed, out) {
    const dx = x - this.pl.p[0], dz = z - this.pl.p[2];
    const d = Math.hypot(dx, dz);
    if (d < 0.25) { out.vx = 0; out.vz = 0; return d; }
    const s = Math.min(speed, d * 3); // ease in to the spot
    out.vx = dx / d * s; out.vz = dz / d * s;
    return d;
  }

  startDive(tx, tz) {
    const pl = this.pl;
    const yaw = Math.atan2(tx - pl.p[0], tz - pl.p[2]);
    pl.yaw = yaw;
    const sp = Math.max(Math.hypot(pl.v[0], pl.v[2]), PLAYER.diveSpeed);
    pl.v = [Math.sin(yaw) * sp, 0, Math.cos(yaw) * sp];
    this.diveT = 0;
  }

  // ---------- main ----------
  update(dt, t) {
    const m = this.m, pl = this.pl;
    const role = this.role();
    const want = { vx: 0, vz: 0, catching: false, charge: false, faceYaw: null };
    let flags = 0;

    // dive and recovery override everything
    if (this.diveT >= 0) {
      this.diveT += dt;
      pl.v[0] *= Math.exp(-2.2 * dt); pl.v[2] *= Math.exp(-2.2 * dt);
      pl.p[0] += pl.v[0] * dt; pl.p[2] += pl.v[2] * dt;
      flags |= F.DIVE;
      if (this.diveT > 0.15) flags |= F.DOWN;
      if (this.diveT > 0.6) { this.diveT = -1; this.downT = PLAYER.diveDownTime; pl.v = [0, 0, 0]; }
      pl.flags = flags;
      return;
    }
    if (this.downT > 0) {
      this.downT -= dt;
      pl.v = [0, 0, 0];
      pl.flags = F.DOWN;
      return;
    }

    if (m.phase === 'presnap') this.presnap(t, role, want);
    else if (m.phase === 'live') this.live(t, role, want);
    // dead / over: coast to a stop

    // integrate with the same response the human controls use
    const k = 1 - Math.exp(-PLAYER.accel * dt);
    pl.v[0] += (want.vx - pl.v[0]) * k;
    pl.v[2] += (want.vz - pl.v[2]) * k;
    this.vy -= PLAYER.gravity * dt;
    let y = pl.p[1] + this.vy * dt;
    if (y <= 0) { y = 0; this.vy = 0; }
    let x = pl.p[0] + pl.v[0] * dt, z = pl.p[2] + pl.v[2] * dt;
    // keep personal space from other players
    for (const o of this.others()) {
      const dx = x - o.p[0], dz = z - o.p[2], d = Math.hypot(dx, dz);
      if (d > 1e-3 && d < PLAYER.radius * 2) { x += dx / d * (PLAYER.radius * 2 - d) * 0.5; z += dz / d * (PLAYER.radius * 2 - d) * 0.5; }
    }
    [x, z] = m.constrain(pl, x, z);
    pl.p = [x, y, z];
    pl.v[1] = this.vy;

    const sp = Math.hypot(pl.v[0], pl.v[2]);
    const targetYaw = want.faceYaw ?? (sp > 0.6 ? Math.atan2(pl.v[0], pl.v[2]) : pl.yaw);
    pl.yaw += wrap(targetYaw - pl.yaw) * (1 - Math.exp(-10 * dt));
    if (sp > PLAYER.jog + 0.3) flags |= F.SPRINT;
    if (want.catching) flags |= F.CATCH;
    if (want.charge) flags |= F.CHARGE;
    if (y > 0.02) flags |= F.AIR;
    pl.flags = flags;
  }

  presnap(t, role, want) {
    const m = this.m;
    // face across the line
    const d = m.dir();
    const offense = role === 'QB' || role === 'WR';
    want.faceYaw = (offense ? d : -d) > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (role === 'QB' && m.ball.holder === this.pl.id && t - m.phaseStart > Math.max(RULES.presnapMin, this.snapDelay)) m.snap();
  }

  live(t, role, want) {
    const m = this.m, pl = this.pl, b = m.ball;
    const since = t - m.snapTime;
    const sprint = PLAYER.sprint * this.speedSkill;
    const carrier = b.state === 'held' ? m.players.get(b.holder) : null;

    if (carrier === pl) {
      if (role === 'QB' && !m.passThrown && !m.qbCrossed) return this.quarterback(t, since, want);
      return this.runWithBall(want, sprint);
    }

    if (b.state === 'air') {
      const land = this.ballLanding();
      const dBall = Math.hypot(b.p[0] - pl.p[0], b.p[2] - pl.p[2]);
      const chase = role !== 'QB' && (role !== 'PR' || Math.hypot(land.p[0] - pl.p[0], land.p[2] - pl.p[2]) < 12);
      if (chase && since > this.reaction) {
        this.moveToward(land.p[0], land.p[2], sprint, want);
        if (dBall < 7) {
          want.catching = true;
          want.faceYaw = Math.atan2(b.p[0] - pl.p[0], b.p[2] - pl.p[2]);
        }
        // leap for high balls arriving right now
        if (pl.p[1] === 0 && dBall < 1.6 && b.p[1] > 2.1 && b.p[1] < 3.1 && b.v[1] < 0) this.vy = PLAYER.jumpVel;
      }
      return;
    }

    if (!carrier) return;
    const opponent = carrier.team !== pl.team;
    if (opponent) {
      // defense: rush the QB / cover the receiver / pursue the runner
      const qbHolding = this.role(carrier) === 'QB' && !m.passThrown && !m.qbCrossed;
      if (role === 'CB' && qbHolding) return this.cover(want);
      if (role === 'PR' && since < RULES.rushDelay) {
        // wait at the line, mirroring the QB laterally
        this.moveToward(m.los + m.dir() * 0.6, carrier.p[2], PLAYER.jog, want);
        want.faceYaw = Math.atan2(carrier.p[0] - pl.p[0], carrier.p[2] - pl.p[2]);
        return;
      }
      return this.pursue(carrier, want, role === 'PR' ? sprint * 0.9 : sprint);
    }
    // own team has the ball
    if (role === 'WR' && this.role(carrier) === 'QB') return this.runRoute(want, sprint);
    // escort the ball carrier downfield
    const d = TEAM_DIR[pl.team];
    this.moveToward(carrier.p[0] + d * 4, carrier.p[2] + (pl.p[2] > carrier.p[2] ? 3 : -3), sprint, want);
  }

  quarterback(t, since, want) {
    const m = this.m, pl = this.pl;
    const d = m.dir();
    const wr = this.byRole('WR');
    const rusher = this.byRole('PR');
    const pressure = rusher ? this.dist(rusher, pl) : 99;
    // drop back, then hold the pocket
    if (since < 0.9) { want.vx = -d * 4.5; want.vz = 0; }
    else if (pressure < 4.5 && rusher) {
      // escape the rusher, drifting laterally
      const ax = pl.p[0] - rusher.p[0], az = pl.p[2] - rusher.p[2], l = Math.hypot(ax, az) || 1;
      const lateral = Math.sign(az || 1);
      want.vx = (ax / l) * 3; want.vz = (az / l) * 4 + lateral * 3;
    }
    want.charge = since > 0.6;
    pl.pw = 0.6;
    if (wr) want.faceYaw = Math.atan2(wr.p[0] - pl.p[0], wr.p[2] - pl.p[2]);
    if (!wr) { // no receiver: scramble
      want.vx = d * PLAYER.qbSprint; return;
    }
    const cb = this.byRole('CB');
    const sep = cb ? this.dist(cb, wr) : 99;
    const open = sep > 3.2;
    const ready = (since > this.throwAt && open) || since > 4.6 || (pressure < 2.8 && since > 1.1);
    if (ready && !this.thrown) {
      if (since > 6.5 && !open) { want.vx = d * PLAYER.qbSprint; return; } // tuck and run
      this.throwTo(wr);
    }
  }

  throwTo(wr) {
    const m = this.m, pl = this.pl;
    const fx = Math.sin(pl.yaw), fz = Math.cos(pl.yaw);
    const o = [pl.p[0] - fz * 0.25, pl.p[1] + 1.95, pl.p[2] + fx * 0.25];
    let lead = 0.8, sol = null, target = null;
    for (let i = 0; i < 4; i++) {
      target = [wr.p[0] + wr.v[0] * lead, 1.35, wr.p[2] + wr.v[2] * lead];
      const D = Math.hypot(target[0] - o[0], target[2] - o[2]);
      const power = clamp(0.38 + D / 55, 0.42, 1);
      sol = solveThrow(o, target, power);
      if (!sol.reachable) sol = solveThrow(o, target, 1);
      const h = Math.hypot(sol.velocity[0], sol.velocity[2]);
      lead = D / Math.max(6, h * 0.92);
    }
    // human-like inaccuracy grows with distance
    const D = Math.hypot(target[0] - o[0], target[2] - o[2]);
    const err = 0.35 + D * 0.025;
    const a = Math.random() * Math.PI * 2, r = Math.random() * err;
    target[0] += Math.cos(a) * r; target[2] += Math.sin(a) * r;
    const power = clamp(0.38 + D / 55, 0.42, 1);
    sol = solveThrow(o, target, power);
    if (!sol.reachable) sol = solveThrow(o, target, 1);
    this.thrown = true;
    pl.pw = power;
    m.doThrow(pl, o, sol.velocity);
  }

  runRoute(want, sprint) {
    const pl = this.pl, m = this.m;
    const d = m.dir();
    if (!this.route) {
      this.route = ROUTES[ROUTE_NAMES[Math.floor(Math.random() * ROUTE_NAMES.length)]];
      this.start = [pl.p[0], pl.p[2]];
      this.wp = 0;
    }
    const out = Math.sign(this.start[1]) || 1;
    if (this.wp < this.route.length) {
      const [f, s] = this.route[this.wp];
      const tx = this.start[0] + d * f;
      const tz = clamp(this.start[1] + out * s, -FIELD.halfWidth + 2, FIELD.halfWidth - 2);
      const dd = this.moveToward(tx, tz, sprint, want);
      if (dd < 1.2) this.wp++;
    } else {
      // route finished: work back toward the QB and away from the defender
      const qb = this.byRole('QB'), cb = this.byRole('CB');
      let tx = pl.p[0], tz = pl.p[2];
      if (cb && this.dist(cb, pl) < 3) { tz += (pl.p[2] - cb.p[2]) > 0 ? 3 : -3; tx -= d * 1; }
      if (qb) want.faceYaw = Math.atan2(qb.p[0] - pl.p[0], qb.p[2] - pl.p[2]);
      this.moveToward(tx, tz, PLAYER.jog * 0.6, want);
    }
  }

  cover(want) {
    const pl = this.pl, m = this.m;
    const wr = this.byRole('WR');
    if (!wr) { const qb = this.byRole('QB'); if (qb) this.pursue(qb, want, PLAYER.sprint * 0.9); return; }
    const d = m.dir();
    // react with a delay: track a lagged copy of the receiver's position
    const k = 1 - Math.exp(-4 / (this.reaction * 10));
    this.coverLag[0] += (wr.p[0] + wr.v[0] * 0.3 - this.coverLag[0]) * k;
    this.coverLag[1] += (wr.p[2] + wr.v[2] * 0.3 - this.coverLag[1]) * k;
    if (!this.coverLag[0] && !this.coverLag[1]) this.coverLag = [wr.p[0], wr.p[2]];
    // stay on the downfield side with a cushion, shading inside
    const tx = this.coverLag[0] + d * 2.6;
    const tz = this.coverLag[1] - Math.sign(wr.p[2] || 1) * 0.6;
    this.moveToward(tx, tz, PLAYER.sprint * this.speedSkill * 0.97, want);
    want.faceYaw = Math.atan2(wr.p[0] - pl.p[0], wr.p[2] - pl.p[2]);
  }

  pursue(carrier, want, speed) {
    const pl = this.pl;
    const dx = carrier.p[0] - pl.p[0], dz = carrier.p[2] - pl.p[2];
    const dist = Math.hypot(dx, dz);
    const lead = clamp(dist / (speed + 0.1), 0, 1.2) * 0.8;
    const tx = carrier.p[0] + carrier.v[0] * lead, tz = carrier.p[2] + carrier.v[2] * lead;
    this.moveToward(tx, tz, speed, want);
    if (dist < 2.1 && dist > RULES.tackleRadius * 0.8 && Math.random() < 0.08) this.startDive(tx, tz);
  }

  runWithBall(want, sprint) {
    const pl = this.pl;
    const d = TEAM_DIR[pl.team];
    let vx = d * 1, vz = 0;
    // steer away from nearby defenders
    for (const o of this.others()) {
      if (o.team === pl.team) continue;
      const dx = pl.p[0] - o.p[0], dz = pl.p[2] - o.p[2], dist = Math.hypot(dx, dz);
      if (dist < 8 && dist > 0.01) {
        const ahead = (o.p[0] - pl.p[0]) * d > -1;
        const w = (ahead ? 1.6 : 0.6) / (dist * dist) * 6;
        vz += dz / dist * w;
        vx += dx / dist * w * 0.3;
      }
    }
    // stay in bounds
    const edge = FIELD.halfWidth - 3;
    if (Math.abs(pl.p[2]) > edge) vz -= Math.sign(pl.p[2]) * (Math.abs(pl.p[2]) - edge);
    if (vx * d < 0.3) vx = d * 0.3; // always make progress
    const l = Math.hypot(vx, vz) || 1;
    want.vx = vx / l * sprint; want.vz = vz / l * sprint;
  }
}

export const BOT_NAMES = ['Bot Atlas', 'Bot Blaze', 'Bot Comet', 'Bot Dash', 'Bot Echo', 'Bot Flash', 'Bot Ghost', 'Bot Havoc'];
export { YD };
