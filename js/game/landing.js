import * as THREE from 'three';
import { BALL } from '../../shared/constants.js?v=mxfga0cs';
import { stepBall } from '../../shared/ballistics.js?v=mxfga0cs';

// Where a ball in flight will come down: a dot on the turf with a ring around it that
// closes in on the dot as the ball gets closer to landing. Same integrator as the real ball,
// so the dot is exactly where it lands if nobody touches it.
const RING_MIN = 0.42;     // ring radius at touchdown (just outside the dot)
const RING_PER_S = 2.4;    // extra radius per second of flight left
const RING_MAX = 7;
const RING_W = 0.16;       // ring line width (m), constant at any radius

export class LandingMarker {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.visible = false;
    const mat = (color, opacity) => new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.dot = new THREE.Mesh(new THREE.CircleGeometry(0.3, 32), mat(0xffe23a, 0.95));
    this.halo = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.38, 40), mat(0x101010, 0.5));
    this.ring = new THREE.Mesh(new THREE.RingGeometry(1 - RING_W, 1, 72), mat(0xffffff, 0.9));
    this.ringR = 1;
    this.fill = new THREE.Mesh(new THREE.CircleGeometry(1, 72), mat(0xffe23a, 0.08));
    for (const m of [this.fill, this.halo, this.dot, this.ring]) {
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 5;
      this.group.add(m);
    }
    this.dot.position.y = 0.035; this.halo.position.y = 0.034; this.ring.position.y = 0.036; this.fill.position.y = 0.03;
    scene.add(this.group);
    this.t0 = null;
    this.tLand = 0;
    this.flight = 1;
    this.point = new THREE.Vector3();
  }

  // Predict the landing spot of a flight that started at t0 (server time).
  set(origin, vel, t0) {
    const p = origin.slice(), v = vel.slice();
    let t = 0;
    for (let i = 0; i < 2400 && p[1] > BALL.radius; i++) { stepBall(p, v); t += BALL.step; }
    this.point.set(p[0], 0, p[2]);
    this.group.position.copy(this.point);
    this.t0 = t0;
    this.tLand = t0 + t;
    this.flight = Math.max(0.3, t);
  }

  remaining(now) { return this.tLand - now; }

  update(now, ballInAir) {
    const left = this.tLand - now;
    const show = ballInAir && this.t0 != null && left > -0.05;
    this.group.visible = show;
    if (!show) return;
    const r = Math.min(RING_MAX, RING_MIN + RING_PER_S * Math.max(0, left));
    if (Math.abs(r - this.ringR) > 0.01) {
      this.ring.geometry.dispose();
      this.ring.geometry = new THREE.RingGeometry(Math.max(0.3, r - RING_W), r, 72);
      this.ringR = r;
    }
    this.fill.scale.setScalar(r);
    // ring turns from white to yellow in the last half second; dot pulses
    const close = THREE.MathUtils.clamp(1 - left / 0.6, 0, 1);
    this.ring.material.color.setRGB(1, 1, 1 - 0.8 * close);
    this.ring.material.opacity = 0.75 + 0.25 * close;
    this.dot.scale.setScalar(1 + 0.12 * Math.sin(now * 14));
  }

  hide() { this.group.visible = false; this.t0 = null; }

  dispose() { this.group.removeFromParent(); }
}
