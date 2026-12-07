import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Crowd fans: simple blocky 3D figures (6 boxes, 72 triangles), drawn instanced. Every vertex
// is tagged with a part; colors come per instance (shirt) or from a seed (skin, hair, pants),
// so one draw call per pose covers thousands of different-looking fans.

const PART = { SKIN: 0, SHIRT: 1, PANTS: 2, HAIR: 3, SHOES: 4 };

function box(w, h, d, x, y, z, part, rotZ = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  g.deleteAttribute('uv');
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(part), 1));
  return g;
}

// one fan, feet at y = 0, facing +z, about 1.8 m tall. armsUp: cheering pose
function fanGeometry(armsUp) {
  const parts = [
    box(0.36, 0.84, 0.22, 0, 0.42, 0, PART.PANTS),       // legs
    box(0.46, 0.6, 0.27, 0, 1.13, 0, PART.SHIRT),        // torso
    box(0.22, 0.25, 0.24, 0, 1.56, 0.01, PART.SKIN),     // head
    box(0.24, 0.07, 0.26, 0, 1.71, 0, PART.HAIR),        // hair / cap
  ];
  for (const s of [-1, 1]) {
    parts.push(armsUp
      ? box(0.11, 0.62, 0.12, s * 0.36, 1.66, 0.02, PART.SKIN, -s * 0.35)   // raised in a V
      : box(0.11, 0.6, 0.12, s * 0.29, 1.08, 0.02, PART.SKIN, s * 0.06));   // by the sides
  }
  return mergeGeometries(parts, false);
}

// [{ weight, geometry }] for each pose; same shape for the near and far stands
export function buildFanKit() {
  const poses = [
    { weight: 0.72, geometry: fanGeometry(false) },
    { weight: 0.28, geometry: fanGeometry(true) },
  ];
  return { hi: poses, lo: poses };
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
