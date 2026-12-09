import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// The supplied player model is a static (unrigged) mesh in a "ready" stance.
// We build a skeleton for it at load time, compute skin weights procedurally
// and drive it with a direction-target pose solver (see Rig.apply).

const SRC_HEIGHT = 1.815;   // helmet top in source units
export const TARGET_HEIGHT = 1.92;
const S = TARGET_HEIGHT / SRC_HEIGHT;

// Joint positions measured from the source asset (model space, +x = character's left, +z = forward).
const JL = {
  pelvis: [0, 0.93, 0.0], spine: [0, 1.08, 0.0], chest: [0, 1.26, 0.02], neck: [0, 1.45, 0.05],
  head: [0, 1.545, 0.08], headTip: [0, 1.80, 0.12],
  shoulder: [0.205, 1.40, 0.03], elbow: [0.355, 1.215, 0.035], wrist: [0.322, 1.255, 0.385], handTip: [0.31, 1.265, 0.47],
  hip: [0.10, 0.90, 0.03], knee: [0.205, 0.555, 0.125], ankle: [0.245, 0.115, -0.01], toe: [0.27, 0.035, 0.21],
};
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]).multiplyScalar(S);
const mir = (a) => [-a[0], a[1], a[2]];
export const JOINTS = {
  pelvis: v3(JL.pelvis), spine: v3(JL.spine), chest: v3(JL.chest), neck: v3(JL.neck), head: v3(JL.head), headTip: v3(JL.headTip),
};
for (const [k, side] of [['L', 1], ['R', -1]]) {
  for (const j of ['shoulder', 'elbow', 'wrist', 'handTip', 'hip', 'knee', 'ankle', 'toe']) {
    JOINTS[j + k] = v3(side > 0 ? JL[j] : mir(JL[j]));
  }
}

// name, parent, joint, tip, capsule radius, blend width at this bone's joint
const BONE_DEFS = [
  ['root', null, null, null],
  ['pelvis', 'root', 'pelvis', 'spine', 0.17, 0],
  ['spine', 'pelvis', 'spine', 'chest', 0.16, 0.07],
  ['chest', 'spine', 'chest', 'neck', 0.155, 0.07],
  ['neck', 'chest', 'neck', 'head', 0.07, 0.035],
  ['head', 'neck', 'head', 'headTip', 0.12, 0.03],
];
for (const k of ['L', 'R']) {
  BONE_DEFS.push(
    ['upperArm' + k, 'chest', 'shoulder' + k, 'elbow' + k, 0.062, 0.07],
    ['foreArm' + k, 'upperArm' + k, 'elbow' + k, 'wrist' + k, 0.05, 0.05],
    ['hand' + k, 'foreArm' + k, 'wrist' + k, 'handTip' + k, 0.045, 0.03],
    ['thigh' + k, 'pelvis', 'hip' + k, 'knee' + k, 0.09, 0.08],
    ['shin' + k, 'thigh' + k, 'knee' + k, 'ankle' + k, 0.065, 0.05],
    ['foot' + k, 'shin' + k, 'ankle' + k, 'toe' + k, 0.05, 0.03],
  );
}
// next bone along the same limb chain (for blending at the far joint)
const CHAIN_CHILD = { pelvis: 'spine', spine: 'chest', chest: 'neck', neck: 'head' };
for (const k of ['L', 'R']) Object.assign(CHAIN_CHILD, {
  ['upperArm' + k]: 'foreArm' + k, ['foreArm' + k]: 'hand' + k, ['thigh' + k]: 'shin' + k, ['shin' + k]: 'foot' + k,
});

const BONE_INDEX = Object.fromEntries(BONE_DEFS.map((d, i) => [d[0], i]));
export const BONE_NAMES = BONE_DEFS.map((d) => d[0]);
const DEF = Object.fromEntries(BONE_DEFS.map((d) => [d[0], { name: d[0], parent: d[1], joint: d[2], tip: d[3], r: d[4], bw: d[5] }]));

// geometry helpers
const _ab = new THREE.Vector3(), _ap = new THREE.Vector3(), _c = new THREE.Vector3();
function segDist(p, a, b, sx = 1) {
  _ab.subVectors(b, a); _ap.subVectors(p, a);
  if (sx !== 1) { _ab.x *= sx; _ap.x *= sx; }
  const t = THREE.MathUtils.clamp(_ap.dot(_ab) / _ab.lengthSq(), 0, 1);
  _c.copy(_ab).multiplyScalar(t);
  return _c.sub(_ap).length();
}
const smooth = (e0, e1, x) => { const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

// Precomputed joint planes: normal at each bone's joint (bisector of parent and own direction)
function bonePlanes() {
  const planes = {};
  for (const d of BONE_DEFS) {
    const def = DEF[d[0]];
    if (!def.joint || !def.parent || def.parent === 'root') continue;
    const dir = JOINTS[def.tip].clone().sub(JOINTS[def.joint]).normalize();
    const pd = DEF[def.parent];
    const pdir = JOINTS[pd.tip].clone().sub(JOINTS[pd.joint]).normalize();
    let n;
    if (def.name.startsWith('thigh') || def.name.startsWith('upperArm')) n = dir.clone();
    else n = pdir.clone().add(dir).normalize();
    planes[def.name] = { p: JOINTS[def.joint], n };
  }
  return planes;
}

const HEAD_RIGID = /helmet|mask|strap|afro|eye|teeth|Hairline|low-poly|^Cylinder(\.00[01])?$/i;

function computeWeights(geom, meshName, planes) {
  const pos = geom.attributes.position;
  const n = pos.count;
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  const v = new THREE.Vector3();
  const isStud = /^Cylinder\.0(0[2-9]|1[0-3])$/.test(meshName);
  const isShoe = /shoes/i.test(meshName);
  const isNumber = /Jersey number/i.test(meshName);
  const isHeadRigid = !isStud && HEAD_RIGID.test(meshName);
  const torsoBones = ['pelvis', 'spine', 'chest', 'neck', 'head'];
  const sideBones = (k) => ['upperArm', 'foreArm', 'hand', 'thigh', 'shin', 'foot'].map((b) => b + k);

  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i);
    let weights = {};
    if (isHeadRigid) weights.head = 1;
    else if (isNumber) weights.chest = 1;
    else if (isStud) weights[v.x > 0 ? 'footL' : 'footR'] = 1;
    else {
      // candidates
      let cands = [...torsoBones];
      const k = v.x >= 0 ? 'L' : 'R';
      if (isShoe) cands = ['shin' + k, 'foot' + k];
      else {
        const side = sideBones(k);
        for (const b of side) {
          if (b.startsWith('thigh') || b.startsWith('shin') || b.startsWith('foot')) { if (v.y < 1.02 * S) cands.push(b); }
          else if (v.y > 1.02 * S && Math.abs(v.x) > 0.09 * S) cands.push(b);
        }
        if (v.y < 0.8 * S && Math.abs(v.x) > 0.06 * S) cands = cands.filter((b) => !torsoBones.includes(b) || b === 'pelvis');
      }
      // primary bone = nearest capsule surface (torso is wider in x than deep)
      let best = null, bestD = Infinity;
      for (const b of cands) {
        const def = DEF[b];
        const isTorso = torsoBones.includes(b) && b !== 'neck' && b !== 'head';
        const d = segDist(v, JOINTS[def.joint], JOINTS[def.tip], isTorso ? 0.72 : 1) - def.r * S;
        if (d < bestD) { bestD = d; best = b; }
      }
      // blend across the joints adjacent to the primary bone
      const def = DEF[best];
      const sAt = (bone) => { const pl = planes[bone]; return pl ? _ap.subVectors(v, pl.p).dot(pl.n) : 1; };
      const aIn = def.bw && planes[best] ? smooth(-def.bw * S, def.bw * S, sAt(best)) : 1;
      const child = CHAIN_CHILD[best];
      const aOut = child && planes[child] && (!isShoe || child.startsWith('foot')) ? smooth(-DEF[child].bw * S, DEF[child].bw * S, sAt(child)) : 0;
      const parent = def.parent && def.parent !== 'root' ? def.parent : null;
      if (parent && 1 - aIn > 0.001) weights[parent] = 1 - aIn;
      weights[best] = (weights[best] || 0) + aIn * (1 - aOut);
      if (child && aIn * aOut > 0.001) weights[child] = (weights[child] || 0) + aIn * aOut;
    }
    const entries = Object.entries(weights).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = entries.reduce((s, e) => s + e[1], 0) || 1;
    entries.forEach(([b, w], j) => { skinIndex[i * 4 + j] = BONE_INDEX[b]; skinWeight[i * 4 + j] = w / sum; });
  }
  geom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
}

// ---------- template loading ----------
export async function loadCharacterTemplate(url, onProgress) {
  const gltf = await new GLTFLoader().loadAsync(url, (e) => e.total && onProgress?.(e.loaded / e.total));
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const parts = [];
  const planes = bonePlanes();
  const scaleM = new THREE.Matrix4().makeScale(S, S, S);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(scaleM, o.matrixWorld));
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'tangent'].includes(k)) g.deleteAttribute(k);
    computeWeights(g, o.name, planes);
    g.computeBoundingSphere();
    parts.push({ name: o.name, geometry: g, material: o.material });
  });
  return { parts };
}

const TEAM_LOOK = {
  A: { jersey: '#6e1120', pants: '#b9bdc4', helmet: '#5e0e1b', trim: '#ffffff' },   // Riverside Hawks: maroon, white, silver
  B: { jersey: '#16294f', pants: '#eceef1', helmet: '#132447', trim: '#ffffff' },   // Hillcrest Panthers: navy, white
};

function teamMaterials(template, team) {
  const look = TEAM_LOOK[team];
  const cache = new Map();
  return (src) => {
    if (cache.has(src)) return cache.get(src);
    const m = src.clone();
    const name = src.name || '';
    if (/\| top$/.test(name)) { m.map = null; m.color.set(look.jersey); m.roughness = 0.75; }
    else if (/\| bottom$/.test(name)) { m.map = null; m.color.set(look.pants); m.roughness = 0.7; }
    else if (/helmet/i.test(name)) { m.map = null; m.color.set(look.helmet); m.roughness = 0.22; m.metalness = 0.25; m.envMapIntensity = 1.4; }
    else if (/warm white/i.test(name)) { m.map = null; m.color.set(look.trim); }
    cache.set(src, m);
    return m;
  };
}

// ---------- rig instance ----------
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _d = new THREE.Vector3(), _e = new THREE.Euler();
const UP = new THREE.Vector3(0, 1, 0);

export class Rig {
  constructor(template, team) {
    this.object = new THREE.Group();         // character space (feet at y=0, facing +z)
    this.bones = {};
    this.bindDir = {};
    const list = [];
    for (const d of BONE_DEFS) {
      const def = DEF[d[0]];
      const b = new THREE.Bone();
      b.name = def.name;
      const jp = def.joint ? JOINTS[def.joint] : new THREE.Vector3();
      const pp = def.parent && DEF[def.parent].joint ? JOINTS[DEF[def.parent].joint] : new THREE.Vector3();
      b.position.copy(jp).sub(pp);
      if (def.parent) this.bones[def.parent].add(b);
      this.bones[def.name] = b;
      if (def.tip) this.bindDir[def.name] = JOINTS[def.tip].clone().sub(JOINTS[def.joint]).normalize();
      list.push(b);
    }
    this.root = this.bones.root;
    this.object.add(this.root);
    this.object.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(list);
    const mat = teamMaterials(template, team);
    this.meshes = [];
    for (const part of template.parts) {
      const mesh = new THREE.SkinnedMesh(part.geometry, mat(part.material));
      mesh.bind(this.skeleton, new THREE.Matrix4());
      mesh.frustumCulled = false;
      const big = part.geometry.attributes.position.count > 400;
      mesh.castShadow = big;
      mesh.receiveShadow = big;
      this.object.add(mesh);
      this.meshes.push(mesh);
    }
    this.target = {};
    for (const name of Object.keys(this.bones)) this.target[name] = new THREE.Quaternion();
    this.rootTarget = new THREE.Vector3();
    this.lengths = {
      thigh: JOINTS.kneeL.distanceTo(JOINTS.hipL),
      shin: JOINTS.ankleL.distanceTo(JOINTS.kneeL),
      upper: JOINTS.elbowL.distanceTo(JOINTS.shoulderL),
      fore: JOINTS.wristL.distanceTo(JOINTS.elbowL),
    };
    this.world = {}; // character-space rotations computed during solve
    for (const name of Object.keys(this.bones)) this.world[name] = new THREE.Quaternion();
  }

  // Solve a pose description into target local rotations.
  // pose = { rootY, torso:{lean,side,twist}, head:{yaw,pitch},
  //          arms:{L:{upper,fore,hand}, R:{...}} (directions in chest space),
  //          legs:{L:{thigh,shin,foot}, R:{...}} (directions in character space) }
  solve(pose) {
    const W = this.world, T = this.target;
    const t = pose.torso || {};
    const lean = t.lean || 0, side = t.side || 0, twist = t.twist || 0;
    const setLocal = (name, q) => {
      T[name].copy(q);
      const parent = DEF[name].parent;
      W[name].copy(parent ? W[parent] : _qi.identity()).multiply(q);
    };
    W.root.identity(); T.root.identity();
    setLocal('pelvis', _q.setFromEuler(_e.set(lean * 0.3, twist * 0.2, side * 0.3, 'YXZ')));
    setLocal('spine', _q.setFromEuler(_e.set(lean * 0.35, twist * 0.35, side * 0.35, 'YXZ')));
    setLocal('chest', _q.setFromEuler(_e.set(lean * 0.35, twist * 0.45, side * 0.35, 'YXZ')));
    const h = pose.head || {};
    const hp = (h.pitch || 0) - lean * 0.75, hy = (h.yaw || 0) - twist * 0.6;
    setLocal('neck', _q.setFromEuler(_e.set(hp * 0.4, hy * 0.4, -side * 0.3, 'YXZ')));
    setLocal('head', _q.setFromEuler(_e.set(hp * 0.6, hy * 0.6, -side * 0.3, 'YXZ')));

    // direction target -> local rotation relative to parent's character-space rotation
    const aim = (name, dirSpace, dir) => {
      const parent = DEF[name].parent;
      _d.copy(dir).normalize();
      if (dirSpace) _d.applyQuaternion(dirSpace);              // into character space
      _q2.copy(W[parent]).invert();
      _d.applyQuaternion(_q2);                                  // into parent space
      _q.setFromUnitVectors(this.bindDir[name], _d);
      setLocal(name, _q);
    };
    for (const k of ['L', 'R']) {
      const a = pose.arms?.[k];
      if (a) {
        const chestQ = W.chest.clone();
        aim('upperArm' + k, chestQ, a.upper);
        aim('foreArm' + k, chestQ, a.fore);
        aim('hand' + k, chestQ, a.hand || a.fore);
      } else {
        for (const b of ['upperArm', 'foreArm', 'hand']) setLocal(b + k, _q.identity());
      }
      const l = pose.legs?.[k];
      if (l) {
        aim('thigh' + k, null, l.thigh);
        aim('shin' + k, null, l.shin);
        aim('foot' + k, null, l.foot);
      } else {
        for (const b of ['thigh', 'shin', 'foot']) setLocal(b + k, _q.identity());
      }
    }
    this.rootTarget.set(0, pose.rootY || 0, pose.rootZ || 0);
  }

  // Character-space hip position for the current pose (needed for leg IK).
  hipPos(k, pose, out) {
    const t = pose.torso || {};
    _q.setFromEuler(_e.set((t.lean || 0) * 0.3, (t.twist || 0) * 0.2, (t.side || 0) * 0.3, 'YXZ'));
    out.copy(JOINTS['hip' + k]).sub(JOINTS.pelvis).applyQuaternion(_q).add(JOINTS.pelvis);
    out.y += pose.rootY || 0;
    out.z += pose.rootZ || 0;
    return out;
  }

  // Move bones toward the solved targets. rate: 1/s (Infinity = snap)
  update(dt, rate = 18) {
    const a = rate === Infinity ? 1 : 1 - Math.exp(-rate * dt);
    for (const [name, b] of Object.entries(this.bones)) b.quaternion.slerp(this.target[name], a);
    this.root.position.lerp(this.rootTarget, a);
  }

  handWorld(k, out) {
    return this.bones['hand' + k].localToWorld(out.set(0, 0, 0));
  }
}

// Analytic two-bone IK in character space. Writes thigh/shin directions.
const _t = new THREE.Vector3(), _ax = new THREE.Vector3(), _k = new THREE.Vector3();
export function legIK(hip, target, l1, l2, pole, outThigh, outShin) {
  _t.subVectors(target, hip);
  let d = _t.length();
  const maxD = (l1 + l2) * 0.999;
  if (d > maxD) { _t.multiplyScalar(maxD / d); d = maxD; }
  if (d < 0.05) d = 0.05;
  const cosA = THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const a = Math.acos(cosA);
  _ax.crossVectors(_t, pole).normalize();
  if (_ax.lengthSq() < 1e-6) _ax.set(1, 0, 0);
  // rotating the hip->target line by +a about (t x pole) swings the knee toward the pole
  outThigh.copy(_t).normalize().applyAxisAngle(_ax, a);
  _k.copy(hip).addScaledVector(outThigh, l1);
  outShin.subVectors(_ap.copy(hip).add(_t), _k).normalize();
  return outThigh;
}
