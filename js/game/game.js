import * as THREE from 'three';
import { PLAYER, BALL, RULES, FIELD, NET, TEAM_DIR, TEAM_INFO } from '../../shared/constants.js?v=mxfga0cs';
import { solveThrow } from '../../shared/ballistics.js?v=mxfga0cs';
import { PlayerView } from './player.js?v=mxfga0cs';
import { BallView } from './ball.js?v=mxfga0cs';
import { TrajectoryPreview } from './trajectory.js?v=mxfga0cs';
import { Input } from './input.js?v=mxfga0cs';
import { Hud, yardLabel } from './hud.js?v=mxfga0cs';
import { LandingMarker } from './landing.js?v=mxfga0cs';
import { RagdollWorld, RP } from './ragdoll.js?v=mxfga0cs';

const F = { SPRINT: 1, CATCH: 2, DIVE: 4, AIR: 8, CHARGE: 16, DOWN: 32, THROW: 64 };
const clamp = THREE.MathUtils.clamp;
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
const _ndc = new THREE.Vector2();
const _ray = new THREE.Raycaster();
const UP = new THREE.Vector3(0, 1, 0);

export class Game {
  constructor({ world, net, template, ballModel, roster, sfx }) {
    this.world = world;
    this.net = net;
    this.sfx = sfx;
    this.scene = world.scene;
    this.camera = world.camera;
    // ball cam: after my throw the camera chases the ball (V toggles, remembered)
    this.ballCamOn = localStorage.getItem('gridiron.ballcam') !== '0';
    this.ballCam = null;
    this.myId = net.id;
    this.players = new Map();
    for (const info of roster) {
      const pv = new PlayerView(template, info, info.id === this.myId);
      pv.buf = [];
      this.scene.add(pv.group);
      this.players.set(info.id, pv);
    }
    this.me = this.players.get(this.myId) || null;
    this.ball = new BallView(ballModel.clone(), this.scene);
    this.preview = new TrajectoryPreview(this.scene);
    this.input = new Input(world.renderer.domElement);
    this.input.enabled = true;
    this.hud = new Hud();
    this.landing = new LandingMarker(this.scene);
    this.ragdolls = new RagdollWorld();
    this.readyEl = document.createElement('div');
    this.readyEl.id = 'get-ready';
    this.readyEl.innerHTML = '<b></b>';
    document.getElementById('hud').appendChild(this.readyEl);
    // the pass currently in the air (for the "get ready" cue)
    this.passLive = false; this.throwerId = null;
    this.hud.reset();
    this.hud.show(true);

    this.gs = null;
    this.gsAt = 0;
    this.pid = 0;
    // local player simulation state
    this.local = {
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, stamina: 1,
      diving: false, diveT: 0, downTimer: 0, tackled: false, charging: false, power: 0.6, chargeT: 0,
      passThrown: false, getUpT: 0,
    };
    this.cam = { yaw: Math.PI / 2, yawOffset: 0, zoom: 1, pos: new THREE.Vector3(0, 10, 10), look: new THREE.Vector3() };
    this.aimPoint = new THREE.Vector3();
    this.aimSol = null;
    this.powRepeat = { KeyE: 0, KeyQ: 0 };
    this.sendAcc = 0;
    this.offs = [];
    this.bindNet();
    if (this.me) this.cam.pos.copy(this.me.group.position).add(new THREE.Vector3(0, 3, -6));
  }

  // ------------------------------------------------------------------ network
  bindNet() {
    const n = this.net;
    this.offs.push(
      n.on('play', (m) => this.onPlay(m)),
      n.on('gs', (m) => this.onGameState(m.gs)),
      n.on('snap', (m) => this.onSnapshot(m)),
      n.on('throw', (m) => this.onThrow(m)),
      n.on('ev', (m) => this.onEvent(m)),
    );
  }

  roleOf(id) { return this.gs?.roles?.[id] ?? ''; }
  get myRole() { return this.roleOf(this.myId); }
  isOffense(id) { const r = this.roleOf(id); return r === 'QB' || r === 'WR'; }
  attackDir() { return TEAM_DIR[this.gs?.possession ?? 'A']; }

  onPlay(m) {
    this.pid = m.pid;
    this.ragdolls.clear();
    this.landing.hide();
    for (const pv of this.players.values()) { pv.rig.root.position.set(0, 0, 0); pv.rig.root.quaternion.identity(); }
    for (const [id, sp] of Object.entries(m.spawns)) {
      const pv = this.players.get(id);
      if (!pv) continue;
      pv.pos.set(...sp.p); pv.vel.set(0, 0, 0); pv.yaw = sp.yaw; pv.flags = 0;
      pv.buf.length = 0;
      pv.tackledT = -1; pv.celebrateT = -1; pv.throwT = -1; pv.passThrown = false; pv.diveT = -1; pv.downT = -1;
      pv.setRole(sp.role);
      if (id === this.myId) {
        const L = this.local;
        L.pos.set(...sp.p); L.vel.set(0, 0, 0); L.yaw = sp.yaw;
        Object.assign(L, { diving: false, downTimer: 0, tackled: false, latched: false, charging: false, passThrown: false, getUpT: 0, handsUpT: 0 });
        this.cam.yawOffset = 0;
      }
    }
    this.preview.setVisible(false);
    this.world.stadium.setExcitement(0);
    this.sfx.setExcitement(0);
  }

  onGameState(gs) {
    const prev = this.gs;
    this.gs = gs;
    this.gsAt = gs.t ?? this.net.serverNow();
    for (const [id, role] of Object.entries(gs.roles)) this.players.get(id)?.setRole(role);
    if (gs.holder) {
      const h = this.players.get(gs.holder);
      if (h && (this.ball.state !== 'air' || gs.ballState === 'held')) this.ball.hold(h);
    }
    for (const pv of this.players.values()) pv.hasBall = gs.holder === pv.id && gs.ballState === 'held';
    this.world.lines.update(gs);
    if (gs.phase === 'presnap' && prev?.phase !== 'presnap') { this.ball.state = 'held'; this.ballCam = null; }
    if (gs.over && gs.phase === 'over') this.onOver?.(gs);
  }

  onSnapshot(m) {
    for (const row of m.pl) {
      const [id, x, y, z, vx, vy, vz, yaw, flags, ap, pw] = row;
      const pv = this.players.get(id);
      if (!pv || id === this.myId) continue;
      pv.buf.push({ t: m.t, x, y, z, vx, vy, vz, yaw, flags, ap, pw });
      if (pv.buf.length > 30) pv.buf.shift();
    }
  }

  onThrow(m) {
    if (m.pid !== this.pid) return;
    const thrower = this.players.get(m.by);
    if (thrower) {
      thrower.passThrown = true;
      thrower.hasBall = false;
      if (m.by !== this.myId) {
        thrower.throwT = 0;
        thrower.throwDur = 0.45 - 0.15 * Math.min(1, Math.hypot(...m.v) / BALL.maxSpeed);
        this.sfx.throwWhoosh(0.6);
      }
    }
    this.ball.throwFrom(m.o, m.v, m.t0);
    this.newCatchChance(m.seq, m.by);
    for (const pv of this.players.values()) pv.hasBall = false;
    this.world.stadium.setExcitement(0.3);
    this.sfx.setExcitement(0.3);
  }

  onEvent(m) {
    const by = m.by && this.players.get(m.by);
    const name = (id) => this.players.get(id)?.name ?? '?';
    switch (m.kind) {
      case 'snap':
        this.sfx.hut();
        break;
      case 'catch':
      case 'int': {
        this.passLive = false;
        if (by) {
          this.ball.hold(by);
          for (const pv of this.players.values()) pv.hasBall = pv === by;
        }
        this.sfx.catchThud();
        if (m.kind === 'int') {
          this.hud.banner('INTERCEPTED!', `${name(m.by)} picks it off`, 1800);
          this.hud.feed(`${name(m.by)} intercepts the pass`);
          this.sfx.roar(0.9);
        } else {
          this.hud.feed(`${name(m.by)} makes the ${m.contested ? 'contested ' : ''}catch`);
          this.sfx.roar(m.contested ? 0.8 : 0.5);
        }
        this.world.stadium.setExcitement(0.7);
        this.sfx.setExcitement(0.6);
        break;
      }
      case 'deflect':
        this.ball.throwFrom(m.o, m.v, m.t0);
        this.newCatchChance(m.seq, null);
        this.sfx.swat();
        this.hud.feed(m.how === 'drop' ? `${name(m.by)} can't hold on` : `${name(m.by)} gets a hand on it`);
        break;
      case 'ground':
        this.ball.state = 'ground';
        this.ball.p = m.p.slice();
        this.sfx.groan();
        break;
      case 'tackle': {
        const victim = this.players.get(m.on), tackler = this.players.get(m.by);
        this.tackleRagdoll(victim, tackler);
        if (m.on === this.myId) {
          // knocked along the line of the hit
          const L = this.local;
          L.tackled = true; L.charging = false; this.preview.setVisible(false);
          const dir = this.hitDir(victim, tackler);
          L.vel.set(dir.x * 3 + L.vel.x * 0.3, 0, dir.z * 3 + L.vel.z * 0.3);
        }
        if (m.by === this.myId) {
          this.local.latched = true;
          if (!this.local.diving) this.startDive(4.5, 1.2);
        }
        this.sfx.tackleHit();
        this.hud.feed(m.sack ? `SACK by ${name(m.by)}!` : `${name(m.by)} tackles ${name(m.on)}`);
        break;
      }
      case 'td': {
        if (by) by.celebrateT = 0;
        this.sfx.roar(1.6); this.sfx.horn();
        this.world.stadium.setExcitement(1);
        this.sfx.setExcitement(1);
        break;
      }
      case 'safety':
        this.sfx.roar(1.2);
        break;
      case 'qbCrossed':
        if (this.myRole === 'QB') this.hud.feed('Past the line of scrimmage: no forward pass');
        break;
      case 'dead': {
        this.sfx.whistle();
        const r = m.result;
        const big = r.type === 'td' || r.type === 'safety';
        const parts = r.text.split(' · ');
        this.hud.banner(parts[0], parts.slice(1).join(' · '), big ? 3500 : 2400);
        this.hud.feed(r.text);
        if (!big) setTimeout(() => { this.world.stadium.setExcitement(0); this.sfx.setExcitement(0); }, 1200);
        break;
      }
      case 'overtime':
        this.hud.banner('OVERTIME', 'Next score wins', 3000);
        break;
      case 'oobCatch':
        this.hud.feed(`${name(m.by)} caught it out of bounds`);
        break;
      case 'gameOver':
        this.sfx.horn(); this.sfx.roar(1.5);
        break;
    }
  }

  // ------------------------------------------------------------------ local player
  canControl() {
    const L = this.local;
    return this.me && this.gs && this.gs.phase !== 'over' && !L.tackled && !L.diving && L.downTimer <= 0;
  }

  // ---------- ragdolls ----------
  hitDir(victim, tackler) {
    const d = new THREE.Vector3();
    if (victim && tackler) d.subVectors(victim.pos, tackler.pos).setY(0);
    if (d.lengthSq() < 1e-4 && tackler) d.set(Math.sin(tackler.yaw), 0, Math.cos(tackler.yaw));
    if (d.lengthSq() < 1e-4) d.set(1, 0, 0);
    return d.normalize();
  }

  // A diver hits the turf: the animated dive pose goes limp and keeps its momentum
  diveRagdoll(pv) {
    if (pv.ragdoll) return;
    const r = this.ragdolls.spawn(pv);
    const f = new THREE.Vector3(Math.sin(pv.yaw), 0, Math.cos(pv.yaw));
    const v = pv.vel.clone();
    v.y = Math.min(v.y, -1.5);
    if (Math.hypot(v.x, v.z) < 4) v.addScaledVector(f, 4);
    r.push(v, new THREE.Vector3().crossVectors(UP, f).multiplyScalar(1.5));
  }

  // Tackle: both players go limp; the tackler's arms lock around the ball carrier
  tackleRagdoll(victim, tackler) {
    if (!victim) return;
    victim.tackledT = 0;
    const dir = this.hitDir(victim, tackler);
    const fresh = !victim.ragdoll;
    const rv = this.ragdolls.spawn(victim);
    if (fresh) rv.push(victim.vel.clone().multiplyScalar(0.5));
    rv.push(dir.clone().multiplyScalar(3.2).setY(0.6), new THREE.Vector3().crossVectors(UP, dir).multiplyScalar(3.5));
    if (!tackler) return;
    let rt = tackler.ragdoll;
    if (!rt) {
      rt = this.ragdolls.spawn(tackler);
      rt.push(tackler.vel.clone().multiplyScalar(0.6).addScaledVector(dir, 4).setY(1.2), new THREE.Vector3().crossVectors(UP, dir).multiplyScalar(5));
    }
    // only wrap up if they are actually together (a late event must not yank bodies across the field)
    if (rt.p[RP.chest].distanceTo(rv.p[RP.pelvis]) > 2.5) return;
    this.ragdolls.latch(rt, RP.wristL, rv, RP.pelvis, 0.26);
    this.ragdolls.latch(rt, RP.wristR, rv, RP.chest, 0.26);
    this.ragdolls.latch(rt, RP.chest, rv, RP.pelvis, 0.42);
  }

  updateRagdolls(dt) {
    for (const pv of this.players.values()) {
      // dives animate in the air and go ragdoll on landing (tackles go ragdoll on contact, see tackleRagdoll)
      const landed = (pv.flags & F.DIVE) && ((pv.flags & F.DOWN) || pv.pos.y <= 0.001 && pv.diveT > 0.15);
      if (landed && !pv.ragdoll) this.diveRagdoll(pv);
      if (pv.tackledT >= 0 && !pv.ragdoll) this.tackleRagdoll(pv, null);
      // back on their feet: hand the body back to the animator, slowly
      if (pv.ragdoll && pv.ragdoll.age > 0.6 && !(pv.flags & (F.DIVE | F.DOWN)) && pv.tackledT < 0) {
        this.ragdolls.release(pv);
        pv.anim.slowT = 0.8;
      }
    }
    this.ragdolls.step(dt);
    for (const r of this.ragdolls.list) {
      r.pv.group.updateMatrixWorld(true);
      r.apply(r.pv.rig);
    }
  }

  startDive(speed = PLAYER.diveSpeed, up = PLAYER.diveUp) {
    const L = this.local;
    if (L.diving || L.downTimer > 0 || L.tackled) return;
    L.diving = true;
    L.diveT = 0;
    const fx = Math.sin(L.yaw), fz = Math.cos(L.yaw);
    const sp = Math.max(Math.hypot(L.vel.x, L.vel.z), speed);
    L.vel.set(fx * sp, up, fz * sp);
    L.charging = false;
    this.preview.setVisible(false);
  }

  iHaveBall() { return this.gs?.holder === this.myId && this.ball.state === 'held' && this.ball.holder === this.me; }

  canThrow() {
    const gs = this.gs, L = this.local;
    if (!gs || gs.phase !== 'live' || this.myRole !== 'QB' || !this.iHaveBall()) return false;
    if (gs.passThrown || L.passThrown || L.tackled) return false;
    const d = this.attackDir();
    return (L.pos.x - gs.los) * d <= 0.3;
  }

  constrainLocal(p) {
    const gs = this.gs;
    if (!gs) return;
    const d = this.attackDir();
    const role = this.myRole;
    const offense = role === 'QB' || role === 'WR';
    if (gs.phase === 'presnap') {
      if (offense && (p.x - gs.los) * d > -0.3) p.x = gs.los - d * 0.3;
      if (!offense && (p.x - gs.los) * d < 0.3) p.x = gs.los + d * 0.3;
    } else if (gs.phase === 'live' && role === 'PR' && this.net.serverNow() - gs.snapTime < RULES.rushDelay) {
      if ((p.x - gs.los) * d < 0.3) p.x = gs.los + d * 0.3;
    }
    p.x = clamp(p.x, -FIELD.halfLength - 7, FIELD.halfLength + 7);
    p.z = clamp(p.z, -FIELD.halfWidth - 7, FIELD.halfWidth + 7);
  }

  updateLocal(dt) {
    const L = this.local, inp = this.input, gs = this.gs;
    if (!this.me || !gs) return;
    const role = this.myRole;
    const hasBall = this.iHaveBall();
    const grounded = L.pos.y <= 0.0001 && L.vel.y <= 0;

    // camera: always looks toward the end zone my team attacks (offense sees downfield,
    // defense faces the offense). Arrow keys rotate it, R resets, mouse wheel zooms.
    if (inp.down('ArrowLeft')) this.cam.yawOffset += 1.7 * dt;
    if (inp.down('ArrowRight')) this.cam.yawOffset -= 1.7 * dt;
    if (inp.consumePressed('KeyR')) this.cam.yawOffset = 0;
    if (inp.consumePressed('KeyH')) this.hud.toggleHelp();
    if (inp.consumePressed('KeyV')) {
      this.ballCamOn = !this.ballCamOn;
      localStorage.setItem('gridiron.ballcam', this.ballCamOn ? '1' : '0');
      if (!this.ballCamOn) this.ballCam = null;
      this.hud.feed(`Ball cam ${this.ballCamOn ? 'on' : 'off'}`);
    }
    this.cam.zoom = clamp(this.cam.zoom + inp.wheel * 0.08, 0.6, 1.7);
    this.cam.yaw = (TEAM_DIR[this.me.team] > 0 ? Math.PI / 2 : -Math.PI / 2) + this.cam.yawOffset;

    // QB: throw power with E (+) / Q (-) while the throw is still to come; tap or hold to repeat.
    // Everyone else (and the QB after the throw) dives with E.
    const powerKeys = role === 'QB' && (gs.phase === 'presnap' || this.canThrow());
    if (powerKeys) {
      for (const [code, sgn] of [['KeyE', 1], ['KeyQ', -1]]) {
        if (inp.consumePressed(code)) { L.power += 0.05 * sgn; this.powRepeat[code] = 0.3; }
        else if (inp.down(code)) {
          this.powRepeat[code] -= dt;
          if (this.powRepeat[code] <= 0) { L.power += 0.05 * sgn; this.powRepeat[code] = 0.06; }
        }
      }
      L.power = clamp(Math.round(L.power * 20) / 20, 0.1, 1);
    }

    // QB: hike
    if (gs.phase === 'presnap' && role === 'QB' && inp.consumePressed('Space')) this.net.send('snap');

    const control = this.canControl();
    let wish = new THREE.Vector3();
    let sprint = false, catching = false;
    if (control) {
      const fwd = _v.set(Math.sin(this.cam.yaw), 0, Math.cos(this.cam.yaw));
      const right = _v2.set(-Math.cos(this.cam.yaw), 0, Math.sin(this.cam.yaw));
      if (inp.down('KeyW')) wish.add(fwd);
      if (inp.down('KeyS')) wish.sub(fwd);
      if (inp.down('KeyD')) wish.add(right);
      if (inp.down('KeyA')) wish.sub(right);
      if (wish.lengthSq() > 0) wish.normalize();
      sprint = (inp.down('ShiftLeft') || inp.down('ShiftRight')) && L.stamina > 0.05 && wish.lengthSq() > 0;
      L.handsUpT = Math.max(0, (L.handsUpT || 0) - dt);
      catching = (inp.mouse.right || inp.down('KeyF') || L.handsUpT > 0) && !hasBall;

      // jump (Space; the QB's Space hikes pre-snap)
      if (grounded && inp.consumePressed('Space') && !(gs.phase === 'presnap' && role === 'QB')) {
        L.vel.y = PLAYER.jumpVel;
      }
      // dive: E (or C) flings the player forward
      const divePress = inp.consumePressed('KeyC') || (!powerKeys && inp.consumePressed('KeyE'));
      if (grounded && divePress && gs.phase !== 'presnap') this.startDive();

      // QB: ball cocked and aimed at the cursor whenever a throw is possible; click to throw
      L.charging = this.canThrow() && !sprint;
      if (this.canThrow() && inp.leftPressed && this.aimSol) this.throwBall();
    } else {
      L.charging = false;
    }

    // stamina
    if (sprint) L.stamina = Math.max(0, L.stamina - PLAYER.staminaDrain * dt);
    else L.stamina = Math.min(1, L.stamina + PLAYER.staminaRegen * dt);

    // horizontal movement
    const qbSlow = role === 'QB' && hasBall;
    let maxSpeed = sprint ? (qbSlow ? PLAYER.qbSprint : PLAYER.sprint) : (qbSlow ? PLAYER.qbJog : PLAYER.jog);
    if (L.charging) maxSpeed *= 0.8;
    if (catching) maxSpeed *= 0.85;
    if (gs.phase === 'presnap') maxSpeed = Math.min(maxSpeed, 3.5);
    if (L.diving) {
      // ballistic dive, friction once on the ground
      L.diveT += dt;
      if (grounded && L.diveT > 0.12) {
        L.vel.x *= Math.exp(-6 * dt); L.vel.z *= Math.exp(-6 * dt);
        if (Math.hypot(L.vel.x, L.vel.z) < 1.2) { L.diving = false; L.downTimer = L.latched ? 1.8 : PLAYER.diveDownTime; L.vel.set(0, 0, 0); }
      }
    } else if (L.downTimer > 0) {
      L.downTimer -= dt;
      L.vel.set(0, 0, 0);
    } else if (L.tackled) {
      L.vel.x *= Math.exp(-8 * dt); L.vel.z *= Math.exp(-8 * dt);
    } else {
      const target = wish.multiplyScalar(maxSpeed);
      const k = 1 - Math.exp(-(grounded ? PLAYER.accel : PLAYER.airControl) * dt);
      L.vel.x += (target.x - L.vel.x) * k;
      L.vel.z += (target.z - L.vel.z) * k;
    }
    // vertical
    L.vel.y -= PLAYER.gravity * dt;
    L.pos.addScaledVector(L.vel, dt);
    if (L.pos.y <= 0) { L.pos.y = 0; if (L.vel.y < 0) L.vel.y = 0; }

    // facing
    const hspeed = Math.hypot(L.vel.x, L.vel.z);
    let targetYaw = L.yaw;
    if (L.charging) targetYaw = Math.atan2(this.aimPoint.x - L.pos.x, this.aimPoint.z - L.pos.z);
    else if (catching && this.ball.state === 'air') targetYaw = Math.atan2(this.ball.p[0] - L.pos.x, this.ball.p[2] - L.pos.z);
    else if (catching || (gs.phase === 'presnap' && hspeed < 0.5)) targetYaw = this.cam.yaw;
    else if (hspeed > 0.6 && !L.diving && L.downTimer <= 0 && !L.tackled) targetYaw = Math.atan2(L.vel.x, L.vel.z);
    const turnRate = L.charging || catching ? 16 : 11;
    L.yaw += wrapAngle(targetYaw - L.yaw) * (1 - Math.exp(-turnRate * dt));

    // collisions with other players
    if (!L.diving && L.downTimer <= 0 && !L.tackled) {
      for (const pv of this.players.values()) {
        if (pv === this.me || pv.tackledT >= 0 || (pv.flags & F.DOWN)) continue;
        const dx = L.pos.x - pv.pos.x, dz = L.pos.z - pv.pos.z;
        const d = Math.hypot(dx, dz), min = PLAYER.radius * 2;
        if (d < min && d > 1e-4 && Math.abs(L.pos.y - pv.pos.y) < 1.2) {
          const push = (min - d);
          L.pos.x += dx / d * push; L.pos.z += dz / d * push;
          // lose some speed into the contact
          const vn = (L.vel.x * dx + L.vel.z * dz) / d;
          if (vn < 0) { L.vel.x -= dx / d * vn * 0.7; L.vel.z -= dz / d * vn * 0.7; }
        }
      }
    }
    this.constrainLocal(L.pos);

    // flags
    let f = 0;
    if (sprint) f |= F.SPRINT;
    if (catching) f |= F.CATCH;
    if (L.diving) f |= F.DIVE;
    if (L.pos.y > 0.02) f |= F.AIR;
    if (L.charging) f |= F.CHARGE;
    if (L.downTimer > 0 || L.tackled) f |= F.DOWN;
    if (L.diving && L.diveT > 0.15 && grounded) f |= F.DOWN;
    L.flags = f;

    // drive my PlayerView directly (no interpolation)
    const me = this.me;
    me.pos.copy(L.pos); me.vel.copy(L.vel); me.yaw = L.yaw; me.flags = f;
    me.power = L.power; me.aimPitch = this.aimSol ? this.aimSol.pitch : 0;
    me.passThrown = L.passThrown || !!gs.passThrown;
  }

  // Where the cursor points on the field (ground plane).
  updateAim() {
    _ray.setFromCamera(this.input.ndc(_ndc), this.camera);
    const r = _ray.ray;
    if (r.direction.y < -0.002) {
      const t = -r.origin.y / r.direction.y;
      this.aimPoint.copy(r.origin).addScaledVector(r.direction, Math.min(t, 140));
    } else {
      // cursor above the horizon: aim far along that heading
      const h = _v.set(r.direction.x, 0, r.direction.z).normalize();
      this.aimPoint.copy(this.local.pos).addScaledVector(h, 90);
    }
    this.aimPoint.y = 0;
    const o = this.ball.worldPos(_v2).toArray();
    this.aimOrigin = o;
    this.aimSol = solveThrow(o, [this.aimPoint.x, BALL.radius, this.aimPoint.z], this.local.power);
    return o;
  }

  throwVelocity() { return this.aimSol.velocity; }

  // ---------- pass in the air ----------
  newCatchChance(seq, throwerId) {
    this.passLive = true;
    this.throwerId = throwerId;
  }

  // "GET READY" over my head while a pass I could play is in the air
  updatePassCue() {
    const L = this.local, b = this.ball;
    const show = this.me && this.passLive && b.state === 'air' && !this.iHaveBall() && this.throwerId !== this.myId
      && !L.tackled && L.downTimer <= 0;
    if (!show) { this.readyEl.classList.remove('on'); return; }
    _v.set(L.pos.x, L.pos.y + 2.55, L.pos.z).project(this.camera);
    const x = (_v.x * 0.5 + 0.5) * window.innerWidth, y = (-_v.y * 0.5 + 0.5) * window.innerHeight;
    this.readyEl.firstChild.textContent = this.isOffense(this.myId) ? 'GET READY' : 'BALL IN THE AIR';
    this.readyEl.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    this.readyEl.classList.add('on');
  }

  throwBall() {
    const L = this.local;
    // same origin + velocity the preview showed, so the ball follows the drawn arc exactly
    const o = this.aimOrigin;
    const v = this.throwVelocity();
    L.charging = false;
    L.passThrown = true;
    this.preview.setVisible(false);
    this.net.send('throw', { o, v, pid: this.pid });
    // predict locally right away; the server echo re-syncs the timeline
    this.ball.throwFrom(o, v, this.net.serverNow());
    if (this.ballCamOn) this.ballCam = { hold: 1, dir: new THREE.Vector3(v[0], 0, v[2]).normalize() };
    this.me.throwT = 0;
    this.me.throwDur = 0.45 - 0.15 * L.power;
    this.me.hasBall = false;
    this.sfx.throwWhoosh(L.power);
  }

  sendState(dt) {
    this.sendAcc += dt;
    if (this.sendAcc < 1 / NET.stateHz || !this.me) return;
    this.sendAcc = 0;
    const L = this.local;
    const r = (x) => Math.round(x * 1000) / 1000;
    this.net.send('st', {
      pid: this.pid, p: [r(L.pos.x), r(L.pos.y), r(L.pos.z)], v: [r(L.vel.x), r(L.vel.y), r(L.vel.z)],
      yaw: r(L.yaw), f: L.flags, ap: r(this.me.aimPitch), pw: r(L.power),
    });
  }

  // ------------------------------------------------------------------ remote interpolation
  updateRemote(pv) {
    const buf = pv.buf;
    if (!buf.length) return;
    const rt = this.net.serverNow() - NET.interpDelay;
    let a = buf[0], b = null;
    for (let i = buf.length - 1; i >= 0; i--) {
      if (buf[i].t <= rt) { a = buf[i]; b = buf[i + 1] || null; break; }
    }
    if (b) {
      const u = clamp((rt - a.t) / (b.t - a.t), 0, 1);
      pv.pos.set(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, a.z + (b.z - a.z) * u);
      pv.yaw = a.yaw + wrapAngle(b.yaw - a.yaw) * u;
      pv.vel.set(a.vx + (b.vx - a.vx) * u, a.vy + (b.vy - a.vy) * u, a.vz + (b.vz - a.vz) * u);
      pv.flags = u < 0.5 ? a.flags : b.flags;
      pv.aimPitch = b.ap; pv.power = b.pw;
    } else {
      // extrapolate briefly past the newest snapshot
      const last = buf[buf.length - 1];
      const ex = clamp(rt - last.t, 0, 0.12);
      pv.pos.set(last.x + last.vx * ex, Math.max(0, last.y + last.vy * ex), last.z + last.vz * ex);
      pv.yaw = last.yaw; pv.vel.set(last.vx, last.vy, last.vz);
      pv.flags = last.flags; pv.aimPitch = last.ap; pv.power = last.pw;
    }
  }

  // ------------------------------------------------------------------ camera
  // Elevated chase camera: high and behind the player so the field ahead is visible.
  updateCamera(dt) {
    if (this.updateBallCam(dt)) return;
    const L = this.local;
    const qbView = this.myRole === 'QB' && this.iHaveBall();
    const focus = this.me ? this.me.pos : new THREE.Vector3();
    const cy = this.cam.yaw, z = this.cam.zoom;
    const fwd = _v.set(Math.sin(cy), 0, Math.cos(cy));
    const dist = (qbView ? 11.5 : 9.5) * z, height = (qbView ? 8.5 : 7) * z;
    const desired = _v2.copy(focus).addScaledVector(fwd, -dist);
    desired.y = height + focus.y * 0.3;
    const look = new THREE.Vector3(focus.x, 0.6 + focus.y * 0.3, focus.z).addScaledVector(fwd, qbView ? 9 : 6);
    const k = 1 - Math.exp(-8 * dt);
    this.cam.pos.lerp(desired, k);
    this.cam.look.lerp(look, 1 - Math.exp(-12 * dt));
    this.camera.position.copy(this.cam.pos);
    this.camera.lookAt(this.cam.look);
    const fov = 58 + Math.min(5, Math.hypot(L.vel.x, L.vel.z) * 0.4);
    if (Math.abs(this.camera.fov - fov) > 0.05) { this.camera.fov += (fov - this.camera.fov) * k; this.camera.updateProjectionMatrix(); }
    this.world.setFocus(focus);
  }

  // Ball cam: behind and above the ball, looking along its flight. Lingers a moment after the
  // ball comes down or is caught, then the normal camera eases back to my player.
  updateBallCam(dt) {
    const bc = this.ballCam, b = this.ball;
    if (!bc) return false;
    const inAir = b.state === 'air' || b.state === 'pinned';
    if (inAir) bc.hold = 1; else bc.hold -= dt;
    if (bc.hold <= 0) { this.ballCam = null; return false; }
    const bp = b.group.position;
    if (b.state === 'air' && Math.hypot(b.v[0], b.v[2]) > 1) bc.dir.set(b.v[0], 0, b.v[2]).normalize();
    const desired = _v2.copy(bp).addScaledVector(bc.dir, -6.5);
    desired.y = Math.max(1.6, bp.y + 2.4);
    const look = _v.copy(bp).addScaledVector(bc.dir, 3.5);
    look.y = Math.max(0.3, bp.y * 0.85);
    this.cam.pos.lerp(desired, 1 - Math.exp(-6 * dt));
    this.cam.look.lerp(look, 1 - Math.exp(-14 * dt));
    this.camera.position.copy(this.cam.pos);
    this.camera.lookAt(this.cam.look);
    if (Math.abs(this.camera.fov - 64) > 0.05) { this.camera.fov += (64 - this.camera.fov) * (1 - Math.exp(-4 * dt)); this.camera.updateProjectionMatrix(); }
    this.world.setFocus(bp);
    return true;
  }

  // ------------------------------------------------------------------ HUD
  updateHud() {
    const gs = this.gs, L = this.local;
    if (!gs) return;
    const now = this.net.serverNow();
    const clock = gs.phase === 'live' ? gs.clock - (now - this.gsAt) : gs.clock;
    this.hud.scoreboard(gs, clock, now);
    for (const sb of this.world.stadium.scoreboards) sb.draw({ ...gs, clock }, '');
    const role = this.myRole;
    if (this.me) this.hud.setRole(role, this.me.team, role === 'QB' || role === 'WR');
    const throwing = this.canThrow();
    this.hud.crosshair(false);
    this.hud.power(role === 'QB' && this.iHaveBall() && !L.passThrown && !gs.passThrown, L.power);
    this.hud.stamina(L.stamina);
    this.hud.lockPrompt(false);
    let status = '';
    if (gs.phase === 'presnap') {
      const left = Math.max(0, RULES.autoSnap - (now - gs.phaseStart));
      status = role === 'QB' ? `SPACE to hike · E/Q set power (auto snap in ${Math.ceil(left)})` : `Get set: snap in ≤${Math.ceil(left)}`;
    } else if (gs.phase === 'live') {
      const since = now - gs.snapTime;
      if (throwing) status = 'Point at the field to aim · click to throw';
      else if (role === 'PR' && since < RULES.rushDelay) status = `Rush in ${(RULES.rushDelay - since).toFixed(1)}`;
      else if (role === 'QB' && this.iHaveBall() && !throwing && !L.passThrown && !gs.passThrown) status = 'Past the line: run it!';
      else if (this.iHaveBall() && role !== 'QB') status = 'Ball carrier: run!';
    }
    this.hud.status(status);
    this.hud.net(`${Math.round(this.net.rtt * 1000)} ms`);
  }

  // ------------------------------------------------------------------ frame
  update(dt) {
    if (!this.gs) { this.input.endFrame(); return; }
    this.updateLocal(dt);
    for (const pv of this.players.values()) if (pv !== this.me) this.updateRemote(pv);

    // catch targeting: players reach toward a ball in flight
    const ballInAir = this.ball.state === 'air' || this.ball.state === 'pinned';
    for (const pv of this.players.values()) {
      if (ballInAir && (pv.flags & F.CATCH || pv.flags & F.DIVE)) {
        pv.catchTarget = pv.catchTarget || new THREE.Vector3();
        pv.catchTarget.set(this.ball.p[0], this.ball.p[1], this.ball.p[2]);
      } else pv.catchTarget = null;
      pv.update(dt);
    }
    this.updateRagdolls(dt);
    this.ball.update(dt, this.net.serverNow(), this.players);
    const flying = this.ball.state === 'air';
    if (flying && this.ball.t0 !== this.landing.t0) this.landing.set(this.ball.origin, this.ball.vel0, this.ball.t0);
    this.landing.update(this.net.serverNow(), flying);
    this.updatePassCue();

    // QB trajectory preview (originates at the ball in the QB's hand)
    if (this.canThrow()) {
      const o = this.updateAim();
      this.preview.setVisible(true);
      this.preview.update(o, this.aimSol.velocity, this.camera);
      this.preview.setReachable(this.aimSol.reachable);
    } else {
      this.aimSol = null;
      if (this.preview.visible) this.preview.setVisible(false);
    }

    this.updateCamera(dt);
    this.ball.updateTrail(this.camera);
    this.updateHud();
    this.sendState(dt);
    this.input.endFrame();
  }

  dispose() {
    this.offs.forEach((off) => off());
    for (const pv of this.players.values()) pv.dispose();
    this.ball.group.removeFromParent();
    this.ball.blob.removeFromParent();
    this.ball.trail.dispose();
    this.preview.mesh.removeFromParent();
    this.preview.marker.removeFromParent();
    this.input.dispose();
    this.landing.dispose();
    this.readyEl.remove();
    this.ragdolls.clear();
    this.hud.show(false);
    this.world.lines.update(null);
  }
}
