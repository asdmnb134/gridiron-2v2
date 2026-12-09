import * as THREE from 'three';
import { Rig } from './character.js?v=mxfga0cs';
import { Animator } from './animator.js?v=mxfga0cs';
import { TEAM_INFO } from '../../shared/constants.js?v=mxfga0cs';

const PIVOT_H = 0.98;
const _v = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion();

function nameSprite(text, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 30px Bahnschrift, Arial';
  const w = Math.min(250, g.measureText(text).width + 30);
  g.fillStyle = 'rgba(8,12,20,0.7)';
  g.beginPath(); g.roundRect((256 - w) / 2, 8, w, 46, 10); g.fill();
  g.fillStyle = color; g.fillRect((256 - w) / 2, 48, w, 6);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 31);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(1.6, 0.4, 1);
  s.renderOrder = 10;
  return s;
}

export class PlayerView {
  constructor(template, info, isLocal) {
    this.id = info.id;
    this.name = info.name;
    this.team = info.team;
    this.isLocal = isLocal;
    this.group = new THREE.Group();
    this.pivot = new THREE.Group();
    this.pivot.position.y = PIVOT_H;
    this.group.add(this.pivot);
    this.rig = new Rig(template, info.team);
    this.rig.object.position.y = -PIVOT_H;
    this.pivot.add(this.rig.object);
    this.anim = new Animator(this.rig);

    // team ring under the feet
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.68, 40),
      new THREE.MeshBasicMaterial({ color: TEAM_INFO[info.team].color, transparent: true, opacity: isLocal ? 0.9 : 0.55, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    ring.renderOrder = 3;
    this.ring = ring;
    this.group.add(ring);
    if (!isLocal) {
      this.label = nameSprite(info.name, TEAM_INFO[info.team].color);
      this.label.position.y = 2.35;
      this.group.add(this.label);
    }

    // simulation / display state
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.flags = 0;
    this.power = 0;
    this.aimPitch = 0;
    this.role = '';
    this.throwT = -1;
    this.throwDur = 0.4;
    this.tackledT = -1;
    this.fallDir = -1;
    this.fallSide = 1;
    this.celebrateT = -1;
    this.diveT = -1;
    this.downT = -1;
    this.hasBall = false;
    this.catchTarget = null;
    this.passThrown = false;
    this.ragdoll = null;    // set by RagdollWorld while the body is physics-driven
  }

  setRole(role) { this.role = role; }

  // Ball socket in world space (right hand, adjusted for hold style)
  ballSocket(out) {
    const hand = this.rig.bones.handR;
    // palm offset in hand space: a little past the wrist, toward the palm
    out.set(0, -0.03, 0.09).applyMatrix4(hand.matrixWorld);
    return out;
  }

  animState(dt) {
    const f = this.ragdoll ? this.flags & ~(4 | 8 | 2 | 32) : this.flags;
    _q.setFromAxisAngle(_v.set(0, 1, 0), -this.yaw);
    const localVel = this.vel.clone().setY(0).applyQuaternion(_q);
    const speed = Math.hypot(localVel.x, localVel.z);
    let catchTarget = null;
    if (this.catchTarget) {
      catchTarget = this.catchTarget.clone().sub(this.pos).applyQuaternion(_q);
      catchTarget.y += 0;
      const d = Math.hypot(catchTarget.x, catchTarget.z);
      if (d > 4 || catchTarget.y > 3.2 || catchTarget.y < -0.5) catchTarget = null;
      else catchTarget.y = THREE.MathUtils.clamp(catchTarget.y, 0.5, 2.5);
    }
    return {
      vel: localVel, speed, yaw: this.yaw,
      sprint: !!(f & 1), catching: !!(f & 2), diving: !!(f & 4) && this.downT < 0, air: !this.ragdoll && (!!(f & 8) || this.pos.y > 0.05),
      vy: this.vel.y, charging: !!(f & 16), power: this.power, aimPitch: this.aimPitch,
      hasBall: this.hasBall, isQB: this.role === 'QB', passThrown: this.passThrown,
      throwT: this.throwT, throwDur: this.throwDur, catchTarget,
      diveT: this.diveT, downT: this.ragdoll ? -1 : this.downT, tackledT: this.ragdoll ? -1 : this.tackledT, fallDir: this.fallDir, fallSide: this.fallSide,
      celebrateT: this.celebrateT,
    };
  }

  update(dt) {
    if (this.throwT >= 0) this.throwT += dt;
    if (this.tackledT >= 0) this.tackledT += dt;
    if (this.celebrateT >= 0) this.celebrateT += dt;
    if (this.flags & 4) this.diveT = this.diveT < 0 ? 0 : this.diveT + dt; else this.diveT = -1;
    if ((this.flags & 32) && !(this.flags & 4)) this.downT = this.downT < 0 ? 0 : this.downT + dt;
    else if (!(this.flags & 4)) this.downT = -1;

    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;
    const body = this.anim.update(dt, this.animState(dt));
    // body pitch around the pelvis, lowered so the torso rests on the turf when horizontal
    this.pivot.rotation.set(body.pitch, 0, body.roll);
    const lie = Math.min(1, Math.abs(Math.sin(body.pitch)));
    this.pivot.position.y = PIVOT_H - body.drop * (PIVOT_H - 0.3) * lie - (this.pos.y > 0 ? 0 : 0);
    this.ring.visible = this.pos.y < 0.5;
    this.ring.position.y = 0.02 - this.pos.y;
  }

  dispose() {
    this.group.removeFromParent();
    this.label?.material.map.dispose();
  }
}
