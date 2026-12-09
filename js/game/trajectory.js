import * as THREE from 'three';
import { trajectory } from '../../shared/ballistics.js?v=mxfga0cs';

// White curved throw preview: a camera-facing ribbon following the exact ballistic path
// (same integrator as the real ball), with a landing marker.
const MAX_PTS = 400;

export class TrajectoryPreview {
  constructor(scene) {
    this.geo = new THREE.BufferGeometry();
    this.positions = new Float32Array(MAX_PTS * 2 * 3);
    this.alphas = new Float32Array(MAX_PTS * 2);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('alpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let i = 0; i < MAX_PTS - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
    this.geo.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying float vA; void main(){ gl_FragColor = vec4(1.0, 1.0, 1.0, vA); }',
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    scene.add(this.mesh);

    const ring = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.6, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 6;
    this.marker = ring;
    scene.add(ring);
    this.visible = false;
    this.setVisible(false);
    this._a = new THREE.Vector3(); this._b = new THREE.Vector3(); this._side = new THREE.Vector3(); this._toCam = new THREE.Vector3();
  }

  setReachable(ok) {
    this.marker.material.color.set(ok ? 0xffffff : 0xff5a4a);
  }

  setVisible(v) {
    this.visible = v;
    this.mesh.visible = v;
    this.marker.visible = v;
  }

  update(origin, vel, camera) {
    const pts = trajectory(origin, vel, 6, 2);
    const n = Math.min(MAX_PTS, pts.length / 3);
    const P = this.positions, A = this.alphas;
    const width = 0.045;
    for (let i = 0; i < n; i++) {
      const a = this._a.set(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
      const j = Math.min(n - 1, i + 1), h = Math.max(0, i - 1);
      this._b.set(pts[j * 3] - pts[h * 3], pts[j * 3 + 1] - pts[h * 3 + 1], pts[j * 3 + 2] - pts[h * 3 + 2]).normalize();
      this._toCam.subVectors(camera.position, a).normalize();
      this._side.crossVectors(this._b, this._toCam).normalize();
      // width grows slightly with distance from the camera so the far end stays visible
      const dist = camera.position.distanceTo(a);
      const w = width * (1 + dist * 0.025);
      P[i * 6] = a.x + this._side.x * w; P[i * 6 + 1] = a.y + this._side.y * w; P[i * 6 + 2] = a.z + this._side.z * w;
      P[i * 6 + 3] = a.x - this._side.x * w; P[i * 6 + 4] = a.y - this._side.y * w; P[i * 6 + 5] = a.z - this._side.z * w;
      const fade = Math.min(1, i / 4) * (0.95 - 0.35 * (i / n));
      A[i * 2] = A[i * 2 + 1] = fade;
    }
    for (let i = n; i < MAX_PTS; i++) { A[i * 2] = A[i * 2 + 1] = 0; P.copyWithin(i * 6, (n - 1) * 6, n * 6); }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.alpha.needsUpdate = true;
    this.geo.setDrawRange(0, Math.max(0, (n - 1) * 6));
    const last = (n - 1) * 3;
    this.marker.position.set(pts[last], 0.03, pts[last + 2]);
    return { landing: this.marker.position, points: n };
  }
}
