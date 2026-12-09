import * as THREE from 'three';
import { FIELD, YD, TEAM_INFO } from '../../shared/constants.js?v=mxfga0cs';

// Procedural grass + regulation markings painted into canvas textures.
function grassNoiseTexture(size = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  // value noise blades: random per-pixel luminance with vertical streaking
  const col = new Float32Array(size * size);
  for (let i = 0; i < col.length; i++) col[i] = Math.random();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const up = col[((y + size - 1) % size) * size + x];
      const dn = col[((y + 1) % size) * size + x];
      const v = (col[i] * 0.5 + up * 0.25 + dn * 0.25);
      const l = 200 + (v - 0.5) * 110;
      img.data[i * 4] = l; img.data[i * 4 + 1] = l; img.data[i * 4 + 2] = l; img.data[i * 4 + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function fieldMarkingsTexture(renderer) {
  const L = FIELD.halfLength * 2, W = FIELD.halfWidth * 2;
  const PX = 4096, PY = Math.round(PX * W / L);
  const c = document.createElement('canvas');
  c.width = PX; c.height = PY;
  const g = c.getContext('2d');
  const sx = PX / L;
  const X = (x) => (x + FIELD.halfLength) * sx;      // world x -> px
  const Z = (z) => (z + FIELD.halfWidth) * sx;       // world z -> px

  // mowing stripes every 5 yards
  for (let i = 0; i < 24; i++) {
    const x0 = -FIELD.halfLength + i * 5 * YD;
    g.fillStyle = i % 2 ? '#3f7a2c' : '#468532';
    g.fillRect(X(x0), 0, 5 * YD * sx + 1, PY);
  }
  // end zones in team colors (team A defends -x, attacks +x)
  const ez = (x0, team) => {
    g.fillStyle = TEAM_INFO[team].color;
    g.globalAlpha = 0.82;
    g.fillRect(X(x0), 0, 10 * YD * sx, PY);
    g.globalAlpha = 1;
  };
  ez(-FIELD.halfLength, 'A');
  ez(FIELD.goalLine, 'B');
  const ezText = (cx, team, rot) => {
    g.save();
    g.translate(X(cx), Z(0));
    g.rotate(rot);
    g.font = `bold ${Math.round(5.4 * sx)}px Bahnschrift, Impact, Arial Black, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.strokeStyle = TEAM_INFO[team].accent; g.lineWidth = 0.35 * sx;
    g.strokeText(TEAM_INFO[team].name.toUpperCase(), 0, 0);
    g.fillText(TEAM_INFO[team].name.toUpperCase(), 0, 0);
    g.restore();
  };
  ezText(-FIELD.halfLength + 5 * YD, 'A', -Math.PI / 2);
  ezText(FIELD.halfLength - 5 * YD, 'B', Math.PI / 2);

  g.fillStyle = '#f4f4f0';
  const line = 0.1016 * sx; // 4 inch lines
  // sidelines / end lines (6 ft wide border painted just inside the canvas)
  const border = 0.3 * sx;
  g.fillRect(0, 0, PX, border); g.fillRect(0, PY - border, PX, border);
  g.fillRect(0, 0, border, PY); g.fillRect(PX - border, 0, border, PY);
  // yard lines every 5 yards, goal lines wider
  for (let yd = 0; yd <= 100; yd += 5) {
    const x = -FIELD.goalLine + yd * YD;
    const w = (yd === 0 || yd === 100) ? 0.2 * sx : line;
    g.fillRect(X(x) - w / 2, border, w, PY - 2 * border);
  }
  // single-yard ticks: sidelines and hash marks (NFL hashes 70'9" from sidelines)
  const hashZ = FIELD.halfWidth - 21.56;
  for (let yd = 1; yd < 100; yd++) {
    if (yd % 5 === 0) continue;
    const x = X(-FIELD.goalLine + yd * YD) - line / 2;
    const tick = 0.61 * sx;
    g.fillRect(x, border, line, tick);
    g.fillRect(x, PY - border - tick, line, tick);
    g.fillRect(x, Z(-hashZ) - tick / 2, line, tick);
    g.fillRect(x, Z(hashZ) - tick / 2, line, tick);
  }
  // two-point try marks
  g.fillRect(X(-FIELD.goalLine + 2 * YD) - line / 2, Z(0) - 0.5 * sx, line, sx);
  g.fillRect(X(FIELD.goalLine - 2 * YD) - line / 2, Z(0) - 0.5 * sx, line, sx);

  // numbers: 6 ft tall, top 9 yards from the sideline, readable from each sideline
  g.font = `bold ${Math.round(1.83 * sx * 1.25)}px Bahnschrift, 'Arial Narrow', Arial, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const numZ = FIELD.halfWidth - 9 * YD + 0.92;
  for (let yd = 10; yd <= 90; yd += 10) {
    const label = String(yd <= 50 ? yd : 100 - yd);
    const x = -FIELD.goalLine + yd * YD;
    for (const side of [1, -1]) {
      g.save();
      g.translate(X(x), Z(side * numZ));
      if (side < 0) g.rotate(Math.PI);
      g.fillText(label[0], -0.62 * sx, 0);
      g.fillText(label[1], 0.62 * sx, 0);
      // direction arrow toward the nearest goal
      if (yd !== 50) {
        const dirSign = (yd < 50 ? -1 : 1) * (side < 0 ? -1 : 1);
        g.beginPath();
        const ax = dirSign * 1.65 * sx, ay = -0.55 * sx;
        g.moveTo(ax + dirSign * 0.45 * sx, ay);
        g.lineTo(ax, ay - 0.28 * sx);
        g.lineTo(ax, ay + 0.28 * sx);
        g.closePath(); g.fill();
      }
      g.restore();
    }
  }
  // midfield emblem
  g.save();
  g.translate(X(0), Z(0));
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  g.lineWidth = 0.18 * sx;
  g.beginPath(); g.arc(0, 0, 4.2 * sx, 0, Math.PI * 2); g.stroke();
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.fill();
  g.fillStyle = '#ffffff';
  g.font = `bold ${Math.round(2.4 * sx)}px Bahnschrift, Impact, sans-serif`;
  g.fillText('2v2', 0, 0.15 * sx);
  g.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

export function buildField(renderer) {
  const group = new THREE.Group();
  const noise = grassNoiseTexture();

  const detail = (mat, repeat) => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.grassDetail = { value: noise };
      shader.uniforms.grassRepeat = { value: repeat };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D grassDetail;\nuniform float grassRepeat;\nvarying vec3 vWorldPos;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          float gd = texture2D(grassDetail, vWorldPos.xz * grassRepeat).r;
          float gd2 = texture2D(grassDetail, vWorldPos.xz * grassRepeat * 0.13 + 0.37).r;
          diffuseColor.rgb *= mix(0.78, 1.12, gd) * mix(0.9, 1.08, gd2);`);
    };
  };

  // surrounding turf apron
  const apronMat = new THREE.MeshStandardMaterial({ color: 0x356b25, roughness: 0.95 });
  detail(apronMat, 0.9);
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(FIELD.halfLength * 2 + 26, FIELD.halfWidth * 2 + 22), apronMat);
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -0.01;
  apron.receiveShadow = true;
  group.add(apron);

  const fieldMat = new THREE.MeshStandardMaterial({ map: fieldMarkingsTexture(renderer), roughness: 0.92 });
  detail(fieldMat, 0.9);
  const field = new THREE.Mesh(new THREE.PlaneGeometry(FIELD.halfLength * 2, FIELD.halfWidth * 2), fieldMat);
  field.rotation.x = -Math.PI / 2;
  field.receiveShadow = true;
  group.add(field);

  // goal posts (yellow, offset behind the end lines)
  const postMat = new THREE.MeshStandardMaterial({ color: 0xf2c80f, roughness: 0.45, metalness: 0.3 });
  for (const side of [-1, 1]) {
    const gp = new THREE.Group();
    const x = side * (FIELD.halfLength + 0.3);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 3.05, 12), postMat);
    base.position.set(0, 1.52, 0);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.8, 10), postMat);
    neck.rotation.z = Math.PI / 2;
    neck.position.set(-side * 0.9, 3.05, 0);
    const cross = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 5.64, 10), postMat);
    cross.rotation.x = Math.PI / 2;
    cross.position.set(-side * 1.8, 3.05, 0);
    gp.add(base, neck, cross);
    for (const s of [-1, 1]) {
      const up = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 10.4, 8), postMat);
      up.position.set(-side * 1.8, 3.05 + 5.2, s * 2.82);
      gp.add(up);
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 1.0), new THREE.MeshBasicMaterial({ color: 0xff3b1f, side: THREE.DoubleSide }));
      flag.position.set(-side * 1.8, 13.4, s * 2.82 + 0.06);
      gp.add(flag);
    }
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 2.0, 12), new THREE.MeshStandardMaterial({ color: 0x1b3a8a, roughness: 0.8 }));
    pad.position.set(0, 1.0, 0);
    gp.add(pad);
    gp.position.x = x;
    gp.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    group.add(gp);
  }

  // end-zone pylons
  const pylonMat = new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.6 });
  const pylonGeo = new THREE.BoxGeometry(0.1, 0.46, 0.1);
  for (const x of [-FIELD.goalLine, FIELD.goalLine, -FIELD.halfLength, FIELD.halfLength]) {
    for (const z of [-FIELD.halfWidth, FIELD.halfWidth]) {
      const p = new THREE.Mesh(pylonGeo, pylonMat);
      p.position.set(x, 0.23, z);
      p.castShadow = true;
      group.add(p);
    }
  }
  return group;
}

// Dynamic line-of-scrimmage (blue) and first-down (yellow) lines drawn on the turf.
export class FieldLines {
  constructor(scene) {
    const geo = new THREE.PlaneGeometry(0.22, FIELD.halfWidth * 2 - 0.6);
    geo.rotateX(-Math.PI / 2);
    const mk = (color) => {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      m.position.y = 0.012;
      m.renderOrder = 2;
      scene.add(m);
      return m;
    };
    this.los = mk(0x2f7bff);
    this.first = mk(0xffd21a);
  }
  update(gs) {
    this.los.visible = !!gs;
    this.first.visible = !!gs && Math.abs(gs.firstDownX) < FIELD.goalLine - 0.01;
    if (!gs) return;
    this.los.position.x = gs.los;
    this.first.position.x = gs.firstDownX;
  }
}
