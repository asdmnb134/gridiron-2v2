import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BALL } from '../../shared/constants.js';
import { stepBall } from '../../shared/ballistics.js';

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
    this.trail = null;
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
