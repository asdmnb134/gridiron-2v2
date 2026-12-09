import * as THREE from 'three';
import { JOINTS } from './character.js?v=mxfga0cs';

// Verlet ragdoll for dives and tackles. Each ragdoll is 18 joint particles held together by
// distance constraints (rigid torso box, limb segments, a stiff neck), with hinge limits on
// knees and elbows and friction against the turf. It is purely visual: the gameplay position
// stays authoritative and a soft horizontal spring keeps the body over it. Its pose drives the
// player's existing skeleton (Rig) bone by bone. Tackles latch the tackler's hands onto the
// ball carrier so both go down together.

const NAMES = ['pelvis', 'chest', 'neck', 'headTip',
  'shoulderL', 'elbowL', 'wristL', 'shoulderR', 'elbowR', 'wristR',
  'hipL', 'kneeL', 'ankleL', 'toeL', 'hipR', 'kneeR', 'ankleR', 'toeR'];
export const RP = Object.fromEntries(NAMES.map((n, i) => [n, i]));
const N = NAMES.length;

// particle -> [bone it rides on, that bone's joint]
const SRC = { pelvis: ['pelvis', 'pelvis'], chest: ['chest', 'chest'], neck: ['neck', 'neck'], headTip: ['head', 'head'] };
for (const k of ['L', 'R']) Object.assign(SRC, {
  ['shoulder' + k]: ['upperArm' + k, 'shoulder' + k], ['elbow' + k]: ['foreArm' + k, 'elbow' + k], ['wrist' + k]: ['hand' + k, 'wrist' + k],
  ['hip' + k]: ['thigh' + k, 'hip' + k], ['knee' + k]: ['shin' + k, 'knee' + k], ['ankle' + k]: ['foot' + k, 'ankle' + k], ['toe' + k]: ['foot' + k, 'ankle' + k],
});
const OFFSET = NAMES.map((n) => JOINTS[n].clone().sub(JOINTS[SRC[n][1]]));
const RADIUS = NAMES.map((n) => ({ pelvis: 0.15, chest: 0.17, neck: 0.12, headTip: 0.12 }[n]
  ?? (/shoulder|hip/.test(n) ? 0.1 : /elbow|knee|ankle/.test(n) ? 0.065 : 0.045)));

const dist = (a, b) => JOINTS[a].distanceTo(JOINTS[b]);
// [a, b, min, max] in rest-length multiples
const LINKS = [];
const link = (a, b, lo = 1, hi = 1) => LINKS.push([RP[a], RP[b], dist(a, b) * lo, dist(a, b) * hi]);
// torso: a rigid box from the hips to the shoulders
link('pelvis', 'chest'); link('chest', 'neck');
link('pelvis', 'hipL'); link('pelvis', 'hipR'); link('hipL', 'hipR');
link('chest', 'shoulderL'); link('chest', 'shoulderR'); link('shoulderL', 'shoulderR');
link('neck', 'shoulderL'); link('neck', 'shoulderR');
for (const [h, s] of [['hipL', 'shoulderL'], ['hipR', 'shoulderR'], ['hipL', 'shoulderR'], ['hipR', 'shoulderL'], ['hipL', 'chest'], ['hipR', 'chest'], ['pelvis', 'shoulderL'], ['pelvis', 'shoulderR']]) link(h, s);
// head on a stiff neck
link('neck', 'headTip'); link('chest', 'headTip', 0.94, 1.02);
link('shoulderL', 'headTip', 0.85, 1.12); link('shoulderR', 'headTip', 0.85, 1.12);
for (const k of ['L', 'R']) {
  link('shoulder' + k, 'elbow' + k); link('elbow' + k, 'wrist' + k);
  link('hip' + k, 'knee' + k); link('knee' + k, 'ankle' + k); link('ankle' + k, 'toe' + k); link('knee' + k, 'toe' + k);
}
// keep limbs from folding flat or passing through each other
const MINS = [];
const minLink = (a, b, d) => MINS.push([RP[a], RP[b], d]);
for (const k of ['L', 'R']) {
  minLink('hip' + k, 'ankle' + k, 0.42 * (dist('hip' + k, 'knee' + k) + dist('knee' + k, 'ankle' + k)));
  minLink('shoulder' + k, 'wrist' + k, 0.3 * (dist('shoulder' + k, 'elbow' + k) + dist('elbow' + k, 'wrist' + k)));
  minLink('knee' + k, 'chest', 0.32);
  minLink('wrist' + k, 'pelvis', 0.16);
}
minLink('kneeL', 'kneeR', 0.16); minLink('ankleL', 'ankleR', 0.12); minLink('headTip', 'pelvis', 0.6);
// ...or splaying further than a body can
const MAXS = [];
const maxLink = (a, b, d) => MAXS.push([RP[a], RP[b], d]);
maxLink('kneeL', 'kneeR', 0.95); maxLink('ankleL', 'ankleR', 1.35);
for (const k of ['L', 'R']) maxLink('elbow' + k, k === 'L' ? 'shoulderR' : 'shoulderL', 0.75);

// Collision volumes: capsules over particle pairs. [name, a, b, from, to, radius]; from/to trim the
// capsule along the a-b segment. Parts that are attached to each other never collide.
const CAPS = [
  ['torso', 'hipL', 'shoulderL', 0, 1, 0.12], ['torso', 'hipR', 'shoulderR', 0, 1, 0.12], ['torso', 'pelvis', 'neck', 0, 1, 0.15],
  ['head', 'neck', 'headTip', 0.3, 0.62, 0.14],
];
for (const k of ['L', 'R']) CAPS.push(
  ['upperArm' + k, 'shoulder' + k, 'elbow' + k, 0.2, 1, 0.065], ['foreArm' + k, 'elbow' + k, 'wrist' + k, 0, 1, 0.055],
  ['thigh' + k, 'hip' + k, 'knee' + k, 0.15, 1, 0.095], ['shin' + k, 'knee' + k, 'ankle' + k, 0, 1, 0.07],
  ['foot' + k, 'ankle' + k, 'toe' + k, 0, 1, 0.05],
);
const CAP = CAPS.map(([name, a, b, t0, t1, r]) => ({ name, part: name.replace(/[LR]$/, ''), side: name.slice(-1), a: RP[a], b: RP[b], t0, t1, r }));
const attached = (x, y) => {
  const P = [x.part, y.part].sort().join('|');
  if (P === 'torso|torso' || P === 'head|torso' || P === 'torso|upperArm' || P === 'thigh|torso') return true;
  if (x.side !== y.side) return false;
  return P === 'foreArm|upperArm' || P === 'shin|thigh' || P === 'foot|shin';
};
const SELF_PAIRS = [];
for (let i = 0; i < CAP.length; i++) for (let j = i + 1; j < CAP.length; j++) if (!attached(CAP[i], CAP[j])) SELF_PAIRS.push([i, j]);

const GRAVITY = -17;
const H = 1 / 120;
const ITER = 8;
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _side = new THREE.Vector3(), _up = new THREE.Vector3(), _fwd = new THREE.Vector3();
const _m = new THREE.Matrix4(), _mi = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qi = new THREE.Quaternion();

// Orthonormal frame from a primary up vector and a rough side vector -> rotation.
function frame(up, side, out) {
  _up.copy(up).normalize();
  _side.copy(side).addScaledVector(_up, -side.dot(_up)).normalize();
  _fwd.crossVectors(_side, _up);
  _m.makeBasis(_side, _up, _fwd);
  return out.setFromRotationMatrix(_m);
}
const BIND = {};
{
  const q = new THREE.Quaternion();
  BIND.pelvis = frame(JOINTS.chest.clone().sub(JOINTS.pelvis), JOINTS.hipL.clone().sub(JOINTS.hipR), q.clone()).invert();
  BIND.chest = frame(JOINTS.neck.clone().sub(JOINTS.chest), JOINTS.shoulderL.clone().sub(JOINTS.shoulderR), q.clone()).invert();
  BIND.head = frame(JOINTS.headTip.clone().sub(JOINTS.neck), JOINTS.shoulderL.clone().sub(JOINTS.shoulderR), q.clone()).invert();
}

export class Ragdoll {
  constructor(pv) {
    this.pv = pv;
    this.p = Array.from({ length: N }, () => new THREE.Vector3());
    this.o = Array.from({ length: N }, () => new THREE.Vector3()); // previous positions
    this.age = 0;
    this.W = {};
    for (const n of ['pelvis', 'spine', 'chest', 'neck', 'head']) this.W[n] = new THREE.Quaternion();
    this.fromRig(pv.rig);
  }

  // start from the pose the character is in right now
  fromRig(rig) {
    this.pv.group.updateMatrixWorld(true);
    for (let i = 0; i < N; i++) {
      this.p[i].copy(OFFSET[i]).applyMatrix4(rig.bones[SRC[NAMES[i]][0]].matrixWorld);
      this.o[i].copy(this.p[i]);
    }
  }

  // add a velocity (m/s) to every particle, optionally spinning about the pelvis (omega rad/s)
  push(vel, omega = null, only = null) {
    const piv = this.p[RP.pelvis];
    for (let i = 0; i < N; i++) {
      if (only && !only.includes(i)) continue;
      _a.copy(vel);
      if (omega) _a.add(_b.subVectors(this.p[i], piv).cross(omega).negate());
      this.o[i].addScaledVector(_a, -H);
    }
  }

  velocity(out) { return out.subVectors(this.p[RP.pelvis], this.o[RP.pelvis]).divideScalar(H); }

  integrate() {
    for (let i = 0; i < N; i++) {
      const p = this.p[i], o = this.o[i];
      _a.subVectors(p, o).multiplyScalar(0.998);
      o.copy(p);
      p.add(_a);
      p.y += GRAVITY * H * H;
    }
  }

  solveLinks() {
    const p = this.p;
    for (const [i, j, lo, hi] of LINKS) {
      _a.subVectors(p[j], p[i]);
      const d = _a.length() || 1e-6;
      const t = d < lo ? lo : d > hi ? hi : d;
      if (t === d) continue;
      _a.multiplyScalar((d - t) / d * 0.5);
      p[i].add(_a); p[j].sub(_a);
    }
    for (const [i, j, m] of MINS) {
      _a.subVectors(p[j], p[i]);
      const d = _a.length() || 1e-6;
      if (d >= m) continue;
      _a.multiplyScalar((d - m) / d * 0.5);
      p[i].add(_a); p[j].sub(_a);
    }
    for (const [i, j, m] of MAXS) {
      _a.subVectors(p[j], p[i]);
      const d = _a.length() || 1e-6;
      if (d <= m) continue;
      _a.multiplyScalar((d - m) / d * 0.5);
      p[i].add(_a); p[j].sub(_a);
    }
    // hinges: knees bend forward, elbows bend back (relative to the torso)
    _side.subVectors(p[RP.hipL], p[RP.hipR]);
    _up.subVectors(p[RP.chest], p[RP.pelvis]);
    _fwd.crossVectors(_side, _up).normalize();
    for (const k of ['L', 'R']) {
      this.hinge(RP['hip' + k], RP['knee' + k], RP['ankle' + k], _fwd, 1);
      this.hinge(RP['shoulder' + k], RP['elbow' + k], RP['wrist' + k], _fwd, -1);
      // thigh can't swing far behind the body
      _b.subVectors(p[RP['knee' + k]], p[RP['hip' + k]]);
      const back = _b.dot(_fwd);
      if (back < -0.18) p[RP['knee' + k]].addScaledVector(_fwd, -0.18 - back);
    }
  }

  // keep joint m on the `sign` side of the a-c line (sign 1 = toward fwd)
  hinge(a, m, c, fwd, sign) {
    const p = this.p;
    _c.addVectors(p[a], p[c]).multiplyScalar(0.5);
    const off = _d.subVectors(p[m], _c).dot(fwd) * sign;
    if (off >= 0.01) return;
    const fix = (0.01 - off) * sign;
    p[m].addScaledVector(fwd, fix * 0.66);
    p[a].addScaledVector(fwd, -fix * 0.17);
    p[c].addScaledVector(fwd, -fix * 0.17);
  }

  ground() {
    for (let i = 0; i < N; i++) {
      const p = this.p[i], r = RADIUS[i];
      if (p.y >= r) continue;
      p.y = r;
      // friction: bleed horizontal speed while touching the turf
      const o = this.o[i];
      o.x += (p.x - o.x) * 0.22;
      o.z += (p.z - o.z) * 0.22;
      if (o.y < p.y - 0.0001) o.y = p.y - (p.y - o.y) * 0.3; // little bounce
    }
  }

  // slide the whole body (positions and history, so no velocity is added)
  shift(dx, dz) {
    for (let i = 0; i < N; i++) { this.p[i].x += dx; this.p[i].z += dz; this.o[i].x += dx; this.o[i].z += dz; }
  }

  // Drive the skeleton from the particles.
  apply(rig) {
    const p = this.p, W = this.W, B = rig.bones;
    frame(_a.subVectors(p[RP.chest], p[RP.pelvis]), _b.subVectors(p[RP.hipL], p[RP.hipR]), W.pelvis).multiply(BIND.pelvis);
    frame(_a.subVectors(p[RP.neck], p[RP.chest]), _b.subVectors(p[RP.shoulderL], p[RP.shoulderR]), W.chest).multiply(BIND.chest);
    frame(_a.subVectors(p[RP.headTip], p[RP.neck]), _b.subVectors(p[RP.shoulderL], p[RP.shoulderR]), W.head).multiply(BIND.head);
    W.spine.slerpQuaternions(W.pelvis, W.chest, 0.5);
    W.neck.slerpQuaternions(W.chest, W.head, 0.5);

    // root carries the pelvis frame; pelvis bone itself stays at bind
    const parent = rig.object.matrixWorld;
    _mi.copy(parent).invert();
    _q.setFromRotationMatrix(_m.extractRotation(parent)).invert();
    B.root.quaternion.copy(_q).multiply(W.pelvis);
    _a.copy(JOINTS.pelvis).applyQuaternion(W.pelvis);
    B.root.position.subVectors(p[RP.pelvis], _a).applyMatrix4(_mi);
    B.pelvis.quaternion.identity();
    B.spine.quaternion.copy(_qi.copy(W.pelvis).invert().multiply(W.spine));
    B.chest.quaternion.copy(_qi.copy(W.spine).invert().multiply(W.chest));
    B.neck.quaternion.copy(_qi.copy(W.chest).invert().multiply(W.neck));
    B.head.quaternion.copy(_qi.copy(W.neck).invert().multiply(W.head));

    const aim = (bone, parentW, from, to, outW) => {
      _a.subVectors(p[to], p[from]).normalize().applyQuaternion(_qi.copy(parentW).invert());
      B[bone].quaternion.setFromUnitVectors(rig.bindDir[bone], _a);
      return outW.copy(parentW).multiply(B[bone].quaternion);
    };
    const wu = new THREE.Quaternion(), wf = new THREE.Quaternion();
    for (const k of ['L', 'R']) {
      aim('upperArm' + k, W.chest, RP['shoulder' + k], RP['elbow' + k], wu);
      aim('foreArm' + k, wu, RP['elbow' + k], RP['wrist' + k], wf);
      B['hand' + k].quaternion.identity();
      aim('thigh' + k, W.pelvis, RP['hip' + k], RP['knee' + k], wu);
      aim('shin' + k, wu, RP['knee' + k], RP['ankle' + k], wf);
      aim('foot' + k, wf, RP['ankle' + k], RP['toe' + k], wu);
    }
  }
}

// ---------- capsule collision ----------
const _p1 = new THREE.Vector3(), _q1 = new THREE.Vector3(), _p2 = new THREE.Vector3(), _q2 = new THREE.Vector3();
const _c1 = new THREE.Vector3(), _c2 = new THREE.Vector3(), _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3(), _r = new THREE.Vector3(), _n = new THREE.Vector3();
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
function capEnds(rd, c, outA, outB) {
  const pa = rd.p[c.a], pb = rd.p[c.b];
  outA.lerpVectors(pa, pb, c.t0);
  outB.lerpVectors(pa, pb, c.t1);
}
// closest points between segments p1-q1 and p2-q2 (Ericson); returns [s, t]
function closestST() {
  _d1.subVectors(_q1, _p1); _d2.subVectors(_q2, _p2); _r.subVectors(_p1, _p2);
  const a = _d1.dot(_d1), e = _d2.dot(_d2), f = _d2.dot(_r);
  let s, t;
  if (a < 1e-9 && e < 1e-9) return [0, 0];
  if (a < 1e-9) { s = 0; t = clamp01(f / e); }
  else {
    const c = _d1.dot(_r);
    if (e < 1e-9) { t = 0; s = clamp01(-c / a); }
    else {
      const b = _d1.dot(_d2), den = a * e - b * b;
      s = den > 1e-9 ? clamp01((b * f - c * e) / den) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp01(-c / a); } else if (t > 1) { t = 1; s = clamp01((b - c) / a); }
    }
  }
  return [s, t];
}
// move a capsule's two particles so the point at parameter u shifts by dir * amount
function nudge(rd, c, u, dir, amount) {
  const w = c.t0 + (c.t1 - c.t0) * u, wa = 1 - w, wb = w, k = amount / (wa * wa + wb * wb);
  rd.p[c.a].addScaledVector(dir, wa * k);
  rd.p[c.b].addScaledVector(dir, wb * k);
}
function collide(ra, ca, rb, cb) {
  capEnds(ra, ca, _p1, _q1); capEnds(rb, cb, _p2, _q2);
  const [s, t] = closestST();
  _c1.copy(_p1).addScaledVector(_d1, s);
  _c2.copy(_p2).addScaledVector(_d2, t);
  _n.subVectors(_c1, _c2);
  const d = _n.length(), min = ca.r + cb.r;
  if (d >= min) return;
  if (d < 1e-6) _n.set(0, 1, 0); else _n.divideScalar(d);
  const push = (min - d) * 0.5;
  nudge(ra, ca, s, _n, push);
  nudge(rb, cb, t, _n, -push);
}

// All live ragdolls, stepped together so latches between two bodies work.
export class RagdollWorld {
  constructor() {
    this.list = [];
    this.latches = []; // { a, ia, b, ib, rest }
    this.acc = 0;
  }

  spawn(pv) {
    if (pv.ragdoll) return pv.ragdoll;
    const r = new Ragdoll(pv);
    pv.ragdoll = r;
    this.list.push(r);
    return r;
  }

  release(pv) {
    const r = pv.ragdoll;
    if (!r) return;
    this.list = this.list.filter((x) => x !== r);
    this.latches = this.latches.filter((l) => l.a !== r && l.b !== r);
    pv.ragdoll = null;
  }

  clear() {
    for (const r of this.list) r.pv.ragdoll = null;
    this.list = [];
    this.latches = [];
  }

  latch(a, ia, b, ib, rest) { this.latches.push({ a, ia, b, ib, rest }); }

  // body parts can't pass through each other, within one body or between two bodies
  collideAll() {
    const L = this.list;
    for (const r of L) for (const [i, j] of SELF_PAIRS) collide(r, CAP[i], r, CAP[j]);
    for (let x = 0; x < L.length; x++) for (let y = x + 1; y < L.length; y++) {
      const A = L[x], B = L[y];
      if (A.p[RP.pelvis].distanceToSquared(B.p[RP.pelvis]) > 2.6 * 2.6) continue;
      for (const ca of CAP) for (const cb of CAP) collide(A, ca, B, cb);
    }
  }

  // anchorRate: how fast (1/s) each body is pulled over its player's gameplay position
  step(dt, anchorRate = 4) {
    if (!this.list.length) return;
    this.acc = Math.min(this.acc + dt, 0.1);
    while (this.acc >= H) {
      this.acc -= H;
      for (const r of this.list) r.integrate();
      for (let it = 0; it < ITER; it++) {
        for (const r of this.list) r.solveLinks();
        for (const l of this.latches) {
          const pa = l.a.p[l.ia], pb = l.b.p[l.ib];
          _a.subVectors(pb, pa);
          const d = _a.length() || 1e-6;
          if (d <= l.rest) continue;
          _a.multiplyScalar((d - l.rest) / d * 0.5);
          pa.add(_a); pb.sub(_a);
        }
        if (it % 2 === 1) this.collideAll();
        for (const r of this.list) r.ground();
      }
    }
    const k = 1 - Math.exp(-anchorRate * dt);
    for (const r of this.list) {
      r.age += dt;
      const pel = r.p[RP.pelvis], pos = r.pv.pos;
      const dx = pos.x - pel.x, dz = pos.z - pel.z;
      // a body dragged away from its player lets go
      if (dx * dx + dz * dz > 2.5 * 2.5) this.latches = this.latches.filter((l) => l.a !== r && l.b !== r);
      r.shift(dx * k, dz * k);
    }
  }
}
