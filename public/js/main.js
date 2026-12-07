import * as THREE from 'three';
import { Net } from './net.js';
import { LobbyUI, showScreen, toast } from './ui/lobby.js';
import { World } from './game/world.js';
import { loadCharacterTemplate } from './game/character.js';
import { loadBallModel } from './game/ball.js';
import { loadFanKit } from './game/fans.js';
import { Game } from './game/game.js';
import { Sfx } from './game/audio.js';
import { TEAM_INFO } from '../shared/constants.js';
import { recordResult } from './game/hud.js';

const $ = (id) => document.getElementById(id);
const setLoad = (p, text) => { $('load-fill').style.width = `${Math.round(p * 100)}%`; if (text) $('load-text').textContent = text; };

const world = new World($('view'));
const net = new Net();
const lobby = new LobbyUI(net);
const sfx = new Sfx();
let assets = null;
let game = null;
let party = null;
let lastStats = null;

async function loadAssets() {
  setLoad(0.05, 'Loading player model…');
  const template = await loadCharacterTemplate('assets/player.glb', (p) => setLoad(0.05 + p * 0.7));
  setLoad(0.8, 'Loading football…');
  const ballModel = await loadBallModel('assets/ball.glb');
  setLoad(0.9, 'Filling the stands…');
  try {
    const fans = world.stadium.setFans(await loadFanKit());
    console.info(`crowd: ${fans} fans`);
  } catch (e) { console.warn('3D crowd unavailable, keeping the simple crowd', e); }
  setLoad(1, 'Ready');
  return { template, ballModel };
}

// ---- fullscreen: the button toggles it; a match start enters it automatically ----
// Browsers only allow fullscreen right after a click or key press, so if the match start
// itself can't (e.g. a guest whose match was started by the host), the next click or key
// press does it. When the game is embedded (Google Sites etc.) the button opens it in a new
// about:blank tab instead, which goes fullscreen on the first click.
const fsBtn = $('btn-fullscreen');
const embedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
const canFullscreen = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
const fsWanted = () => localStorage.getItem('gridiron.fullscreen') !== '0';
function enterFullscreen() {
  if (isFullscreen()) return Promise.resolve();
  const el = document.documentElement;
  try {
    if (el.requestFullscreen) return el.requestFullscreen({ navigationUI: 'hide' });
    if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); return Promise.resolve(); }
  } catch (e) { return Promise.reject(e); }
  return Promise.reject(new Error('fullscreen unsupported'));
}
function exitFullscreen() {
  if (!isFullscreen()) return;
  (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {});
}
// The game in a new about:blank tab: a page of its own around a full-window frame of the game,
// which is allowed to go fullscreen (?fs makes it do so on the first click there).
// The blank page shares this page's origin, so it can be built from here.
const inBlank = (() => { try { return embedded && window.parent.location.href === 'about:blank'; } catch { return false; } })();
function openBlank() {
  const url = new URL(location.href);
  url.searchParams.set('fs', '1');
  const w = window.open('about:blank', '_blank');
  if (!w) {
    toast('Your browser blocked the new tab. Allow pop-ups for this site to play fullscreen.', 4000);
    return;
  }
  try {
    const d = w.document;
    d.title = document.title;
    const style = d.createElement('style');
    style.textContent = 'html,body{margin:0;height:100%;overflow:hidden;background:#04060a}iframe{display:block;width:100%;height:100%;border:0}';
    d.head.appendChild(style);
    const frame = d.createElement('iframe');
    frame.src = url.href;
    frame.allow = 'fullscreen; autoplay; clipboard-write';
    frame.allowFullscreen = true;
    d.body.appendChild(frame);
    w.focus();
  } catch {
    // couldn't build the blank page (very locked-down embed): never fall back to the real address
    try { w.close(); } catch { /* already gone */ }
    toast('This page does not allow opening the game in a new tab.', 4000);
  }
}
function syncFsButton() {
  const on = isFullscreen();
  fsBtn.classList.toggle('on', on);
  fsBtn.title = on ? 'Exit fullscreen' : canFullscreen ? 'Fullscreen' : 'Play fullscreen (opens a new tab)';
  fsBtn.setAttribute('aria-label', fsBtn.title);
}
let fsPending = new URLSearchParams(location.search).has('fs') && canFullscreen;
function autoFullscreen() {
  if (!canFullscreen || !fsWanted() || isFullscreen()) return;
  fsPending = true;
  enterFullscreen().then(() => { if (isFullscreen()) fsPending = false; }).catch(() => {});
}
const fsOnGesture = (e) => {
  if (!fsPending || fsBtn.contains(e.target)) return;
  fsPending = false;
  enterFullscreen().catch(() => {});
};
window.addEventListener('pointerdown', fsOnGesture, true);
window.addEventListener('keydown', fsOnGesture, true);
fsBtn.classList.toggle('hidden', !canFullscreen && !embedded); // e.g. Safari on iPhone
fsBtn.onclick = () => {
  fsPending = false;
  fsBtn.blur(); // keep Space/keys for the game
  // the page around this embed blocks fullscreen: the blank tab is the only way
  if (!canFullscreen) return embedded ? openBlank() : undefined;
  const on = !isFullscreen();
  localStorage.setItem('gridiron.fullscreen', on ? '1' : '0'); // the button sets the auto preference
  if (!on) return exitFullscreen();
  // fullscreen right here (also inside an embed that allows it); if the browser refuses
  // anyway, an embedded game falls back to the blank tab
  let fellBack = false;
  const fallBack = () => { if (fellBack || isFullscreen() || !embedded || inBlank) return; fellBack = true; openBlank(); };
  enterFullscreen().catch(fallBack);
  setTimeout(fallBack, 1500);
};
document.addEventListener('fullscreenchange', syncFsButton);
document.addEventListener('webkitfullscreenchange', syncFsButton);
syncFsButton();
let fsTipShown = false;
function fullscreenTip() {
  if (canFullscreen || !embedded || fsTipShown) return;
  fsTipShown = true;
  toast('Tip: the button in the top-right corner opens the game fullscreen in a new tab.', 4500);
}

function startGame(msg) {
  autoFullscreen();
  fullscreenTip();
  if (game) game.dispose();
  game = new Game({ world, net, template: assets.template, ballModel: assets.ballModel, roster: msg.roster, sfx });
  game.onOver = (gs) => showOver(gs);
  if (new URLSearchParams(location.search).has('debug')) window.__game = game; // dev: inspect from the console
  showScreen(null);
}

function endGame() {
  if (!game) return;
  game.dispose();
  game = null;
}

function showOver(gs) {
  if ($('screen-over').classList.contains('hidden') === false) return;
  lastStats = gs.stats;
  recordResult(gs.score);
  const w = gs.score.A === gs.score.B ? 'TIE GAME' : `${TEAM_INFO[gs.score.A > gs.score.B ? 'A' : 'B'].name.toUpperCase()} WINS`;
  $('final-score').textContent = `${TEAM_INFO.A.short} ${gs.score.A} - ${gs.score.B} ${TEAM_INFO.B.short}`;
  const s = gs.stats;
  $('final-stats').innerHTML = `<b>${w}</b><br/>${TEAM_INFO.A.name}: ${s.A.completions}/${s.A.attempts} passing, ${s.A.yards} yds, ${s.A.ints} INT, ${s.A.sacks} sacks<br/>${TEAM_INFO.B.name}: ${s.B.completions}/${s.B.attempts} passing, ${s.B.yards} yds, ${s.B.ints} INT, ${s.B.sacks} sacks`;
  const leader = party?.leaderId === net.id;
  $('btn-back').classList.toggle('hidden', !leader);
  $('over-hint').textContent = leader ? '' : 'Waiting for the party leader to return to the lobby…';
  showScreen('screen-over');
}
$('btn-back').onclick = () => net.send('backToLobby');

net.on('party', (m) => {
  party = m.party;
  if (!party) { endGame(); showScreen('screen-menu'); return; }
  lobby.render(party);
  if (!party.inMatch) {
    endGame();
    showScreen('screen-party');
  }
});
net.on('matchStart', (m) => {
  if (!assets) { toast('Still loading assets…'); return; }
  startGame(m);
});

// render loop
const clock = new THREE.Clock();
let t = 0;
function frame() {
  const dt = Math.min(0.05, clock.getDelta());
  t += dt;
  if (game) game.update(dt);
  else {
    // menu backdrop: slow orbit over the stadium
    const a = t * 0.05;
    world.camera.position.set(Math.cos(a) * 62, 24 + Math.sin(t * 0.1) * 3, Math.sin(a) * 40);
    world.camera.lookAt(0, 2, 0);
    if (world.camera.fov !== 62) { world.camera.fov = 62; world.camera.updateProjectionMatrix(); }
    world.setFocus(new THREE.Vector3());
  }
  world.render(t);
  requestAnimationFrame(frame);
}
frame();

(async () => {
  try {
    assets = await loadAssets();
  } catch (e) {
    console.error(e);
    setLoad(1, 'Failed to load assets. Check the console.');
    return;
  }
  $('loading').classList.add('hidden');
  if (!party) showScreen('screen-menu');
})();
net.connect();
