import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadCharacterTemplate, JOINTS } from '../js/game/character.js';
import { PlayerView } from '../js/game/player.js';
import { loadBallModel, BallView } from '../js/game/ball.js';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x556677);
scene.add(new THREE.HemisphereLight(0xffffff, 0x445533, 1.5));
const dl = new THREE.DirectionalLight(0xffffff, 2); dl.position.set(3, 5, 4); scene.add(dl);
const grid = new THREE.GridHelper(10, 20); scene.add(grid);
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 100);
const q = new URLSearchParams(location.search);
camera.position.set(+(q.get('cx') ?? 2.6), +(q.get('cy') ?? 1.6), +(q.get('cz') ?? 3.2));
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1, 0); controls.update();

const tpl = await loadCharacterTemplate('/assets/player.glb');
const p = new PlayerView(tpl, { id: 'a', name: 'Test', team: q.get('team') || 'A' }, true);
scene.add(p.group);
const ball = new BallView(await loadBallModel('/assets/ball.glb'), scene);

// joint markers
const jm = new THREE.Group();
for (const [k, v] of Object.entries(JOINTS)) { const s = new THREE.Mesh(new THREE.SphereGeometry(0.015), new THREE.MeshBasicMaterial({ color: 0xff00ff, depthTest: false })); s.position.copy(v); s.renderOrder = 99; jm.add(s); }
jm.visible = false; scene.add(jm);

let mode = q.get('mode') || 'idle';
let t = 0;
const modes = ['idle', 'run', 'sprint', 'backpedal', 'strafe', 'qbhold', 'charge', 'throw', 'catch', 'jump', 'dive', 'tackled', 'carry', 'celebrate', 'bind'];
const ui = document.getElementById('ui');
for (const m of modes) { const b = document.createElement('button'); b.textContent = m; b.onclick = () => { mode = m; t = 0; reset(); }; ui.appendChild(b); }
const jb = document.createElement('button'); jb.textContent = 'joints'; jb.onclick = () => (jm.visible = !jm.visible); ui.appendChild(jb);
const wb = document.createElement('button'); wb.textContent = 'wire'; wb.onclick = () => p.rig.meshes.forEach((m) => (m.material.wireframe = !m.material.wireframe)); ui.appendChild(wb);
function reset() { Object.assign(p, { throwT: -1, tackledT: -1, celebrateT: -1, hasBall: false, flags: 0, power: 0, passThrown: false }); p.vel.set(0, 0, 0); p.pos.set(0, 0, 0); p.catchTarget = null; }
reset();
const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(0.05, clock.getDelta()); t += dt;
  p.setRole(['qbhold', 'charge', 'throw'].includes(mode) ? 'QB' : 'WR');
  p.vel.set(0, 0, 0); p.flags = 0; p.pos.y = 0;
  switch (mode) {
    case 'run': p.vel.set(0, 0, 6); break;
    case 'sprint': p.vel.set(0, 0, 8.4); p.flags |= 1; break;
    case 'backpedal': p.vel.set(0, 0, -4); break;
    case 'strafe': p.vel.set(4, 0, 0); break;
    case 'qbhold': p.hasBall = true; break;
    case 'charge': p.hasBall = true; p.flags |= 16; p.power = (Math.sin(t) + 1) / 2; break;
    case 'throw': p.hasBall = t % 2 < 0.8; if (t % 2 < 0.8) { p.flags |= 16; p.power = (t % 2) / 0.8; p.throwT = -1; } else { p.passThrown = true; if (p.throwT < 0) p.throwT = 0; } break;
    case 'catch': p.flags |= 2; p.catchTarget = new THREE.Vector3(Math.sin(t) * 0.5, 1.9 + Math.sin(t * 1.3) * 0.4, 1.2); break;
    case 'jump': { const u = t % 1.2; p.pos.y = Math.max(0, 5.6 * u - 9 * u * u); p.vel.y = 5.6 - 18 * u; if (p.pos.y > 0) p.flags |= 8 | 2; break; }
    case 'dive': p.flags |= t % 3 < 0.9 ? 4 : t % 3 < 2.4 ? 32 : 0; break;
    case 'tackled': if (p.tackledT < 0) p.tackledT = 0; if (p.tackledT > 2.5) p.tackledT = 0; break;
    case 'carry': p.hasBall = true; p.vel.set(0, 0, 7); break;
    case 'celebrate': p.hasBall = true; if (p.celebrateT < 0 || p.celebrateT > 3) p.celebrateT = 0; break;
  }
  if (mode === 'bind') { for (const b of Object.values(p.rig.bones)) b.quaternion.identity(); p.rig.root.position.set(0,0,0); p.group.position.set(0,0,0); p.pivot.rotation.set(0,0,0); p.pivot.position.y = 0.98; }
  else p.update(dt);
  if (p.hasBall) ball.hold(p); else if (ball.state === 'held') { ball.state = 'dead'; }
  if (mode === 'throw' && p.throwT >= 0 && p.throwT < dt * 1.5) { const o = new THREE.Vector3(); ball.worldPos(o); ball.throwFrom(o.toArray(), [0, 6, 12], performance.now() / 1000); }
  ball.update(dt, performance.now() / 1000, []);
  renderer.render(scene, camera);
  document.getElementById('info').textContent = mode;
  requestAnimationFrame(frame);
}
frame();
window.__p = p;
