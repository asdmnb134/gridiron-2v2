import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildField, FieldLines } from './field.js?v=mxfga0cs';
import { buildStadium } from './stadium.js?v=mxfga0cs';

// Renderer, scene, sky, lights, field and stadium. Shared by the menu backdrop and the match.
export class World {
  constructor(container) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // resolution scale: starts moderate, then adapt() lowers it when frames run slow and raises
    // it again when there is headroom (up to the screen's own pixel ratio, max 1.5)
    this.prCap = Math.min(window.devicePixelRatio || 1, 1.5);
    this.pr = Math.min(this.prCap, 1.25);
    this.perf = { last: 0, sum: 0, n: 0, good: 0 };
    this.autoRes = true;  // settings can turn this off and pick a fixed resolution
    this.fps = 0;
    renderer.setPixelRatio(this.pr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;
    scene.fog = new THREE.Fog(0x1a2338, 160, 420);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 900);
    this.camera.position.set(0, 30, 70);
    this.camera.lookAt(0, 0, 0);

    this.buildSky();

    // Stadium lighting: one shadow-casting key light that follows the action, plus fill.
    const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x2c4a1e, 0.75);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff3e0, 2.6);
    key.position.set(30, 60, 25);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const sc = key.shadow.camera;
    sc.left = -28; sc.right = 28; sc.top = 28; sc.bottom = -28; sc.near = 10; sc.far = 160;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    scene.add(key, key.target);
    this.key = key;
    const fill = new THREE.DirectionalLight(0xcfe0ff, 0.9);
    fill.position.set(-40, 50, -30);
    scene.add(fill);

    scene.add(buildField(renderer));
    this.stadium = buildStadium(scene);
    this.lines = new FieldLines(scene);
    this.lines.update(null);

    window.addEventListener('resize', () => this.resize());
    this.focus = new THREE.Vector3();
  }

  buildSky() {
    const geo = new THREE.SphereGeometry(800, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(0x0b1430) }, mid: { value: new THREE.Color(0x2b3f6e) }, horizon: { value: new THREE.Color(0xe89a5c) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; varying vec3 vP;
        void main(){ float h = vP.y; vec3 c = mix(horizon, mid, smoothstep(0.0, 0.18, h)); c = mix(c, top, smoothstep(0.18, 0.7, h));
        gl_FragColor = vec4(c, 1.0); }`,
    });
    const sky = new THREE.Mesh(geo, mat);
    sky.renderOrder = -1;
    this.scene.add(sky);
    this.sky = sky;
  }

  // Keep the shadow frustum centred on the action for crisp shadows.
  setFocus(v) {
    this.focus.copy(v);
    this.key.position.set(v.x + 30, 60, v.z + 25);
    this.key.target.position.set(v.x, 0, v.z);
  }

  resize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  // Dynamic resolution: average the frame time over ~45 frames; above 21 ms (under ~48 fps)
  // render fewer pixels, and after 3 smooth windows (under 17.5 ms) render more again.
  adapt(now) {
    const p = this.perf;
    if (p.last) {
      const dt = now - p.last;
      if (dt < 250) { p.sum += dt; p.n++; } // ignore tab switches and loading stalls
    }
    p.last = now;
    if (p.n < 45) return;
    const avg = p.sum / p.n;
    p.sum = 0; p.n = 0;
    this.fps = 1000 / avg;
    if (!this.autoRes) return;
    let pr = this.pr;
    if (avg > 21) { pr = Math.max(0.6, pr - (avg > 30 ? 0.2 : 0.1)); p.good = 0; }
    else if (avg < 17.5) { if (++p.good >= 3) { pr = Math.min(this.prCap, pr + 0.1); p.good = 0; } }
    else p.good = 0;
    if (Math.abs(pr - this.pr) > 0.01) this.applyPixelRatio(pr);
  }

  applyPixelRatio(pr) {
    this.pr = pr;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  // settings: fixed resolution (pixel ratio, 1 = one pixel per CSS pixel) or automatic
  setResolution(pr) { this.applyPixelRatio(Math.min(2, Math.max(0.5, pr))); }
  setAutoResolution(on) { this.autoRes = on; this.perf.good = 0; }

  render(t) {
    this.adapt(performance.now());
    this.stadium.update(t);
    this.sky.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
  }
}
