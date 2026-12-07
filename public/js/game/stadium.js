import * as THREE from 'three';
import { FIELD, TEAM_INFO } from '../../shared/constants.js';
import { fanMaterial, pickShirt } from './fans.js';

// Rounded-rectangle path around the field; returns evenly spaced points with outward normals.
function bowlPath(ax, az, r, spacing) {
  const pts = [];
  const straightX = 2 * (ax - r), straightZ = 2 * (az - r);
  const per = 2 * straightX + 2 * straightZ + 2 * Math.PI * r;
  const n = Math.max(8, Math.round(per / spacing));
  for (let i = 0; i < n; i++) {
    let s = (i / n) * per;
    let x, z, nx, nz;
    const segs = [
      straightX, Math.PI * r / 2, straightZ, Math.PI * r / 2, straightX, Math.PI * r / 2, straightZ, Math.PI * r / 2,
    ];
    let k = 0;
    while (s > segs[k]) { s -= segs[k]; k++; }
    switch (k) {
      case 0: x = -ax + r + s; z = az; nx = 0; nz = 1; break;
      case 1: { const a = Math.PI / 2 - s / r; nx = Math.cos(a); nz = Math.sin(a); x = ax - r + nx * r; z = az - r + nz * r; } break;
      case 2: x = ax; z = az - r - s; nx = 1; nz = 0; break;
      case 3: { const a = -s / r; nx = Math.cos(a); nz = Math.sin(a); x = ax - r + nx * r; z = -az + r + nz * r; } break;
      case 4: x = ax - r - s; z = -az; nx = 0; nz = -1; break;
      case 5: { const a = -Math.PI / 2 - s / r; nx = Math.cos(a); nz = Math.sin(a); x = -ax + r + nx * r; z = -az + r + nz * r; } break;
      case 6: x = -ax; z = -az + r + s; nx = -1; nz = 0; break;
      default: { const a = Math.PI - s / r; nx = Math.cos(a); nz = Math.sin(a); x = -ax + r + nx * r; z = az - r + nz * r; } break;
    }
    pts.push({ x, z, nx, nz });
  }
  return pts;
}

// Stepped seating strip built along the bowl path.
function seatingGeometry(path, rows, rowDepth, rowRise, startOffset, startHeight) {
  const pos = [], nor = [], col = [], idx = [];
  const n = path.length;
  let v = 0;
  for (let r = 0; r < rows; r++) {
    const o0 = startOffset + r * rowDepth, o1 = o0 + rowDepth;
    const h0 = startHeight + r * rowRise, h1 = h0 + rowRise;
    const shade = r % 2 ? 0.92 : 1.0;
    // riser (vertical) then tread (horizontal)
    const quads = [
      [o0, h0, o0, h1, 0],
      [o0, h1, o1, h1, 1],
    ];
    for (const [oa, ha, ob, hb, tread] of quads) {
      for (let i = 0; i <= n; i++) {
        const p = path[i % n];
        pos.push(p.x + p.nx * oa, ha, p.z + p.nz * oa, p.x + p.nx * ob, hb, p.z + p.nz * ob);
        if (tread) nor.push(0, 1, 0, 0, 1, 0); else nor.push(-p.nx, 0, -p.nz, -p.nx, 0, -p.nz);
        const c = tread ? 0.42 * shade : 0.3 * shade;
        col.push(c, c, c * 1.05, c, c, c * 1.05);
      }
      for (let i = 0; i < n; i++) {
        const a = v + i * 2, b = a + 2;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
      v += (n + 1) * 2;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

function wallGeometry(path, offset, h0, h1) {
  const pos = [], idx = [], nor = [];
  const n = path.length;
  for (let i = 0; i <= n; i++) {
    const p = path[i % n];
    pos.push(p.x + p.nx * offset, h0, p.z + p.nz * offset, p.x + p.nx * offset, h1, p.z + p.nz * offset);
    nor.push(-p.nx, 0, -p.nz, -p.nx, 0, -p.nz);
  }
  for (let i = 0; i < n; i++) { const a = i * 2, b = a + 2; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

function crowdAtlas() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  // 4 silhouettes (white = tintable shirt, skin tones baked)
  const skins = ['#8d5524', '#c68642', '#e0ac69', '#f1c27d'];
  for (let i = 0; i < 4; i++) {
    const ox = i * 64;
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.moveTo(ox + 12, 64); g.quadraticCurveTo(ox + 12, 30, ox + 32, 30); g.quadraticCurveTo(ox + 52, 30, ox + 52, 64);
    g.fill();
    if (i % 2) { g.fillRect(ox + 6, 22, 9, 22); g.fillRect(ox + 49, 22, 9, 22); } // arms up
    g.fillStyle = skins[i];
    g.beginPath(); g.arc(ox + 32, 20, 10, 0, Math.PI * 2); g.fill();
    if (i % 2) { g.beginPath(); g.arc(ox + 10, 18, 4, 0, 7); g.arc(ox + 54, 18, 4, 0, 7); g.fill(); }
    if (i === 2) { g.fillStyle = '#222'; g.fillRect(ox + 21, 7, 22, 6); } // cap
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildCrowd(path, rows, rowDepth, rowRise, startOffset, startHeight, density, palette) {
  const n = path.length;
  const count = Math.floor(n * rows * density);
  const geo = new THREE.PlaneGeometry(0.62, 0.62 * 0.25 * 4 / 1.0 * 0.5 + 0.31);
  geo.translate(0, 0.42, 0);
  const atlas = crowdAtlas();
  const mat = new THREE.MeshLambertMaterial({ map: atlas, alphaTest: 0.5, side: THREE.DoubleSide });
  const uniforms = { uTime: { value: 0 }, uExcite: { value: 0 } };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aVariant; attribute float aSeed; uniform float uTime; uniform float uExcite; varying float vVariant;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vVariant = aVariant;
        #ifdef USE_MAP
        vMapUv = vec2((uv.x + aVariant) * 0.25, uv.y);
        #endif`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float bob = sin(uTime * (3.0 + aSeed * 4.0) + aSeed * 40.0);
        transformed.y += max(0.0, bob) * (0.04 + uExcite * 0.35 * step(0.35, aSeed));`);
  };
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const variant = new Float32Array(count), seed = new Float32Array(count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
  const color = new THREE.Color();
  let k = 0;
  for (let r = 0; r < rows && k < count; r++) {
    for (let i = 0; i < n && k < count; i++) {
      if (Math.random() > density) continue;
      const pt = path[i];
      const off = startOffset + r * rowDepth + rowDepth * 0.45;
      const jitter = (Math.random() - 0.5) * 0.25;
      const tx = -pt.nz, tz = pt.nx; // tangent
      p.set(pt.x + pt.nx * off + tx * jitter, startHeight + (r + 1) * rowRise, pt.z + pt.nz * off + tz * jitter);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-pt.nx, -pt.nz));
      const sc = 0.9 + Math.random() * 0.2;
      s.set(sc, sc, sc);
      m.compose(p, q, s);
      mesh.setMatrixAt(k, m);
      color.set(palette[Math.floor(Math.random() * palette.length)]);
      color.offsetHSL(0, 0, (Math.random() - 0.5) * 0.15);
      mesh.setColorAt(k, color);
      variant[k] = Math.floor(Math.random() * 4);
      seed[k] = Math.random();
      k++;
    }
  }
  mesh.count = k;
  geo.setAttribute('aVariant', new THREE.InstancedBufferAttribute(variant, 1));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 1));
  mesh.frustumCulled = false;
  mesh.userData.uniforms = uniforms;
  return mesh;
}

// Standing spots on the seating treads (one per seat, a few left empty).
function seatSpots(path, rows, rowDepth, rowRise, startOffset, startHeight, density) {
  const spots = [];
  for (let r = 0; r < rows; r++) {
    for (const pt of path) {
      if (Math.random() > density) continue;
      const off = startOffset + r * rowDepth + rowDepth * (0.35 + Math.random() * 0.2);
      const jitter = (Math.random() - 0.5) * 0.18;
      const tx = -pt.nz, tz = pt.nx;
      spots.push({
        x: pt.x + pt.nx * off + tx * jitter, y: startHeight + (r + 1) * rowRise, z: pt.z + pt.nz * off + tz * jitter,
        yaw: Math.atan2(-pt.nx, -pt.nz) + (Math.random() - 0.5) * 0.5,
      });
    }
  }
  return spots;
}

// Instanced fans for one stand section: spots are shared out between the baked poses.
function buildFanSection(poses, spots, material, palette) {
  const total = poses.reduce((a, p) => a + p.weight, 0);
  const buckets = poses.map(() => []);
  for (const sp of spots) {
    let r = Math.random() * total, i = 0;
    while (i < poses.length - 1 && (r -= poses[i].weight) > 0) i++;
    buckets[i].push(sp);
  }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), color = new THREE.Color();
  return poses.map((pose, pi) => {
    const list = buckets[pi];
    const mesh = new THREE.InstancedMesh(pose.geometry, material, Math.max(1, list.length));
    const seed = new Float32Array(Math.max(1, list.length));
    list.forEach((sp, k) => {
      const h = 0.86 + Math.random() * 0.16;            // fans are 1.65-1.95 m tall
      const w = h * (0.92 + Math.random() * 0.22);       // and differently built
      q.setFromAxisAngle(up, sp.yaw);
      m.compose(p.set(sp.x, sp.y, sp.z), q, sc.set(w, h, w));
      mesh.setMatrixAt(k, m);
      color.set(pickShirt(palette)).offsetHSL(0, 0, (Math.random() - 0.5) * 0.06);
      mesh.setColorAt(k, color);
      seed[k] = Math.random();
    });
    mesh.count = list.length;
    mesh.geometry = pose.geometry.clone();               // per-mesh instanced seed attribute
    mesh.geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 1));
    mesh.frustumCulled = false;
    return mesh;
  });
}

export class Scoreboard {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024; this.canvas.height = 384;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(24, 9), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false }));
    this.last = '';
    this.draw({ score: { A: 0, B: 0 }, clock: 360, down: 1, possession: 'A' });
  }
  draw(gs, toGo = '') {
    const key = JSON.stringify([gs.score, Math.ceil(gs.clock ?? 0), gs.down, gs.possession, toGo]);
    if (key === this.last) return;
    this.last = key;
    const g = this.canvas.getContext('2d');
    g.fillStyle = '#05070c'; g.fillRect(0, 0, 1024, 384);
    g.strokeStyle = '#333'; g.lineWidth = 8; g.strokeRect(4, 4, 1016, 376);
    const team = (t, x) => {
      g.fillStyle = TEAM_INFO[t].color; g.fillRect(x, 30, 330, 70);
      g.fillStyle = '#fff'; g.font = 'bold 54px Bahnschrift, Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(TEAM_INFO[t].name.toUpperCase() + (gs.possession === t ? ' •' : ''), x + 165, 66);
      g.fillStyle = '#ffcc1a'; g.font = 'bold 170px Bahnschrift, Arial';
      g.fillText(String(gs.score?.[t] ?? 0), x + 165, 215);
    };
    team('A', 40); team('B', 654);
    const c = Math.max(0, Math.ceil(gs.clock ?? 0));
    g.fillStyle = '#ff3b2f'; g.font = 'bold 90px Bahnschrift, Arial'; g.textAlign = 'center';
    g.fillText(`${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`, 512, 120);
    g.fillStyle = '#fff'; g.font = 'bold 44px Bahnschrift, Arial';
    const nth = ['', '1ST', '2ND', '3RD', '4TH'][Math.min(4, gs.down ?? 1)];
    g.fillText(`${nth} ${toGo}`, 512, 230);
    g.fillStyle = '#666'; g.font = '30px Bahnschrift, Arial';
    g.fillText('GRIDIRON 2v2', 512, 330);
    this.tex.needsUpdate = true;
  }
}

export function buildStadium(scene) {
  const group = new THREE.Group();
  const ax = FIELD.halfLength + 9, az = FIELD.halfWidth + 9, r = 18;
  const path = bowlPath(ax, az, r, 0.7);

  const concrete = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  const lower = new THREE.Mesh(seatingGeometry(path, 26, 0.85, 0.42, 0, 2.2), concrete);
  const upper = new THREE.Mesh(seatingGeometry(path, 20, 0.85, 0.55, 26 * 0.85 + 6, 2.2 + 26 * 0.42 + 6), concrete);
  lower.receiveShadow = true;
  group.add(lower, upper);

  // front wall with ad boards
  const adCanvas = document.createElement('canvas');
  adCanvas.width = 2048; adCanvas.height = 64;
  const ag = adCanvas.getContext('2d');
  const ads = ['GRIDIRON', 'SPRINT ENERGY', 'HAWKS NEST', 'END ZONE SPORTS', 'PANTHER PRIDE', 'TOUCHDOWN BANK'];
  for (let i = 0; i < 8; i++) {
    ag.fillStyle = ['#0d2b6b', '#7a1018', '#121212', '#0b4f2a'][i % 4];
    ag.fillRect(i * 256, 0, 256, 64);
    ag.fillStyle = '#fff'; ag.font = 'bold 30px Bahnschrift, Arial'; ag.textAlign = 'center'; ag.textBaseline = 'middle';
    ag.fillText(ads[i % ads.length], i * 256 + 128, 33);
  }
  const adTex = new THREE.CanvasTexture(adCanvas);
  adTex.colorSpace = THREE.SRGBColorSpace;
  adTex.wrapS = THREE.RepeatWrapping;
  adTex.repeat.set(12, 1);
  const wallGeo = wallGeometry(path, -0.05, 0, 2.2);
  // uv along perimeter
  const uv = [];
  // u runs against the path direction so the ads read correctly from the field
  for (let i = 0; i <= path.length; i++) uv.push(1 - i / path.length, 0, 1 - i / path.length, 1);
  wallGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const wall = new THREE.Mesh(wallGeo, new THREE.MeshStandardMaterial({ map: adTex, emissive: 0xffffff, emissiveMap: adTex, emissiveIntensity: 0.35, roughness: 0.6 }));
  group.add(wall);
  const conc = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.9 });
  group.add(new THREE.Mesh(wallGeometry(path, 26 * 0.85 + 0.01, 2.2 + 26 * 0.42, 2.2 + 26 * 0.42 + 6), conc));
  // concourse floor between tiers
  {
    const g = seatingGeometry(path, 1, 6, 0, 26 * 0.85, 2.2 + 26 * 0.42);
    group.add(new THREE.Mesh(g, concrete));
  }
  // outer back wall + roof canopy ring
  const outerOff = 26 * 0.85 + 6 + 20 * 0.85;
  const topH = 2.2 + 26 * 0.42 + 6 + 20 * 0.55;
  group.add(new THREE.Mesh(wallGeometry(path, outerOff, 0, topH + 8), new THREE.MeshStandardMaterial({ color: 0x1c2027, roughness: 0.9, side: THREE.DoubleSide })));
  {
    const pos = [], idx = [];
    const n = path.length;
    for (let i = 0; i <= n; i++) {
      const p = path[i % n];
      pos.push(p.x + p.nx * (outerOff - 22), topH + 10, p.z + p.nz * (outerOff - 22), p.x + p.nx * outerOff, topH + 8, p.z + p.nz * outerOff);
    }
    for (let i = 0; i < n; i++) { const a = i * 2, b = a + 2; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx); g.computeVertexNormals();
    group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x3a3f48, roughness: 0.7, metalness: 0.4, side: THREE.DoubleSide })));
    // roof-edge light strip
    const lp = [];
    for (let i = 0; i <= n; i++) { const p = path[i % n]; lp.push(p.x + p.nx * (outerOff - 22.2), topH + 9.9, p.z + p.nz * (outerOff - 22.2)); }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    group.add(new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xfff6dd })));
  }

  const palA = ['#6e1120', '#7a1424', '#5a0d1a', '#b9bdc4'];   // Riverside maroon + silver
  const palB = ['#16294f', '#1b3466', '#22427e', '#101d38'];   // Hillcrest navy
  const palMix = [...palA, ...palB];
  // split the bowl: home fans on one half, away on the other
  const half = (pts, sign) => pts.map((p) => (Math.sign(p.x) === sign ? p : null));
  const mkCrowd = (pp, rows, depth, rise, off, h, pal) => {
    const filtered = pp.filter(Boolean);
    return buildCrowd(filtered, rows, depth, rise, off, h, 0.82, pal);
  };
  const crowds = [
    mkCrowd(half(path, -1), 26, 0.85, 0.42, 0, 2.2, palA),
    mkCrowd(half(path, 1), 26, 0.85, 0.42, 0, 2.2, palB),
    mkCrowd(path, 20, 0.85, 0.55, 26 * 0.85 + 6, 2.2 + 26 * 0.42 + 6, palMix),
  ];
  crowds.forEach((c) => group.add(c));

  // light towers above the roof at the corners
  const towerMat = new THREE.MeshStandardMaterial({ color: 0x555b66, roughness: 0.6, metalness: 0.6 });
  const panelMat = new THREE.MeshBasicMaterial({ color: 0xfffbe8, toneMapped: false });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const t = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.9, 22, 8), towerMat);
    pole.position.y = topH + 8 + 11;
    t.add(pole);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(12, 6, 0.6), towerMat);
    frame.position.y = topH + 8 + 24;
    t.add(frame);
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
      const lamp = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.4), panelMat);
      lamp.position.set(-5 + i * 2, topH + 8 + 22.2 + j * 1.8, 0.32);
      t.add(lamp);
    }
    t.position.set(sx * (ax + 18), 0, sz * (az + 16));
    t.rotation.y = Math.atan2(-t.position.x, -t.position.z);
    group.add(t);
  }

  // scoreboard above the +x end
  const scoreboard = new Scoreboard();
  scoreboard.mesh.position.set(ax + 8, topH + 3, 0);
  scoreboard.mesh.rotation.y = -Math.PI / 2;
  const sbBack = new THREE.Mesh(new THREE.BoxGeometry(1, 10, 25), towerMat);
  sbBack.position.set(ax + 8.6, topH + 3, 0);
  group.add(scoreboard.mesh, sbBack);
  const scoreboard2 = new Scoreboard();
  scoreboard2.mesh.position.set(-ax - 8, topH + 3, 0);
  scoreboard2.mesh.rotation.y = Math.PI / 2;
  const sbBack2 = sbBack.clone(); sbBack2.position.x = -ax - 8.6;
  group.add(scoreboard2.mesh, sbBack2);

  // sideline team benches area
  const benchMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.8 });
  for (const s of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(30, 0.5, 0.6), benchMat);
    b.position.set(0, 0.25, s * (FIELD.halfWidth + 6));
    group.add(b);
  }

  scene.add(group);
  const fanUniforms = { uTime: { value: 0 }, uExcite: { value: 0 } };
  let fans = [];
  return {
    group, scoreboards: [scoreboard, scoreboard2], crowds,
    // Swap the placeholder sprite crowd for full 3D fans (kit from fans.js loadFanKit()).
    setFans(kit) {
      const mat = fanMaterial(fanUniforms);
      const density = 0.97;
      const lowerA = seatSpots(path.filter((p) => p.x < 0), 26, 0.85, 0.42, 0, 2.2, density);
      const lowerB = seatSpots(path.filter((p) => p.x >= 0), 26, 0.85, 0.42, 0, 2.2, density);
      const upper = seatSpots(path, 20, 0.85, 0.55, 26 * 0.85 + 6, 2.2 + 26 * 0.42 + 6, density);
      fans = [
        ...buildFanSection(kit.hi, lowerA, mat, palA),
        ...buildFanSection(kit.hi, lowerB, mat, palB),
        ...buildFanSection(kit.lo, upper, mat, palMix),
      ];
      fans.forEach((f) => group.add(f));
      crowds.forEach((c) => { c.visible = false; });
      return lowerA.length + lowerB.length + upper.length;
    },
    setExcitement(v) {
      crowds.forEach((c) => (c.userData.uniforms.uExcite.value = v));
      fanUniforms.uExcite.value = v;
    },
    update(t) {
      crowds.forEach((c) => (c.userData.uniforms.uTime.value = t));
      fanUniforms.uTime.value = t;
    },
  };
}
