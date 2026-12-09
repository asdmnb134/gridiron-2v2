import * as THREE from 'three';
import { JOINTS, legIK } from './character.js?v=mxfga0cs';

// Procedural animation: turns gameplay state into a pose for the Rig each frame.
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const TAU = Math.PI * 2;
const ANKLE_H = JOINTS.ankleL.y;

const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const _v = new THREE.Vector3(), _w = new THREE.Vector3();

// character-space rotation + position of the chest bone for given torso params (mirrors Rig.solve)
function chestFrame(torso, rootY, outQ, outP) {
  const lean = torso.lean || 0, side = torso.side || 0, twist = torso.twist || 0;
  const qp = new THREE.Quaternion().setFromEuler(_e.set(lean * 0.3, twist * 0.2, side * 0.3, 'YXZ'));
  const qs = new THREE.Quaternion().setFromEuler(_e.set(lean * 0.35, twist * 0.35, side * 0.35, 'YXZ'));
  const qc = new THREE.Quaternion().setFromEuler(_e.set(lean * 0.35, twist * 0.45, side * 0.35, 'YXZ'));
  outP.copy(JOINTS.spine).sub(JOINTS.pelvis).applyQuaternion(qp).add(JOINTS.pelvis);
  outP.add(_w.copy(JOINTS.chest).sub(JOINTS.spine).applyQuaternion(qp.clone().multiply(qs)));
  outP.y += rootY;
  outQ.copy(qp).multiply(qs).multiply(qc);
}

export class Animator {
  constructor(rig) {
    this.rig = rig;
    this.phase = 0;
    this.t = 0;
    this.pose = { rootY: 0, torso: {}, head: {}, arms: { L: {}, R: {} }, legs: { L: {}, R: {} } };
    this.body = { pitch: 0, roll: 0, drop: 0 };
    this.smoothSpeed = 0;
    this.lastYaw = 0;
    this.turn = 0;
    this.chestQ = new THREE.Quaternion();
    this.chestP = new THREE.Vector3();
    this.chestQi = new THREE.Quaternion();
    this.rate = 18;
    this.slowT = 0; // > 0 while blending out of a ragdoll (getting up)
  }

  // point in character space -> chest bind space
  toChest(p) {
    return p.clone().sub(this.chestP).applyQuaternion(this.chestQi).add(JOINTS.chest);
  }

  armIK(k, handTargetChar, pole) {
    const shoulder = JOINTS['shoulder' + k];
    const target = this.toChest(handTargetChar);
    const upper = new THREE.Vector3(), fore = new THREE.Vector3();
    legIK(shoulder, target, this.rig.lengths.upper, this.rig.lengths.fore, pole, upper, fore);
    return { upper, fore, hand: fore.clone() };
  }

  armDirs(k, swing, bend, out = 0.12, handBend = 0) {
    const s = k === 'L' ? 1 : -1;
    const upper = V(s * out, -Math.cos(swing), Math.sin(swing));
    const a2 = swing + bend;
    const fore = V(s * out * 0.4, -Math.cos(a2), Math.sin(a2));
    const a3 = a2 + handBend;
    return { upper, fore, hand: V(s * 0.02, -Math.cos(a3), Math.sin(a3)) };
  }

  /**
   * s: { vel(local x,z in character space), speed, sprint, air, vy, flags..., power, aimPitch,
   *      hasBall, isQB, throwT, catching, catchTarget (character space Vector3|null),
   *      diveT, downT, tackledT, fallDir, celebrateT, yaw }
   */
  update(dt, s) {
    this.t += dt;
    const p = this.pose;
    const rig = this.rig;
    const speed = s.speed;
    this.smoothSpeed = lerp(this.smoothSpeed, speed, 1 - Math.exp(-8 * dt));
    const sp = this.smoothSpeed;
    const sn = clamp(sp / 8.4, 0, 1);
    // turning rate for leaning into cuts
    let dyaw = s.yaw - this.lastYaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    this.lastYaw = s.yaw;
    this.turn = lerp(this.turn, clamp(dyaw / Math.max(dt, 1e-3), -6, 6), 1 - Math.exp(-6 * dt));

    // ---- torso defaults
    const torso = { lean: 0, side: 0, twist: 0 };
    const head = { yaw: 0, pitch: 0 };
    let rootY = 0, rootZ = 0;
    this.rate = 18;
    const body = { pitch: 0, roll: 0, drop: 0 };

    const moving = sp > 0.6 && !s.air;
    const freq = 1.2 + 0.19 * sp;
    if (moving) this.phase = (this.phase + freq * dt) % 1;
    else if (!s.air) this.phase = lerp(this.phase, Math.round(this.phase * 2) / 2, 1 - Math.exp(-4 * dt));

    // movement direction in character space
    let mx = 0, mz = 1;
    if (speed > 0.2) { mx = s.vel.x / speed; mz = s.vel.z / speed; }
    const backpedal = mz < -0.3;

    if (moving) {
      torso.lean = (backpedal ? -0.05 : 0.08 + 0.32 * sn) + (s.sprint ? 0.06 : 0);
      torso.side = clamp(-this.turn * 0.06, -0.3, 0.3);
      rootY = 0.025 - 0.01 * sn - 0.03 * sn * Math.cos(this.phase * TAU * 2);
      torso.twist = 0.12 * sn * Math.sin(this.phase * TAU);
    } else {
      torso.lean = 0.04 + 0.015 * Math.sin(this.t * 1.8); // breathing
      rootY = -0.005 * (1 + Math.sin(this.t * 1.8));
    }

    // ---- legs
    const legs = {};
    const hip = new THREE.Vector3();
    const tmpPose = { torso, rootY, rootZ };
    for (const k of ['L', 'R']) {
      const side = k === 'L' ? 1 : -1;
      rig.hipPos(k, tmpPose, hip);
      let foot;
      let footDir = V(0, -0.25, 1);
      if (s.air && !s.diving) {
        // jump: tuck knees on the way up, extend for landing
        const tuck = clamp(0.35 + s.vy * 0.06, 0.1, 0.6);
        foot = V(hip.x * 1.1, hip.y - 0.95 + tuck * (k === 'L' ? 1 : 0.7), hip.z + (k === 'L' ? 0.12 : -0.08));
        footDir = V(0, -0.7, 0.7);
      } else if (moving) {
        const duty = lerp(0.52, 0.36, sn);
        const stride = clamp(sp / freq, 0.35, 3.6);
        const ph = (this.phase + (k === 'L' ? 0 : 0.5)) % 1;
        let off, lift = 0;
        if (ph < duty) {
          off = lerp(0.5, -0.5, ph / duty) * stride * duty;
        } else {
          const u = (ph - duty) / (1 - duty);
          off = lerp(-0.5 * stride * duty, 0.5 * stride * duty, smooth(u * 1.1 - 0.05));
          lift = Math.sin(Math.PI * u) * (0.1 + 0.32 * sn) * (u < 0.5 ? 1.15 : 1);
          footDir = V(0, -0.2 - 0.6 * Math.sin(Math.PI * u) * sn, 1);
        }
        const baseX = hip.x * 0.95;
        foot = V(baseX + mx * off, ANKLE_H + lift, hip.z + 0.05 + mz * off);
      } else {
        // athletic ready stance (close to the model's bind pose)
        foot = JOINTS['ankle' + k].clone();
        foot.x *= 0.92;
        foot.y = ANKLE_H;
      }
      const thigh = new THREE.Vector3(), shin = new THREE.Vector3();
      legIK(hip, foot, rig.lengths.thigh, rig.lengths.shin, V(side * 0.12, 0, 1), thigh, shin);
      legs[k] = { thigh, shin, foot: footDir };
    }

    // ---- arms
    let arms = {};
    chestFrame(torso, rootY, this.chestQ, this.chestP);
    this.chestQi.copy(this.chestQ).invert();
    const swingAmp = moving ? 0.3 + 0.75 * sn : 0;
    const swingL = -Math.sin(this.phase * TAU) * swingAmp;
    if (moving) {
      arms.L = this.armDirs('L', swingL, 1.35 - 0.2 * sn, 0.14);
      arms.R = this.armDirs('R', -swingL, 1.35 - 0.2 * sn, 0.14);
    } else {
      arms.L = null; arms.R = null; // bind pose = ready stance
    }

    // ball handling
    if (s.hasBall && s.isQB && !s.passThrown) {
      if (s.charging) {
        const pw = s.power;
        torso.twist = -0.55 - 0.45 * pw;
        torso.lean = 0.02 - (s.aimPitch || 0) * 0.25;
        torso.side = 0.05 + 0.08 * pw;
        chestFrame(torso, rootY, this.chestQ, this.chestP);
        this.chestQi.copy(this.chestQ).invert();
        head.yaw = 0; head.pitch = -(s.aimPitch || 0) * 0.5;
        const hand = V(-0.36, 1.66 + 0.04 * pw, -0.1 - 0.2 * pw);
        arms.R = this.armIK('R', hand, V(-1, -0.4, -0.5));
        const lead = V(0.18, 1.45 + (s.aimPitch || 0) * 0.3, 0.75);
        arms.L = this.armIK('L', lead, V(1, -0.6, 0));
      } else {
        // two-handed hold at the chest
        arms.R = this.armIK('R', V(-0.07, 1.3, 0.34), V(-1, -1, -0.3));
        arms.L = this.armIK('L', V(0.07, 1.3, 0.36), V(1, -1, -0.3));
      }
    } else if (s.hasBall) {
      // ball tucked under the right arm
      arms.R = this.armIK('R', V(-0.17, 1.2, 0.2), V(-1, -0.8, -0.6));
    }

    // throw release + follow-through
    if (s.throwT >= 0 && s.throwT < s.throwDur + 0.25) {
      const u = clamp(s.throwT / s.throwDur, 0, 1);
      const a = smooth(u / 0.4), b = smooth((u - 0.35) / 0.65);
      torso.twist = lerp(lerp(-1.0, 0.35, a), 0.5, b);
      torso.lean = lerp(0.0, 0.42, smooth(u));
      chestFrame(torso, rootY, this.chestQ, this.chestP);
      this.chestQi.copy(this.chestQ).invert();
      const h0 = V(-0.36, 1.68, -0.25), h1 = V(-0.15, 1.62, 0.55), h2 = V(0.18, 0.95, 0.3);
      const hand = h0.clone().lerp(h1, a).lerp(h2, b);
      arms.R = this.armIK('R', hand, V(-1, 0.1 - b, -0.4 + b));
      arms.L = this.armIK('L', V(0.3, 1.15, -0.05 + 0.2 * (1 - b)), V(1, -1, 0));
      this.rate = 30;
      // weight transfer: step onto the front foot
      legs.L.thigh.z += 0.15 * b; legs.L.thigh.normalize();
    }

    // reaching for a catch
    if (s.catching && !s.hasBall) {
      let tL, tR;
      if (s.catchTarget) {
        const c = s.catchTarget;
        tL = V(c.x + 0.1, c.y, c.z);
        tR = V(c.x - 0.1, c.y, c.z);
      } else {
        tL = V(0.14, 2.0, 0.42);
        tR = V(-0.14, 2.0, 0.42);
      }
      arms.L = this.armIK('L', tL, V(1, -0.6, -0.2));
      arms.R = this.armIK('R', tR, V(-1, -0.6, -0.2));
      head.pitch = s.catchTarget ? -clamp((s.catchTarget.y - 1.7) * 0.4, -0.5, 0.6) : -0.2;
      this.rate = 24;
    }

    // airborne arms (jump without catch): pump upward
    if (s.air && !s.catching && !s.hasBall && !s.diving) {
      arms.L = this.armDirs('L', 1.6, 0.3, 0.2);
      arms.R = this.armDirs('R', 1.6, 0.3, 0.2);
    }

    // dive (in the air): body pitches forward, arms stretched past the head, legs trailing.
    // The moment the diver hits the turf or a player, the body turns into a ragdoll (ragdoll.js).
    if (s.diving) {
      const d = clamp(s.diveT / 0.22, 0, 1);
      body.pitch = lerp(0, 1.3, smooth(d));
      body.drop = smooth(clamp((s.diveT - 0.12) / 0.4, 0, 1)) * 0.5;
      torso.lean = 0; torso.twist = 0; torso.side = 0;
      chestFrame(torso, 0, this.chestQ, this.chestP);
      this.chestQi.copy(this.chestQ).invert();
      head.pitch = -1.1;
      if (!s.hasBall) {
        arms.L = this.armDirs('L', Math.PI - 0.25, 0.1, 0.18);
        arms.R = this.armDirs('R', Math.PI - 0.25, 0.1, 0.18);
      } else {
        arms.L = this.armDirs('L', Math.PI - 0.3, 0.1, 0.18);
        arms.R = this.armIK('R', V(-0.12, 1.25, 0.25), V(-1, -1, 0));
      }
      for (const k of ['L', 'R']) {
        const side = k === 'L' ? 1 : -1;
        legs[k] = { thigh: V(side * 0.12, -1, -0.15), shin: V(side * 0.1, -1, -0.35 - (k === 'L' ? 0.3 : 0)), foot: V(0, -1, 0.15) };
      }
      rootY = 0;
      this.rate = 16;
    }

    if (s.celebrateT >= 0 && s.celebrateT < 3) {
      const b = Math.abs(Math.sin(s.celebrateT * 6));
      arms.L = this.armDirs('L', Math.PI - 0.5, 0.15, 0.55);
      arms.R = s.hasBall ? this.armDirs('R', Math.PI - 0.4, 0.1, 0.4) : this.armDirs('R', Math.PI - 0.5, 0.15, 0.55);
      rootY += b * 0.06;
      head.pitch = -0.35;
    }

    p.rootY = rootY;
    p.rootZ = rootZ;
    p.torso = torso;
    p.head = head;
    p.arms = arms;
    p.legs = legs;
    this.body = body;
    if (this.slowT > 0) { this.slowT -= dt; this.rate = Math.min(this.rate, 5); }
    rig.solve(p);
    rig.update(dt, this.rate);
    return body;
  }
}
