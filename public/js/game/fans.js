import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadCharacterTemplate, Rig, JOINTS, BONE_NAMES } from './character.js';

// Crowd fans: the player model (decimated offline by scripts/build-fans.mjs, no helmet), rigged
// with the same procedural skeleton, baked into a few static poses and drawn instanced.
// Every vertex is tagged with a part; colors come per instance (shirt) or from a seed (skin,
// hair, pants, shoes), so one draw call per pose covers thousands of different-looking fans.

const PART = { SKIN: 0, SHIRT: 1, PANTS: 2, HAIR: 3, SHOES: 4 };

// chest-space arm directions (+x = fan's left, +y up, +z forward); legs in character space
const mirror = (v) => new THREE.Vector3(-v.x, v.y, v.z);
const arms = (upper, fore, hand = fore) => ({
  L: { upper, fore, hand },
  R: { upper: mirror(upper), fore: mirror(fore), hand: mirror(hand) },
});
const STAND_LEGS = {
  L: { thigh: new THREE.Vector3(0.06, -1, 0.02), shin: new THREE.Vector3(0.03, -1, -0.02), foot: new THREE.Vector3(0.05, -0.25, 1) },
  R: { thigh: new THREE.Vector3(-0.06, -1, 0.02), shin: new THREE.Vector3(-0.03, -1, -0.02), foot: new THREE.Vector3(-0.05, -0.25, 1) },
};
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const POSES = [
  // arms by the sides
  { weight: 0.45, pose: { head: { pitch: -0.1 }, arms: arms(V(0.18, -1, 0.04), V(0.1, -1, 0.22)), legs: STAND_LEGS } },
  // clapping
  { weight: 0.3, pose: { head: { pitch: -0.05 }, arms: arms(V(0.25, -0.7, 0.55), V(-0.75, 0.25, 0.75), V(-0.9, 0.2, 0.5)), legs: STAND_LEGS } },
  // both arms up, cheering
  // arms up in a V (kept below vertical so the shirt's shoulders don't stretch)
  { weight: 0.25, pose: { head: { pitch: -0.25 }, torso: { lean: -0.06 }, arms: arms(V(0.8, 0.6, 0.12), V(0.3, 1, 0.08)), legs: STAND_LEGS } },
];

function partOf(meshName, matName, primaryBone, v) {
  if (/afro/i.test(meshName)) return PART.HAIR;
  if (/\| top$/.test(matName)) return PART.SHIRT;
  if (/\| bottom$/.test(matName)) return PART.PANTS;
  if (/shoes/i.test(meshName)) return PART.SHOES;
  // the body under the clothes is painted the same color, so any poke-through is invisible
  const b = primaryBone;
  if (b === 'spine' || b === 'chest') return PART.SHIRT;
  if (b === 'pelvis') return v.y > JOINTS.pelvis.y * 0.97 ? PART.SHIRT : PART.PANTS;
  if (b.startsWith('upperArm')) {
    const k = b.slice(-1);
    const s = JOINTS['shoulder' + k], e = JOINTS['elbow' + k];
    const t = v.clone().sub(s).dot(e.clone().sub(s)) / s.distanceToSquared(e);
    return t < 0.55 ? PART.SHIRT : PART.SKIN; // t-shirt sleeve
  }
  if (b.startsWith('thigh') || b.startsWith('shin')) return PART.PANTS;
  if (b.startsWith('foot')) return PART.SHOES;
  return PART.SKIN; // neck, head, forearms, hands
}

// Bake one pose of a skinned template into a single static geometry with an aPart attribute.
function bakePose(template, rig, pose, skipShirtMesh = false) {
  rig.solve(pose);
  rig.update(0, Infinity);
  rig.object.updateMatrixWorld(true);
  rig.skeleton.update();
  const geos = [];
  const v = new THREE.Vector3();
  rig.meshes.forEach((mesh, mi) => {
    const part = template.parts[mi];
    if (skipShirtMesh && /\| top$/.test(part.material?.name || '')) return;
    const src = part.geometry;
    const pos = src.attributes.position;
    const si = src.attributes.skinIndex, sw = src.attributes.skinWeight;
    const out = new Float32Array(pos.count * 3);
    const tag = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      // primary bone (largest weight) decides the clothing region
      let best = 0;
      for (let j = 1; j < 4; j++) if (sw.getComponent(i, j) > sw.getComponent(i, best)) best = j;
      tag[i] = partOf(part.name, part.material?.name || '', BONE_NAMES[si.getComponent(i, best)], v);
      mesh.applyBoneTransform(i, v);
      out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(out, 3));
    g.setAttribute('aPart', new THREE.BufferAttribute(tag, 1));
    g.setIndex(src.index.clone());
    g.computeVertexNormals();
    geos.push(g);
  });
  const merged = mergeGeometries(geos, false);
  merged.computeBoundingBox();
  merged.translate(0, -merged.boundingBox.min.y, 0); // feet on the floor
  return merged;
}

export async function loadFanKit() {
  const kit = {};
  for (const lod of ['hi', 'lo']) {
    const template = await loadCharacterTemplate(`assets/fan-${lod}.glb`);
    const rig = new Rig(template, 'A');
    kit[lod] = POSES.map((p) => ({ weight: p.weight, geometry: bakePose(template, rig, p.pose, p.skipShirtMesh) }));
  }
  return kit;
}

// Per-fan looks. Shirts: mostly white and grey tees, plus team colors and a mix of others.
const WHITES = ['#f4f4f2', '#ffffff', '#ececea', '#e6e8ea'];
const GREYS = ['#b8bbbf', '#9a9da2', '#7d8086', '#5e6166', '#c9cbcd', '#44474c'];
const OTHERS = ['#1d1d1f', '#2f7d3a', '#e2b31b', '#e0661f', '#5b3a8c', '#1f8fa3', '#8a1c2b', '#2b4fa8', '#d94a8c', '#6b8e23'];
export function pickShirt(teamPalette) {
  const r = Math.random();
  if (r < 0.32) return WHITES[(Math.random() * WHITES.length) | 0];
  if (r < 0.6) return GREYS[(Math.random() * GREYS.length) | 0];
  if (r < 0.82 && teamPalette?.length) return teamPalette[(Math.random() * teamPalette.length) | 0];
  return OTHERS[(Math.random() * OTHERS.length) | 0];
}

// One shared material: colors per part, chosen in the vertex shader.
export function fanMaterial(uniforms) {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aPart; attribute float aSeed;
        uniform float uTime; uniform float uExcite;
        vec3 pick4(vec3 a, vec3 b, vec3 c, vec3 d, float r) { return r < 0.25 ? a : r < 0.5 ? b : r < 0.75 ? c : d; }`)
      .replace('#include <color_vertex>', `#include <color_vertex>
        {
          float r1 = fract(aSeed * 7.31), r2 = fract(aSeed * 13.17), r3 = fract(aSeed * 3.77), r4 = fract(aSeed * 19.3);
          vec3 skin = pick4(vec3(0.33, 0.2, 0.12), vec3(0.55, 0.36, 0.22), vec3(0.78, 0.56, 0.4), vec3(0.93, 0.74, 0.6), r1);
          vec3 pants = pick4(vec3(0.12, 0.17, 0.3), vec3(0.2, 0.26, 0.4), vec3(0.08, 0.08, 0.09), vec3(0.55, 0.48, 0.36), r2);
          vec3 hair = pick4(vec3(0.03, 0.025, 0.02), vec3(0.18, 0.1, 0.05), vec3(0.06, 0.04, 0.03), vec3(0.62, 0.5, 0.3), r3);
          vec3 shoes = r4 < 0.55 ? vec3(0.92) : vec3(0.08);
          vec3 shirt = vec3(1.0);
          #ifdef USE_INSTANCING_COLOR
            shirt = instanceColor.rgb;
          #endif
          vColor.rgb = aPart < 0.5 ? skin : aPart < 1.5 ? shirt : aPart < 2.5 ? pants : aPart < 3.5 ? hair : shoes;
        }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float bob = sin(uTime * (3.0 + aSeed * 4.0) + aSeed * 40.0);
        transformed.y += max(0.0, bob) * (0.02 + uExcite * 0.3 * step(0.35, aSeed));`);
  };
  mat.customProgramCacheKey = () => 'fan';
  return mat;
}
