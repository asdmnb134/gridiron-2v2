import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BALL } from '../../shared/constants.js?v=mxfga0cs';
import { stepBall } from '../../shared/ballistics.js?v=mxfga0cs';

export async function loadBallModel(url) {
  const gltf = await new GLTFLoader().loadAsync(url);
  let mesh = null;
  gltf.scene.traverse((o) => { if (o.isMesh && o.name === 'AmericanFootball_LOD0') mesh = o; });
  if (!mesh) gltf.scene.traverse((o) => { if (!mesh && o.isMesh) mesh = o; });
  const m = new THREE.Mesh(mesh.geometry, mesh.material);
  m.castShadow = true;
  // model's long axis is +x; we orient flight along +z, so rotate the geometry once
  m.geometry = mesh.geometry.clone();
  m.geometry.rotateY(-Math.PI / 2);
  m.geometry.computeBoundingSphere();
  return m;
}

// Streak behind the ball in flight: a camera-facing ribbon through the last positions, tapering
// and fading toward the tail. Additive, so it reads on grass and sky alike.
const TRAIL_N = 32;
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _side = new THREE.Vector3(), _toCam = new THREE.Vector3();
class Trail {
  constructor(scene) {
    this.pts = [];
    const pos = new Float32Array(TRAIL_N * 2 * 3), alpha = new Float32Array(TRAIL_N * 2), idx = [];
    for (let i = 0; i < TRAIL_N - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(1, 0.86, 0.55) } },
      vertexShader: 'attribute float aAlpha; varying float vA; void main(){ vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform vec3 uColor; varying float vA; void main(){ gl_FragColor = vec4(uColor * vA, vA); }',
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  // flying: add the ball position; otherwise let the tail catch up and disappear
  update(p, flying, camPos) {
    const pts = this.pts;
    if (flying) {
      const last = pts[pts.length - 1];
      if (!last || last.distanceToSquared(p) > 0.04) pts.push(p.clone());
      if (pts.length > TRAIL_N) pts.shift();
    } else if (pts.length) pts.splice(0, 2);
    const n = pts.length;
    this.mesh.visible = n > 1;
    if (n < 2) return;
    const g = this.mesh.geometry, pos = g.attributes.position.array, alpha = g.attributes.aAlpha.array;
    for (let i = 0; i < n; i++) {
      _a.copy(pts[Math.max(0, i - 1)]); _b.copy(pts[Math.min(n - 1, i + 1)]);
      _toCam.copy(camPos).sub(pts[i]);
      _side.copy(_b.sub(_a)).cross(_toCam).normalize();
      const k = i / (n - 1);                // 0 tail .. 1 ball
      _side.multiplyScalar(0.015 + 0.085 * k);
      const q = pts[i];
      pos.set([q.x + _side.x, q.y + _side.y, q.z + _side.z, q.x - _side.x, q.y - _side.y, q.z - _side.z], i * 6);
      // fade the part right in front of the camera (the ball cam sits just behind the tail)
      const near = Math.min(1, Math.max(0, (_toCam.length() - 2.5) / 4));
      alpha[i * 2] = alpha[i * 2 + 1] = k * k * 0.6 * near;
    }
    g.attributes.position.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
    g.setDrawRange(0, (n - 1) * 6);
  }

  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

// Client-side football: either attached to a player's hand or flying on the shared ballistic path.
export class BallView {
  constructor(model, scene) {
    this.mesh = model;
    this.group = new THREE.Group();
    this.group.add(model);
    scene.add(this.group);
    this.state = 'held';
    this.holder = null;
    this.p = [0, 1, 0];
    this.v = [0, 0, 0];
    this.origin = null; this.vel0 = null; this.t0 = 0; this.simT = 0;
    this.spin = 0;
    this.restQ = new THREE.Quaternion();
    // shadow blob for readability of depth while in flight
    const blob = new THREE.Mesh(new THREE.CircleGeometry(0.22, 20), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2;
    blob.renderOrder = 4;
    this.blob = blob;
    scene.add(blob);
    this.trail = new Trail(scene);
  }

  // call after the camera moved, so the streak faces it
  updateTrail(camera) {
    this.trail.update(this.group.position, this.state === 'air', camera.position);
  }

  throwFrom(o, v, t0) {
    this.state = 'air';
    this.holder = null;
    this.origin = o.slice(); this.vel0 = v.slice(); this.t0 = t0; this.simT = 0;
    this.p = o.slice(); this.v = v.slice();
  }

  // held at the contact point while the server decides the catch
  pin(p) { if (this.state === 'air' || this.state === 'ground') { this.state = 'pinned'; this.p = p.slice(); } }

  hold(player) { this.state = 'held'; this.holder = player; }

  // nowServer: synced server clock
  update(dt, nowServer, players) {
    if (this.state === 'air') {
      const target = nowServer - this.t0;
      if (target < this.simT - 0.25) { // timeline jumped back (resync)
        this.p = this.origin.slice(); this.v = this.vel0.slice(); this.simT = 0;
      }
      let guard = 0;
      while (this.simT + BALL.step <= target && guard++ < 2000) {
        stepBall(this.p, this.v);
        this.simT += BALL.step;
        if (this.p[1] <= BALL.radius) { this.p[1] = BALL.radius; this.state = 'ground'; this.groundV = this.v.slice(); break; }
      }
      this.group.position.set(this.p[0], this.p[1], this.p[2]);
      // nose follows the velocity, with a tight spiral
      const vx = this.v[0], vy = this.v[1], vz = this.v[2];
      const dir = new THREE.Vector3(vx, vy, vz).normalize();
      this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      this.spin += dt * 38;
      this.mesh.rotation.set(0, 0, this.spin);
    } else if (this.state === 'ground') {
      // small bounce/roll then settle
      const g = this.groundV;
      if (g) {
        g[0] *= Math.exp(-3 * dt); g[2] *= Math.exp(-3 * dt);
        this.p[0] += g[0] * dt * 0.3; this.p[2] += g[2] * dt * 0.3;
      }
      this.group.position.set(this.p[0], BALL.radius * 0.7, this.p[2]);
      this.mesh.rotation.set(0, 0, Math.PI / 2 * 0.9);
    } else if (this.state === 'held' && this.holder) {
      const pl = this.holder;
      pl.group.updateMatrixWorld(true);
      pl.ballSocket(this.group.position);
      // align the ball with the forearm
      const hand = pl.rig.bones.handR;
      hand.getWorldQuaternion(this.group.quaternion);
      this.group.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.3));
      this.mesh.rotation.set(0, 0, 0);
    } else if (this.state === 'pinned') {
      this.group.position.set(this.p[0], this.p[1], this.p[2]);
    } else if (this.state === 'dead') {
      // stays where it was
    }
    this.blob.visible = this.state === 'air' || this.state === 'pinned';
    if (this.blob.visible) {
      this.blob.position.set(this.p[0], 0.015, this.p[2]);
      const h = Math.max(0, this.p[1]);
      this.blob.scale.setScalar(1 + h * 0.08);
      this.blob.material.opacity = Math.max(0.08, 0.38 - h * 0.02);
    }
  }

  worldPos(out) { return this.group.getWorldPosition(out); }
}
